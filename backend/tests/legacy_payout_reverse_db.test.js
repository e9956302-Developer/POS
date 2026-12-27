import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

// Legacy payout Reverse button (owner-approved 27 Dec 2026): a wrongly
// entered legacy payout is reversed through the existing partner
// transaction reversal endpoint — legacy list clears, declaration block
// lifts, equity/cash effect is undone, audit is written, and a second
// reversal is rejected. Disposable DB only; no live reversal.

let server;
let baseUrl;
let businessId;
let branchId;
let adminId;
let adminToken;
let partnerId;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}/api`;
      resolve();
    });
  });

  const ts = Date.now().toString().slice(-6);
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Legacy Rev Plan ${ts}`, JSON.stringify(["dashboard", "admin", "reports"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Legacy Rev Biz ${ts}`, `LRB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Main Branch', ?, '123 St')", [businessId, `LRBR_${ts}`]);
  branchId = br.insertId;
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
    [businessId, branchId, pkg.insertId]
  );

  const hash = await bcrypt.hash("Pass123!", 6);
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  const adminUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Admin', ?, ?, 1)",
    [businessId, branchId, adminRole.id, `lr_admin_${ts}@test.local`, hash]
  );
  adminId = adminUser.insertId;
  adminToken = jwt.sign({ userId: adminId, businessId, branchId, roleName: "business_super_admin" }, env.jwtSecret, { expiresIn: "1h" });

  const partner = await query("INSERT INTO partners (business_id, name, is_active) VALUES (?, 'Partner A', 1)", [businessId]);
  partnerId = partner.insertId;
  await query(
    "INSERT INTO partner_branch_shares (business_id, branch_id, partner_id, share_percentage) VALUES (?, ?, ?, 100)",
    [businessId, branchId, partnerId]
  );
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

async function apiReq(path, method = "GET", body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test("reversing a wrong legacy payout clears list/block, undoes equity+cash, audits, double-reverse rejected", async () => {
  const legacy = await query(
    `INSERT INTO partner_transactions
     (business_id, branch_id, partner_id, transaction_type, direction, amount, payment_method,
      account, affected_component, transaction_date, voucher_number, is_legacy_review, created_by)
     VALUES (?, ?, ?, 'dividend_payout', 'out', 5000, 'cash', 'cash', 'dividend_payable', '2025-12-15', 'DIV-2025-9101', 1, ?)`,
    [businessId, branchId, partnerId, adminId]
  );

  const legacyList = await apiReq("/partners/legacy-payouts");
  assert.equal(legacyList.status, 200);
  assert.ok(legacyList.data.some((r) => r.id === legacy.insertId));

  const blocked = await apiReq("/partners/declarations", "POST", {
    branchId, startDate: "2026-03-01", endDate: "2026-03-31"
  });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.message, /DIV-2025-9101/);

  const equityBefore = (await apiReq("/partners")).data.find((p) => p.id === partnerId);
  const cashBefore = await apiReq(`/partners/account-balance?branchId=${branchId}&account=cash`);
  assert.equal(cashBefore.status, 200);

  // Reason is mandatory.
  const noReason = await apiReq(`/partners/transactions/${legacy.insertId}/reverse`, "POST", {});
  assert.equal(noReason.status, 400);

  const reversed = await apiReq(`/partners/transactions/${legacy.insertId}/reverse`, "POST", {
    reason: "Entered wrongly"
  });
  assert.equal(reversed.status, 200);

  const afterList = (await apiReq("/partners/legacy-payouts")).data;
  assert.ok(!afterList.some((r) => r.id === legacy.insertId), "legacy list cleared");

  const unblocked = await apiReq("/partners/declarations", "POST", {
    branchId, startDate: "2026-03-01", endDate: "2026-03-31"
  });
  assert.ok(!String(unblocked.data.message || "").includes("DIV-2025-9101"), "declaration block lifted");

  const equityAfter = (await apiReq("/partners")).data.find((p) => p.id === partnerId);
  assert.equal(equityBefore.totalDividendsPaid, 5000);
  assert.equal(equityAfter.totalDividendsPaid, 0, "dividends-paid effect undone");
  assert.equal(equityAfter.netPartnerEquity, equityBefore.netPartnerEquity, "net equity untouched by legacy payout");

  const cashAfter = await apiReq(`/partners/account-balance?branchId=${branchId}&account=cash`);
  assert.equal(Number(cashAfter.data.balance) - Number(cashBefore.data.balance), 5000, "cash effect undone");

  const [tx] = await query("SELECT is_reversed, reversal_reason FROM partner_transactions WHERE id = ?", [legacy.insertId]);
  assert.equal(Number(tx.is_reversed), 1);
  assert.equal(tx.reversal_reason, "Entered wrongly");

  const audits = await query(
    "SELECT id FROM audit_logs WHERE action_type = 'reverse_partner_transaction' AND entity_id = ?",
    [legacy.insertId]
  );
  assert.ok(audits.length >= 1, "audit row written");

  const again = await apiReq(`/partners/transactions/${legacy.insertId}/reverse`, "POST", { reason: "Again" });
  assert.equal(again.status, 400);
  assert.match(again.data.message, /already reversed/i);
});

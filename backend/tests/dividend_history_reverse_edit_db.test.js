import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

// Dividend History Reverse/Edit per entry (owner-approved plan,
// 28 Dec 2026): every history entry (declaration, payment, legacy,
// payable adjustment) can be reversed, or edited via reverse +
// corrected entry in the same branch, atomically, with audit.
// Reversal records themselves are not actionable again.

let server;
let baseUrl;
let businessId;
let branchId;
let otherBranchId;
let adminToken;
let managerToken;
let productId;
let mirzaId;
let shamsherId;
let declId;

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
    [`History Edit Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "admin", "reports"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`History Edit Biz ${ts}`, `HEB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Gujrat branch', ?, '123 St')", [businessId, `HEBR_${ts}`]);
  branchId = br.insertId;
  const br2 = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Other branch', ?, '456 St')", [businessId, `HEBR2_${ts}`]);
  otherBranchId = br2.insertId;
  for (const b of [branchId, otherBranchId]) {
    await query(
      `INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')`,
      [businessId, b, pkg.insertId]
    );
  }

  const hash = await bcrypt.hash("Pass123!", 6);
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  const adminUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Admin', ?, ?, 1)",
    [businessId, branchId, adminRole.id, `he_admin_${ts}@test.local`, hash]
  );
  adminToken = jwt.sign({ userId: adminUser.insertId, businessId, branchId, roleName: "business_super_admin" }, env.jwtSecret, { expiresIn: "1h" });

  const [mgrRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgrUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Manager', ?, ?, 1)",
    [businessId, branchId, mgrRole.id, `he_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgrUser.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });

  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'HE Item', ?, 'accessory', 0, 100000, 1)",
    [businessId, `SKU-HE-${ts}`]
  );
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);

  mirzaId = (await apiReq("/partners", "POST", { name: "Mirza Ahsan Ullah" })).data.id;
  shamsherId = (await apiReq("/partners", "POST", { name: "Shamsher bashir" })).data.id;
  const shareRes = await apiReq(`/partners/branches/${branchId}/shares`, "PUT", {
    shares: [
      { partnerId: mirzaId, sharePercentage: 70 },
      { partnerId: shamsherId, sharePercentage: 30 }
    ]
  });
  assert.equal(shareRes.status, 200, JSON.stringify(shareRes.data));

  for (const [partnerId, amount, account] of [[mirzaId, 1000000, "cash"], [shamsherId, 500000, "bank_transfer"]]) {
    const inj = await apiReq(`/partners/${partnerId}/transactions`, "POST", {
      branchId, transactionType: "capital_injection", amount,
      account, paymentMethod: account, transactionDate: "2026-01-02"
    });
    assert.equal(inj.status, 201, JSON.stringify(inj.data));
  }

  const sale = await apiReq("/sales", "POST", {
    branchId, saleDate: "2026-01-15", paymentMethod: "cash", paidAmount: 145170,
    items: [{ itemType: "product", productId, name: "HE Item", quantity: 1, unitPrice: 145170 }]
  }, managerToken);
  assert.equal(sale.status, 201, JSON.stringify(sale.data));

  const decl = await apiReq("/partners/declarations", "POST", {
    branchId, startDate: "2026-01-01", endDate: "2026-01-31",
    periodLabel: "Jan 2026", declaredTotal: 145170
  });
  assert.equal(decl.status, 201, JSON.stringify(decl.data));
  declId = decl.data.id;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

async function apiReq(path, method = "GET", body = null, token = adminToken) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function history() {
  const res = await apiReq(`/partners/dividend-history?branchId=${branchId}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

function findEvent(rows, type, predicate = () => true) {
  return rows.find((row) => row.event_type === type && predicate(row));
}

async function detailOf(id) {
  const res = await apiReq(`/partners/declarations/${id}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

function lineFor(detail, partnerId) {
  return detail.lines.find((line) => Number(line.partner_id) === Number(partnerId));
}

async function accountBalance(account) {
  const res = await apiReq(`/partners/account-balance?branchId=${branchId}&account=${account}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return Number(res.data.balance);
}

test("edit payment entry: reverse + corrected amount/account/date, same branch, atomic, audit", async () => {
  const pay = await apiReq(`/partners/${shamsherId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-02-01", amount: 30000,
    account: "bank_transfer", paymentMethod: "bank_transfer"
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  assert.equal(await accountBalance("bank_transfer"), 470000);

  let rows = await history();
  const paidEvent = findEvent(rows, "dividend_paid_partial");
  assert.ok(paidEvent);
  assert.equal(paidEvent.can_reverse_edit, true);
  assert.equal(paidEvent.voucher_number, pay.data.voucherNumber);
  assert.equal(paidEvent.transaction_date, "2026-02-01");

  // Same-branch guard: corrected entry cannot move branch, nothing changes.
  const wrongBranch = await apiReq(`/partners/dividend-history/${paidEvent.id}/edit`, "POST", {
    reason: "move branch", corrected: { branchId: otherBranchId, amount: 40000, account: "cash", payoutDate: "2026-02-02" }
  });
  assert.equal(wrongBranch.status, 400);
  assert.match(wrongBranch.data.message, /same branch/);
  assert.equal(await accountBalance("bank_transfer"), 470000);

  // Atomic rollback: corrected amount above remaining payable fails,
  // original payment stays live.
  const tooMuch = await apiReq(`/partners/dividend-history/${paidEvent.id}/edit`, "POST", {
    reason: "too much", corrected: { branchId, amount: 999999, account: "cash", payoutDate: "2026-02-02" }
  });
  assert.equal(tooMuch.status, 400);
  const [oldTxAfterFail] = await query("SELECT is_reversed FROM partner_transactions WHERE id = ?", [pay.data.id]);
  assert.equal(Number(oldTxAfterFail.is_reversed), 0);
  assert.equal(await accountBalance("bank_transfer"), 470000);

  const edited = await apiReq(`/partners/dividend-history/${paidEvent.id}/edit`, "POST", {
    reason: "Wrong amount and account",
    corrected: { branchId, amount: 40000, account: "cash", payoutDate: "2026-02-02" }
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.correctedPayment.amount, 40000);
  assert.notEqual(edited.data.correctedPayment.voucherNumber, pay.data.voucherNumber);

  const [oldTx] = await query("SELECT is_reversed FROM partner_transactions WHERE id = ?", [pay.data.id]);
  assert.equal(Number(oldTx.is_reversed), 1);
  assert.equal(await accountBalance("bank_transfer"), 500000);
  assert.equal(await accountBalance("cash"), 1000000 + 145170 - 40000);

  const detail = await detailOf(declId);
  assert.equal(Number(lineFor(detail, shamsherId).paid_amount), 40000);
  assert.equal(Number(lineFor(detail, shamsherId).remaining_payable), 3551);
  assert.equal(detail.payments.length, 1);
  assert.equal(detail.payments[0].allocated_amount, 40000);
  assert.equal(detail.payments[0].account, "cash");
  assert.equal(detail.payments[0].transaction_date, "2026-02-02");

  rows = await history();
  assert.equal(findEvent(rows, "dividend_paid_partial", (r) => r.id === paidEvent.id).can_reverse_edit, false);
  assert.ok(findEvent(rows, "payout_reversed"));
  const [audit] = await query(
    "SELECT COUNT(*) AS c FROM audit_logs WHERE action_type = 'edit_dividend_history_entry' AND entity_id = ?",
    [paidEvent.id]
  );
  assert.equal(Number(audit.c), 1);
});

test("edit declaration entry: payments reversed first, corrected declaration same period/branch", async () => {
  const rows = await history();
  const declaredEvent = findEvent(rows, "dividend_declared", (r) => Number(r.declaration_id) === Number(declId));
  assert.ok(declaredEvent);
  assert.equal(declaredEvent.can_reverse_edit, true);

  const edited = await apiReq(`/partners/dividend-history/${declaredEvent.id}/edit`, "POST", {
    reason: "Order updated, declare less",
    corrected: { branchId, declaredTotal: 100000 }
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.reversed.reversedPayments.length, 1);
  assert.equal(edited.data.correctedDeclaration.totalDeclared, 100000);
  declId = edited.data.correctedDeclaration.id;

  // Corrected payment reversed too: cash restored, new lines unpaid.
  assert.equal(await accountBalance("cash"), 1000000 + 145170);
  const detail = await detailOf(declId);
  assert.equal(Number(lineFor(detail, mirzaId).declared_amount), 70000);
  assert.equal(Number(lineFor(detail, shamsherId).declared_amount), 30000);
  assert.equal(Number(lineFor(detail, shamsherId).paid_amount), 0);
  assert.equal(detail.declaration.period_start, "2026-01-01");
  assert.equal(Number(detail.declaration.branch_id), Number(branchId));

  const rowsAfter = await history();
  assert.equal(findEvent(rowsAfter, "dividend_declared", (r) => r.id === declaredEvent.id).can_reverse_edit, false);
  assert.ok(findEvent(rowsAfter, "declaration_reversed"));
  // Reversal records are not actionable again.
  const reversalEvent = findEvent(rowsAfter, "declaration_reversed");
  assert.equal(reversalEvent.can_reverse_edit, false);
  const revAgain = await apiReq(`/partners/dividend-history/${reversalEvent.id}/reverse`, "POST", { reason: "again" });
  assert.equal(revAgain.status, 400);
  assert.match(revAgain.data.message, /reversal record/);
});

test("reverse payment entry from history", async () => {
  const pay = await apiReq(`/partners/${mirzaId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-02-03", amount: 20000, account: "cash", paymentMethod: "cash"
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));

  const rows = await history();
  const paidEvent = findEvent(rows, "dividend_paid_partial", (r) => r.voucher_number === pay.data.voucherNumber);
  assert.ok(paidEvent);
  assert.equal(paidEvent.can_reverse_edit, true);

  const noReason = await apiReq(`/partners/dividend-history/${paidEvent.id}/reverse`, "POST", { reason: "" });
  assert.equal(noReason.status, 400);

  const reversed = await apiReq(`/partners/dividend-history/${paidEvent.id}/reverse`, "POST", { reason: "Paid by mistake" });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.data));
  const detail = await detailOf(declId);
  assert.equal(Number(lineFor(detail, mirzaId).paid_amount), 0);
  assert.equal(Number(lineFor(detail, mirzaId).remaining_payable), 70000);
  assert.equal(await accountBalance("cash"), 1000000 + 145170);

  const rowsAfter = await history();
  assert.equal(findEvent(rowsAfter, "dividend_paid_partial", (r) => r.id === paidEvent.id).can_reverse_edit, false);
  const [audit] = await query(
    "SELECT COUNT(*) AS c FROM audit_logs WHERE action_type = 'reverse_dividend_history_entry' AND entity_id = ?",
    [paidEvent.id]
  );
  assert.equal(Number(audit.c), 1);
});

test("legacy entry edit then reverse from history", async () => {
  const [adminUser] = await query("SELECT id FROM users WHERE business_id = ? ORDER BY id ASC LIMIT 1", [businessId]);
  const legacy = await query(
    `INSERT INTO partner_transactions
     (business_id, branch_id, partner_id, transaction_type, direction, amount, payment_method,
      account, affected_component, transaction_date, voucher_number, is_legacy_review, created_by)
     VALUES (?, ?, ?, 'dividend_payout', 'out', 5000, 'cash', 'cash', 'dividend_payable', '2025-12-15', 'DIV-2025-9101', 1, ?)`,
    [businessId, branchId, mirzaId, adminUser.id]
  );
  const resolved = await apiReq(`/partners/legacy-payouts/${legacy.insertId}/resolve`, "POST", {
    periodStart: "2025-12-01", periodEnd: "2025-12-31", reason: "December legacy"
  });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
  const cashAfterLegacy = await accountBalance("cash");
  const bankBefore = await accountBalance("bank_transfer");

  let rows = await history();
  const legacyEvent = findEvent(rows, "legacy_resolved", (r) => r.voucher_number === "DIV-2025-9101");
  assert.ok(legacyEvent);
  assert.equal(legacyEvent.can_reverse_edit, true);

  const edited = await apiReq(`/partners/dividend-history/${legacyEvent.id}/edit`, "POST", {
    reason: "Legacy amount/account wrong",
    corrected: { branchId, amount: 6000, account: "bank_transfer", payoutDate: "2025-12-16", periodStart: "2025-12-01", periodEnd: "2025-12-31" }
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.correctedLegacyPayout.amount, 6000);
  assert.equal(await accountBalance("cash"), cashAfterLegacy + 5000);
  assert.equal(await accountBalance("bank_transfer"), bankBefore - 6000);

  const legacyDetail = await detailOf(edited.data.correctedLegacyPayout.declarationId);
  assert.equal(Number(legacyDetail.declaration.total_declared), 6000);
  assert.equal(Number(lineFor(legacyDetail, mirzaId).paid_amount), 6000);

  rows = await history();
  assert.equal(findEvent(rows, "legacy_resolved", (r) => r.id === legacyEvent.id).can_reverse_edit, false);
  assert.ok(findEvent(rows, "legacy_reversed"));
  const correctedEvent = findEvent(rows, "legacy_resolved", (r) => r.voucher_number === edited.data.correctedLegacyPayout.voucherNumber);
  assert.ok(correctedEvent);
  assert.equal(correctedEvent.can_reverse_edit, true);

  const reversed = await apiReq(`/partners/dividend-history/${correctedEvent.id}/reverse`, "POST", { reason: "Legacy entry wrong" });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.data));
  assert.equal(await accountBalance("bank_transfer"), bankBefore);
  const reversedDetail = await detailOf(edited.data.correctedLegacyPayout.declarationId);
  assert.equal(reversedDetail.declaration.status, "reversed");
});

test("payable adjustment entry edit then reverse; original not actionable twice", async () => {
  const detail = await detailOf(declId);
  const mirzaLine = lineFor(detail, mirzaId);
  const adj = await apiReq(`/partners/declaration-lines/${mirzaLine.id}/adjust`, "POST", {
    amount: 1000, reason: "Rounding correction"
  });
  assert.equal(adj.status, 200, JSON.stringify(adj.data));
  assert.equal(adj.data.remainingPayable, 71000);

  let rows = await history();
  const adjEvent = findEvent(rows, "payable_adjustment", (r) => Number(r.amount) === 1000);
  assert.ok(adjEvent);
  assert.equal(adjEvent.can_reverse_edit, true);

  const edited = await apiReq(`/partners/dividend-history/${adjEvent.id}/edit`, "POST", {
    reason: "Adjustment should be 2000",
    corrected: { branchId, amount: 2000 }
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.correctedAdjustment.remainingPayable, 72000);

  rows = await history();
  assert.equal(findEvent(rows, "payable_adjustment", (r) => r.id === adjEvent.id).can_reverse_edit, false);
  const correctedEvent = findEvent(rows, "payable_adjustment", (r) => Number(r.amount) === 2000);
  assert.ok(correctedEvent);
  assert.equal(correctedEvent.can_reverse_edit, true);

  const reversed = await apiReq(`/partners/dividend-history/${correctedEvent.id}/reverse`, "POST", { reason: "Undo adjustment" });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.data));
  const detailAfter = await detailOf(declId);
  assert.equal(Number(lineFor(detailAfter, mirzaId).remaining_payable), 70000);
  assert.equal(Number(lineFor(detailAfter, mirzaId).declared_amount), 70000);
});

test("history reverse/edit stays Company-Admin-only", async () => {
  const rows = await history();
  const actionable = rows.find((r) => r.can_reverse_edit);
  assert.ok(actionable);
  const rev = await apiReq(`/partners/dividend-history/${actionable.id}/reverse`, "POST", { reason: "manager" }, managerToken);
  assert.equal(rev.status, 403);
  const edit = await apiReq(`/partners/dividend-history/${actionable.id}/edit`, "POST", { reason: "manager", corrected: {} }, managerToken);
  assert.equal(edit.status, 403);
});

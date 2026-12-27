import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

// Partner dividend fix (owner-approved audit, 28 Dec 2026), exact case:
// declared PKR 145,170, Mirza 70% = 101,619 unpaid, Shamsher 30% =
// 43,551 paid 30,000 partial -> Paid 30,000 / Remaining 13,551 /
// partially_paid. Then a second declaration proves previous_remaining
// + total_remaining_payable in the detail API, FIFO across
// declarations, and payout reversal restoring figures exactly.

let server;
let baseUrl;
let businessId;
let branchId;
let adminToken;
let managerToken;
let productId;
let mirzaId;
let shamsherId;
let decl1Id;
let decl2Id;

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
    [`Dividend Fix Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "admin", "reports"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Dividend Fix Biz ${ts}`, `DFB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Gujrat branch', ?, '123 St')", [businessId, `DFBR_${ts}`]);
  branchId = br.insertId;
  await query(
    `INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')`,
    [businessId, branchId, pkg.insertId]
  );

  const hash = await bcrypt.hash("Pass123!", 6);
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  const adminUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Admin', ?, ?, 1)",
    [businessId, branchId, adminRole.id, `df_admin_${ts}@test.local`, hash]
  );
  adminToken = jwt.sign({ userId: adminUser.insertId, businessId, branchId, roleName: "business_super_admin" }, env.jwtSecret, { expiresIn: "1h" });

  const [mgrRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgrUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Manager', ?, ?, 1)",
    [businessId, branchId, mgrRole.id, `df_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgrUser.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });

  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'DF Item', ?, 'accessory', 0, 100000, 1)",
    [businessId, `SKU-DF-${ts}`]
  );
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);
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

function lineFor(detail, partnerId) {
  return detail.lines.find((line) => Number(line.partner_id) === Number(partnerId));
}

test("exact case: 145,170 declared 70/30, Shamsher paid 30,000 partial", async () => {
  const mirza = (await apiReq("/partners", "POST", { name: "Mirza Ahsan Ullah" })).data;
  const shamsher = (await apiReq("/partners", "POST", { name: "Shamsher bashir" })).data;
  mirzaId = mirza.id;
  shamsherId = shamsher.id;

  const shareRes = await apiReq(`/partners/branches/${branchId}/shares`, "PUT", {
    shares: [
      { partnerId: mirzaId, sharePercentage: 70 },
      { partnerId: shamsherId, sharePercentage: 30 }
    ]
  });
  assert.equal(shareRes.status, 200, JSON.stringify(shareRes.data));

  const inj = await apiReq(`/partners/${mirzaId}/transactions`, "POST", {
    branchId,
    transactionType: "capital_injection",
    amount: 1000000,
    account: "cash",
    paymentMethod: "cash",
    transactionDate: "2026-01-02"
  });
  assert.equal(inj.status, 201, JSON.stringify(inj.data));

  const sale = await apiReq("/sales", "POST", {
    branchId,
    saleDate: "2026-01-15",
    paymentMethod: "cash",
    paidAmount: 145170,
    items: [{ itemType: "product", productId, name: "DF Item", quantity: 1, unitPrice: 145170 }]
  }, managerToken);
  assert.equal(sale.status, 201, JSON.stringify(sale.data));

  const decl = await apiReq("/partners/declarations", "POST", {
    branchId,
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    periodLabel: "Jan 2026",
    declaredTotal: 145170
  });
  assert.equal(decl.status, 201, JSON.stringify(decl.data));
  decl1Id = decl.data.id;

  let detail = (await apiReq(`/partners/declarations/${decl1Id}`)).data;
  assert.equal(detail.declaration.status, "open");
  assert.equal(Number(lineFor(detail, mirzaId).declared_amount), 101619);
  assert.equal(Number(lineFor(detail, shamsherId).declared_amount), 43551);
  assert.equal(lineFor(detail, shamsherId).previous_remaining, 0);
  assert.equal(lineFor(detail, shamsherId).total_remaining_payable, 43551);

  const pay = await apiReq(`/partners/${shamsherId}/dividend-payout`, "POST", {
    branchId,
    payoutDate: "2026-02-01",
    amount: 30000,
    account: "cash",
    paymentMethod: "cash"
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));

  detail = (await apiReq(`/partners/declarations/${decl1Id}`)).data;
  assert.equal(detail.declaration.status, "partially_disbursed");
  const mirzaLine = lineFor(detail, mirzaId);
  assert.equal(Number(mirzaLine.paid_amount), 0);
  assert.equal(Number(mirzaLine.remaining_payable), 101619);
  assert.equal(mirzaLine.status, "unpaid");
  const shamsherLine = lineFor(detail, shamsherId);
  assert.equal(Number(shamsherLine.paid_amount), 30000);
  assert.equal(Number(shamsherLine.remaining_payable), 13551);
  assert.equal(shamsherLine.status, "partially_paid");
  assert.equal(shamsherLine.previous_remaining, 0);
  assert.equal(shamsherLine.total_remaining_payable, 13551);
  assert.ok(
    detail.timeline.some((event) => event.event_type === "dividend_paid_partial" && Number(event.amount) === 30000),
    "timeline includes the partial payment"
  );
});

test("second declaration detail carries previous remaining + total payable", async () => {
  const sale = await apiReq("/sales", "POST", {
    branchId,
    saleDate: "2026-02-15",
    paymentMethod: "cash",
    paidAmount: 50000,
    items: [{ itemType: "product", productId, name: "DF Item", quantity: 1, unitPrice: 50000 }]
  }, managerToken);
  assert.equal(sale.status, 201, JSON.stringify(sale.data));

  const decl = await apiReq("/partners/declarations", "POST", {
    branchId,
    startDate: "2026-02-01",
    endDate: "2026-02-28",
    periodLabel: "Feb 2026",
    declaredTotal: 50000
  });
  assert.equal(decl.status, 201, JSON.stringify(decl.data));
  decl2Id = decl.data.id;

  const detail = (await apiReq(`/partners/declarations/${decl2Id}`)).data;
  const mirzaLine = lineFor(detail, mirzaId);
  assert.equal(Number(mirzaLine.declared_amount), 35000);
  assert.equal(mirzaLine.previous_remaining, 101619);
  assert.equal(mirzaLine.total_remaining_payable, 136619);
  const shamsherLine = lineFor(detail, shamsherId);
  assert.equal(Number(shamsherLine.declared_amount), 15000);
  assert.equal(shamsherLine.previous_remaining, 13551);
  assert.equal(shamsherLine.total_remaining_payable, 28551);
  assert.equal(shamsherLine.status, "unpaid");
});

test("FIFO payout across declarations, then reversal restores exactly", async () => {
  const pay = await apiReq(`/partners/${shamsherId}/dividend-payout`, "POST", {
    branchId,
    payoutDate: "2026-03-01",
    amount: 20000,
    account: "cash",
    paymentMethod: "cash"
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));

  // Oldest first: 13,551 clears declaration 1, 6,449 hits declaration 2.
  let detail1 = (await apiReq(`/partners/declarations/${decl1Id}`)).data;
  assert.equal(Number(lineFor(detail1, shamsherId).paid_amount), 43551);
  assert.equal(Number(lineFor(detail1, shamsherId).remaining_payable), 0);
  assert.equal(lineFor(detail1, shamsherId).status, "paid");
  assert.equal(detail1.declaration.status, "partially_disbursed"); // Mirza still unpaid

  let detail2 = (await apiReq(`/partners/declarations/${decl2Id}`)).data;
  assert.equal(Number(lineFor(detail2, shamsherId).paid_amount), 6449);
  assert.equal(Number(lineFor(detail2, shamsherId).remaining_payable), 8551);
  assert.equal(lineFor(detail2, shamsherId).status, "partially_paid");
  assert.equal(lineFor(detail2, shamsherId).previous_remaining, 0);
  assert.equal(lineFor(detail2, shamsherId).total_remaining_payable, 8551);

  const reversed = await apiReq(`/partners/transactions/${pay.data.id}/reverse`, "POST", {
    reason: "Dividend fix test reversal"
  });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.data));

  detail1 = (await apiReq(`/partners/declarations/${decl1Id}`)).data;
  assert.equal(Number(lineFor(detail1, shamsherId).paid_amount), 30000);
  assert.equal(Number(lineFor(detail1, shamsherId).remaining_payable), 13551);
  assert.equal(lineFor(detail1, shamsherId).status, "partially_paid");

  detail2 = (await apiReq(`/partners/declarations/${decl2Id}`)).data;
  assert.equal(Number(lineFor(detail2, shamsherId).paid_amount), 0);
  assert.equal(Number(lineFor(detail2, shamsherId).remaining_payable), 15000);
  assert.equal(lineFor(detail2, shamsherId).status, "unpaid");
  assert.equal(lineFor(detail2, shamsherId).previous_remaining, 13551);
  assert.equal(lineFor(detail2, shamsherId).total_remaining_payable, 28551);
});

test("declaration detail stays Company-Admin-only", async () => {
  const res = await apiReq(`/partners/declarations/${decl1Id}`, "GET", null, managerToken);
  assert.equal(res.status, 403);
});

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

// Dividend declaration reverse + recalculate (owner, 28 Dec 2026):
// an order was updated after declaration, so the dividend must be
// recalculated. Previously Reverse was refused once a payment existed
// ("Reverse those dividend payments first") and the reason was asked
// through a browser prompt. Now one confirmed reverse reverses the
// payments first, then the declaration, atomically; history/audit
// stay, the period is freed, and a fresh declaration for the same
// period uses the updated profit.

let server;
let baseUrl;
let businessId;
let branchId;
let adminToken;
let managerToken;
let productId;
let mirzaId;
let shamsherId;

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
    [`Dividend Reverse Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "admin", "reports"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Dividend Reverse Biz ${ts}`, `DRB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Gujrat branch', ?, '123 St')", [businessId, `DRBR_${ts}`]);
  branchId = br.insertId;
  await query(
    `INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')`,
    [businessId, branchId, pkg.insertId]
  );

  const hash = await bcrypt.hash("Pass123!", 6);
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  const adminUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Admin', ?, ?, 1)",
    [businessId, branchId, adminRole.id, `dr_admin_${ts}@test.local`, hash]
  );
  adminToken = jwt.sign({ userId: adminUser.insertId, businessId, branchId, roleName: "business_super_admin" }, env.jwtSecret, { expiresIn: "1h" });

  const [mgrRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgrUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Manager', ?, ?, 1)",
    [businessId, branchId, mgrRole.id, `dr_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgrUser.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });

  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'DR Item', ?, 'accessory', 0, 100000, 1)",
    [businessId, `SKU-DR-${ts}`]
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

  const cashIn = await apiReq(`/partners/${mirzaId}/transactions`, "POST", {
    branchId, transactionType: "capital_injection", amount: 1000000,
    account: "cash", paymentMethod: "cash", transactionDate: "2026-01-02"
  });
  assert.equal(cashIn.status, 201, JSON.stringify(cashIn.data));
  const bankIn = await apiReq(`/partners/${shamsherId}/transactions`, "POST", {
    branchId, transactionType: "capital_injection", amount: 500000,
    account: "bank_transfer", paymentMethod: "bank_transfer", transactionDate: "2026-01-02"
  });
  assert.equal(bankIn.status, 201, JSON.stringify(bankIn.data));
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

async function saleOn(date, amount) {
  const sale = await apiReq("/sales", "POST", {
    branchId, saleDate: date, paymentMethod: "cash", paidAmount: amount,
    items: [{ itemType: "product", productId, name: "DR Item", quantity: 1, unitPrice: amount }]
  }, managerToken);
  assert.equal(sale.status, 201, JSON.stringify(sale.data));
  return sale.data;
}

async function declare(startDate, endDate, declaredTotal) {
  const decl = await apiReq("/partners/declarations", "POST", {
    branchId, startDate, endDate, periodLabel: `${startDate} to ${endDate}`,
    ...(declaredTotal !== undefined ? { declaredTotal } : {})
  });
  assert.equal(decl.status, 201, JSON.stringify(decl.data));
  return decl.data;
}

async function detailOf(id) {
  const res = await apiReq(`/partners/declarations/${id}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

function lineFor(detail, partnerId) {
  return detail.lines.find((line) => Number(line.partner_id) === Number(partnerId));
}

async function partnerEquity(partnerId) {
  const partners = (await apiReq("/partners")).data;
  return partners.find((p) => Number(p.id) === Number(partnerId));
}

async function accountBalance(account) {
  const res = await apiReq(`/partners/account-balance?branchId=${branchId}&account=${account}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return Number(res.data.balance ?? res.data.availableBalance ?? res.data.amount);
}

test("partially paid declaration: one reverse reverses payment then declaration, period freed, redeclare recalculated", async () => {
  // Owner's exact shape: declared 145,170 (70/30), Shamsher paid
  // 30,000 partial from Bank, Mirza unpaid.
  await saleOn("2026-01-15", 145170);
  const decl = await declare("2026-01-01", "2026-01-31", 145170);

  const pay = await apiReq(`/partners/${shamsherId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-02-01", amount: 30000,
    account: "bank_transfer", paymentMethod: "bank_transfer"
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  assert.equal(await accountBalance("bank_transfer"), 470000);

  // Detail names the payment for the Reverse popup.
  let detail = await detailOf(decl.id);
  assert.equal(detail.declaration.status, "partially_disbursed");
  assert.equal(detail.payments.length, 1);
  assert.equal(detail.payments[0].voucher_number, pay.data.voucherNumber);
  assert.equal(detail.payments[0].partner_name, "Shamsher bashir");
  assert.equal(detail.payments[0].allocated_amount, 30000);
  assert.equal(detail.payments[0].account, "bank_transfer");
  assert.equal(detail.payments[0].transaction_date, "2026-02-01");
  assert.equal(detail.payments[0].other_declaration_allocations, 0);

  // Reason is mandatory; nothing changes without it.
  const noReason = await apiReq(`/partners/declarations/${decl.id}/reverse`, "POST", { reason: "  " });
  assert.equal(noReason.status, 400);
  detail = await detailOf(decl.id);
  assert.equal(Number(detail.declaration.is_reversed), 0);
  assert.equal(detail.payments.length, 1);

  // Order updated: another January sale raises period profit by 54,830
  // (145,170 -> 200,000), so the dividend must be recalculated.
  await saleOn("2026-01-20", 54830);
  detail = await detailOf(decl.id);
  assert.ok(detail.varianceWarning, "variance warning after order update");
  assert.equal(detail.varianceWarning.difference, 54830);

  const reversed = await apiReq(`/partners/declarations/${decl.id}/reverse`, "POST", {
    reason: "Order updated, recalculate dividend"
  });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.data));
  assert.equal(reversed.data.reversedPayments.length, 1);
  assert.equal(reversed.data.reversedPayments[0].voucherNumber, pay.data.voucherNumber);
  assert.equal(reversed.data.reversedPayments[0].allocatedToDeclaration, 30000);
  assert.equal(reversed.data.periodStart, "2026-01-01");
  assert.equal(reversed.data.periodEnd, "2026-01-31");

  // Bank restored, payable gone, declaration + lines reversed, payment
  // transaction reversed (not deleted), history retained.
  assert.equal(await accountBalance("bank_transfer"), 500000);
  detail = await detailOf(decl.id);
  assert.equal(Number(detail.declaration.is_reversed), 1);
  assert.equal(detail.declaration.status, "reversed");
  assert.equal(detail.payments.length, 0);
  for (const line of detail.lines) {
    assert.equal(line.status, "reversed");
    assert.equal(Number(line.paid_amount), 0);
    assert.equal(Number(line.remaining_payable), 0);
  }
  const eventTypes = detail.timeline.map((event) => event.event_type);
  assert.ok(eventTypes.includes("dividend_paid_partial"));
  assert.ok(eventTypes.includes("payout_reversed"));
  assert.ok(eventTypes.includes("declaration_reversed"));
  assert.ok(
    eventTypes.indexOf("payout_reversed") < eventTypes.indexOf("declaration_reversed"),
    "payment reversed before declaration"
  );
  const [tx] = await query("SELECT is_reversed, reversal_reason FROM partner_transactions WHERE id = ?", [pay.data.id]);
  assert.equal(Number(tx.is_reversed), 1);
  assert.equal(tx.reversal_reason, "Order updated, recalculate dividend");
  assert.equal((await partnerEquity(mirzaId)).dividendPayable, 0);
  assert.equal((await partnerEquity(shamsherId)).dividendPayable, 0);
  assert.equal((await partnerEquity(shamsherId)).totalDividendsPaid, 0);

  // Second reverse is refused plainly.
  const again = await apiReq(`/partners/declarations/${decl.id}/reverse`, "POST", { reason: "again" });
  assert.equal(again.status, 400);
  assert.match(again.data.message, /already reversed/);

  // Period freed: redeclare January from updated profit 200,000.
  const redeclared = await declare("2026-01-01", "2026-01-31", 200000);
  const newDetail = await detailOf(redeclared.id);
  assert.equal(Number(lineFor(newDetail, mirzaId).declared_amount), 140000);
  assert.equal(Number(lineFor(newDetail, shamsherId).declared_amount), 60000);
  assert.equal((await partnerEquity(mirzaId)).dividendPayable, 140000);
  assert.equal((await partnerEquity(shamsherId)).dividendPayable, 60000);
});

test("unpaid declaration reverses with no payments; fully paid reverses its payment too", async () => {
  await saleOn("2026-02-15", 50000);
  const unpaid = await declare("2026-02-01", "2026-02-28", 50000);
  const revUnpaid = await apiReq(`/partners/declarations/${unpaid.id}/reverse`, "POST", { reason: "Wrong period" });
  assert.equal(revUnpaid.status, 200, JSON.stringify(revUnpaid.data));
  assert.equal(revUnpaid.data.reversedPayments.length, 0);
  assert.equal((await detailOf(unpaid.id)).declaration.status, "reversed");

  // Redeclare February, pay both partners in full, then reverse.
  const feb = await declare("2026-02-01", "2026-02-28", 50000);
  const payMirza = await apiReq(`/partners/${mirzaId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-03-01", amount: 35000, account: "cash", paymentMethod: "cash"
  });
  assert.equal(payMirza.status, 201, JSON.stringify(payMirza.data));
  // FIFO: Mirza's January 140,000 is older, so this paid January first.
  // Pay the rest of January + February to fully disburse February.
  const payMirzaRest = await apiReq(`/partners/${mirzaId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-03-01", amount: 140000, account: "cash", paymentMethod: "cash"
  });
  assert.equal(payMirzaRest.status, 201, JSON.stringify(payMirzaRest.data));
  const payShamsher = await apiReq(`/partners/${shamsherId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-03-01", amount: 75000, account: "bank_transfer", paymentMethod: "bank_transfer"
  });
  assert.equal(payShamsher.status, 201, JSON.stringify(payShamsher.data));

  let febDetail = await detailOf(feb.id);
  assert.equal(febDetail.declaration.status, "fully_disbursed");
  // Mirza February line was paid by the second payment (35,000 of it),
  // Shamsher February line by 15,000 of his 75,000 payment.
  assert.equal(febDetail.payments.length, 2);
  const shamsherPayment = febDetail.payments.find((p) => Number(p.partner_id) === Number(shamsherId));
  assert.equal(shamsherPayment.allocated_amount, 15000);
  assert.equal(shamsherPayment.transaction_amount, 75000);
  assert.equal(shamsherPayment.other_declaration_allocations, 1);
  assert.equal(shamsherPayment.other_declaration_amount, 60000);

  const bankBefore = await accountBalance("bank_transfer");
  const revFeb = await apiReq(`/partners/declarations/${feb.id}/reverse`, "POST", { reason: "Recalculate February" });
  assert.equal(revFeb.status, 200, JSON.stringify(revFeb.data));
  assert.equal(revFeb.data.reversedPayments.length, 2);

  febDetail = await detailOf(feb.id);
  assert.equal(febDetail.declaration.status, "reversed");
  // Whole payments reversed: Shamsher's January 60,000 is payable
  // again. Mirza's January line is payable again except the first
  // 35,000 payment, which was allocated to January only and was not
  // part of this reversal (140,000 - 35,000 = 105,000).
  assert.equal(await accountBalance("bank_transfer"), bankBefore + 75000);
  assert.equal((await partnerEquity(shamsherId)).dividendPayable, 60000);
  assert.equal((await partnerEquity(mirzaId)).dividendPayable, 105000);

  // February period is free again.
  const febAgain = await declare("2026-02-01", "2026-02-28", 50000);
  assert.ok(febAgain.id !== feb.id);
});

test("declaration reverse stays Company-Admin-only", async () => {
  const declarations = (await apiReq("/partners/declarations")).data;
  const open = declarations.find((d) => !Number(d.is_reversed));
  assert.ok(open);
  const res = await apiReq(`/partners/declarations/${open.id}/reverse`, "POST", { reason: "manager try" }, managerToken);
  assert.equal(res.status, 403);
  const detail = await detailOf(open.id);
  assert.equal(Number(detail.declaration.is_reversed), 0);
});

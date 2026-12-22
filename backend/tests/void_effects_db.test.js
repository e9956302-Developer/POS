import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

// DB-backed void-effects acceptance tests (plan checks 1-6, audit L1-L10).
// Requires disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/void_effects_db.test.js

let server, baseUrl, businessId, branchId, managerToken, topToken, productId;
const ts = Date.now().toString().slice(-6);
const today = new Date().toISOString().slice(0, 10);

async function api(path, { method = "GET", token = managerToken, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

async function makeParty(partyType, name, phone) {
  const r = await api("/parties", { method: "POST", body: { branchId, partyType, name, phone, openingBalance: 0 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

async function makeSale(customerId, amount, paidAmount) {
  const r = await api("/sales", {
    method: "POST",
    body: {
      branchId, customerId, saleDate: today, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount, dueDate: "2099-12-31",
      items: [{ itemType: "product", productId, name: "Void item", quantity: 1, unitPrice: amount }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

async function makePurchase(vendorId, amount, paidAmount) {
  const r = await api("/purchases", {
    method: "POST",
    body: {
      branchId, vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount, dueDate: "2099-12-31",
      items: [{ productId, quantity: 1, unitCost: amount }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

async function cashInOut() {
  const r = await api(`/cash-register/session?branchId=${branchId}&date=${today}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { cashIn: Number(r.data.summary.cashIn), cashOut: Number(r.data.summary.cashOut) };
}

async function stockQty() {
  const [row] = await query("SELECT quantity FROM product_stocks WHERE branch_id = ? AND product_id = ?", [branchId, productId]);
  return Number(row.quantity);
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Void Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "repairs", "expenses"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Void Biz ${ts}`, `VB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Void Branch', ?, 'Addr')", [businessId, `VB-01-${ts}`]);
  branchId = br.insertId;
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
    [businessId, branchId, pkg.insertId]
  );
  const hash = await bcrypt.hash("Pass123!", 8);
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgr = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Void Manager', ?, ?, 1)",
    [businessId, branchId, managerRole.id, `void_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgr.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });
  const [topRole] = await query("SELECT id FROM roles WHERE name = 'top_admin'");
  const top = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active, mfa_enabled) VALUES (?, NULL, ?, 'Void Top', ?, ?, 1, 1)",
    [businessId, topRole.id, `void_top_${ts}@test.local`, hash]
  );
  topToken = jwt.sign({ userId: top.insertId, businessId, branchId: null, roleName: "top_admin" }, env.jwtSecret, { expiresIn: "1h" });
  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'Void Product', ?, 'accessory', 40000, 50000, 1)",
    [businessId, `SKU-VOID-${ts}`]
  );
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

test("check1+L1: paid sale 50000 voided reverses cash, receivable, stock; reason mandatory", async () => {
  const customerId = await makeParty("customer", "Void Sale Customer", "03001110001");
  const beforeCash = await cashInOut();
  const beforeStock = await stockQty();
  const saleId = await makeSale(customerId, 50000, 50000);
  assert.equal((await cashInOut()).cashIn, beforeCash.cashIn + 50000);
  assert.equal(await stockQty(), beforeStock - 1);

  const noReason = await api(`/sales/${saleId}`, { method: "DELETE", body: {} });
  assert.equal(noReason.status, 400, JSON.stringify(noReason.data));

  const voided = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "Wrong entry" } });
  assert.equal(voided.status, 200, JSON.stringify(voided.data));
  assert.equal((await cashInOut()).cashIn, beforeCash.cashIn);
  assert.equal(await stockQty(), beforeStock);
  const [pay] = await query("SELECT status FROM payments WHERE reference_type='sale' AND reference_id=?", [saleId]);
  assert.equal(pay.status, "reversed");
  const [sale] = await query("SELECT is_deleted, deletion_reason FROM sale_orders WHERE id=?", [saleId]);
  assert.equal(Number(sale.is_deleted), 1);
  assert.equal(sale.deletion_reason, "Wrong entry");
});

test("check2+L2: purchase 40000 paid 10000 voided removes payable and reverses cash-out", async () => {
  const vendorId = await makeParty("vendor", "Void Purchase Vendor", "03001110002");
  const beforeCash = await cashInOut();
  const beforeStock = await stockQty();
  const purchaseId = await makePurchase(vendorId, 40000, 10000);
  assert.equal((await cashInOut()).cashOut, beforeCash.cashOut + 10000);
  const [payableBefore] = await query("SELECT balance_amount FROM payables WHERE purchase_order_id=?", [purchaseId]);
  assert.equal(Number(payableBefore.balance_amount), 30000);

  const voided = await api(`/purchases/${purchaseId}`, { method: "DELETE", body: { reason: "Cancelled order" } });
  assert.equal(voided.status, 200, JSON.stringify(voided.data));
  assert.equal((await cashInOut()).cashOut, beforeCash.cashOut);
  assert.equal(await stockQty(), beforeStock);
  const payables = await query("SELECT id FROM payables WHERE purchase_order_id=?", [purchaseId]);
  assert.equal(payables.length, 0);
  const report = await api("/reports/payables");
  assert.equal(report.status, 200);
  assert.equal(report.data.some((r) => Number(r.purchase_order_id) === Number(purchaseId)), false);
});

test("check3+L3: voucher-paid sale void blocked naming amount+voucher; after reversal void succeeds, ledger clean", async () => {
  const customerId = await makeParty("customer", "Voucher Void Customer", "03001110003");
  const saleId = await makeSale(customerId, 20000, 0);
  const pay = await api("/payments", {
    method: "POST",
    body: {
      branchId, partyId: customerId, direction: "in", amount: 20000, paymentDate: today,
      paymentMethod: "cash", account: "cash",
      allocations: [{ referenceType: "sale", referenceId: saleId, appliedAmount: 20000 }]
    }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));

  const blocked = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "Try void" } });
  assert.equal(blocked.status, 400, JSON.stringify(blocked.data));
  assert.match(JSON.stringify(blocked.data), /20,000/);
  assert.match(JSON.stringify(blocked.data), /Reverse that payment first/);

  const paymentId = pay.data.id || pay.data.paymentId || pay.data.payment?.id;
  assert.ok(paymentId, JSON.stringify(pay.data));
  const reversed = await api(`/payments/${paymentId}/reverse`, { method: "POST", body: { reason: "Undo for void" } });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.data));

  const voided = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "Now void" } });
  assert.equal(voided.status, 200, JSON.stringify(voided.data));

  const ledger = await api(`/parties/${customerId}/ledger`);
  assert.equal(ledger.status, 200, JSON.stringify(ledger.data));
  assert.equal(Number(ledger.data.summary.finalBalance), 0);
  assert.equal(Number(ledger.data.summary.currentReceivableDue), 0);
});

test("L5: return against voided sale blocked; void of returned sale blocked naming return", async () => {
  const customerId = await makeParty("customer", "Return Void Customer", "03001110004");
  const saleId = await makeSale(customerId, 5000, 5000);
  const voided = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "Void before return" } });
  assert.equal(voided.status, 200);
  const ret = await api("/returns", {
    method: "POST",
    body: { branchId, returnType: "customer_return", referenceId: saleId, partyId: customerId, returnDate: today, items: [{ productId, quantity: 1, refundRate: 5000 }] }
  });
  assert.equal(ret.status, 400, JSON.stringify(ret.data));
  assert.match(JSON.stringify(ret.data), /voided sale/i);

  const sale2 = await makeSale(customerId, 6000, 6000);
  const ret2 = await api("/returns", {
    method: "POST",
    body: { branchId, returnType: "customer_return", referenceId: sale2, partyId: customerId, returnDate: today, items: [{ productId, quantity: 1, refundRate: 6000 }] }
  });
  assert.equal(ret2.status, 201, JSON.stringify(ret2.data));
  const blockedVoid = await api(`/sales/${sale2}`, { method: "DELETE", body: { reason: "Void returned" } });
  assert.equal(blockedVoid.status, 400, JSON.stringify(blockedVoid.data));
  assert.match(JSON.stringify(blockedVoid.data), /return/i);
});

test("L4: restore sale re-deducts accessory stock, recreates receivable, restores initial payment", async () => {
  const customerId = await makeParty("customer", "Restore Sale Customer", "03001110005");
  const saleId = await makeSale(customerId, 30000, 10000);
  const stockAfterSale = await stockQty();
  const voided = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "Void for restore" } });
  assert.equal(voided.status, 200, JSON.stringify(voided.data));
  assert.equal(await stockQty(), stockAfterSale + 1);

  const restored = await api(`/admin/deleted-transactions/sale/${saleId}/restore`, { method: "POST", token: topToken, body: {} });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  assert.equal(await stockQty(), stockAfterSale);
  const [receivable] = await query("SELECT balance_amount FROM receivables WHERE sale_order_id=?", [saleId]);
  assert.equal(Number(receivable.balance_amount), 20000);
  const [pay] = await query("SELECT status FROM payments WHERE reference_type='sale' AND reference_id=?", [saleId]);
  assert.equal(pay.status, "posted");
});

test("L4: restore purchase re-adds accessory stock and recreates payable", async () => {
  const vendorId = await makeParty("vendor", "Restore Purchase Vendor", "03001110006");
  const purchaseId = await makePurchase(vendorId, 15000, 5000);
  const stockAfterPurchase = await stockQty();
  const voided = await api(`/purchases/${purchaseId}`, { method: "DELETE", body: { reason: "Void for restore" } });
  assert.equal(voided.status, 200, JSON.stringify(voided.data));
  assert.equal(await stockQty(), stockAfterPurchase - 1);

  const restored = await api(`/admin/deleted-transactions/purchase/${purchaseId}/restore`, { method: "POST", token: topToken, body: {} });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  assert.equal(await stockQty(), stockAfterPurchase);
  const [payable] = await query("SELECT balance_amount FROM payables WHERE purchase_order_id=?", [purchaseId]);
  assert.equal(Number(payable.balance_amount), 10000);
});

test("L7+L10: repair cancel needs reason, writes audit, delivered paid blocked", async () => {
  const ticket = await query(
    `INSERT INTO repair_tickets (business_id, branch_id, ticket_number, customer_name, customer_phone, model_name, imei, issue_description, received_date, actual_cost, advance_paid, status)
     VALUES (?, ?, ?, 'Repair Cust', '03001110007', 'Model X', ?, 'Screen broken', CURDATE(), 5000, 5000, 'delivered')`,
    [businessId, branchId, `REP-VOID-${ts}`, `IMEI-VOID-${ts}`]
  );
  const noReason = await api(`/repairs/${ticket.insertId}`, { method: "DELETE", body: {} });
  assert.equal(noReason.status, 400, JSON.stringify(noReason.data));
  const blocked = await api(`/repairs/${ticket.insertId}`, { method: "DELETE", body: { reason: "Cancel delivered" } });
  assert.equal(blocked.status, 400, JSON.stringify(blocked.data));
  assert.match(JSON.stringify(blocked.data), /5,000/);

  const ticket2 = await query(
    `INSERT INTO repair_tickets (business_id, branch_id, ticket_number, customer_name, customer_phone, model_name, imei, issue_description, received_date, actual_cost, advance_paid, status)
     VALUES (?, ?, ?, 'Repair Cust 2', '03001110008', 'Model Y', ?, 'Battery', CURDATE(), 0, 0, 'received')`,
    [businessId, branchId, `REP-VOID2-${ts}`, `IMEI-VOID2-${ts}`]
  );
  const cancelled = await api(`/repairs/${ticket2.insertId}`, { method: "DELETE", body: { reason: "Customer withdrew" } });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  const [audit] = await query(
    "SELECT details FROM audit_logs WHERE entity_type='repair_ticket' AND entity_id=? ORDER BY id DESC LIMIT 1",
    [ticket2.insertId]
  );
  assert.ok(audit && JSON.stringify(audit.details).includes("Customer withdrew"));
});

test("reconciliation: clean after fixes, finds seeded historical leak, read-only", async () => {
  const clean = await api(`/admin/void-reconciliation?businessId=${businessId}`, { token: topToken });
  assert.equal(clean.status, 200, JSON.stringify(clean.data));
  assert.equal(clean.data.summary.payablesOnVoidedPurchases.count, 0);
  assert.equal(clean.data.summary.allocationsToVoidedBills.count, 0);

  // Seed a historical leak directly: voided purchase with live payable + payment
  const vendorId = await makeParty("vendor", "Historical Leak Vendor", "03001110009");
  const purchaseId = await makePurchase(vendorId, 40000, 10000);
  await query("UPDATE purchase_orders SET is_deleted=1 WHERE id=?", [purchaseId]);
  const report = await api(`/admin/void-reconciliation?businessId=${businessId}`, { token: topToken });
  assert.equal(report.status, 200);
  assert.equal(report.data.summary.payablesOnVoidedPurchases.count, 1);
  assert.equal(report.data.summary.payablesOnVoidedPurchases.amount, 30000);
  assert.equal(report.data.summary.voidedPurchasesWithLiveInitialPayment.amount, 10000);
  // read-only: payable still there after report
  const [still] = await query("SELECT balance_amount FROM payables WHERE purchase_order_id=?", [purchaseId]);
  assert.equal(Number(still.balance_amount), 30000);
});

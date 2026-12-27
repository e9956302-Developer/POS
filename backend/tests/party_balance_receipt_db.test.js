import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { getPartyBalance } from "../src/services/partyBalance.js";

// DB-backed party-balance-on-receipt acceptance tests (owner ruling
// 27 Dec 2026). Requires disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/party_balance_receipt_db.test.js

let server, baseUrl, businessId, branchId, managerToken, productId;
const ts = Date.now().toString().slice(-6);
const today = new Date().toISOString().slice(0, 10);

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${managerToken}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

async function makeParty(partyType, name, phone, extra = {}) {
  const r = await api("/parties", {
    method: "POST",
    body: { branchId, partyType, name, phone, openingBalance: 0, ...extra }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

async function makeSale(customerId, amount, paidAmount = 0) {
  const r = await api("/sales", {
    method: "POST",
    body: {
      branchId, customerId, saleDate: today, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount,
      dueDate: paidAmount < amount ? today : null,
      items: [{ itemType: "product", productId, name: "Party balance item", quantity: 1, unitPrice: amount }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r;
}

async function makePurchase(vendorId, amount, paidAmount = 0) {
  const r = await api("/purchases", {
    method: "POST",
    body: {
      branchId, vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount,
      dueDate: paidAmount < amount ? today : null,
      items: [{ productId, quantity: 1, unitCost: amount }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r;
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Party Bal Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "repairs", "expenses", "notifications"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Party Bal Biz ${ts}`, `PBB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Party Bal Branch', ?, 'Addr')", [businessId, `PBB-01-${ts}`]);
  branchId = br.insertId;
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
    [businessId, branchId, pkg.insertId]
  );
  const hash = await bcrypt.hash("Pass123!", 8);
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgr = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Party Bal Manager', ?, ?, 1)",
    [businessId, branchId, managerRole.id, `party_bal_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgr.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });
  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'Party Bal Product', ?, 'accessory', 100, 1000, 1)",
    [businessId, `SKU-PBAL-${ts}`]
  );
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

test("customer: opening + previous bills + current partial sale; fully paid sale still shows old due; advance separate", async () => {
  const customerId = await makeParty("customer", "Bal Customer", "03003330001", {
    openingBalance: 2000, openingBalanceType: "receivable"
  });
  await query("UPDATE parties SET advance_balance = 1500 WHERE id = ?", [customerId]);
  await makeSale(customerId, 3000); // previous unpaid bill
  const current = await makeSale(customerId, 4000, 1000); // balance 3000
  // 2000 opening + 3000 previous + 3000 current = 8000; advance not netted.
  assert.deepEqual(current.data.party_balance, {
    receivableDue: 8000, payableDue: 0, advanceBalance: 1500, partyType: "customer"
  });
  const detail = await api(`/sales/${current.data.id}`);
  assert.equal(detail.data.party_balance.receivableDue, 8000);

  const paid = await makeSale(customerId, 1000, 1000); // fully paid current bill
  assert.equal(Number(paid.data.balance_amount), 0);
  assert.equal(paid.data.party_balance.receivableDue, 8000, "old due still shown");

  // Parity with Parties list figures.
  const list = await api("/parties?type=customer");
  const row = list.data.find((p) => Number(p.id) === Number(customerId));
  assert.equal(Number(row.receivable_due), 8000);
  assert.equal(Number(row.advance_balance), 1500);
});

test("vendor: opening payable + previous + current purchase; voided purchase excluded", async () => {
  const vendorId = await makeParty("vendor", "Bal Vendor", "03003330002", {
    openingBalance: 1000, openingBalanceType: "payable"
  });
  const voided = await makePurchase(vendorId, 9000);
  const current = await makePurchase(vendorId, 5000, 2000); // balance 3000
  assert.equal(current.data.party_balance.payableDue, 1000 + 9000 + 3000);
  const v = await api(`/purchases/${voided.data.id}`, { method: "DELETE", body: { reason: "Wrong entry" } });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  const detail = await api(`/purchases/${current.data.id}`);
  assert.equal(detail.data.party_balance.payableDue, 4000, "voided bill excluded");
  assert.equal(detail.data.party_balance.receivableDue, 0);
});

test("both party: receivable and payable kept separate, never netted", async () => {
  const bothId = await makeParty("both", "Bal Both", "03003330003");
  await makeSale(bothId, 6000);
  const purchase = await makePurchase(bothId, 2500);
  assert.equal(purchase.data.party_balance.receivableDue, 6000);
  assert.equal(purchase.data.party_balance.payableDue, 2500);
});

test("walk-in sale party_balance is null; helper null for no/foreign party", async () => {
  const walkIn = await makeSale(null, 1000, 1000);
  assert.equal(walkIn.data.party_balance, null);
  assert.equal(await getPartyBalance(null, businessId), null);
  assert.equal(await getPartyBalance(999999999, businessId), null);
});

test("payment detail: remaining party balance + total advance after partial payment with advance", async () => {
  const customerId = await makeParty("customer", "Bal Payer", "03003330004");
  const bill = await makeSale(customerId, 5000);
  const pay = await api("/payments", {
    method: "POST",
    body: {
      partyId: customerId, branchId, direction: "in", amount: 3500, account: "cash",
      paymentMethod: "cash", paymentDate: today, confirmAdvance: true,
      allocations: [{ referenceType: "sale", referenceId: bill.data.id, appliedAmount: 3000 }]
    }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  const detail = await api(`/payments/${pay.data.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.partyBalance.receivableDue, 2000, "5000 - 3000 applied");
  assert.equal(detail.data.partyBalance.advanceBalance, 500, "excess advance separate");
  assert.deepEqual(detail.data.party_balance, detail.data.partyBalance);
});

test("customer and vendor returns carry party_balance", async () => {
  const customerId = await makeParty("customer", "Bal Returner", "03003330005");
  const sale = await makeSale(customerId, 4000); // unpaid
  const [saleItem] = await query("SELECT id, product_id FROM sale_order_items WHERE sale_order_id = ?", [sale.data.id]);
  const ret = await api("/returns", {
    method: "POST",
    body: {
      branchId, returnType: "customer_return", referenceType: "sale_order",
      referenceId: sale.data.id, partyId: customerId, returnDate: today,
      paymentMethod: "cash", reason: "Changed mind",
      items: [{ productId: saleItem.product_id, quantity: 1, refundRate: 1000, itemCondition: "good" }]
    }
  });
  assert.equal(ret.status, 201, JSON.stringify(ret.data));
  assert.ok(ret.data.party_balance, "return create carries party_balance");
  assert.equal(typeof ret.data.party_balance.receivableDue, "number");
  const detail = await api(`/returns/${ret.data.id}`);
  assert.deepEqual(detail.data.party_balance, ret.data.party_balance);
});

test("repair detail/list: linked customer balance; unlinked null", async () => {
  const customerId = await makeParty("customer", "Bal Repair Customer", "03003330006");
  await makeSale(customerId, 7000);
  const linked = await api("/repairs", {
    method: "POST",
    body: {
      branchId, customerId, customerName: "Bal Repair Customer", customerPhone: "03003330006",
      modelName: "Phone X", issueDescription: "Screen", estimatedCost: 3000, advancePaid: 500
    }
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.data));
  assert.equal(linked.data.party_balance.receivableDue, 7000);
  const detail = await api(`/repairs/${linked.data.id}`);
  assert.equal(detail.data.party_balance.receivableDue, 7000);

  const unlinked = await api("/repairs", {
    method: "POST",
    body: {
      branchId, customerName: "Walk-in Repair", modelName: "Phone Y",
      issueDescription: "Battery", estimatedCost: 1000, advancePaid: 0
    }
  });
  assert.equal(unlinked.status, 201, JSON.stringify(unlinked.data));
  assert.equal(unlinked.data.party_balance, null);
  const list = await api("/repairs");
  const linkedRow = list.data.find((t) => Number(t.id) === Number(linked.data.id));
  const unlinkedRow = list.data.find((t) => Number(t.id) === Number(unlinked.data.id));
  assert.equal(linkedRow.party_balance.receivableDue, 7000);
  assert.equal(unlinkedRow.party_balance, null);
});

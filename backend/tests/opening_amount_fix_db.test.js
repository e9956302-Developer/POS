import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { openingCorrection } from "../src/services/avgCost.js";
import { computeBalanceSheet } from "../src/services/balanceSheet.js";

// Opening amount edit fix (owner-approved 27 Dec 2026): editing a
// product's opening quantity/amount applies only the correction delta
// to current stock. Amount-only edit must save even after part of the
// opening stock has been sold. DB checks need disposable MySQL with
// migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/opening_amount_fix_db.test.js

test("formula: opening correction delta exact", () => {
  // Amount only, 6 of opening 10 left: qty unchanged, value +200.
  assert.deepEqual(
    openingCorrection({ oldOpeningQty: 10, oldOpeningCost: 100, newOpeningQty: 10, newOpeningCost: 120, currentQty: 6, currentAvg: 100 }),
    { qtyDelta: 0, valueDelta: 200, quantity: 6, value: 800 }
  );
  // Quantity up/down moves current stock by the delta only.
  assert.equal(openingCorrection({ oldOpeningQty: 10, oldOpeningCost: 100, newOpeningQty: 12, newOpeningCost: 100, currentQty: 6, currentAvg: 100 }).quantity, 8);
  assert.equal(openingCorrection({ oldOpeningQty: 10, oldOpeningCost: 100, newOpeningQty: 8, newOpeningCost: 100, currentQty: 6, currentAvg: 100 }).quantity, 4);
});

let server, baseUrl, businessId, branchA, branchB, managerA, managerB, cashierA, adminToken, vendorId, customerId;
const ts = Date.now().toString().slice(-6);
const today = new Date().toISOString().slice(0, 10);

async function api(path, { method = "GET", token = managerA, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

async function stock(productId) {
  const [row] = await query(
    "SELECT quantity, avg_cost FROM product_stocks WHERE branch_id = ? AND product_id = ?",
    [branchA, productId]
  );
  return row ? { qty: Number(row.quantity), avg: Number(row.avg_cost) } : { qty: 0, avg: 0 };
}

async function createProduct(name, openingQty, openingCost, extra = {}) {
  const r = await api("/products", {
    method: "POST",
    body: {
      name: `${name} ${ts}`, itemType: "accessory", costPrice: openingCost, salePrice: 250,
      openingStockQuantity: openingQty, openingCostPrice: openingCost, ...extra
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

async function sale(productId, qty) {
  const r = await api("/sales", {
    method: "POST",
    body: {
      branchId: branchA, customerId, saleDate: today, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount: qty * 250, dueDate: null,
      items: [{ productId, quantity: qty, unitPrice: 250 }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
}

async function openingStockValue() {
  const sheet = await computeBalanceSheet(businessId, branchA, today);
  const line = sheet.sections.equity.lines.find((l) => l.key === "opening_balances_net");
  return line.details.find((d) => d.label === "Opening stock").amount;
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Open Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "repairs", "expenses"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Open Biz ${ts}`, `OB_${ts}`]);
  businessId = biz.insertId;
  branchA = (await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Open A', ?, 'Addr')", [businessId, `OB-A-${ts}`])).insertId;
  branchB = (await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Open B', ?, 'Addr')", [businessId, `OB-B-${ts}`])).insertId;
  for (const b of [branchA, branchB]) {
    await query(
      "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
      [businessId, b, pkg.insertId]
    );
  }
  const hash = await bcrypt.hash("Pass123!", 8);
  const mkUser = async (roleName, branchId, name) => {
    const [role] = await query("SELECT id FROM roles WHERE name = ?", [roleName]);
    const u = await query(
      "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
      [businessId, branchId, role.id, name, `${name.replace(/\s/g, "_").toLowerCase()}_${ts}@test.local`, hash]
    );
    return jwt.sign({ userId: u.insertId, businessId, branchId, roleName }, env.jwtSecret, { expiresIn: "1h" });
  };
  managerA = await mkUser("manager", branchA, "Open Mgr A");
  managerB = await mkUser("manager", branchB, "Open Mgr B");
  cashierA = await mkUser("cashier", branchA, "Open Cashier A");
  adminToken = await mkUser("business_super_admin", null, "Open Admin");

  const vendor = await api("/parties", { method: "POST", body: { branchId: branchA, partyType: "vendor", name: "Open Vendor", phone: "03002220011", openingBalance: 0 } });
  assert.equal(vendor.status, 201, JSON.stringify(vendor.data));
  vendorId = vendor.data.id;
  const customer = await api("/parties", { method: "POST", body: { branchId: branchA, partyType: "customer", name: "Open Customer", phone: "03002220012", openingBalance: 0 } });
  assert.equal(customer.status, 201, JSON.stringify(customer.data));
  customerId = customer.data.id;
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

let partialProductId;

test("amount-only edit saves after partial sale; Balance Sheet opening stock follows", async () => {
  partialProductId = await createProduct("Open Partial", 10, 100);
  await sale(partialProductId, 4);
  assert.deepEqual(await stock(partialProductId), { qty: 6, avg: 100 });

  const beforeValue = await openingStockValue();
  const r = await api(`/products/${partialProductId}`, {
    method: "PUT",
    body: { openingStockQuantity: 10, openingCostPrice: 120 }
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(Number(r.data.opening_cost_price), 120);
  // Value 600 + delta 200 = 800 over 6 units.
  assert.deepEqual(await stock(partialProductId), { qty: 6, avg: 133.3333 });
  assert.equal(await openingStockValue(), beforeValue + 200);
});

test("quantity increase/decrease apply delta; impossible reduction refused plainly", async () => {
  const productId = await createProduct("Open Qty", 10, 100);
  await sale(productId, 4);

  let r = await api(`/products/${productId}`, { method: "PUT", body: { openingStockQuantity: 12, openingCostPrice: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await stock(productId), { qty: 8, avg: 100 });

  r = await api(`/products/${productId}`, { method: "PUT", body: { openingStockQuantity: 8, openingCostPrice: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await stock(productId), { qty: 4, avg: 100 });

  r = await api(`/products/${productId}`, { method: "PUT", body: { openingStockQuantity: 2, openingCostPrice: 100 } });
  assert.equal(r.status, 400, JSON.stringify(r.data));
  assert.match(r.data.message || r.data.error || "", /Cannot reduce opening stock/);
  assert.deepEqual(await stock(productId), { qty: 4, avg: 100 });
  const [row] = await query("SELECT opening_stock_quantity FROM products WHERE id = ?", [productId]);
  assert.equal(Number(row.opening_stock_quantity), 8, "failed edit saves nothing");
});

test("mixed purchases: amount correction re-averages current value only", async () => {
  const productId = await createProduct("Open Mixed", 10, 100);
  const purchase = await api("/purchases", {
    method: "POST",
    body: {
      branchId: branchA, vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount: 2000, dueDate: null,
      items: [{ productId, quantity: 10, unitCost: 200 }]
    }
  });
  assert.equal(purchase.status, 201, JSON.stringify(purchase.data));
  assert.deepEqual(await stock(productId), { qty: 20, avg: 150 });
  await sale(productId, 14);
  assert.deepEqual(await stock(productId), { qty: 6, avg: 150 });

  const r = await api(`/products/${productId}`, { method: "PUT", body: { openingStockQuantity: 10, openingCostPrice: 120 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // Value 900 + delta 200 = 1100 over 6 units.
  assert.deepEqual(await stock(productId), { qty: 6, avg: 183.3333 });
});

test("zero opening quantity: amount saves and is stored", async () => {
  const productId = await createProduct("Open Zero", 0, 0, { costPrice: 50 });
  const r = await api(`/products/${productId}`, { method: "PUT", body: { openingStockQuantity: 0, openingCostPrice: 150 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(Number(r.data.opening_cost_price), 150);
  assert.equal((await stock(productId)).qty, 0);
});

test("roles: cashier and other-branch manager refused, Company Admin succeeds", async () => {
  let r = await api(`/products/${partialProductId}`, {
    method: "PUT", token: cashierA, body: { openingStockQuantity: 10, openingCostPrice: 130 }
  });
  assert.equal(r.status, 403, JSON.stringify(r.data));

  r = await api(`/products/${partialProductId}`, {
    method: "PUT", token: managerB, body: { openingStockQuantity: 10, openingCostPrice: 130 }
  });
  assert.equal(r.status, 403, JSON.stringify(r.data));

  r = await api(`/products/${partialProductId}`, {
    method: "PUT", token: adminToken, body: { openingStockQuantity: 10, openingCostPrice: 130 }
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // Value 800 + delta 100 = 900 over 6 units.
  assert.deepEqual(await stock(partialProductId), { qty: 6, avg: 150 });
});

test("validation: negative/fractional opening values refused, nothing saved", async () => {
  for (const body of [
    { openingStockQuantity: 10, openingCostPrice: -5 },
    { openingStockQuantity: -1, openingCostPrice: 130 },
    { openingStockQuantity: 2.5, openingCostPrice: 130 }
  ]) {
    const r = await api(`/products/${partialProductId}`, { method: "PUT", body });
    assert.equal(r.status, 400, JSON.stringify(r.data));
  }
  const [row] = await query(
    "SELECT opening_stock_quantity, opening_cost_price FROM products WHERE id = ?",
    [partialProductId]
  );
  assert.equal(Number(row.opening_stock_quantity), 10);
  assert.equal(Number(row.opening_cost_price), 130);
});

test("IMEI product: opening amount saved for reference, handset stock untouched", async () => {
  const productId = await createProduct("Open Imei", 5, 500, { hasImei: 1, itemType: "handset" });
  const r = await api(`/products/${productId}`, { method: "PUT", body: { openingStockQuantity: 5, openingCostPrice: 600 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(Number(r.data.opening_cost_price), 600);
  assert.equal((await stock(productId)).qty, 0);
});

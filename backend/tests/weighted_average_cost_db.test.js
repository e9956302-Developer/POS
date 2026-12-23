import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { landedUnitRate, averageAfterIn, averageAfterRemoveAtRate } from "../src/services/avgCost.js";

// Weighted average cost (F13) acceptance. Pure formula checks run
// anywhere; DB checks need disposable MySQL with migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/weighted_average_cost_db.test.js

test("formula: landed rate and average in/out exact", () => {
  assert.equal(landedUnitRate(200, 2000, 200, 100), 190);
  assert.equal(averageAfterIn(10, 100, 10, 200), 150);
  assert.equal(averageAfterIn(15, 150, 5, 300), 187.5);
  assert.equal(averageAfterIn(0, 999, 10, 200), 200);
  assert.equal(averageAfterRemoveAtRate(20, 150, 10, 200), 100);
  assert.equal(averageAfterRemoveAtRate(10, 100, 10, 100), 0);
});

let server, baseUrl, businessId, branchA, branchB, tokenA, tokenB, adminToken, productId, vendorId, customerId;
const ts = Date.now().toString().slice(-6);
const today = new Date().toISOString().slice(0, 10);

async function api(path, { method = "GET", token = tokenA, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

async function stock(branchId) {
  const [row] = await query(
    "SELECT quantity, avg_cost, last_purchase_rate FROM product_stocks WHERE branch_id = ? AND product_id = ?",
    [branchId, productId]
  );
  return row
    ? { qty: Number(row.quantity), avg: Number(row.avg_cost), last: row.last_purchase_rate == null ? null : Number(row.last_purchase_rate) }
    : { qty: 0, avg: 0, last: null };
}

async function purchase(token, branchId, qty, rate, extra = {}) {
  const r = await api("/purchases", {
    method: "POST", token,
    body: {
      branchId, vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount: qty * rate, dueDate: null,
      items: [{ productId, quantity: qty, unitCost: rate }],
      ...extra
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

async function sale(qty, price) {
  const r = await api("/sales", {
    method: "POST",
    body: {
      branchId: branchA, customerId, saleDate: today, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount: qty * price, dueDate: null,
      items: [{ productId, quantity: qty, unitPrice: price }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Avg Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "repairs", "expenses"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Avg Biz ${ts}`, `AB_${ts}`]);
  businessId = biz.insertId;
  const brA = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Avg A', ?, 'Addr')", [businessId, `AB-A-${ts}`]);
  branchA = brA.insertId;
  const brB = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Avg B', ?, 'Addr')", [businessId, `AB-B-${ts}`]);
  branchB = brB.insertId;
  for (const b of [branchA, branchB]) {
    await query(
      "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
      [businessId, b, pkg.insertId]
    );
  }
  const hash = await bcrypt.hash("Pass123!", 8);
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mkUser = async (roleId, branchId, name, roleName) => {
    const u = await query(
      "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
      [businessId, branchId, roleId, name, `${name.replace(/\s/g, "_").toLowerCase()}_${ts}@test.local`, hash]
    );
    return jwt.sign({ userId: u.insertId, businessId, branchId, roleName }, env.jwtSecret, { expiresIn: "1h" });
  };
  tokenA = await mkUser(managerRole.id, branchA, "Avg Mgr A", "manager");
  tokenB = await mkUser(managerRole.id, branchB, "Avg Mgr B", "manager");
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  adminToken = await mkUser(adminRole.id, null, "Avg Admin", "business_super_admin");

  const prod = await query(
    "INSERT INTO products (business_id, branch_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, ?, 'Avg Charger', ?, 'accessory', 100, 250, 1)",
    [businessId, branchA, `SKU-AVG-${ts}`]
  );
  productId = prod.insertId;

  const vendor = await api("/parties", { method: "POST", body: { branchId: branchA, partyType: "vendor", name: "Avg Vendor", phone: "03002220001", openingBalance: 0 } });
  assert.equal(vendor.status, 201, JSON.stringify(vendor.data));
  vendorId = vendor.data.id;
  const customer = await api("/parties", { method: "POST", body: { branchId: branchA, partyType: "customer", name: "Avg Customer", phone: "03002220002", openingBalance: 0 } });
  assert.equal(customer.status, 201, JSON.stringify(customer.data));
  customerId = customer.data.id;
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

test("acceptance: 10@100 + 10@200 avg150, sell5 COGS750 remain2250, buy5@300 avg187.50", async () => {
  await purchase(tokenA, branchA, 10, 100);
  assert.deepEqual(await stock(branchA), { qty: 10, avg: 100, last: 100 });
  await purchase(tokenA, branchA, 10, 200);
  assert.deepEqual(await stock(branchA), { qty: 20, avg: 150, last: 200 });

  const saleId = await sale(5, 250);
  const [line] = await query("SELECT unit_cost FROM sale_order_items WHERE sale_order_id = ?", [saleId]);
  assert.equal(Number(line.unit_cost), 150, "sale snapshot at average");
  let s = await stock(branchA);
  assert.equal(s.qty, 15);
  assert.equal(s.qty * s.avg, 2250, "remaining stock value");

  const pnl = await api(`/reports/pnl?period=custom&startDate=${today}&endDate=${today}&branchId=${branchA}`, { token: adminToken });
  assert.equal(pnl.status, 200, JSON.stringify(pnl.data));
  assert.equal(Number(pnl.data.financials.totalCogs), 750, "P&L COGS = 5 x 150");

  await purchase(tokenA, branchA, 5, 300);
  s = await stock(branchA);
  assert.equal(s.qty, 20);
  assert.equal(s.avg, 187.5);
  assert.equal(s.last, 300);

  // Later purchase must not change past COGS.
  const pnl2 = await api(`/reports/pnl?period=custom&startDate=${today}&endDate=${today}&branchId=${branchA}`, { token: adminToken });
  assert.equal(Number(pnl2.data.financials.totalCogs), 750);
});

test("branches separate; transfer carries source average and re-averages destination", async () => {
  await purchase(tokenB, branchB, 10, 90);
  assert.deepEqual(await stock(branchB), { qty: 10, avg: 90, last: 90 });
  // Branch A: 20 @ 187.50. Transfer 4 to B.
  const tr = await api("/transfers", {
    method: "POST", token: adminToken,
    body: { fromBranchId: branchA, toBranchId: branchB, items: [{ productId, quantity: 4 }] }
  });
  assert.equal(tr.status, 201, JSON.stringify(tr.data));
  const [item] = await query("SELECT unit_cost FROM stock_transfer_items WHERE transfer_id = ?", [tr.data.id]);
  assert.equal(Number(item.unit_cost), 187.5, "in-transit carries source average");
  let a = await stock(branchA);
  assert.equal(a.qty, 16);
  assert.equal(a.avg, 187.5);
  const recv = await api(`/transfers/${tr.data.id}/receive`, { method: "POST", token: adminToken, body: {} });
  assert.equal(recv.status, 200, JSON.stringify(recv.data));
  const b = await stock(branchB);
  assert.equal(b.qty, 14);
  assert.equal(b.avg, Math.round(((10 * 90 + 4 * 187.5) / 14) * 10000) / 10000);
});

test("customer return re-enters at sale snapshot; vendor return removes at landed rate", async () => {
  // A: 16 @187.5. Sell 2 @250 snapshot 187.5, return 2 -> back to 16 @187.5.
  const saleId = await sale(2, 250);
  assert.equal((await stock(branchA)).qty, 14);
  const ret = await api("/returns", {
    method: "POST",
    body: {
      branchId: branchA, returnType: "customer_return", referenceId: saleId,
      returnDate: today, paymentMethod: "cash", reason: "test",
      items: [{ productId, quantity: 2, refundRate: 250 }]
    }
  });
  assert.equal(ret.status, 201, JSON.stringify(ret.data));
  let a = await stock(branchA);
  assert.equal(a.qty, 16);
  assert.equal(a.avg, 187.5);
  const [ri] = await query("SELECT unit_cost FROM order_return_items WHERE return_id = ?", [ret.data.id]);
  assert.equal(Number(ri.unit_cost), 187.5);

  // Vendor return against a fresh purchase 4@400 then return 4.
  const purId = await purchase(tokenA, branchA, 4, 400);
  a = await stock(branchA);
  assert.equal(a.qty, 20);
  const vret = await api("/returns", {
    method: "POST",
    body: {
      branchId: branchA, returnType: "vendor_return", referenceId: purId,
      returnDate: today, paymentMethod: "cash", reason: "test",
      items: [{ productId, quantity: 4, refundRate: 400 }]
    }
  });
  assert.equal(vret.status, 201, JSON.stringify(vret.data));
  a = await stock(branchA);
  assert.equal(a.qty, 16);
  assert.equal(a.avg, 187.5, "vendor return restores prior average");
});

test("purchase edit rate-only and void restore exact average; discount landed", async () => {
  // A: 16@187.5. Buy 4@100 with discount 40 tax 0: landed 90.
  const purId = await purchase(tokenA, branchA, 4, 100, { discountAmount: 40, paidAmount: 360 });
  let a = await stock(branchA);
  assert.equal(a.qty, 20);
  assert.equal(a.avg, Math.round(((16 * 187.5 + 4 * 90) / 20) * 10000) / 10000);
  assert.equal(a.last, 90);

  // Edit rate 100 -> 200, discount 0: reverse 4@90, apply 4@200.
  const edit = await api(`/purchases/${purId}`, {
    method: "PUT",
    body: {
      vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount: 800, dueDate: null,
      items: [{ productId, quantity: 4, unitCost: 200 }]
    }
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  a = await stock(branchA);
  assert.equal(a.qty, 20);
  assert.equal(a.avg, Math.round(((16 * 187.5 + 4 * 200) / 20) * 10000) / 10000);
  assert.equal(a.last, 200);

  // Void restores 16@187.5 and last rate falls back to earlier purchase.
  const voidRes = await api(`/purchases/${purId}`, { method: "DELETE", body: { reason: "avg test void" } });
  assert.equal(voidRes.status, 200, JSON.stringify(voidRes.data));
  a = await stock(branchA);
  assert.equal(a.qty, 16);
  assert.equal(a.avg, 187.5);
});

test("sale void restores stock at snapshot; concurrent purchases serialize", async () => {
  const saleId = await sale(3, 250);
  assert.equal((await stock(branchA)).qty, 13);
  const voidRes = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "avg test void" } });
  assert.equal(voidRes.status, 200, JSON.stringify(voidRes.data));
  let a = await stock(branchA);
  assert.equal(a.qty, 16);
  assert.equal(a.avg, 187.5);

  const [p1, p2] = await Promise.all([
    purchase(tokenA, branchA, 10, 100),
    purchase(tokenA, branchA, 10, 300)
  ]);
  assert.ok(p1 && p2);
  a = await stock(branchA);
  assert.equal(a.qty, 36);
  assert.equal(a.avg, Math.round(((16 * 187.5 + 10 * 100 + 10 * 300) / 36) * 10000) / 10000);
});

test("opening stock seeds average; sale edit kept qty keeps snapshot", async () => {
  const created = await api("/products", {
    method: "POST",
    body: {
      name: `Avg Opening ${ts}`, itemType: "accessory", branchId: branchA,
      costPrice: 50, salePrice: 90, openingStockQuantity: 10, openingCostPrice: 60
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const pid = created.data.id;
  const [row] = await query(
    "SELECT quantity, avg_cost FROM product_stocks WHERE branch_id = ? AND product_id = ?",
    [branchA, pid]
  );
  assert.equal(Number(row.quantity), 10);
  assert.equal(Number(row.avg_cost), 60);

  // Buy more at 120 -> avg 90; sell 5 snapshot 90; buy at 190 (avg moves);
  // edit sale price only -> snapshot stays 90.
  const pur = await api("/purchases", {
    method: "POST",
    body: {
      branchId: branchA, vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount: 1200, dueDate: null,
      items: [{ productId: pid, quantity: 10, unitCost: 120 }]
    }
  });
  assert.equal(pur.status, 201, JSON.stringify(pur.data));
  const saleRes = await api("/sales", {
    method: "POST",
    body: {
      branchId: branchA, customerId, saleDate: today, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount: 750, dueDate: null,
      items: [{ productId: pid, quantity: 5, unitPrice: 150 }]
    }
  });
  assert.equal(saleRes.status, 201, JSON.stringify(saleRes.data));
  await api("/purchases", {
    method: "POST",
    body: {
      branchId: branchA, vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount: 2850, dueDate: null,
      items: [{ productId: pid, quantity: 15, unitCost: 190 }]
    }
  });
  const edit = await api(`/sales/${saleRes.data.id}`, {
    method: "PUT",
    body: {
      customerId, saleDate: today, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount: 800, dueDate: null,
      items: [{ productId: pid, quantity: 5, unitPrice: 160 }]
    }
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  const [line] = await query("SELECT unit_cost FROM sale_order_items WHERE sale_order_id = ?", [saleRes.data.id]);
  assert.equal(Number(line.unit_cost), 90, "kept quantity keeps original snapshot");
});

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { migrateItemHistory } from "../src/db/migrateItemHistory.js";

// DB-backed item inventory history tests (owner-approved 27 Dec 2026).
// Exact ledger: opening + purchases - sales + returns - transfers
// +/- adjustments = closing; voided sale excluded; staff own branch only;
// Company Admin branch/all; adjustment endpoint records a movement.
// Requires disposable MySQL with schema+migrations loaded.

let server, baseUrl, adminToken, managerToken;
let bizId, branch1, branch2, productId, modelId, managerId;
const ts = Date.now().toString().slice(-6);

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

before(async () => {
  await migrateItemHistory();
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const roleId = async (name) => (await query("SELECT id FROM roles WHERE name = ?", [name]))[0].id;
  bizId = (await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`IH Biz ${ts}`, `IH_${ts}`])).insertId;
  branch1 = (await query("INSERT INTO branches (business_id, name, code) VALUES (?, 'Main', ?)", [bizId, `IH-01-${ts}`])).insertId;
  branch2 = (await query("INSERT INTO branches (business_id, name, code) VALUES (?, 'Second', ?)", [bizId, `IH-02-${ts}`])).insertId;
  for (const branchId of [branch1, branch2]) {
    await query(
      "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, 1, 'active', '2099-12-31')",
      [bizId, branchId]
    );
  }
  const mkUser = async (role, branchId, label) => {
    const user = await query(
      `INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active)
       VALUES (?, ?, ?, ?, ?, 'hash', 1)`,
      [bizId, branchId, await roleId(role), label, `${label.replace(/\W+/g, "_")}_${ts}@test.local`]
    );
    return { id: user.insertId, token: jwt.sign({ userId: user.insertId }, env.jwtSecret, { expiresIn: "1h" }) };
  };
  const admin = await mkUser("business_super_admin", null, "IH Admin");
  const manager = await mkUser("manager", branch1, "IH Manager");
  adminToken = admin.token; managerToken = manager.token; managerId = manager.id;
  const adminId = admin.id;

  const customer = (await query(
    "INSERT INTO parties (business_id, branch_id, party_type, name) VALUES (?, ?, 'customer', 'IH Customer')",
    [bizId, branch1]
  )).insertId;
  const vendor = (await query(
    "INSERT INTO parties (business_id, branch_id, party_type, name) VALUES (?, ?, 'vendor', 'IH Vendor')",
    [bizId, branch1]
  )).insertId;

  // Product: opening 10 on 1 Jan 2026.
  productId = (await query(
    `INSERT INTO products (business_id, branch_id, name, sku, barcode, item_type, cost_price, sale_price,
                           opening_stock_quantity, opening_cost_price, created_at)
     VALUES (?, ?, 'IH Cable', 'IH-CBL', '123456', 'accessory', 100, 150, 10, 100, '2026-01-01 09:00:00')`,
    [bizId, branch1]
  )).insertId;

  const purchase = (await query(
    `INSERT INTO purchase_orders (invoice_number, branch_id, vendor_id, purchase_date, subtotal, total_amount, created_by)
     VALUES (?, ?, ?, '2026-01-05', 2400, 2400, ?)`, [`IH-PO-${ts}`, branch1, vendor, managerId]
  )).insertId;
  await query(
    "INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity, unit_cost, landed_unit_cost) VALUES (?, ?, 20, 120, 120)",
    [purchase, productId]
  );

  const sale = (await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, subtotal, total_amount, created_by)
     VALUES (?, ?, ?, '2026-01-10', 1800, 1800, ?)`, [`IH-SO-${ts}`, branch1, customer, managerId]
  )).insertId;
  await query(
    "INSERT INTO sale_order_items (sale_order_id, product_id, quantity, unit_price, unit_cost) VALUES (?, ?, 12, 150, 110)",
    [sale, productId]
  );

  // Voided sale must not count.
  const voidSale = (await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, subtotal, total_amount, is_deleted, created_by)
     VALUES (?, ?, ?, '2026-01-22', 750, 750, 1, ?)`, [`IH-VOID-${ts}`, branch1, customer, managerId]
  )).insertId;
  await query(
    "INSERT INTO sale_order_items (sale_order_id, product_id, quantity, unit_price, unit_cost) VALUES (?, ?, 5, 150, 110)",
    [voidSale, productId]
  );

  const saleReturn = (await query(
    `INSERT INTO order_returns (business_id, branch_id, return_number, return_type, reference_type, reference_id, party_id, return_date, created_by)
     VALUES (?, ?, ?, 'customer_return', 'sale_order', ?, ?, '2026-01-12', ?)`,
    [bizId, branch1, `IH-RET1-${ts}`, sale, customer, managerId]
  )).insertId;
  await query(
    "INSERT INTO order_return_items (return_id, product_id, quantity, refund_rate, unit_cost) VALUES (?, ?, 2, 150, 110)",
    [saleReturn, productId]
  );
  const purchaseReturn = (await query(
    `INSERT INTO order_returns (business_id, branch_id, return_number, return_type, reference_type, reference_id, party_id, return_date, created_by)
     VALUES (?, ?, ?, 'vendor_return', 'purchase_order', ?, ?, '2026-01-13', ?)`,
    [bizId, branch1, `IH-RET2-${ts}`, purchase, vendor, managerId]
  )).insertId;
  await query(
    "INSERT INTO order_return_items (return_id, product_id, quantity, refund_rate, unit_cost) VALUES (?, ?, 3, 120, 120)",
    [purchaseReturn, productId]
  );

  const transfer = (await query(
    `INSERT INTO stock_transfers (business_id, transfer_number, from_branch_id, to_branch_id, status, created_by, dispatched_by, dispatched_at, received_by, received_at)
     VALUES (?, ?, ?, ?, 'completed', ?, ?, '2026-01-15 10:00:00', ?, '2026-01-16 10:00:00')`,
    [bizId, `IH-TRF-${ts}`, branch1, branch2, managerId, managerId, adminId]
  )).insertId;
  await query(
    `INSERT INTO stock_transfer_items (transfer_id, product_id, quantity, unit_cost, received_quantity, item_status)
     VALUES (?, ?, 4, 110, 4, 'received')`,
    [transfer, productId]
  );

  await query(
    `INSERT INTO product_stock_movements (business_id, branch_id, product_id, movement_type, quantity, unit_cost, notes, created_by, created_at)
     VALUES (?, ?, ?, 'adjustment_in', 1, 110, 'Found', ?, '2026-01-20 10:00:00'),
            (?, ?, ?, 'adjustment_out', 2, 110, 'Damaged', ?, '2026-01-21 10:00:00')`,
    [bizId, branch1, productId, managerId, bizId, branch1, productId, managerId]
  );

  // Branch1: 10+20-12+2-3-4+1-2 = 12. Branch2: 4.
  await query(
    "INSERT INTO product_stocks (business_id, branch_id, product_id, quantity, avg_cost) VALUES (?, ?, ?, 12, 110), (?, ?, ?, 4, 110)",
    [bizId, branch1, productId, bizId, branch2, productId]
  );

  // Handset model: purchase 3, sale 1 -> 2 in stock.
  modelId = (await query(
    "INSERT INTO mobile_models (business_id, company, model_name) VALUES (?, 'IHBrand', 'IH Phone')",
    [bizId]
  )).insertId;
  const phonePurchase = (await query(
    `INSERT INTO purchase_orders (invoice_number, branch_id, vendor_id, purchase_date, subtotal, total_amount, created_by)
     VALUES (?, ?, ?, '2026-01-05', 30000, 30000, ?)`, [`IH-PPO-${ts}`, branch1, vendor, managerId]
  )).insertId;
  const unitIds = [];
  for (let i = 1; i <= 3; i += 1) {
    const unit = await query(
      `INSERT INTO mobile_units (business_id, imei, model_id, branch_id, current_status, purchase_order_id, cost_price)
       VALUES (?, ?, ?, ?, 'in_stock', ?, 10000)`,
      [bizId, `35900000000000${i}`, modelId, branch1, phonePurchase]
    );
    unitIds.push(unit.insertId);
    await query(
      "INSERT INTO purchase_order_items (purchase_order_id, model_id, mobile_unit_id, imei, quantity, unit_cost, landed_unit_cost) VALUES (?, ?, ?, ?, 1, 10000, 10000)",
      [phonePurchase, modelId, unit.insertId, `35900000000000${i}`]
    );
  }
  const phoneSale = (await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, subtotal, total_amount, created_by)
     VALUES (?, ?, ?, '2026-01-10', 12000, 12000, ?)`, [`IH-PSO-${ts}`, branch1, customer, managerId]
  )).insertId;
  await query(
    "INSERT INTO sale_order_items (sale_order_id, mobile_unit_id, imei, model_id, quantity, unit_price, unit_cost) VALUES (?, ?, '359000000000001', ?, 1, 12000, 10000)",
    [phoneSale, unitIds[0], modelId]
  );
  await query(
    "UPDATE mobile_units SET current_status = 'sold', sale_order_id = ?, sale_price = 12000 WHERE id = ?",
    [phoneSale, unitIds[0]]
  );
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test("product period ledger balances exactly, void excluded, running balance", async () => {
  const { status, data } = await api(
    `/inventory/item-history/product/${productId}?from=2026-01-10&to=2026-01-31`,
    { token: managerToken }
  );
  assert.equal(status, 200);
  assert.equal(data.isStaff, true);
  assert.equal(data.branchId, branch1);
  assert.deepEqual(
    {
      opening: data.summary.opening, purchased: data.summary.purchased, sold: data.summary.sold,
      saleReturns: data.summary.saleReturns, purchaseReturns: data.summary.purchaseReturns,
      transfersIn: data.summary.transfersIn, transfersOut: data.summary.transfersOut,
      adjustmentsIn: data.summary.adjustmentsIn, adjustmentsOut: data.summary.adjustmentsOut,
      closing: data.summary.closing
    },
    {
      opening: 30, purchased: 0, sold: 12, saleReturns: 2, purchaseReturns: 3,
      transfersIn: 0, transfersOut: 4, adjustmentsIn: 1, adjustmentsOut: 2, closing: 12
    }
  );
  assert.equal(data.movements.at(-1).balance, 12);
  assert.ok(!data.movements.some((m) => String(m.documentNumber).includes("VOID")));
  assert.equal(data.reconciliation.difference, 0);
  assert.equal(data.item.currentStock, 12);
});

test("full period includes opening stock and purchase; boundary dates inclusive", async () => {
  const { status, data } = await api(
    `/inventory/item-history/product/${productId}?from=2026-01-01&to=2026-01-05`,
    { token: managerToken }
  );
  assert.equal(status, 200);
  assert.equal(data.summary.opening, 0);
  assert.equal(data.summary.openingStock, 10);
  assert.equal(data.summary.purchased, 20);
  assert.equal(data.summary.closing, 30);
});

test("staff cannot request all/other branch; admin branch and all exact", async () => {
  const all = await api(
    `/inventory/item-history/product/${productId}?from=2026-01-01&to=2026-01-31&branchId=all`,
    { token: managerToken }
  );
  assert.equal(all.status, 403);
  const other = await api(
    `/inventory/item-history/product/${productId}?from=2026-01-01&to=2026-01-31&branchId=${branch2}`,
    { token: managerToken }
  );
  assert.equal(other.status, 403);

  const adminAll = await api(
    `/inventory/item-history/product/${productId}?from=2026-01-01&to=2026-01-31&branchId=all`,
    { token: adminToken }
  );
  assert.equal(adminAll.status, 200);
  assert.equal(adminAll.data.summary.closing, 16);
  assert.equal(adminAll.data.summary.transfersIn, 4);
  assert.equal(adminAll.data.summary.transfersOut, 4);
  assert.equal(adminAll.data.reconciliation.difference, 0);

  const adminBranch2 = await api(
    `/inventory/item-history/product/${productId}?from=2026-01-01&to=2026-01-31&branchId=${branch2}`,
    { token: adminToken }
  );
  assert.equal(adminBranch2.status, 200);
  assert.equal(adminBranch2.data.summary.closing, 4);
  assert.equal(adminBranch2.data.item.currentStock, 4);
});

test("handset model ledger with IMEI units", async () => {
  const { status, data } = await api(
    `/inventory/item-history/model/${modelId}?from=2026-01-01&to=2026-01-31`,
    { token: managerToken }
  );
  assert.equal(status, 200);
  assert.equal(data.summary.purchased, 3);
  assert.equal(data.summary.sold, 1);
  assert.equal(data.summary.closing, 2);
  assert.equal(data.item.currentStock, 2);
  assert.equal(data.units.length, 3);
  assert.ok(data.movements.some((m) => m.imei === "359000000000001" && m.type === "sale"));
  assert.equal(data.reconciliation.difference, 0);
});

test("validation, auth, unknown item", async () => {
  assert.equal((await api(`/inventory/item-history/product/${productId}?from=2026-01-01&to=2026-01-31`)).status, 401);
  assert.equal((await api(
    `/inventory/item-history/product/${productId}?from=2026-02-01&to=2026-01-01`,
    { token: managerToken }
  )).status, 400);
  assert.equal((await api(
    "/inventory/item-history/product/99999999?from=2026-01-01&to=2026-01-31",
    { token: managerToken }
  )).status, 404);
});

test("stock adjustment endpoint records a history movement", async () => {
  const beforeRows = await query(
    "SELECT COUNT(*) AS c FROM product_stock_movements WHERE product_id = ?", [productId]
  );
  const { status } = await api("/products/stocks/adjust", {
    method: "POST", token: managerToken,
    body: { productId, adjustmentType: "in", quantity: 1, notes: "IH test adjustment" }
  });
  assert.equal(status, 200);
  const afterRows = await query(
    "SELECT COUNT(*) AS c FROM product_stock_movements WHERE product_id = ? AND notes = 'IH test adjustment'",
    [productId]
  );
  assert.equal(Number(afterRows[0].c), 1);
  assert.ok(Number(beforeRows[0].c) >= 2);
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await api(
    `/inventory/item-history/product/${productId}?from=2026-01-01&to=${today}`,
    { token: managerToken }
  );
  assert.equal(data.item.currentStock, 13);
  assert.equal(data.reconciliation.difference, 0);
});

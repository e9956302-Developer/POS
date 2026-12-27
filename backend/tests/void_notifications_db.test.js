import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { createReminderNotifications } from "../src/services/reminderScheduler.js";
import { migrateVoidNotifications } from "../src/db/migrateVoidNotifications.js";

// DB-backed void-notifications acceptance tests (owner-approved 27 Dec 2026).
// Requires disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/void_notifications_db.test.js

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

async function makeDueSale(customerId, amount) {
  const r = await api("/sales", {
    method: "POST",
    body: {
      branchId, customerId, saleDate: today, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount: 0, dueDate: today,
      items: [{ itemType: "product", productId, name: "Void notif item", quantity: 1, unitPrice: amount }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const [receivable] = await query("SELECT id FROM receivables WHERE sale_order_id = ?", [r.data.id]);
  assert.ok(receivable, "receivable created");
  return { saleId: r.data.id, receivableId: receivable.id };
}

async function makeDuePurchase(vendorId, amount) {
  const r = await api("/purchases", {
    method: "POST",
    body: {
      branchId, vendorId, purchaseDate: today, paymentMethod: "cash",
      discountAmount: 0, taxAmount: 0, paidAmount: 0, dueDate: today,
      items: [{ productId, quantity: 1, unitCost: amount }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const [payable] = await query("SELECT id FROM payables WHERE purchase_order_id = ?", [r.data.id]);
  assert.ok(payable, "payable created");
  return { purchaseId: r.data.id, payableId: payable.id };
}

async function dueNotifications(referenceType, referenceId) {
  return query(
    "SELECT * FROM notifications WHERE branch_id = ? AND reference_type = ? AND reference_id = ?",
    [branchId, referenceType, referenceId]
  );
}

async function listedNotificationIds() {
  const r = await api(`/notifications?branchId=${branchId}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}

async function dashboardNotifications() {
  const r = await api(`/dashboard/summary?branchId=${branchId}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.notifications;
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Void Notif Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "repairs", "expenses", "notifications"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Void Notif Biz ${ts}`, `VNB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Void Notif Branch', ?, 'Addr')", [businessId, `VNB-01-${ts}`]);
  branchId = br.insertId;
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
    [businessId, branchId, pkg.insertId]
  );
  const hash = await bcrypt.hash("Pass123!", 8);
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgr = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Void Notif Manager', ?, ?, 1)",
    [businessId, branchId, managerRole.id, `void_notif_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgr.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });
  const [topRole] = await query("SELECT id FROM roles WHERE name = 'top_admin'");
  const top = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active, mfa_enabled) VALUES (?, NULL, ?, 'Void Notif Top', ?, ?, 1, 1)",
    [businessId, topRole.id, `void_notif_top_${ts}@test.local`, hash]
  );
  topToken = jwt.sign({ userId: top.insertId, businessId, branchId: null, roleName: "top_admin" }, env.jwtSecret, { expiresIn: "1h" });
  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'Void Notif Product', ?, 'accessory', 40000, 50000, 1)",
    [businessId, `SKU-VNOTIF-${ts}`]
  );
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

test("voided sale/purchase amounts leave notifications, unread list and dashboard; scheduler creates nothing after void", async () => {
  const customerId = await makeParty("customer", "Void Notif Customer", "03002220001");
  const vendorId = await makeParty("vendor", "Void Notif Vendor", "03002220002");
  const { saleId, receivableId } = await makeDueSale(customerId, 50000);
  const { purchaseId, payableId } = await makeDuePurchase(vendorId, 40000);

  await createReminderNotifications();
  const saleNotifs = await dueNotifications("receivable", receivableId);
  const purchaseNotifs = await dueNotifications("payable", payableId);
  assert.equal(saleNotifs.length, 1);
  assert.match(saleNotifs[0].message, /50000/);
  assert.equal(purchaseNotifs.length, 1);
  assert.match(purchaseNotifs[0].message, /40000/);
  const listedBefore = await listedNotificationIds();
  assert.ok(listedBefore.some((n) => Number(n.id) === Number(saleNotifs[0].id)));
  assert.ok(listedBefore.some((n) => Number(n.id) === Number(purchaseNotifs[0].id)));

  const voidSale = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "Wrong entry" } });
  assert.equal(voidSale.status, 200, JSON.stringify(voidSale.data));
  const voidPurchase = await api(`/purchases/${purchaseId}`, { method: "DELETE", body: { reason: "Cancelled" } });
  assert.equal(voidPurchase.status, 200, JSON.stringify(voidPurchase.data));

  assert.equal((await dueNotifications("receivable", receivableId)).length, 0);
  assert.equal((await dueNotifications("payable", payableId)).length, 0);

  const listed = await listedNotificationIds();
  assert.equal(listed.some((n) => /50000|40000/.test(String(n.message))), false);
  const dashboard = await dashboardNotifications();
  assert.equal(dashboard.some((n) => /50000|40000/.test(String(n.message))), false);

  await createReminderNotifications();
  assert.equal((await dueNotifications("receivable", receivableId)).length, 0);
  assert.equal((await dueNotifications("payable", payableId)).length, 0);
});

test("legacy void-linked and orphan due notifications are hidden, scheduler skips voided bills, cleanup deletes exactly those", async () => {
  const customerId = await makeParty("customer", "Legacy Void Customer", "03002220003");
  const vendorId = await makeParty("vendor", "Legacy Void Vendor", "03002220004");
  const liveCustomerId = await makeParty("customer", "Live Due Customer", "03002220005");
  const { saleId, receivableId } = await makeDueSale(customerId, 31000);
  const { purchaseId, payableId } = await makeDuePurchase(vendorId, 32000);
  const live = await makeDueSale(liveCustomerId, 33000);

  await createReminderNotifications();
  assert.equal((await dueNotifications("receivable", receivableId)).length, 1);
  assert.equal((await dueNotifications("payable", payableId)).length, 1);
  assert.equal((await dueNotifications("receivable", live.receivableId)).length, 1);

  // Legacy state: bills voided but ledger rows and notifications survived.
  await query("UPDATE sale_orders SET is_deleted = 1 WHERE id = ?", [saleId]);
  await query("UPDATE purchase_orders SET is_deleted = 1 WHERE id = ?", [purchaseId]);
  // Orphan: ledger row already gone.
  const orphan = await query(
    `INSERT INTO notifications (branch_id, notification_type, reference_type, reference_id, title, message, due_date)
     VALUES (?, 'receivable_overdue', 'receivable', 999999001, 'Receivable overdue', 'Sale receivable is pending. Balance: PKR 34000', ?)`,
    [branchId, today]
  );
  // Preserved kinds.
  const subscription = await query(
    `INSERT INTO notifications (branch_id, notification_type, reference_type, reference_id, title, message)
     VALUES (?, 'subscription_expiring_soon', 'subscription', 999999002, 'Expiring Soon', 'Subscription reminder')`,
    [branchId]
  );
  const transfer = await query(
    `INSERT INTO notifications (branch_id, notification_type, reference_type, reference_id, title, message)
     VALUES (?, 'stock_transfer', 'stock_transfer', 999999003, 'Incoming Stock Transfer', 'Transfer dispatched')`,
    [branchId]
  );

  const listed = await listedNotificationIds();
  assert.equal(listed.some((n) => /31000|32000|34000/.test(String(n.message))), false);
  assert.ok(listed.some((n) => /33000/.test(String(n.message))), "live due stays listed");
  assert.ok(listed.some((n) => Number(n.id) === Number(subscription.insertId)));
  assert.ok(listed.some((n) => Number(n.id) === Number(transfer.insertId)));
  const dashboard = await dashboardNotifications();
  assert.equal(dashboard.some((n) => /31000|32000|34000/.test(String(n.message))), false);

  // Scheduler must not recreate reminders for voided bills even after the
  // stale rows are removed (same-day dedupe would otherwise mask it).
  await query("DELETE FROM notifications WHERE reference_type IN ('receivable', 'payable') AND reference_id IN (?, ?)", [receivableId, payableId]);
  await createReminderNotifications();
  assert.equal((await dueNotifications("receivable", receivableId)).length, 0);
  assert.equal((await dueNotifications("payable", payableId)).length, 0);

  // Re-seed stale rows for the cleanup migration.
  await query(
    `INSERT INTO notifications (branch_id, notification_type, reference_type, reference_id, title, message, due_date, is_read)
     VALUES (?, 'receivable_due', 'receivable', ?, 'Receivable due today', 'Sale receivable is pending. Balance: PKR 31000', ?, 1),
            (?, 'payable_due', 'payable', ?, 'Payable due today', 'Purchase payable is pending. Balance: PKR 32000', ?, 0)`,
    [branchId, receivableId, today, branchId, payableId, today]
  );
  const cleanup = await migrateVoidNotifications();
  assert.equal(cleanup.deleted, 3, JSON.stringify(cleanup));
  assert.equal((await dueNotifications("receivable", receivableId)).length, 0);
  assert.equal((await dueNotifications("payable", payableId)).length, 0);
  assert.equal((await query("SELECT id FROM notifications WHERE id = ?", [orphan.insertId])).length, 0);
  assert.equal((await dueNotifications("receivable", live.receivableId)).length, 1, "live due preserved");
  assert.equal((await query("SELECT id FROM notifications WHERE id = ?", [subscription.insertId])).length, 1);
  assert.equal((await query("SELECT id FROM notifications WHERE id = ?", [transfer.insertId])).length, 1);

  const again = await migrateVoidNotifications();
  assert.equal(again.deleted, 0, "cleanup is idempotent");
});

test("restore generates a fresh reminder only, never resurrects the pre-void one", async () => {
  const customerId = await makeParty("customer", "Restore Notif Customer", "03002220006");
  const { saleId, receivableId } = await makeDueSale(customerId, 36000);
  await createReminderNotifications();
  const [before] = await dueNotifications("receivable", receivableId);
  assert.ok(before);

  const voided = await api(`/sales/${saleId}`, { method: "DELETE", body: { reason: "Void for restore" } });
  assert.equal(voided.status, 200, JSON.stringify(voided.data));
  assert.equal((await dueNotifications("receivable", receivableId)).length, 0);

  const restored = await api(`/admin/deleted-transactions/sale/${saleId}/restore`, { method: "POST", token: topToken, body: {} });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  const [newReceivable] = await query("SELECT id FROM receivables WHERE sale_order_id = ?", [saleId]);
  assert.ok(newReceivable);
  assert.notEqual(Number(newReceivable.id), Number(receivableId));

  await createReminderNotifications();
  const fresh = await dueNotifications("receivable", newReceivable.id);
  assert.equal(fresh.length, 1);
  assert.notEqual(Number(fresh[0].id), Number(before.id));
  assert.match(fresh[0].message, /36000/);
});

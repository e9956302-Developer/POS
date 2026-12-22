import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { migratePartyPayments } from "../src/db/migratePartyPayments.js";

// DB-backed end-to-end tests for client payment allocation (owner scenario
// 22 Dec 2026). Requires a disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/payment_allocation_db.test.js

let server, baseUrl, businessId, branchId, planId, managerToken, managerUserId, productId;
const ts = Date.now().toString().slice(-6);

async function api(path, { method = "GET", token = managerToken, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

async function makeCustomer(name, phone) {
  const r = await api("/parties", { method: "POST", body: { branchId, partyType: "customer", name, phone, openingBalance: 0 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

async function makeBill(customerId, amount, saleDate) {
  const r = await api("/sales", {
    method: "POST",
    body: {
      branchId, customerId, saleDate, paymentMethod: "cash",
      discountType: "fixed", discountValue: 0, paidAmount: 0, dueDate: "2099-12-31",
      items: [{ itemType: "product", productId, name: "Bill item", quantity: 1, unitPrice: amount }]
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(Number(r.data.balance_amount), amount);
  return r.data.id;
}

async function saleBalance(id) {
  const [row] = await query(
    "SELECT so.paid_amount, so.balance_amount, r.status FROM sale_orders so LEFT JOIN receivables r ON r.sale_order_id = so.id WHERE so.id = ?",
    [id]
  );
  return { paid: Number(row.paid_amount), balance: Number(row.balance_amount), status: row.status };
}

before(async () => {
  await migratePartyPayments();
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`PayAlloc Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register"])]
  );
  planId = pkg.insertId;
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`PayAlloc Biz ${ts}`, `PAB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Pay Branch', ?, 'Addr')", [businessId, `PAB-01-${ts}`]);
  branchId = br.insertId;
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
    [businessId, branchId, planId]
  );
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const hash = await bcrypt.hash("Pass123!", 8);
  const mgr = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Branch Manager', ?, ?, 1)",
    [businessId, branchId, managerRole.id, `payalloc_mgr_${ts}@test.local`, hash]
  );
  managerUserId = mgr.insertId;
  managerToken = jwt.sign({ userId: managerUserId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });
  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'Alloc Product', ?, 'accessory', 50, 100, 1)",
    [businessId, `SKU-PA-${ts}`]
  );
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

test("owner scenario: 5000 voucher clears B1 2000 + B3 3000, disputed B2 2000 skipped; ledger/cash once; reconciliation", async () => {
  const customerId = await makeCustomer("Owner Scenario Customer", "03009990001");
  const b1 = await makeBill(customerId, 2000, "2026-11-01");
  const b2 = await makeBill(customerId, 2000, "2026-11-02");
  const b3 = await makeBill(customerId, 3000, "2026-11-03");

  const dispute = await api("/payments/disputes", {
    method: "POST",
    body: { partyId: customerId, referenceType: "sale", referenceId: b2, reason: "Price dispute", branchId }
  });
  assert.equal(dispute.status, 201, JSON.stringify(dispute.data));

  // FIFO open list: oldest first, B2 flagged disputed
  const open = await api(`/payments/party/${customerId}/open-transactions?direction=in`);
  assert.equal(open.status, 200);
  const ids = open.data.openTransactions.map((t) => t.referenceId);
  assert.deepEqual(ids, [b1, b2, b3]);
  assert.equal(Boolean(open.data.openTransactions[1].disputed), true);
  assert.equal(Boolean(open.data.openTransactions[0].disputed), false);

  // Allocating to disputed B2 is blocked server-side, naming the bill/dispute
  const blocked = await api("/payments", {
    method: "POST",
    body: {
      partyId: customerId, branchId, direction: "in", amount: 2000, account: "cash",
      paymentMethod: "cash", paymentDate: "2026-11-10",
      allocations: [{ referenceType: "sale", referenceId: b2, appliedAmount: 2000 }]
    }
  });
  assert.equal(blocked.status, 400, JSON.stringify(blocked.data));
  assert.match(JSON.stringify(blocked.data), /Disputed\/Hold/);
  assert.equal((await saleBalance(b2)).balance, 2000);

  // Cash before
  const preCash = await api(`/cash-register/session?branchId=${branchId}&date=2026-11-10`);
  const cashInBefore = Number(preCash.data.summary.cashIn || 0);

  // The single 5000 voucher: B1 2000 + B3 3000
  const pay = await api("/payments", {
    method: "POST",
    body: {
      partyId: customerId, branchId, direction: "in", amount: 5000, account: "cash",
      paymentMethod: "cash", paymentDate: "2026-11-10",
      allocations: [
        { referenceType: "sale", referenceId: b1, appliedAmount: 2000 },
        { referenceType: "sale", referenceId: b3, appliedAmount: 3000 }
      ]
    }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  assert.equal(Number(pay.data.amount), 5000);
  assert.equal(Number(pay.data.appliedAmount), 5000);
  assert.equal(Number(pay.data.advanceAmount), 0);

  assert.deepEqual(await saleBalance(b1), { paid: 2000, balance: 0, status: "paid" });
  assert.equal((await saleBalance(b2)).balance, 2000);
  assert.deepEqual(await saleBalance(b3), { paid: 3000, balance: 0, status: "paid" });

  // Allocation lines sum to header; balance_before/after recorded
  const detail = await api(`/payments/${pay.data.id}`);
  assert.equal(detail.status, 200);
  const allocs = detail.data.allocations || detail.data.payment_allocations || [];
  assert.equal(allocs.length, 2);
  assert.equal(allocs.reduce((s, a) => s + Number(a.appliedAmount), 0), 5000);
  const a1 = allocs.find((a) => Number(a.referenceId) === b1);
  const a3 = allocs.find((a) => Number(a.referenceId) === b3);
  assert.equal(Number(a1.balanceBefore), 2000); assert.equal(Number(a1.balanceAfter), 0);
  assert.equal(Number(a3.balanceBefore), 3000); assert.equal(Number(a3.balanceAfter), 0);

  // Cash increased exactly once by 5000
  const postCash = await api(`/cash-register/session?branchId=${branchId}&date=2026-11-10`);
  assert.equal(Number(postCash.data.summary.cashIn || 0) - cashInBefore, 5000);

  // Ledger: one 5000 payment entry; party still owes disputed 2000
  const ledger = await api(`/parties/${customerId}/ledger`);
  assert.equal(ledger.status, 200);
  const payEntries = ledger.data.entries.filter((e) => e.paymentId === pay.data.id);
  assert.equal(payEntries.length, 1);
  assert.equal(Number(payEntries[0].amount), 5000);
  assert.equal(Number(ledger.data.summary.currentReceivableDue), 2000);
  assert.equal(Number(ledger.data.summary.advanceBalance), 0);

  // Per-party reconciliation: bills 7000 - payments 5000 = due 2000
  const [recon] = await query(
    `SELECT (SELECT COALESCE(SUM(total_amount),0) FROM sale_orders WHERE customer_id = ? AND COALESCE(is_deleted,0)=0) AS bills,
            (SELECT COALESCE(SUM(amount),0) FROM payments WHERE party_id = ? AND direction='in' AND COALESCE(status,'posted')='posted' AND COALESCE(voucher_kind,'payment')='payment') AS paid`,
    [customerId, customerId]
  );
  assert.equal(Number(recon.bills), 7000);
  assert.equal(Number(recon.paid), 5000);
  assert.equal(Number(recon.bills) - Number(recon.paid), 2000);
});

test("validation: whole rupees, bank reference, unconfirmed advance blocked", async () => {
  const customerId = await makeCustomer("Validation Customer", "03009990002");
  const bill = await makeBill(customerId, 1000, "2026-11-01");

  const fractional = await api("/payments", {
    method: "POST",
    body: { partyId: customerId, branchId, direction: "in", amount: 100.5, account: "cash", paymentMethod: "cash", paymentDate: "2026-11-10", allocations: [{ referenceType: "sale", referenceId: bill, appliedAmount: 100.5 }], confirmAdvance: true }
  });
  assert.equal(fractional.status, 400, JSON.stringify(fractional.data));

  const bankNoRef = await api("/payments", {
    method: "POST",
    body: { partyId: customerId, branchId, direction: "in", amount: 500, account: "bank", paymentMethod: "bank_transfer", paymentDate: "2026-11-10", allocations: [{ referenceType: "sale", referenceId: bill, appliedAmount: 500 }] }
  });
  assert.equal(bankNoRef.status, 400, JSON.stringify(bankNoRef.data));
  assert.match(JSON.stringify(bankNoRef.data).toLowerCase(), /reference/);

  const unconfirmedAdvance = await api("/payments", {
    method: "POST",
    body: { partyId: customerId, branchId, direction: "in", amount: 1500, account: "cash", paymentMethod: "cash", paymentDate: "2026-11-10", allocations: [{ referenceType: "sale", referenceId: bill, appliedAmount: 1000 }] }
  });
  assert.equal(unconfirmedAdvance.status, 400, JSON.stringify(unconfirmedAdvance.data));
  assert.match(JSON.stringify(unconfirmedAdvance.data).toLowerCase(), /advance/);
  assert.equal((await saleBalance(bill)).balance, 1000);
});

test("advance: explicit advance, apply without cash movement, source reversal blocked, application reversal restores", async () => {
  const customerId = await makeCustomer("Advance Customer", "03009990003");
  const bill1 = await makeBill(customerId, 1000, "2026-11-01");

  const pay = await api("/payments", {
    method: "POST",
    body: {
      partyId: customerId, branchId, direction: "in", amount: 3000, account: "cash",
      paymentMethod: "cash", paymentDate: "2026-11-10", confirmAdvance: true,
      allocations: [{ referenceType: "sale", referenceId: bill1, appliedAmount: 1000 }]
    }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  assert.equal(Number(pay.data.advanceAmount), 2000);
  let [party] = await query("SELECT advance_balance FROM parties WHERE id = ?", [customerId]);
  assert.equal(Number(party.advance_balance), 2000);

  const bill2 = await makeBill(customerId, 1500, "2026-11-12");
  const preCash = await api(`/cash-register/session?branchId=${branchId}&date=2026-11-13`);
  const cashInBefore = Number(preCash.data.summary.cashIn || 0);

  const applied = await api("/payments/apply-advance", {
    method: "POST",
    body: {
      partyId: customerId, branchId, direction: "in", amount: 1500, paymentDate: "2026-11-13",
      allocations: [{ referenceType: "sale", referenceId: bill2, appliedAmount: 1500 }]
    }
  });
  assert.equal(applied.status, 201, JSON.stringify(applied.data));
  assert.equal((await saleBalance(bill2)).balance, 0);
  [party] = await query("SELECT advance_balance FROM parties WHERE id = ?", [customerId]);
  assert.equal(Number(party.advance_balance), 500);

  // No cash movement from applying advance
  const postCash = await api(`/cash-register/session?branchId=${branchId}&date=2026-11-13`);
  assert.equal(Number(postCash.data.summary.cashIn || 0) - cashInBefore, 0);

  // Source marked FIFO
  const [src] = await query("SELECT advance_applied_amount FROM payments WHERE id = ?", [pay.data.id]);
  assert.equal(Number(src.advance_applied_amount), 1500);

  // Reversing source while its advance is applied: blocked, naming amount
  const blockedReverse = await api(`/payments/${pay.data.id}/reverse`, { method: "POST", body: { reason: "Test block" } });
  assert.equal(blockedReverse.status, 400, JSON.stringify(blockedReverse.data));
  assert.match(JSON.stringify(blockedReverse.data), /1500/);

  // Reversing the application restores bill + advance + source marking
  const revApp = await api(`/payments/${applied.data.id}/reverse`, { method: "POST", body: { reason: "Undo application" } });
  assert.equal(revApp.status, 200, JSON.stringify(revApp.data));
  assert.equal((await saleBalance(bill2)).balance, 1500);
  [party] = await query("SELECT advance_balance FROM parties WHERE id = ?", [customerId]);
  assert.equal(Number(party.advance_balance), 2000);
  const [src2] = await query("SELECT advance_applied_amount FROM payments WHERE id = ?", [pay.data.id]);
  assert.equal(Number(src2.advance_applied_amount), 0);
});

test("reversal: retained original, bills/advance restored, ledger shows original + reversing; legacy DELETE reverses", async () => {
  const customerId = await makeCustomer("Reversal Customer", "03009990004");
  const bill = await makeBill(customerId, 2000, "2026-11-01");
  const pay = await api("/payments", {
    method: "POST",
    body: {
      partyId: customerId, branchId, direction: "in", amount: 2500, account: "cash",
      paymentMethod: "cash", paymentDate: "2026-11-10", confirmAdvance: true,
      allocations: [{ referenceType: "sale", referenceId: bill, appliedAmount: 2000 }]
    }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));

  const noReason = await api(`/payments/${pay.data.id}/reverse`, { method: "POST", body: {} });
  assert.equal(noReason.status, 400);

  const rev = await api(`/payments/${pay.data.id}/reverse`, { method: "POST", body: { reason: "Wrong amount" } });
  assert.equal(rev.status, 200, JSON.stringify(rev.data));
  assert.equal((await saleBalance(bill)).balance, 2000);
  const [party] = await query("SELECT advance_balance FROM parties WHERE id = ?", [customerId]);
  assert.equal(Number(party.advance_balance), 0);

  // Original retained as Reversed with allocations intact
  const detail = await api(`/payments/${pay.data.id}`);
  assert.equal(detail.status, 200);
  const status = detail.data.status || detail.data.payment?.status;
  assert.equal(status, "reversed");
  const allocs = detail.data.allocations || detail.data.payment_allocations || [];
  assert.equal(allocs.length, 1);
  assert.equal(Number(allocs[0].appliedAmount), 2000);

  // Ledger keeps original entry (marked reversed) — not vanished
  const ledger = await api(`/parties/${customerId}/ledger`);
  const entries = ledger.data.entries.filter((e) => e.paymentId === pay.data.id);
  assert.ok(entries.length >= 1, "reversed payment must remain visible in ledger");
  assert.equal(Number(ledger.data.summary.currentReceivableDue), 2000);

  // Double reversal refused
  const again = await api(`/payments/${pay.data.id}/reverse`, { method: "POST", body: { reason: "Again" } });
  assert.equal(again.status, 400);

  // Legacy DELETE reverses a fresh voucher
  const pay2 = await api("/payments", {
    method: "POST",
    body: {
      partyId: customerId, branchId, direction: "in", amount: 2000, account: "cash",
      paymentMethod: "cash", paymentDate: "2026-11-11",
      allocations: [{ referenceType: "sale", referenceId: bill, appliedAmount: 2000 }]
    }
  });
  assert.equal(pay2.status, 201, JSON.stringify(pay2.data));
  assert.equal((await saleBalance(bill)).balance, 0);
  const del = await api(`/payments/${pay2.data.id}`, { method: "DELETE", body: { reason: "Legacy delete" } });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal((await saleBalance(bill)).balance, 2000);
  const [row] = await query("SELECT status FROM payments WHERE id = ?", [pay2.data.id]);
  assert.equal(row.status, "reversed");
});

test("idempotency: double-submit with same key creates one voucher", async () => {
  const customerId = await makeCustomer("Idempotent Customer", "03009990005");
  const bill = await makeBill(customerId, 1000, "2026-11-01");
  const body = {
    partyId: customerId, branchId, direction: "in", amount: 1000, account: "cash",
    paymentMethod: "cash", paymentDate: "2026-11-10",
    allocations: [{ referenceType: "sale", referenceId: bill, appliedAmount: 1000 }]
  };
  const key = `payalloc-${ts}-idem-1`;
  const first = await api("/payments", { method: "POST", body, headers: { "Idempotency-Key": key } });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  const second = await api("/payments", { method: "POST", body, headers: { "Idempotency-Key": key } });
  assert.ok([200, 201].includes(second.status), JSON.stringify(second.data));
  assert.equal(second.data.id, first.data.id);
  const [count] = await query("SELECT COUNT(*) AS c FROM payments WHERE party_id = ? AND direction = 'in'", [customerId]);
  assert.equal(Number(count.c), 1);
  assert.equal((await saleBalance(bill)).balance, 0);
});

test("tenant isolation and expired-branch subscription gate", async () => {
  // Other business + party + bill, created directly
  const biz2 = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Other Biz ${ts}`, `OB_${ts}`]);
  const br2 = await query("INSERT INTO branches (business_id, name, code) VALUES (?, 'Other Branch', ?)", [biz2.insertId, `OB-01-${ts}`]);
  const party2 = await query(
    "INSERT INTO parties (business_id, branch_id, party_type, name, phone) VALUES (?, ?, 'customer', 'Other Customer', '03009990006')",
    [biz2.insertId, br2.insertId]
  );
  const customerId = await makeCustomer("Isolation Customer", "03009990007");
  const bill = await makeBill(customerId, 1000, "2026-11-01");

  // Paying another business's party refused
  const crossParty = await api("/payments", {
    method: "POST",
    body: { partyId: party2.insertId, branchId, direction: "in", amount: 100, account: "cash", paymentMethod: "cash", paymentDate: "2026-11-10", allocations: [], confirmAdvance: true }
  });
  assert.equal(crossParty.status, 400, JSON.stringify(crossParty.data));

  // Open transactions of other business party refused/not found
  const crossOpen = await api(`/payments/party/${party2.insertId}/open-transactions?direction=in`);
  assert.ok([400, 403, 404].includes(crossOpen.status), `status ${crossOpen.status}`);

  // Expired branch: manager assigned there is blocked by subscription guard
  const brExp = await query("INSERT INTO branches (business_id, name, code) VALUES (?, 'Expired Branch', ?)", [businessId, `PAB-EXP-${ts}`]);
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'expired', '2020-01-01')",
    [businessId, brExp.insertId, planId]
  );
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const hash = await bcrypt.hash("Pass123!", 8);
  const expMgr = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Expired Manager', ?, ?, 1)",
    [businessId, brExp.insertId, managerRole.id, `payalloc_exp_${ts}@test.local`, hash]
  );
  const expToken = jwt.sign({ userId: expMgr.insertId, businessId, branchId: brExp.insertId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });
  const blocked = await api("/payments", {
    method: "POST", token: expToken,
    body: { partyId: customerId, branchId: brExp.insertId, direction: "in", amount: 1000, account: "cash", paymentMethod: "cash", paymentDate: "2026-11-10", allocations: [{ referenceType: "sale", referenceId: bill, appliedAmount: 1000 }] }
  });
  assert.equal(blocked.status, 403, JSON.stringify(blocked.data));
  assert.equal((await saleBalance(bill)).balance, 1000);
});

test("migration: additive, upgrade path restores dropped columns/table, idempotent on rerun", async () => {
  // Simulate pre-feature schema, then migrate (upgrade path), then rerun (restart)
  await query("DROP TABLE IF EXISTS bill_disputes");
  for (const col of ["status", "voucher_kind", "advance_applied_amount"]) {
    const [row] = await query(
      "SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND COLUMN_NAME = ?",
      [col]
    );
    if (Number(row.c) > 0) await query(`ALTER TABLE payments DROP COLUMN ${col}`);
  }
  await migratePartyPayments();
  await migratePartyPayments();
  const [tables] = await query(
    "SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bill_disputes'"
  );
  assert.equal(Number(tables.c), 1);
  for (const col of ["status", "voucher_kind", "advance_applied_amount"]) {
    const [row] = await query(
      "SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND COLUMN_NAME = ?",
      [col]
    );
    assert.equal(Number(row.c), 1, `payments.${col} restored`);
  }
  const [allocCols] = await query(
    "SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_allocations' AND COLUMN_NAME IN ('balance_before','balance_after')"
  );
  assert.equal(Number(allocCols.c), 2);
});

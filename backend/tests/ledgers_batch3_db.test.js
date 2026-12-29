import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

// Ledgers Batch 3 DB acceptance: aggregate Accounts Receivable / Payable
// movement ledgers (advances gross, never netted, previous/running
// balance) and the aggregate Dividend Payable ledger (declared base +
// payable adjustment shown once, payouts, legacy, reversals).
// Disposable MySQL with schema+migrations loaded, then:
//   node --test --test-force-exit --test-concurrency=1 tests/ledgers_batch3_db.test.js

let server, baseUrl, businessId, branchId, branch2Id, adminId;
const tokens = {};
const ts = Date.now().toString().slice(-6);

async function api(path, token = tokens.admin) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

function section(data, id) {
  const found = data.sections.find((entry) => entry.id === id);
  assert.ok(found, `section ${id}`);
  return found;
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Ledger3 Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "employees", "admin", "partner_shares"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Ledger3 Biz ${ts}`, `L3B_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Ledger Branch', ?, 'Addr')", [businessId, `L3-01-${ts}`]);
  branchId = br.insertId;
  const br2 = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Ledger Branch Two', ?, 'Addr')", [businessId, `L3-02-${ts}`]);
  branch2Id = br2.insertId;
  for (const branch of [branchId, branch2Id]) {
    await query(
      "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
      [businessId, branch, pkg.insertId]
    );
  }
  const hash = await bcrypt.hash("Pass123!", 8);
  for (const [key, roleName, branch] of [
    ["admin", "business_super_admin", null],
    ["manager", "manager", branchId],
    ["cashier", "cashier", branchId]
  ]) {
    const [role] = await query("SELECT id FROM roles WHERE name = ?", [roleName]);
    assert.ok(role, `role ${roleName}`);
    const user = await query(
      "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
      [businessId, branch, role.id, `Ledger3 ${key}`, `ledger3_${key}_${ts}@test.local`, hash]
    );
    if (key === "admin") adminId = user.insertId;
    tokens[key] = jwt.sign({ userId: user.insertId, businessId, branchId: branch, roleName }, env.jwtSecret, { expiresIn: "1h" });
  }

  // Customer opening receivable 10,000, recorded paid 4,000 of which a
  // 1,000 opening payment row exists (3,000 unrecorded, shown once).
  const customer = await query(
    `INSERT INTO parties (business_id, branch_id, party_type, name, phone,
       opening_balance, opening_balance_paid, opening_balance_type, opening_balance_date)
     VALUES (?, ?, 'customer', 'Ledger3 Customer', '03001110013', 10000, 4000, 'receivable', '2026-01-01')`,
    [businessId, branchId]
  );
  const vendor = await query(
    `INSERT INTO parties (business_id, branch_id, party_type, name, phone,
       opening_balance, opening_balance_paid, opening_balance_type, opening_balance_date)
     VALUES (?, ?, 'vendor', 'Ledger3 Vendor', '03001110014', 8000, 0, 'payable', '2026-01-01')`,
    [businessId, branchId]
  );
  const sale = await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-10', 20000, 12000, 8000, ?)`,
    [`SAL-L3-${ts}`, branchId, customer.insertId, adminId]
  );
  const sale2 = await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-11', 999, 0, 999, ?)`,
    [`SAL-L3-B2-${ts}`, branch2Id, customer.insertId, adminId]
  );
  const purchase = await query(
    `INSERT INTO purchase_orders (invoice_number, branch_id, vendor_id, purchase_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-12', 30000, 18000, 12000, ?)`,
    [`PUR-L3-${ts}`, branchId, vendor.insertId, adminId]
  );
  await query(
    `INSERT INTO order_returns (business_id, branch_id, return_number, return_type, reference_type,
       reference_id, party_id, return_date, total_refund_amount, payment_method, reason, created_by)
     VALUES (?, ?, ?, 'customer_return', 'sale_order', ?, ?, '2026-01-15', 1000, 'cash', 'Changed mind', ?),
            (?, ?, ?, 'vendor_return', 'purchase_order', ?, ?, '2026-01-16', 500, 'cash', 'Damaged', ?)`,
    [businessId, branchId, `RET-L3-S-${ts}`, sale.insertId, customer.insertId, adminId,
     businessId, branchId, `RET-L3-P-${ts}`, purchase.insertId, vendor.insertId, adminId]
  );
  // Payments: opening 1,000 in; sale 15,000 in (12,000 applied + 3,000
  // advance); Feb advance application 2,000; purchase 20,000 out
  // (18,000 applied + 2,000 advance); advance application 500 out.
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id,
       party_id, payment_method, account, amount, applied_amount, advance_amount, payment_date, status, voucher_kind, created_by)
     VALUES (?, 'opening_balance', ?, 'in', ?, ?, 'cash', 'cash', 1000, 1000, 0, '2026-01-05', 'posted', 'payment', ?),
            (?, 'sale', ?, 'in', ?, ?, 'cash', 'cash', 15000, 12000, 3000, '2026-01-10', 'posted', 'payment', ?),
            (?, 'sale', ?, 'in', ?, ?, 'cash', 'cash', 2000, 2000, 0, '2026-02-03', 'posted', 'advance_application', ?),
            (?, 'purchase', ?, 'out', ?, ?, 'bank_transfer', 'bank_transfer', 20000, 18000, 2000, '2026-01-12', 'posted', 'payment', ?),
            (?, 'purchase', ?, 'out', ?, ?, 'cash', 'cash', 500, 500, 0, '2026-01-20', 'posted', 'advance_application', ?)`,
    [`PAY-L3-OPEN-${ts}`, customer.insertId, branchId, customer.insertId, adminId,
     `PAY-L3-SALE-${ts}`, sale.insertId, branchId, customer.insertId, adminId,
     `PAY-L3-ADVAPP-${ts}`, sale.insertId, branchId, customer.insertId, adminId,
     `PAY-L3-PUR-${ts}`, purchase.insertId, branchId, vendor.insertId, adminId,
     `PAY-L3-PADVAPP-${ts}`, purchase.insertId, branchId, vendor.insertId, adminId]
  );

  // Dividend: A declared current 10,500 (base 10,000 + 500 adjustment),
  // B declared 5,000; payout A 3,000; legacy payout B 1,000; reversed 700.
  const partnerA = await query(
    "INSERT INTO partners (business_id, name, phone, is_active) VALUES (?, 'Ledger3 Partner A', '03001110015', 1)",
    [businessId]
  );
  const partnerB = await query(
    "INSERT INTO partners (business_id, name, phone, is_active) VALUES (?, 'Ledger3 Partner B', '03001110016', 1)",
    [businessId]
  );
  const declaration = await query(
    `INSERT INTO dividend_declarations (business_id, branch_id, declaration_number, declaration_type,
       period_start, period_end, net_profit, total_declared, status, declared_by, created_at)
     VALUES (?, ?, ?, 'dividend', '2026-01-01', '2026-01-31', 100000, 15500, 'partially_disbursed', ?, '2026-02-01 10:00:00')`,
    [businessId, branchId, `DEC-L3-${ts}`, adminId]
  );
  await query(
    `INSERT INTO dividend_declaration_lines (declaration_id, business_id, branch_id, partner_id,
       share_percentage, allocated_amount, declared_amount, paid_amount, remaining_payable, status)
     VALUES (?, ?, ?, ?, 70, 70000, 10500, 3000, 7500, 'partially_paid'),
            (?, ?, ?, ?, 30, 30000, 5000, 0, 5000, 'unpaid')`,
    [declaration.insertId, businessId, branchId, partnerA.insertId,
     declaration.insertId, businessId, branchId, partnerB.insertId]
  );
  await query(
    `INSERT INTO dividend_history_events (business_id, branch_id, declaration_id, partner_id,
       event_type, event_title, period_start, period_end, amount, notes, created_by, created_at)
     VALUES (?, ?, ?, ?, 'payable_adjustment', 'Dividend Payable Adjustment', '2026-01-01', '2026-01-31', 500, 'Rounding fix', ?, '2026-02-02 10:00:00')`,
    [businessId, branchId, declaration.insertId, partnerA.insertId, adminId]
  );
  await query(
    `INSERT INTO partner_transactions (business_id, branch_id, partner_id, transaction_type, direction,
       amount, payment_method, account, transaction_date, voucher_number, is_legacy_review, is_reversed, reversed_at, created_by)
     VALUES (?, ?, ?, 'dividend_payout', 'out', 3000, 'bank_transfer', 'bank_transfer', '2026-02-10', ?, 0, 0, NULL, ?),
            (?, ?, ?, 'dividend_payout', 'out', 1000, 'cash', 'cash', '2026-02-11', ?, 1, 0, NULL, ?),
            (?, ?, ?, 'dividend_payout', 'out', 700, 'cash', 'cash', '2026-02-12', ?, 0, 1, '2026-02-13 10:00:00', ?)`,
    [businessId, branchId, partnerA.insertId, `DIV-L3-A-${ts}`, adminId,
     businessId, branchId, partnerB.insertId, `DIV-L3-LEGACY-${ts}`, adminId,
     businessId, branchId, partnerA.insertId, `DIV-L3-REV-${ts}`, adminId]
  );
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// Receivable: 10,000 - 3,000 - 1,000 + 20,000 - 12,000 - 2,000 - 1,000
// = 11,000. Customer advances: 3,000 - 2,000 = 1,000, never netted.
test("receivables: aggregate movements, advances separate, previous balance", async () => {
  const all = await api(`/reports/ledgers/receivables/data?branchId=${branchId}`);
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(section(all.data, "accounts_receivable").closingBalance, 11000);
  assert.equal(section(all.data, "customer_advances").closingBalance, 1000);
  assert.equal(all.data.summary.receivableBalance, 11000);
  assert.equal(all.data.summary.customerAdvanceBalance, 1000);
  const rows = section(all.data, "accounts_receivable").rows;
  assert.ok(rows.some((row) => /Opening Balance Paid \(recorded\)/.test(row.description) && row.credit === 3000));
  assert.ok(rows.some((row) => /Advance Applied/.test(row.description) && row.credit === 2000));
  assert.ok(rows.some((row) => /Sale Return/.test(row.description) && row.credit === 1000));

  const feb = await api(`/reports/ledgers/receivables/data?branchId=${branchId}&from=2026-02-01&to=2026-02-28`);
  assert.equal(section(feb.data, "accounts_receivable").previousBalance, 13000);
  assert.equal(section(feb.data, "accounts_receivable").closingBalance, 11000);
  assert.equal(section(feb.data, "customer_advances").previousBalance, 3000);
  assert.equal(section(feb.data, "customer_advances").closingBalance, 1000);
});

// Payable: 8,000 + 30,000 - 18,000 - 500 - 500 = 19,000.
// Supplier advances: 2,000 - 500 = 1,500, never netted.
test("payables: aggregate movements, advances separate", async () => {
  const all = await api(`/reports/ledgers/payables/data?branchId=${branchId}`);
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(section(all.data, "accounts_payable").closingBalance, 19000);
  assert.equal(section(all.data, "supplier_advances").closingBalance, 1500);
  assert.equal(all.data.summary.payableBalance, 19000);
  assert.equal(all.data.summary.supplierAdvanceBalance, 1500);
  const rows = section(all.data, "accounts_payable").rows;
  assert.ok(rows.some((row) => /Purchase Return/.test(row.description) && row.credit === 500));
  assert.ok(rows.some((row) => /Payment Made/.test(row.description) && row.credit === 18000 && row.account === "bank_transfer"));
});

// Dividend payable: base declared 15,000 + adjustment 500 - paid 3,000
// - legacy 1,000 + reversed net 0 = 11,500.
test("dividend: declared base + adjustment once, payouts, legacy, reversal", async () => {
  const all = await api(`/reports/ledgers/dividend/data?branchId=${branchId}`);
  assert.equal(all.status, 200, JSON.stringify(all.data));
  const payable = section(all.data, "dividend_payable");
  assert.equal(payable.closingBalance, 11500);
  assert.equal(all.data.summary.totalDeclared, 15000);
  assert.equal(all.data.summary.totalDividendPaid, 4000);
  assert.equal(all.data.summary.dividendPayableBalance, 11500);
  assert.ok(payable.rows.some((row) => /Payable Adjustment/.test(row.description) && row.debit === 500));
  assert.ok(payable.rows.some((row) => /Legacy payout/.test(row.description) && row.credit === 1000));
  assert.ok(payable.rows.some((row) => /Payout Reversed/.test(row.description) && row.debit === 700));

  const feb = await api(`/reports/ledgers/dividend/data?branchId=${branchId}&from=2026-02-05`);
  assert.equal(section(feb.data, "dividend_payable").previousBalance, 15500);
  assert.equal(section(feb.data, "dividend_payable").closingBalance, 11500);
});

test("scope/gate: manager own branch no labels, dividend admin-only, cashier blocked", async () => {
  const manager = await api("/reports/ledgers/receivables/data", tokens.manager);
  assert.equal(manager.status, 200, JSON.stringify(manager.data));
  assert.equal(section(manager.data, "accounts_receivable").closingBalance, 11000, "branch two sale excluded");
  for (const entry of manager.data.sections) {
    for (const row of entry.rows) assert.equal(row.branchName, undefined);
  }
  const adminAll = await api("/reports/ledgers/receivables/data");
  assert.equal(section(adminAll.data, "accounts_receivable").closingBalance, 11999, "branch two sale included");

  assert.equal((await api("/reports/ledgers/dividend/data", tokens.manager)).status, 403);
  assert.equal((await api("/reports/ledgers/receivables/data", tokens.cashier)).status, 403);
  assert.equal((await api("/reports/ledgers/payables/data", tokens.cashier)).status, 403);
  assert.equal((await api("/reports/ledgers/dividend/data?from=2026-02-01&to=2026-01-01")).status, 400);
});

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

// Ledgers Batch 1 DB acceptance: Party / Partner / Employee real rows,
// previous balance, sections never netted, per-ledger gate, branch scope.
// Disposable MySQL with schema+migrations loaded, then:
//   node --test --test-force-exit --test-concurrency=1 tests/ledgers_batch1_db.test.js

let server, baseUrl, businessId, branchId, branch2Id, adminId;
let partyId, partnerId, employeeId;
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
    [`Ledger1 Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "employees", "admin", "partner_shares"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Ledger1 Biz ${ts}`, `L1B_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Ledger Branch', ?, 'Addr')", [businessId, `L1-01-${ts}`]);
  branchId = br.insertId;
  const br2 = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Ledger Branch Two', ?, 'Addr')", [businessId, `L1-02-${ts}`]);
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
      [businessId, branch, role.id, `Ledger ${key}`, `ledger1_${key}_${ts}@test.local`, hash]
    );
    if (key === "admin") adminId = user.insertId;
    tokens[key] = jwt.sign({ userId: user.insertId, businessId, branchId: branch, roleName }, env.jwtSecret, { expiresIn: "1h" });
  }

  // Both-type party, company-level, opening receivable 2,000 paid 500.
  const party = await query(
    `INSERT INTO parties (business_id, branch_id, party_type, name, phone, opening_balance,
       opening_balance_type, opening_balance_date, opening_balance_paid, advance_balance)
     VALUES (?, NULL, 'both', 'Ledger Both Party', '03001110001', 2000, 'receivable', '2026-01-01', 500, 700)`,
    [businessId]
  );
  partyId = party.insertId;
  const openingPayment = await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id,
       party_id, payment_method, account, amount, applied_amount, payment_date, created_by)
     VALUES (?, 'opening_balance', NULL, 'in', ?, ?, 'cash', 'cash', 500, 500, '2026-01-02', ?)`,
    [`PAY-L1-OB-${ts}`, branchId, partyId, adminId]
  );
  await query(
    "INSERT INTO payment_allocations (payment_id, reference_type, reference_id, reference_number, applied_amount) VALUES (?, 'opening_balance', NULL, 'Opening Balance', 500)",
    [openingPayment.insertId]
  );
  const sale = await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-10', 3000, 0, 3000, ?)`,
    [`SAL-L1-${ts}`, branchId, partyId, adminId]
  );
  await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-11', 999, 0, 999, ?)`,
    [`SAL-L1-B2-${ts}`, branch2Id, partyId, adminId]
  );
  const purchase = await query(
    `INSERT INTO purchase_orders (invoice_number, branch_id, vendor_id, purchase_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-20', 4000, 0, 4000, ?)`,
    [`PUR-L1-${ts}`, branchId, partyId, adminId]
  );
  await query(
    `INSERT INTO order_returns (business_id, branch_id, return_number, return_type, reference_type,
       reference_id, party_id, return_date, total_refund_amount, payment_method, reason, created_by)
     VALUES (?, ?, ?, 'customer_return', 'sale_order', ?, ?, '2026-01-15', 500, 'cash', 'Changed mind', ?)`,
    [businessId, branchId, `RET-L1-${ts}`, sale.insertId, partyId, adminId]
  );
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id,
       party_id, payment_method, account, amount, applied_amount, payment_date, created_by)
     VALUES (?, 'sale', ?, 'out', ?, ?, 'cash', 'cash', 500, 500, '2026-01-15', ?)`,
    [`PAY-L1-REF-${ts}`, sale.insertId, branchId, partyId, adminId]
  );
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id,
       party_id, payment_method, account, amount, applied_amount, payment_date, created_by)
     VALUES (?, 'sale', ?, 'in', ?, ?, 'bank_transfer', 'bank_transfer', 1000, 1000, '2026-02-05', ?)`,
    [`PAY-L1-IN-${ts}`, sale.insertId, branchId, partyId, adminId]
  );
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id,
       party_id, payment_method, account, amount, applied_amount, payment_date, created_by)
     VALUES (?, 'purchase', ?, 'out', ?, ?, 'cash', 'cash', 1500, 1500, '2026-02-06', ?)`,
    [`PAY-L1-OUT-${ts}`, purchase.insertId, branchId, partyId, adminId]
  );

  // Partner: opening capital 100,000, current 5,000, capital in 20,000,
  // allocated 30,000, declared 12,000, dividend paid 5,000, drawing 3,000.
  const partner = await query(
    "INSERT INTO partners (business_id, name, phone, is_active) VALUES (?, 'Ledger Partner', '03001110002', 1)",
    [businessId]
  );
  partnerId = partner.insertId;
  await query(
    `INSERT INTO partner_opening_balances (business_id, branch_id, partner_id, component, amount, balance_date, reason, created_by)
     VALUES (?, ?, ?, 'capital', 100000, '2026-01-01', 'Opening', ?),
            (?, ?, ?, 'current_profit', 5000, '2026-01-01', 'Opening', ?)`,
    [businessId, branchId, partnerId, adminId, businessId, branchId, partnerId, adminId]
  );
  await query(
    `INSERT INTO partner_transactions (business_id, branch_id, partner_id, transaction_type, direction,
       amount, payment_method, account, transaction_date, voucher_number, created_by)
     VALUES (?, ?, ?, 'capital_injection', 'in', 20000, 'bank_transfer', 'bank_transfer', '2026-01-05', ?, ?),
            (?, ?, ?, 'dividend_payout', 'out', 5000, 'cash', 'cash', '2026-02-10', ?, ?),
            (?, ?, ?, 'drawing', 'out', 3000, 'cash', 'cash', '2026-02-11', ?, ?)`,
    [businessId, branchId, partnerId, `CAP-L1-${ts}`, adminId,
     businessId, branchId, partnerId, `DIV-L1-${ts}`, adminId,
     businessId, branchId, partnerId, `DRW-L1-${ts}`, adminId]
  );
  const declaration = await query(
    `INSERT INTO dividend_declarations (business_id, branch_id, declaration_number, declaration_type,
       period_start, period_end, net_profit, total_declared, status, declared_by, created_at)
     VALUES (?, ?, ?, 'dividend', '2026-01-01', '2026-01-31', 100000, 12000, 'partially_disbursed', ?, '2026-02-01 10:00:00')`,
    [businessId, branchId, `DEC-L1-${ts}`, adminId]
  );
  await query(
    `INSERT INTO dividend_declaration_lines (declaration_id, business_id, branch_id, partner_id,
       share_percentage, allocated_amount, declared_amount, paid_amount, remaining_payable, status)
     VALUES (?, ?, ?, ?, 30, 30000, 12000, 5000, 7000, 'partially_paid')`,
    [declaration.insertId, businessId, branchId, partnerId]
  );

  // Employee: Jan salary paid net 45,000, Feb pending net 40,000,
  // advance 10,000 deducted Feb, advance 7,000 pending.
  const employee = await query(
    `INSERT INTO employees (business_id, branch_id, full_name, designation, monthly_salary, joining_date, status)
     VALUES (?, ?, 'Ledger Employee', 'Sales Staff', 50000, '2025-01-01', 'active')`,
    [businessId, branchId]
  );
  employeeId = employee.insertId;
  await query(
    `INSERT INTO employee_salaries (business_id, branch_id, employee_id, salary_month, base_salary,
       bonus, advance_deduction, computed_salary, deductions, net_salary, payment_method,
       payment_date, status, created_by)
     VALUES (?, ?, ?, '2026-01', 50000, 5000, 5000, 55000, 5000, 45000, 'cash', '2026-01-31', 'paid', ?),
            (?, ?, ?, '2026-02', 50000, 0, 10000, 50000, 0, 40000, 'cash', '2026-02-28', 'pending', ?)`,
    [businessId, branchId, employeeId, adminId, businessId, branchId, employeeId, adminId]
  );
  await query(
    `INSERT INTO employee_advances (business_id, branch_id, employee_id, amount, advance_date, status, deducted_in_month, created_by)
     VALUES (?, ?, ?, 10000, '2026-01-10', 'deducted', '2026-02', ?),
            (?, ?, ?, 7000, '2026-02-15', 'pending', NULL, ?)`,
    [businessId, branchId, employeeId, adminId, businessId, branchId, employeeId, adminId]
  );
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test("party: both-type sections never netted, previous balance, advance separate", async () => {
  const all = await api(`/reports/ledgers/party/data?entityId=${partyId}&branchId=${branchId}`);
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(section(all.data, "receivable").closingBalance, 3500);
  assert.equal(section(all.data, "payable").closingBalance, 2500);
  assert.equal(all.data.summary.advanceBalance, 700);

  const feb = await api(`/reports/ledgers/party/data?entityId=${partyId}&branchId=${branchId}&from=2026-02-01&to=2026-02-28`);
  assert.equal(section(feb.data, "receivable").previousBalance, 4500);
  assert.equal(section(feb.data, "receivable").closingBalance, 3500);
  assert.equal(section(feb.data, "receivable").rows.length, 1);
  assert.equal(section(feb.data, "payable").previousBalance, 4000);
  assert.equal(section(feb.data, "payable").closingBalance, 2500);
});

test("party: manager own-branch only, no branch labels; admin all includes branch two", async () => {
  const manager = await api(`/reports/ledgers/party/data?entityId=${partyId}`, tokens.manager);
  assert.equal(manager.status, 200, JSON.stringify(manager.data));
  assert.equal(section(manager.data, "receivable").closingBalance, 3500, "branch two sale excluded");
  assert.equal(manager.data.branchId, null);
  for (const entry of manager.data.sections) {
    for (const row of entry.rows) assert.equal(row.branchName, undefined);
  }
  const adminAll = await api(`/reports/ledgers/party/data?entityId=${partyId}`);
  assert.equal(section(adminAll.data, "receivable").closingBalance, 4499, "999 branch two sale included");
});

test("partner: capital/current/dividend sections reconcile to equity", async () => {
  const result = await api(`/reports/ledgers/partner/data?entityId=${partnerId}&branchId=${branchId}`);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(section(result.data, "capital").closingBalance, 120000);
  assert.equal(section(result.data, "current_profit").closingBalance, 20000);
  assert.equal(section(result.data, "dividend_payable").closingBalance, 7000);
  assert.equal(result.data.summary.netPartnerEquity, 140000);
  assert.equal(result.data.summary.equity.capitalAccount, 120000);
  assert.equal(result.data.summary.equity.currentProfitAccount, 20000);
  assert.equal(result.data.summary.equity.dividendPayable, 7000);

  const feb = await api(`/reports/ledgers/partner/data?entityId=${partnerId}&branchId=${branchId}&from=2026-02-01`);
  assert.equal(section(feb.data, "capital").previousBalance, 120000);
  assert.equal(section(feb.data, "current_profit").previousBalance, 5000);
  assert.equal(section(feb.data, "dividend_payable").previousBalance, 0);
});

test("employee: salary payable and advance receivable separate, previous balance", async () => {
  const result = await api(`/reports/ledgers/employee/data?entityId=${employeeId}`, tokens.manager);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(section(result.data, "salary_payable").closingBalance, 40000);
  assert.equal(section(result.data, "advance_receivable").closingBalance, 7000);
  assert.equal(result.data.summary.unpaidSalary, 40000);
  assert.equal(result.data.summary.pendingAdvance, 7000);

  const feb = await api(`/reports/ledgers/employee/data?entityId=${employeeId}&from=2026-02-01`, tokens.manager);
  assert.equal(section(feb.data, "salary_payable").previousBalance, 0);
  assert.equal(section(feb.data, "advance_receivable").previousBalance, 10000);
  assert.equal(section(feb.data, "advance_receivable").closingBalance, 7000);
});

test("gate: partner Company-Admin only, cashier blocked, bad input refused", async () => {
  assert.equal((await api(`/reports/ledgers/partner/data?entityId=${partnerId}`, tokens.manager)).status, 403);
  assert.equal((await api(`/reports/ledgers/party/data?entityId=${partyId}`, tokens.cashier)).status, 403);
  assert.equal((await api("/reports/ledgers/receivables/data", tokens.manager)).status, 200, "batch 3 live data");
  assert.equal((await api(`/reports/ledgers/party/data?entityId=${partyId}&from=2026-13-01`)).status, 400);
  assert.equal((await api("/reports/ledgers/party/data?entityId=999999999")).status, 400);
  const entities = await api("/reports/ledgers/employee/data", tokens.manager);
  assert.equal(entities.status, 200);
  assert.ok(entities.data.entities.some((entity) => Number(entity.id) === Number(employeeId)));
  assert.equal(entities.data.selectedEntity, null);
});

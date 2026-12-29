import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { computeBalanceSheet } from "../src/services/balanceSheet.js";
import { getAccountBalance } from "../src/services/partnerEquity.js";

// Ledgers Batch 2 DB acceptance: Cash / Bank real rows from the shared
// account-flow definition, previous/running balance, sections per
// non-cash account never netted, reconciliation to Balance Sheet heads
// and getAccountBalance, per-ledger gate, branch scope.
// Disposable MySQL with schema+migrations loaded, then:
//   node --test --test-force-exit --test-concurrency=1 tests/ledgers_batch2_db.test.js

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
    [`Ledger2 Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "employees", "admin", "partner_shares"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Ledger2 Biz ${ts}`, `L2B_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Ledger Branch', ?, 'Addr')", [businessId, `L2-01-${ts}`]);
  branchId = br.insertId;
  const br2 = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Ledger Branch Two', ?, 'Addr')", [businessId, `L2-02-${ts}`]);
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
      [businessId, branch, role.id, `Ledger2 ${key}`, `ledger2_${key}_${ts}@test.local`, hash]
    );
    if (key === "admin") adminId = user.insertId;
    tokens[key] = jwt.sign({ userId: user.insertId, businessId, branchId: branch, roleName }, env.jwtSecret, { expiresIn: "1h" });
  }

  const party = await query(
    "INSERT INTO parties (business_id, branch_id, party_type, name, phone) VALUES (?, ?, 'both', 'Ledger2 Party', '03001110003')",
    [businessId, branchId]
  );
  const partyId = party.insertId;

  // Opening: cash 10,000 + bank 50,000 (branch 1), cash 999 (branch 2).
  await query(
    `INSERT INTO account_opening_balances (business_id, branch_id, account, opening_amount, balance_date, created_by)
     VALUES (?, ?, 'cash', 10000, '2026-01-01', ?), (?, ?, 'bank_transfer', 50000, '2026-01-01', ?),
            (?, ?, 'cash', 999, '2026-01-01', ?)`,
    [businessId, branchId, adminId, businessId, branchId, adminId, businessId, branch2Id, adminId]
  );

  const sale = await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-10', 3000, 3000, 0, ?)`,
    [`SAL-L2-${ts}`, branchId, partyId, adminId]
  );
  const voidSale = await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, total_amount,
       paid_amount, balance_amount, is_deleted, created_by)
     VALUES (?, ?, ?, '2026-01-11', 7777, 7777, 0, 1, ?)`,
    [`SAL-L2-VOID-${ts}`, branchId, partyId, adminId]
  );
  const purchase = await query(
    `INSERT INTO purchase_orders (invoice_number, branch_id, vendor_id, purchase_date, total_amount,
       paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-12', 20000, 20000, 0, ?)`,
    [`PUR-L2-${ts}`, branchId, partyId, adminId]
  );

  // Payments: cash in 3,000 (Jan), bank out 20,000, legacy method 'bank'
  // with no account in 5,000, Feb cash in 1,000; excluded: reversed,
  // advance application, voided-sale payment.
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id,
       party_id, payment_method, account, amount, applied_amount, payment_date, created_by)
     VALUES (?, 'sale', ?, 'in', ?, ?, 'cash', 'cash', 3000, 3000, '2026-01-10', ?),
            (?, 'purchase', ?, 'out', ?, ?, 'bank_transfer', 'bank_transfer', 20000, 20000, '2026-01-12', ?),
            (?, 'sale', ?, 'in', ?, ?, 'bank', NULL, 5000, 5000, '2026-01-13', ?),
            (?, 'sale', ?, 'in', ?, ?, 'cash', 'cash', 1000, 1000, '2026-02-03', ?)`,
    [`PAY-L2-1-${ts}`, sale.insertId, branchId, partyId, adminId,
     `PAY-L2-2-${ts}`, purchase.insertId, branchId, partyId, adminId,
     `PAY-L2-3-${ts}`, sale.insertId, branchId, partyId, adminId,
     `PAY-L2-4-${ts}`, sale.insertId, branchId, partyId, adminId]
  );
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id,
       party_id, payment_method, account, amount, applied_amount, payment_date, status, voucher_kind, created_by)
     VALUES (?, 'sale', ?, 'in', ?, ?, 'cash', 'cash', 4444, 4444, '2026-01-14', 'reversed', 'payment', ?),
            (?, 'sale', ?, 'in', ?, ?, 'cash', 'cash', 5555, 5555, '2026-01-15', 'posted', 'advance_application', ?),
            (?, 'sale', ?, 'in', ?, ?, 'cash', 'cash', 7777, 7777, '2026-01-11', 'posted', 'payment', ?)`,
    [`PAY-L2-REV-${ts}`, sale.insertId, branchId, partyId, adminId,
     `PAY-L2-ADV-${ts}`, sale.insertId, branchId, partyId, adminId,
     `PAY-L2-VOID-${ts}`, voidSale.insertId, branchId, partyId, adminId]
  );

  // Expenses: salary cash 4,000, wallet 700.
  await query(
    `INSERT INTO expenses (branch_id, category, title, expense_date, amount, payment_method, account, created_by)
     VALUES (?, 'salary', 'Salary January', '2026-01-31', 4000, 'cash', 'cash', ?),
            (?, 'misc', 'Internet bill', '2026-01-20', 700, 'wallet', NULL, ?)`,
    [branchId, adminId, branchId, adminId]
  );

  // Partner: capital in Bank 100,000, dividend paid Cash 2,000.
  const partner = await query(
    "INSERT INTO partners (business_id, name, phone, is_active) VALUES (?, 'Ledger2 Partner', '03001110004', 1)",
    [businessId]
  );
  await query(
    `INSERT INTO partner_transactions (business_id, branch_id, partner_id, transaction_type, direction,
       amount, payment_method, account, transaction_date, voucher_number, created_by)
     VALUES (?, ?, ?, 'capital_injection', 'in', 100000, 'bank_transfer', 'bank_transfer', '2026-01-05', ?, ?),
            (?, ?, ?, 'dividend_payout', 'out', 2000, 'cash', 'cash', '2026-01-25', ?, ?)`,
    [businessId, branchId, partner.insertId, `CAP-L2-${ts}`, adminId,
     businessId, branchId, partner.insertId, `DIV-L2-${ts}`, adminId]
  );

  // Salary advance pending 1,500 (cash out); repair advance 800,
  // delivered refund 300 (cash).
  const employee = await query(
    `INSERT INTO employees (business_id, branch_id, full_name, designation, monthly_salary, joining_date, status)
     VALUES (?, ?, 'Ledger2 Employee', 'Sales Staff', 50000, '2025-01-01', 'active')`,
    [businessId, branchId]
  );
  await query(
    `INSERT INTO employee_advances (business_id, branch_id, employee_id, amount, advance_date, status, created_by)
     VALUES (?, ?, ?, 1500, '2026-01-18', 'pending', ?)`,
    [businessId, branchId, employee.insertId, adminId]
  );
  await query(
    `INSERT INTO repair_tickets (business_id, branch_id, ticket_number, customer_name, customer_phone,
       model_name, imei, issue_description, received_date, delivered_date, actual_cost,
       advance_paid, refund_amount, status)
     VALUES (?, ?, ?, 'Repair Cust', '03001110005', 'Model X', ?, 'Screen', '2026-01-22', '2026-01-24', 500, 800, 300, 'delivered')`,
    [businessId, branchId, `REP-L2-${ts}`, `IMEI-L2-${ts}`]
  );
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// Cash branch 1: 10,000 + 3,000 + 1,000 - 4,000 - 2,000 - 1,500 + 800 - 300
// = 7,000. Bank: 50,000 - 20,000 + 5,000 + 100,000 = 135,000.
// Mobile Wallet: -700. Bank ledger total: 134,300.
test("cash: shared flows, previous balance, excluded rows absent", async () => {
  const all = await api(`/reports/ledgers/cash/data?branchId=${branchId}`);
  assert.equal(all.status, 200, JSON.stringify(all.data));
  const cash = section(all.data, "cash");
  assert.equal(cash.closingBalance, 7000);
  assert.equal(all.data.summary.closingBalance, 7000);
  const docs = cash.rows.map((row) => row.document);
  assert.ok(!docs.some((doc) => String(doc).includes("REV")), "reversed excluded");
  assert.ok(!docs.some((doc) => String(doc).includes("ADV")), "advance application excluded");
  assert.ok(!docs.some((doc) => String(doc).includes("VOID")), "voided sale payment excluded");
  assert.ok(cash.rows.some((row) => /Salary Advance/.test(row.description)));
  assert.ok(cash.rows.some((row) => /Repair Advance Received/.test(row.description)));
  assert.ok(cash.rows.some((row) => /Repair Refund/.test(row.description)));

  const feb = await api(`/reports/ledgers/cash/data?branchId=${branchId}&from=2026-02-01&to=2026-02-28`);
  assert.equal(section(feb.data, "cash").previousBalance, 6000);
  assert.equal(section(feb.data, "cash").closingBalance, 7000);
  assert.equal(section(feb.data, "cash").rows.length, 1);
  assert.equal(feb.data.summary.totalIn, 1000);
  assert.equal(feb.data.summary.totalOut, 0);
});

test("bank: per-account sections never netted, legacy bank/wallet normalised", async () => {
  const all = await api(`/reports/ledgers/bank/data?branchId=${branchId}`);
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(section(all.data, "bank_transfer").label, "Bank");
  assert.equal(section(all.data, "bank_transfer").closingBalance, 135000);
  assert.equal(section(all.data, "mobile_wallet").closingBalance, -700);
  assert.equal(all.data.summary.closingBalance, 134300);
  assert.ok(section(all.data, "bank_transfer").rows
    .some((row) => row.debit === 5000 && row.account === "Bank"), "legacy bank method lands in Bank");

  const feb = await api(`/reports/ledgers/bank/data?branchId=${branchId}&from=2026-02-01`);
  assert.equal(section(feb.data, "bank_transfer").previousBalance, 135000);
  assert.equal(section(feb.data, "mobile_wallet").previousBalance, -700);
});

test("reconcile: ledger closing = Balance Sheet accounts = getAccountBalance", async () => {
  const sheet = await computeBalanceSheet(businessId, branchId, "2026-12-31");
  const byAccount = Object.fromEntries(sheet.accounts.map((row) => [row.account, row.balance]));
  assert.equal(byAccount.cash, 7000);
  assert.equal(byAccount.bank_transfer, 135000);
  assert.equal(byAccount.mobile_wallet, -700);
  assert.equal(await getAccountBalance(businessId, branchId, "cash"), 7000);
  assert.equal(await getAccountBalance(businessId, branchId, "bank"), 135000);
  assert.equal(await getAccountBalance(businessId, branchId, "wallet"), -700);
});

test("scope/gate: manager own branch no labels, admin all branches, cashier blocked", async () => {
  const manager = await api("/reports/ledgers/cash/data", tokens.manager);
  assert.equal(manager.status, 200, JSON.stringify(manager.data));
  assert.equal(section(manager.data, "cash").closingBalance, 7000, "branch two opening excluded");
  assert.equal(manager.data.branchId, null);
  for (const entry of manager.data.sections) {
    for (const row of entry.rows) assert.equal(row.branchName, undefined);
  }
  const managerBank = await api("/reports/ledgers/bank/data", tokens.manager);
  assert.equal(managerBank.status, 200, JSON.stringify(managerBank.data));
  assert.equal(managerBank.data.summary.closingBalance, 134300);

  const adminAll = await api("/reports/ledgers/cash/data");
  assert.equal(section(adminAll.data, "cash").closingBalance, 7999, "999 branch two opening included");

  assert.equal((await api("/reports/ledgers/cash/data", tokens.cashier)).status, 403);
  assert.equal((await api("/reports/ledgers/bank/data", tokens.cashier)).status, 403);
  assert.equal((await api("/reports/ledgers/receivables/data")).status, 200, "batch 3 live data");
  assert.equal((await api("/reports/ledgers/cash/data?from=2026-02-01&to=2026-01-01")).status, 400);
});

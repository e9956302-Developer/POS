import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { migrateBalanceSheet } from "../src/db/migrateBalanceSheet.js";

// DB-backed Balance Sheet tests (owner-approved defaults, 27 Dec 2026).
// Coherent seeded scenario must balance exactly: Assets = Liabilities +
// Equity, with customer advance liability / supplier advance asset gross,
// unpaid salary liability, salary advance asset, salary cost gross+bonus
// (advance not a cost), opening balance per cash/bank account.
// Requires disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/balance_sheet_db.test.js

let server, baseUrl, adminToken, managerToken, cashierToken;
let bizId, branch1, branch2, managerId;
const ts = Date.now().toString().slice(-6);

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

function lineAmount(sheet, section, key) {
  return sheet.sections[section].lines.find((l) => l.key === key)?.amount;
}

before(async () => {
  await migrateBalanceSheet();
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });

  const roleId = async (name) => (await query("SELECT id FROM roles WHERE name = ?", [name]))[0].id;
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`BS Biz ${ts}`, `BSB_${ts}`]);
  bizId = biz.insertId;
  const br1 = await query("INSERT INTO branches (business_id, name, code) VALUES (?, 'Main', ?)", [bizId, `BS-01-${ts}`]);
  const br2 = await query("INSERT INTO branches (business_id, name, code) VALUES (?, 'Second', ?)", [bizId, `BS-02-${ts}`]);
  branch1 = br1.insertId;
  branch2 = br2.insertId;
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
  const admin = await mkUser("business_super_admin", null, "BS Admin");
  const manager = await mkUser("manager", branch1, "BS Manager");
  const cashier = await mkUser("cashier", branch1, "BS Cashier");
  adminToken = admin.token;
  managerToken = manager.token;
  managerId = manager.id;
  cashierToken = cashier.token;
  const adminId = admin.id;

  // Opening position (1 Dec 2025): cash 100k + bank 50k, stock 30k,
  // opening receivable 20k, opening payable 15k. Branch 2: cash 10k.
  await query(
    `INSERT INTO account_opening_balances (business_id, branch_id, account, opening_amount, balance_date, created_by)
     VALUES (?, ?, 'cash', 100000, '2025-12-01', ?), (?, ?, 'bank_transfer', 50000, '2025-12-01', ?),
            (?, ?, 'cash', 10000, '2025-12-01', ?)`,
    [bizId, branch1, adminId, bizId, branch1, adminId, bizId, branch2, adminId]
  );
  const customer = await query(
    `INSERT INTO parties (business_id, branch_id, party_type, name, opening_balance, opening_balance_type, opening_balance_date)
     VALUES (?, ?, 'customer', 'Opening Customer', 20000, 'receivable', '2025-12-01')`,
    [bizId, branch1]
  );
  const vendor = await query(
    `INSERT INTO parties (business_id, branch_id, party_type, name, opening_balance, opening_balance_type, opening_balance_date)
     VALUES (?, ?, 'vendor', 'Opening Vendor', 15000, 'payable', '2025-12-01')`,
    [bizId, branch1]
  );
  const product = await query(
    `INSERT INTO products (business_id, branch_id, name, item_type, cost_price, sale_price, opening_stock_quantity, opening_cost_price)
     VALUES (?, ?, 'BS Accessory', 'accessory', 3000, 4000, 10, 3000)`,
    [bizId, branch1]
  );
  // After January purchase (+20) and sale (-20): 10 left at avg 3,000.
  await query(
    "INSERT INTO product_stocks (business_id, branch_id, product_id, quantity, avg_cost) VALUES (?, ?, ?, 10, 3000)",
    [bizId, branch1, product.insertId]
  );

  // Partner capital injection 40k cash.
  const partner = await query(
    "INSERT INTO partners (business_id, name, is_active) VALUES (?, 'BS Partner', 1)", [bizId]
  );
  await query(
    `INSERT INTO partner_transactions
       (business_id, branch_id, partner_id, transaction_type, direction, amount, payment_method, account, transaction_date, voucher_number, created_by)
     VALUES (?, ?, ?, 'capital_injection', 'in', 40000, 'cash', 'cash', '2026-01-05', ?, ?)`,
    [bizId, branch1, partner.insertId, `BS-CAP-${ts}`, adminId]
  );

  // Purchase 60k, paid 25k cash, payable 35k.
  const purchase = await query(
    `INSERT INTO purchase_orders (invoice_number, branch_id, vendor_id, purchase_date, subtotal, total_amount, paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-06', 60000, 60000, 25000, 35000, ?)`,
    [`BS-PO-${ts}`, branch1, vendor.insertId, adminId]
  );
  await query(
    `INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity, unit_cost, landed_unit_cost)
     VALUES (?, ?, 20, 3000, 3000)`,
    [purchase.insertId, product.insertId]
  );
  await query(
    `INSERT INTO payables (purchase_order_id, party_id, branch_id, total_amount, paid_amount, balance_amount, status)
     VALUES (?, ?, ?, 60000, 25000, 35000, 'partial')`,
    [purchase.insertId, vendor.insertId, branch1]
  );
  await query(
    `INSERT INTO payments (reference_type, reference_id, direction, branch_id, party_id, payment_method, account, amount, payment_date, created_by)
     VALUES ('purchase', ?, 'out', ?, ?, 'cash', 'cash', 25000, '2026-01-06', ?)`,
    [purchase.insertId, branch1, vendor.insertId, adminId]
  );

  // Sale 80k (COGS 60k), paid 50k cash, receivable 30k.
  const sale = await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, payment_method, subtotal, total_amount, paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-07', 'cash', 80000, 80000, 50000, 30000, ?)`,
    [`BS-SO-${ts}`, branch1, customer.insertId, adminId]
  );
  await query(
    `INSERT INTO sale_order_items (sale_order_id, product_id, quantity, unit_price, unit_cost)
     VALUES (?, ?, 20, 4000, 3000)`,
    [sale.insertId, product.insertId]
  );
  await query(
    `INSERT INTO receivables (sale_order_id, party_id, branch_id, total_amount, paid_amount, balance_amount, status)
     VALUES (?, ?, ?, 80000, 50000, 30000, 'partial')`,
    [sale.insertId, customer.insertId, branch1]
  );
  await query(
    `INSERT INTO payments (reference_type, reference_id, direction, branch_id, party_id, payment_method, account, amount, payment_date, created_by)
     VALUES ('sale', ?, 'in', ?, ?, 'cash', 'cash', 50000, '2026-01-07', ?)`,
    [sale.insertId, branch1, customer.insertId, adminId]
  );

  // Gross party advances: customer 10k in (liability), supplier 5k out (asset).
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id, party_id, payment_method, account, amount, applied_amount, advance_amount, payment_date, created_by)
     VALUES (?, 'party', ?, 'in', ?, ?, 'cash', 'cash', 10000, 0, 10000, '2026-01-08', ?),
            (?, 'party', ?, 'out', ?, ?, 'cash', 'cash', 5000, 0, 5000, '2026-01-08', ?)`,
    [`BS-REC-${ts}`, customer.insertId, branch1, customer.insertId, adminId,
     `BS-PAY-${ts}`, vendor.insertId, branch1, vendor.insertId, adminId]
  );

  // Utility expense 2k cash.
  await query(
    `INSERT INTO expenses (branch_id, category, title, expense_date, amount, payment_method, account, created_by)
     VALUES (?, 'utility_bill', 'BS Utility', '2026-01-09', 2000, 'cash', 'cash', ?)`,
    [branch1, adminId]
  );

  // Salary: advance 3k granted, then base 10k + bonus 1k, advance deducted
  // 3k, net 8k paid and recorded as salary expense.
  const employee1 = await query(
    `INSERT INTO employees (business_id, branch_id, full_name, monthly_salary, joining_date, status)
     VALUES (?, ?, 'BS Employee One', 10000, '2025-12-01', 'active')`,
    [bizId, branch1]
  );
  await query(
    `INSERT INTO employee_advances (business_id, branch_id, employee_id, amount, advance_date, status, deducted_in_month, created_by)
     VALUES (?, ?, ?, 3000, '2026-01-10', 'deducted', '2026-01', ?)`,
    [bizId, branch1, employee1.insertId, adminId]
  );
  await query(
    `INSERT INTO employee_salaries
       (business_id, branch_id, employee_id, salary_month, base_salary, bonus, advance_deduction, computed_salary, deductions, net_salary, payment_method, payment_date, status, created_by)
     VALUES (?, ?, ?, '2026-01', 10000, 1000, 3000, 8000, 0, 8000, 'cash', '2026-01-31', 'paid', ?)`,
    [bizId, branch1, employee1.insertId, adminId]
  );
  await query(
    `INSERT INTO expenses (branch_id, category, title, expense_date, amount, created_by)
     VALUES (?, 'salary', 'Salary - BS Employee One (2026-01)', '2026-01-31', 8000, ?)`,
    [branch1, adminId]
  );

  // Dividend: profit 7k allocated, 4k declared, 1.5k paid, payable 2.5k.
  const declaration = await query(
    `INSERT INTO dividend_declarations
       (business_id, branch_id, declaration_number, declaration_type, period_start, period_end, net_profit, total_declared, status, declared_by, created_at)
     VALUES (?, ?, ?, 'dividend', '2026-01-01', '2026-01-31', 7000, 4000, 'partially_disbursed', ?, '2026-01-20 10:00:00')`,
    [bizId, branch1, `BS-DIV-${ts}`, adminId]
  );
  const declLine = await query(
    `INSERT INTO dividend_declaration_lines
       (declaration_id, business_id, branch_id, partner_id, share_percentage, allocated_amount, declared_amount, paid_amount, remaining_payable, status)
     VALUES (?, ?, ?, ?, 100, 7000, 4000, 1500, 2500, 'partially_paid')`,
    [declaration.insertId, bizId, branch1, partner.insertId]
  );
  const payout = await query(
    `INSERT INTO partner_transactions
       (business_id, branch_id, partner_id, transaction_type, direction, amount, payment_method, account, transaction_date, voucher_number, created_by)
     VALUES (?, ?, ?, 'dividend_payout', 'out', 1500, 'cash', 'cash', '2026-01-21', ?, ?)`,
    [bizId, branch1, partner.insertId, `BS-DPAY-${ts}`, adminId]
  );
  await query(
    `INSERT INTO dividend_payout_allocations
       (business_id, partner_transaction_id, declaration_id, declaration_line_id, partner_id, allocated_amount)
     VALUES (?, ?, ?, ?, ?, 1500)`,
    [bizId, payout.insertId, declaration.insertId, declLine.insertId, partner.insertId]
  );

  // Branch 2: salary advance 2k pending (asset), unpaid salary 6k (liability).
  const employee2 = await query(
    `INSERT INTO employees (business_id, branch_id, full_name, monthly_salary, joining_date, status)
     VALUES (?, ?, 'BS Employee Two', 6000, '2025-12-01', 'active')`,
    [bizId, branch2]
  );
  await query(
    `INSERT INTO employee_advances (business_id, branch_id, employee_id, amount, advance_date, status, created_by)
     VALUES (?, ?, ?, 2000, '2026-01-10', 'pending', ?)`,
    [bizId, branch2, employee2.insertId, adminId]
  );
  await query(
    `INSERT INTO employee_salaries
       (business_id, branch_id, employee_id, salary_month, base_salary, bonus, advance_deduction, computed_salary, deductions, net_salary, payment_method, payment_date, status, created_by)
     VALUES (?, ?, ?, '2026-01', 6000, 0, 0, 6000, 0, 6000, 'cash', '2026-01-31', 'pending', ?)`,
    [bizId, branch2, employee2.insertId, adminId]
  );
});

after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
  await pool.end();
});

test("branch balance sheet balances exactly with approved defaults", async () => {
  const r = await api(
    `/reports/balance-sheet?branchId=${branch1}&asOf=2026-01-31&comparisonDate=2025-12-31`,
    { token: adminToken }
  );
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sheet = r.data;
  assert.equal(sheet.showBranchLabel, true);
  assert.equal(sheet.branch.id, branch1);
  // Assets: cash 155.5k + bank 50k, inventory 30k, receivables 50k,
  // supplier advances 5k, salary advances 0.
  assert.equal(lineAmount(sheet, "assets", "cash_and_bank"), 205500);
  assert.equal(lineAmount(sheet, "assets", "inventory"), 30000);
  assert.equal(lineAmount(sheet, "assets", "receivables"), 50000);
  assert.equal(lineAmount(sheet, "assets", "supplier_advances"), 5000);
  assert.equal(lineAmount(sheet, "assets", "salary_advances"), 0);
  assert.equal(sheet.totals.assets, 290500);
  // Liabilities: payables 50k, customer advances 10k gross, dividend 2.5k.
  assert.equal(lineAmount(sheet, "liabilities", "payables"), 50000);
  assert.equal(lineAmount(sheet, "liabilities", "customer_advances"), 10000);
  assert.equal(lineAmount(sheet, "liabilities", "dividend_payable"), 2500);
  assert.equal(sheet.totals.liabilities, 62500);
  // Equity: capital 40k, current profit 3k, unallocated 0, opening net 185k.
  assert.equal(lineAmount(sheet, "equity", "partner_capital"), 40000);
  assert.equal(lineAmount(sheet, "equity", "partner_current_profit"), 3000);
  assert.equal(lineAmount(sheet, "equity", "unallocated_retained_profit"), 0);
  assert.equal(lineAmount(sheet, "equity", "opening_balances_net"), 185000);
  assert.equal(sheet.totals.equity, 228000);
  assert.equal(sheet.totals.liabilitiesAndEquity, 290500);
  assert.equal(sheet.totals.difference, 0);
  assert.equal(sheet.totals.balanced, true);
  // Comparison column: opening position only, also balanced.
  assert.equal(sheet.comparison.totals.assets, 200000);
  assert.equal(sheet.comparison.totals.difference, 0);
  const cashLine = sheet.sections.assets.lines.find((l) => l.key === "cash_and_bank");
  assert.equal(cashLine.comparisonAmount, 150000);
  assert.equal(cashLine.change, 55500);
  assert.ok(cashLine.details.some((d) => d.label === "bank_transfer" && d.amount === 50000));
});

test("all-branches and second branch balance exactly", async () => {
  const all = await api("/reports/balance-sheet?branchId=all&asOf=2026-01-31", { token: adminToken });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(all.data.scope, "all");
  assert.equal(all.data.totals.assets, 300500);
  assert.equal(all.data.totals.liabilities, 68500);
  assert.equal(lineAmount(all.data, "liabilities", "unpaid_salary"), 6000);
  assert.equal(lineAmount(all.data, "assets", "salary_advances"), 2000);
  assert.equal(all.data.totals.equity, 232000);
  assert.equal(all.data.totals.difference, 0);

  const second = await api(`/reports/balance-sheet?branchId=${branch2}&asOf=2026-01-31`, { token: adminToken });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.totals.assets, 10000);
  assert.equal(second.data.totals.liabilities, 6000);
  assert.equal(second.data.totals.equity, 4000);
  assert.equal(second.data.totals.difference, 0);
});

test("manager sees own branch only, with no branch label", async () => {
  const own = await api("/reports/balance-sheet?asOf=2026-01-31", { token: managerToken });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal(own.data.showBranchLabel, false);
  assert.equal(own.data.branch, null);
  assert.equal(own.data.totals.assets, 290500);
  assert.equal(own.data.totals.difference, 0);

  const allMeansOwn = await api("/reports/balance-sheet?branchId=all&asOf=2026-01-31", { token: managerToken });
  assert.equal(allMeansOwn.status, 200, JSON.stringify(allMeansOwn.data));
  assert.equal(allMeansOwn.data.totals.assets, 290500);

  const other = await api(`/reports/balance-sheet?branchId=${branch2}&asOf=2026-01-31`, { token: managerToken });
  assert.equal(other.status, 403, JSON.stringify(other.data));
});

test("own permission: cashier and anonymous are refused", async () => {
  const cashier = await api("/reports/balance-sheet?asOf=2026-01-31", { token: cashierToken });
  assert.equal(cashier.status, 403, JSON.stringify(cashier.data));
  const anon = await api("/reports/balance-sheet?asOf=2026-01-31");
  assert.equal(anon.status, 401, JSON.stringify(anon.data));
  const badDate = await api("/reports/balance-sheet?asOf=31-01-2026", { token: adminToken });
  assert.equal(badDate.status, 400, JSON.stringify(badDate.data));
});

test("opening balances: admin sets per account, manager edit is grantable", async () => {
  const list = await api(`/reports/balance-sheet/opening-balances?branchId=${branch1}`, { token: adminToken });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.openingBalances.length, 2);

  const managerList = await api("/reports/balance-sheet/opening-balances", { token: managerToken });
  assert.equal(managerList.status, 200, JSON.stringify(managerList.data));
  assert.equal(managerList.data.showBranchLabel, false);
  assert.ok(managerList.data.openingBalances.every((row) => row.branch_name === undefined));

  // Manager edit is off by default.
  const denied = await api("/reports/balance-sheet/opening-balances", {
    method: "PUT", token: managerToken,
    body: { account: "mobile_wallet", openingAmount: 1000, balanceDate: "2025-12-01" }
  });
  assert.equal(denied.status, 403, JSON.stringify(denied.data));

  // Admin adds branch 2 bank opening 7k; sheet still balances.
  const saved = await api("/reports/balance-sheet/opening-balances", {
    method: "PUT", token: adminToken,
    body: { branchId: branch2, account: "bank", openingAmount: 7000, balanceDate: "2025-12-01", notes: "BS test" }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.ok(saved.data.openingBalances.some((row) => row.account === "bank_transfer" && row.opening_amount === 7000));
  const audit = await query(
    "SELECT COUNT(*) AS c FROM audit_logs WHERE action_type = 'set_account_opening_balance'"
  );
  assert.ok(Number(audit[0].c) >= 1);

  const second = await api(`/reports/balance-sheet?branchId=${branch2}&asOf=2026-01-31`, { token: adminToken });
  assert.equal(second.data.totals.assets, 17000);
  assert.equal(second.data.totals.equity, 11000);
  assert.equal(second.data.totals.difference, 0);

  // Grant manager edit: own branch works, other branch refused.
  await query(
    `INSERT INTO user_permissions (user_id, page_key, action_key, is_allowed)
     VALUES (?, 'reports_balance_sheet', 'edit', 1)
     ON DUPLICATE KEY UPDATE is_allowed = 1`,
    [managerId]
  );
  const managerSaved = await api("/reports/balance-sheet/opening-balances", {
    method: "PUT", token: managerToken,
    body: { account: "mobile_wallet", openingAmount: 1000, balanceDate: "2025-12-01" }
  });
  assert.equal(managerSaved.status, 200, JSON.stringify(managerSaved.data));
  const managerOther = await api("/reports/balance-sheet/opening-balances", {
    method: "PUT", token: managerToken,
    body: { branchId: branch2, account: "cash", openingAmount: 1, balanceDate: "2025-12-01" }
  });
  assert.equal(managerOther.status, 403, JSON.stringify(managerOther.data));

  const own = await api("/reports/balance-sheet?asOf=2026-01-31", { token: managerToken });
  assert.equal(own.data.totals.assets, 291500);
  assert.equal(own.data.totals.difference, 0);
});

test("difference is shown plainly, never plugged", async () => {
  // Cash paid out with no bill, advance, expense or equity counterpart.
  await query(
    `INSERT INTO payments (payment_number, reference_type, direction, branch_id, payment_method, account, amount, applied_amount, advance_amount, payment_date, created_by)
     SELECT ?, 'party', 'out', ?, 'cash', 'cash', 1234, 0, 0, '2026-01-15', id
     FROM users WHERE business_id = ? AND role_id = (SELECT id FROM roles WHERE name = 'business_super_admin') LIMIT 1`,
    [`BS-UNEX-${ts}`, branch1, bizId]
  );
  const r = await api(`/reports/balance-sheet?branchId=${branch1}&asOf=2026-01-31`, { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.totals.difference, -1234);
  assert.equal(r.data.totals.balanced, false);
});

test("every consolidated head drills down and reconciles to its head", async () => {
  const [admin] = await query(
    "SELECT id FROM users WHERE business_id = ? AND role_id = (SELECT id FROM roles WHERE name = 'business_super_admin') LIMIT 1",
    [bizId]
  );
  const [vendor] = await query(
    "SELECT id FROM parties WHERE business_id = ? AND name = 'Opening Vendor'", [bizId]
  );
  const [customer] = await query(
    "SELECT id FROM parties WHERE business_id = ? AND name = 'Opening Customer'", [bizId]
  );
  const [purchase] = await query(
    "SELECT id FROM purchase_orders WHERE invoice_number = ?", [`BS-PO-${ts}`]
  );

  // Handset in stock, delivered repair with balance due, repair advance
  // held, sales tax collected, and an advance-application anomaly.
  const model = await query(
    "INSERT INTO mobile_models (business_id, company, model_name, variant) VALUES (?, 'BSBrand', 'BSModel', '128GB')",
    [bizId]
  );
  await query(
    `INSERT INTO mobile_units (business_id, imei, model_id, branch_id, current_status, purchase_order_id, cost_price)
     VALUES (?, ?, ?, ?, 'in_stock', ?, 7000)`,
    [bizId, `BSIMEI${ts}`, model.insertId, branch1, purchase.id]
  );
  await query(
    `INSERT INTO repair_tickets
       (business_id, branch_id, ticket_number, customer_name, model_name, issue_description,
        actual_cost, advance_paid, refund_amount, status, received_date, delivered_date, created_by)
     VALUES (?, ?, ?, 'Repair Customer', 'BSModel', 'Screen', 10000, 3000, 1000, 'delivered', '2026-01-10', '2026-01-15', ?),
            (?, ?, ?, 'Held Customer', 'BSModel', 'Battery', 5000, 2000, 0, 'received', '2026-01-12', NULL, ?)`,
    [bizId, branch1, `BS-REP-DUE-${ts}`, admin.id,
     bizId, branch1, `BS-REP-HELD-${ts}`, admin.id]
  );
  await query(
    `INSERT INTO sale_orders (invoice_number, branch_id, customer_id, sale_date, payment_method,
                              subtotal, tax_amount, total_amount, paid_amount, balance_amount, created_by)
     VALUES (?, ?, ?, '2026-01-16', 'cash', 100, 900, 1000, 1000, 0, ?)`,
    [`BS-TAX-${ts}`, branch1, customer.id, admin.id]
  );
  await query(
    `INSERT INTO payments (payment_number, reference_type, reference_id, direction, branch_id, party_id,
                           payment_method, account, amount, applied_amount, advance_amount,
                           voucher_kind, payment_date, created_by)
     VALUES (?, 'party', ?, 'out', ?, ?, 'cash', 'cash', 6000, 6000, 0,
             'advance_application', '2026-01-17', ?)`,
    [`BS-ADV-APP-${ts}`, vendor.id, branch1, vendor.id, admin.id]
  );

  const lines = [
    "cash_and_bank", "inventory", "receivables", "supplier_advances",
    "salary_advances", "repair_balance_due", "payables", "customer_advances",
    "dividend_payable", "unpaid_salary", "repair_advances_held",
    "sales_tax_payable", "partner_capital", "partner_current_profit",
    "unallocated_retained_profit", "opening_balances_net"
  ];
  const details = {};
  for (const line of lines) {
    const r = await api(
      `/reports/balance-sheet/details?line=${line}&branchId=${branch1}&asOf=2026-01-31&comparisonDate=2025-12-31&pageSize=500`,
      { token: adminToken }
    );
    assert.equal(r.status, 200, `${line}: ${JSON.stringify(r.data)}`);
    assert.ok(Array.isArray(r.data.columns) && r.data.columns.length, `${line} columns`);
    assert.equal(
      Math.round((r.data.detailTotal + r.data.reconciliationDifference) * 100) / 100,
      r.data.headAmount, `${line} detail total reconciles to head`
    );
    assert.equal(
      Math.round((r.data.comparisonDetailTotal + r.data.comparisonReconciliationDifference) * 100) / 100,
      r.data.comparisonHeadAmount, `${line} comparison detail reconciles`
    );
    details[line] = r.data;
  }

  assert.equal(details.repair_balance_due.headAmount, 6000);
  assert.equal(details.repair_balance_due.rows[0].fields.ticket, `BS-REP-DUE-${ts}`);
  assert.equal(details.repair_advances_held.headAmount, 2000);
  assert.equal(details.sales_tax_payable.headAmount, 900);
  assert.match(details.sales_tax_payable.note, /remittances.*not tracked/i);
  assert.ok(details.inventory.rows.some(
    (row) => row.amount === 7000 && row.itemHistory?.kind === "model"
  ));
  // Applied 6,000 against 5,000 taken: anomaly row shown, head excludes it,
  // and the 1,000 gap is the plain reconciliation difference.
  assert.equal(details.supplier_advances.headAmount, 0);
  assert.equal(details.supplier_advances.detailTotal, -1000);
  assert.equal(details.supplier_advances.reconciliationDifference, 1000);
  assert.match(details.supplier_advances.rows[0].fields.status, /Anomaly/);
  assert.ok(details.dividend_payable.rows[0].fields.events.includes("BS-DIV-"));
  assert.ok(details.opening_balances_net.rows.some(
    (row) => row.fields.component === "Opening receivables" && row.amount === 20000
  ));

  // Search, sorting and pagination are server-side.
  const searched = await api(
    `/reports/balance-sheet/details?line=receivables&branchId=${branch1}&asOf=2026-01-31&search=Opening&pageSize=1&sort=amount&direction=asc`,
    { token: adminToken }
  );
  assert.equal(searched.status, 200, JSON.stringify(searched.data));
  assert.equal(searched.data.rows.length, 1);
  assert.ok(searched.data.count >= 1);
  assert.match(searched.data.rows[0].label, /Opening/);
  const paged = await api(
    `/reports/balance-sheet/details?line=receivables&branchId=${branch1}&asOf=2026-01-31&pageSize=1&page=2&sort=amount&direction=asc`,
    { token: adminToken }
  );
  assert.equal(paged.data.page, 2);
  assert.ok(paged.data.count >= 2);
  assert.ok(paged.data.rows[0].amount >= searched.data.rows[0].amount);

  // Staff scope: own branch, no branch column/field; other branch refused.
  const managerDetail = await api(
    "/reports/balance-sheet/details?line=cash_and_bank&asOf=2026-01-31",
    { token: managerToken }
  );
  assert.equal(managerDetail.status, 200, JSON.stringify(managerDetail.data));
  assert.equal(managerDetail.data.showBranchLabel, false);
  assert.ok(!managerDetail.data.columns.some((column) => column.key === "branch"));
  assert.ok(managerDetail.data.rows.every((row) => !("branch" in row.fields)));
  const managerOther = await api(
    `/reports/balance-sheet/details?line=cash_and_bank&branchId=${branch2}&asOf=2026-01-31`,
    { token: managerToken }
  );
  assert.equal(managerOther.status, 403, JSON.stringify(managerOther.data));
  const cashierDetail = await api(
    "/reports/balance-sheet/details?line=cash_and_bank&asOf=2026-01-31",
    { token: cashierToken }
  );
  assert.equal(cashierDetail.status, 403, JSON.stringify(cashierDetail.data));
  const anonDetail = await api("/reports/balance-sheet/details?line=cash_and_bank&asOf=2026-01-31");
  assert.equal(anonDetail.status, 401, JSON.stringify(anonDetail.data));
  const badLine = await api(
    "/reports/balance-sheet/details?line=nope&asOf=2026-01-31", { token: adminToken }
  );
  assert.equal(badLine.status, 400, JSON.stringify(badLine.data));
});

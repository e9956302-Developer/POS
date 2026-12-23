import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { resolvePeriod, karachiTodayString } from "../src/utils/period.js";

// F10-F12, F14, F15 (F9 payroll excluded by owner).
test("F14: Karachi month boundary regardless of server timezone", () => {
  // 2026-12-31 19:01 UTC = 2027-01-01 00:01 PKT.
  const now = new Date("2026-12-31T19:01:00Z");
  assert.equal(karachiTodayString(now), "2027-01-01");
  assert.deepEqual(resolvePeriod("this_month", null, null, now), {
    key: "this_month", label: "January 2027", startDate: "2027-01-01", endDate: "2027-01-31"
  });
  // 2026-12-31 18:59 UTC = 23:59 PKT, still December.
  assert.equal(resolvePeriod("this_month", null, null, new Date("2026-12-31T18:59:00Z")).startDate, "2026-12-01");
});

let server, baseUrl, businessId, branchId, adminToken, managerToken, adminUserId, productId, customerId;
const ts = Date.now().toString().slice(-6);
const today = karachiTodayString();

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${body?.__manager ? managerToken : adminToken}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`F10 Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register", "reports", "repairs", "expenses"])]
  );
  businessId = (await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`F10 Biz ${ts}`, `FB_${ts}`])).insertId;
  branchId = (await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'F10 Branch', ?, 'Addr')", [businessId, `FB-A-${ts}`])).insertId;
  await query("INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')", [businessId, branchId, pkg.insertId]);
  const hash = await bcrypt.hash("Pass123!", 8);
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  const user = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, NULL, ?, 'F10 Admin', ?, ?, 1)",
    [businessId, adminRole.id, `f10_admin_${ts}@test.local`, hash]
  );
  adminUserId = user.insertId;
  adminToken = jwt.sign({ userId: user.insertId, businessId, branchId: null, roleName: "business_super_admin" }, env.jwtSecret, { expiresIn: "1h" });
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgr = await query("INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'F10 Mgr', ?, ?, 1)", [businessId, branchId, managerRole.id, `f10_mgr_${ts}@test.local`, hash]);
  managerToken = jwt.sign({ userId: mgr.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });
  productId = (await query(
    "INSERT INTO products (business_id, branch_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, ?, 'F10 Charger', ?, 'accessory', 100, 250, 1)",
    [businessId, branchId, `SKU-F10-${ts}`]
  )).insertId;
  const customer = await api("/parties", { method: "POST", body: { __manager: true, branchId, partyType: "customer", name: "F10 Customer", phone: "03002220003", openingBalance: 0 } });
  assert.equal(customer.status, 201, JSON.stringify(customer.data));
  customerId = customer.data.id;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity, avg_cost, last_purchase_rate) VALUES (?, ?, ?, 10, 100, 100)", [businessId, branchId, productId]);
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

test("F15: discountValue alone applies once; P&L/dashboard/dividend profit agree", async () => {
  const sale = await api("/sales", {
    method: "POST",
    body: {
      __manager: true,
      branchId, customerId, saleDate: today, paymentMethod: "bank_transfer",
      discountType: "fixed", discountValue: 100, paidAmount: 400, dueDate: null,
      items: [{ productId, quantity: 2, unitPrice: 250 }]
    }
  });
  assert.equal(sale.status, 201, JSON.stringify(sale.data));
  const [row] = await query("SELECT subtotal, discount_amount, total_amount, paid_amount FROM sale_orders WHERE id = ?", [sale.data.id]);
  assert.equal(Number(row.discount_amount), 100);
  assert.equal(Number(row.total_amount), 400);

  const pnl = await api(`/reports/pnl?period=custom&startDate=${today}&endDate=${today}&branchId=${branchId}`);
  const dash = await api(`/dashboard/summary?dateFrom=${today}&dateTo=${today}&branchId=${branchId}`);
  const div = await api(`/reports/dividends?period=custom&startDate=${today}&endDate=${today}&branchId=${branchId}`);
  assert.equal(pnl.status, 200); assert.equal(dash.status, 200); assert.equal(div.status, 200);
  // Revenue 500-100=400, COGS 2x100=200, profit 200.
  assert.equal(Number(pnl.data.financials.totalDiscounts), 100);
  assert.equal(Number(pnl.data.financials.netProfit), 200);
  assert.equal(Number(dash.data.profit.netProfit), 200);
  assert.equal(Number(div.data.financials.netProfit), 200);

  // F10: exact due names + stock breakdown foots.
  assert.equal(Number(dash.data.receivables.dueInSelectedPeriod), Number(dash.data.receivables.dueToday));
  assert.equal(Number(dash.data.receivables.overdueBeforeSelectedPeriod), Number(dash.data.receivables.overdue));
  const stock = dash.data.stock;
  assert.equal(Number(stock.accessoryUnits), 8);
  assert.equal(Number(stock.accessoryStockValue), 800);
  assert.equal(Number(stock.stockValue), Number(stock.handsetStockValue) + Number(stock.accessoryStockValue) + Number(stock.inTransitStockValue));
  assert.equal(dash.data.profit.mtd.monthToDate, today);

  // F12: preview distributable is not payable; totals are actuals.
  const d = div.data.dividends;
  assert.equal(Number(d.totalDividendPayable), Number(d.totalExistingDividendPayable));
  assert.equal(Number(d.totalDistributablePreview), Number(d.totalDistributable));
  assert.ok("totalDividendDisbursed" in d && "retainedAfterFullDeclaration" in d);
  assert.equal(div.data.branch.id, branchId);
  assert.equal(div.data.period.startDate, today);
});

test("F11: expenses range returns only selected period rows and total", async () => {
  await query("INSERT INTO expenses (branch_id, category, title, expense_date, amount, payment_method, account, created_by) VALUES (?, 'misc', 'In range', ?, 700, 'cash', 'cash', ?)", [branchId, today, adminUserId]);
  await query("INSERT INTO expenses (branch_id, category, title, expense_date, amount, payment_method, account, created_by) VALUES (?, 'misc', 'Out of range', '2000-01-01', 999, 'cash', 'cash', ?)", [branchId, adminUserId]);
  const res = await api(`/expenses?branchId=${branchId}&from=${today}&to=${today}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const rows = Array.isArray(res.data) ? res.data : res.data.expenses;
  assert.equal(rows.length, 1);
  assert.equal(rows.reduce((s, r) => s + Number(r.amount), 0), 700);
});

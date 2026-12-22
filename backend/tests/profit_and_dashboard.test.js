import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { query } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";

async function makeRequest(server, path, options = {}) {
  const address = server.address();
  const host = address.address === "::" ? "127.0.0.1" : address.address;
  const url = `http://${host}:${address.port}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test("Company Admin Profit Calculation & P&L Suite", async (t) => {
  await runMigrations();
  let server;
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });

  t.after(() => {
    server.close();
  });

  // 1. Fetch Company Admin user
  const [companyAdmin] = await query(
    `SELECT u.*, r.name as role_name 
     FROM users u 
     JOIN roles r ON r.id = u.role_id 
     WHERE r.name IN ('business_super_admin', 'admin') 
     LIMIT 1`
  );
  assert.ok(companyAdmin, "Company admin user should exist");
  const adminToken = jwt.sign({ userId: companyAdmin.id }, env.jwtSecret, { expiresIn: "1h" });

  // 2. Fetch Cashier user
  const [cashier] = await query(
    `SELECT u.*, r.name as role_name 
     FROM users u 
     JOIN roles r ON r.id = u.role_id 
     WHERE r.name = 'cashier' 
     LIMIT 1`
  );
  const cashierToken = cashier ? jwt.sign({ userId: cashier.id }, env.jwtSecret, { expiresIn: "1h" }) : null;

  await t.test("GET /api/dashboard/summary calculates profit metrics for Company Admin", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const res = await makeRequest(server, `/api/dashboard/summary?date=${today}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(res.status, 200);
    assert.ok(res.data.sales, "Should include sales summary");
    assert.ok(res.data.profit, "Company Admin should receive profit calculations");

    const p = res.data.profit;
    assert.equal(typeof p.grossSales, "number");
    assert.equal(typeof p.netTurnover, "number");
    assert.equal(typeof p.totalCogs, "number");
    assert.equal(typeof p.grossProfit, "number");
    assert.equal(typeof p.totalExpenses, "number");
    assert.equal(typeof p.netProfit, "number");
    assert.equal(typeof p.grossMarginPct, "string");
    assert.equal(typeof p.netMarginPct, "string");
    assert.equal(typeof p.isProfitable, "boolean");

    // Verify equation integrity
    assert.equal(p.grossProfit, p.netTurnover - p.totalCogs);
    assert.equal(p.netProfit, p.grossProfit - p.totalExpenses);

    // Verify MTD structure
    assert.ok(p.mtd, "Should include MTD profit metrics");
    assert.equal(typeof p.mtd.grossProfit, "number");
    assert.equal(typeof p.mtd.netProfit, "number");
    assert.equal(p.mtd.grossProfit, p.mtd.netTurnover - p.mtd.totalCogs);
    assert.equal(p.mtd.netProfit, p.mtd.grossProfit - p.mtd.expenses);
  });

  if (cashierToken) {
    await t.test("GET /api/dashboard/summary conceals profit metrics from non-admin cashier staff", async () => {
      const today = new Date().toISOString().slice(0, 10);
      const res = await makeRequest(server, `/api/dashboard/summary?date=${today}`, {
        headers: { Authorization: `Bearer ${cashierToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.data.profit, null, "Cashier should not receive confidential company profit metrics");
    });
  }

  await t.test("GET /api/reports/pnl returns P&L financials; Profit Report endpoint removed", async () => {
    const res = await makeRequest(server, `/api/reports/pnl?period=this_month`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(res.status, 200);
    assert.ok(res.data.financials, "Should contain financials summary");
    const fin = res.data.financials;
    assert.equal(typeof fin.grossSales, "number");
    assert.equal(typeof fin.totalCogs, "number");
    assert.equal(typeof fin.grossProfit, "number");
    assert.equal(typeof fin.totalExpenses, "number");
    assert.equal(typeof fin.netProfit, "number");
    assert.equal(fin.grossProfit, fin.adjustedRevenue - fin.totalCogs);
    assert.equal(fin.netProfit, fin.grossProfit - fin.totalExpenses);

    const removed = await makeRequest(server, `/api/reports/profit?period=this_month`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(removed.status, 404, "separate Profit Report endpoint must be gone");
  });

  await t.test("GET /api/reports/pnl respects custom date ranges", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const res = await makeRequest(server, `/api/reports/pnl?period=custom&startDate=${today}&endDate=${today}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(res.status, 200);
    assert.ok(res.data.financials);
    assert.equal(res.data.period.startDate, today);
    assert.equal(res.data.period.endDate, today);
  });
});

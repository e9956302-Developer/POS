import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { query } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";

// F1-F8 (23 Dec 2026 audit): cross-report agreement identities. These hold
// on any data set: Profit Report = P&L = Dashboard profit, dashboard dues
// (incl. opening balances) = receivables/payables report totals, sales list
// excludes voided by default, ledger final balance = current due.
async function makeRequest(server, path, options = {}) {
  const address = server.address();
  const host = address.address === "::" ? "127.0.0.1" : address.address;
  const url = `http://${host}:${address.port}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const num = (v) => Number(v || 0);
const sumBy = (rows, key) => rows.reduce((s, r) => s + num(r[key]), 0);

test("Financial reports F1-F8 agreement suite", async (t) => {
  await runMigrations();
  let server;
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  t.after(() => server.close());

  const [companyAdmin] = await query(
    `SELECT u.*, r.name as role_name
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.name IN ('business_super_admin', 'admin') AND u.business_id IS NOT NULL
     LIMIT 1`
  );
  assert.ok(companyAdmin, "Company admin user should exist");
  const headers = {
    Authorization: `Bearer ${jwt.sign({ userId: companyAdmin.id }, env.jwtSecret, { expiresIn: "1h" })}`
  };
  const get = (path) => makeRequest(server, path, { headers });

  const today = new Date().toISOString().slice(0, 10);
  const range = `period=custom&startDate=2000-01-01&endDate=${today}`;

  await t.test("F2: Profit Report net profit equals P&L net profit", async () => {
    const pnl = await get(`/api/reports/pnl?${range}`);
    const profit = await get(`/api/reports/profit?${range}`);
    assert.equal(pnl.status, 200);
    assert.equal(profit.status, 200);
    assert.equal(profit.data.financials.netProfit, pnl.data.financials.netProfit);
    assert.equal(profit.data.financials.grossProfit, pnl.data.financials.grossProfit);
    assert.equal(profit.data.financials.adjustedRevenue, pnl.data.financials.adjustedRevenue);
    // Daily trend is built from the same components and must foot.
    const dailyNet = profit.data.dailyTrend.reduce((s, d) => s + num(d.net_profit), 0);
    assert.ok(Math.abs(dailyNet - profit.data.financials.netProfit) < 0.01,
      `daily trend ${dailyNet} != net profit ${profit.data.financials.netProfit}`);
  });

  await t.test("F8: P&L lines foot to adjusted revenue", async () => {
    const pnl = await get(`/api/reports/pnl?${range}`);
    const f = pnl.data.financials;
    assert.equal(typeof f.totalDiscounts, "number");
    assert.equal(typeof f.repairRefunds, "number");
    const footed = f.grossSales - f.totalDiscounts - f.saleRefunds + f.repairRevenue - f.repairRefunds;
    assert.ok(Math.abs(footed - f.adjustedRevenue) < 0.01);
  });

  await t.test("F2+F5: Dashboard profit equals P&L; dues include opening balances", async () => {
    const pnl = await get(`/api/reports/pnl?${range}`);
    const dash = await get(`/api/dashboard/summary?dateFrom=2000-01-01&dateTo=${today}`);
    assert.equal(dash.status, 200);
    assert.ok(dash.data.profit, "admin receives profit");
    assert.equal(dash.data.profit.netProfit, pnl.data.financials.netProfit);

    const receivables = await get(`/api/reports/receivables`);
    const payables = await get(`/api/reports/payables`);
    assert.ok(Math.abs(num(dash.data.receivables.pendingReceivables) - sumBy(receivables.data, "balance_amount")) < 0.01,
      "dashboard receivables must equal receivables report total incl. opening");
    assert.ok(Math.abs(num(dash.data.payables.pendingPayables) - sumBy(payables.data, "balance_amount")) < 0.01,
      "dashboard payables must equal payables report total incl. opening");
  });

  await t.test("F1: receivables/payables rows carry balance_due alias", async () => {
    for (const path of ["/api/reports/receivables", "/api/reports/payables"]) {
      const res = await get(path);
      assert.equal(res.status, 200);
      for (const row of res.data) {
        assert.equal(num(row.balance_due), num(row.balance_amount));
      }
    }
  });

  await t.test("F4: branchId scopes inventory/receivables/payables", async () => {
    const [branch] = await query(
      "SELECT id FROM branches WHERE business_id = ? ORDER BY id ASC LIMIT 1",
      [companyAdmin.business_id]
    );
    if (!branch) return;
    const inventory = await get(`/api/reports/inventory?branchId=${branch.id}`);
    assert.equal(inventory.status, 200);
    const receivables = await get(`/api/reports/receivables?branchId=${branch.id}`);
    for (const row of receivables.data) {
      if (row.record_type === "sale_invoice") assert.equal(Number(row.branch_id), Number(branch.id));
    }
    const payables = await get(`/api/reports/payables?branchId=${branch.id}`);
    for (const row of payables.data) {
      if (row.record_type === "purchase_invoice") assert.equal(Number(row.branch_id), Number(branch.id));
    }
  });

  await t.test("F3: sales list excludes voided by default, honours limit and dates", async () => {
    const def = await get(`/api/sales`);
    assert.equal(def.status, 200);
    assert.ok(def.data.every((r) => !r.is_deleted), "voided sales excluded by default");

    const voided = await get(`/api/sales?status=voided`);
    assert.ok(voided.data.every((r) => r.is_deleted), "status=voided returns only voided");

    const limited = await get(`/api/sales?limit=1`);
    assert.ok(limited.data.length <= 1, "limit honoured");

    const ranged = await get(`/api/sales?startDate=2000-01-01&endDate=2000-12-31`);
    assert.ok(ranged.data.every((r) => String(r.sale_date).slice(0, 4) === "2000"),
      "startDate/endDate honoured");
    const alias = await get(`/api/sales?dateFrom=2000-01-01&dateTo=2000-12-31`);
    assert.equal(alias.data.length, ranged.data.length, "dateFrom/dateTo aliases agree");
  });

  await t.test("F7: party ledger final balance equals current due (net of advance)", async () => {
    const parties = await get(`/api/parties`);
    assert.equal(parties.status, 200);
    for (const party of parties.data.slice(0, 25)) {
      const ledger = await get(`/api/parties/${party.id}/ledger`);
      if (ledger.status !== 200) continue;
      const s = ledger.data.summary;
      const expected = (party.party_type === "vendor"
        ? num(s.currentPayableDue) - num(s.currentReceivableDue)
        : num(s.currentReceivableDue) - num(s.currentPayableDue)) - num(s.advanceBalance);
      assert.ok(Math.abs(num(s.finalBalance) - expected) < 0.01,
        `party ${party.id} final ${s.finalBalance} != due ${expected}`);
    }
  });
});

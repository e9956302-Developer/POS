import test from "node:test";
import assert from "node:assert/strict";
import {
  computeProfitFigures,
  retainedAfterDeclaration,
  largestRemainderAllocate,
  allocateWithCaps,
  NON_OPERATING_EXPENSE_CATEGORIES
} from "../src/services/partnerEquity.js";

// Pure-logic tests: no database required.
// The DB-backed suite (partners_equity_dividends.test.js) needs a disposable
// MySQL/MariaDB: set DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME to a
// throwaway database, load backend/src/db/schema.sql, run migrations
// (npm run migrate), then: node --test tests/partners_equity_dividends.test.js

test("profit: returns refund deducted and returned COGS reversed", () => {
  const f = computeProfitFigures({
    netSalesBeforeReturns: 100000, saleRefunds: 20000,
    salesCogs: 60000, returnsCogs: 12000, totalExpenses: 5000
  });
  assert.equal(f.netSales, 80000);
  assert.equal(f.totalCogs, 48000);
  assert.equal(f.netProfit, 27000);
});

test("profit: repair revenue net of refunds, parts cost in COGS", () => {
  const f = computeProfitFigures({
    netSalesBeforeReturns: 0, repairRevenue: 10000, repairRefunds: 1500,
    repairPartsCost: 3000, totalExpenses: 0
  });
  assert.equal(f.netRepairRevenue, 8500);
  assert.equal(f.totalCogs, 3000);
  assert.equal(f.netProfit, 5500);
});

test("profit: net sales not floored at zero when refunds exceed sales", () => {
  const f = computeProfitFigures({ netSalesBeforeReturns: 5000, saleRefunds: 9000 });
  assert.equal(f.netSales, -4000);
  assert.equal(f.netProfit, -4000);
});

test("retained includes prior retained via distributable base", () => {
  // Prior retained 50,000 + period profit share makes distributable 150,000;
  // declaring 100,000 leaves 50,000 retained, not period-profit minus declared.
  assert.equal(retainedAfterDeclaration(150000, 100000), 50000);
  assert.equal(retainedAfterDeclaration(80000, 80000), 0);
});

test("largest remainder sums exactly (33.33/33.33/33.34 of 100)", () => {
  const res = largestRemainderAllocate(100, [
    { partnerId: 1, partnerName: "A", sharePercentage: 33.33 },
    { partnerId: 2, partnerName: "B", sharePercentage: 33.33 },
    { partnerId: 3, partnerName: "C", sharePercentage: 33.34 }
  ]);
  assert.equal(res.reduce((s, r) => s + r.allocated, 0), 100);
});

test("allocateWithCaps respects per-partner caps and total", () => {
  const res = allocateWithCaps(300000, [
    { partnerId: 1, partnerName: "A", sharePercentage: 50, maxDistributable: 100000 },
    { partnerId: 2, partnerName: "B", sharePercentage: 30, maxDistributable: 200000 },
    { partnerId: 3, partnerName: "C", sharePercentage: 20, maxDistributable: 200000 }
  ], "maxDistributable");
  assert.equal(res.reduce((s, r) => s + r.allocated, 0), 300000);
  assert.equal(res.find((r) => r.partnerId === 1).allocated, 100000);
});

test("non-operating expense categories are excluded list", () => {
  for (const c of ["dividend_payout", "partner_drawing", "loan_principal", "capital_withdrawal"]) {
    assert.ok(NON_OPERATING_EXPENSE_CATEGORIES.includes(c), c);
  }
  for (const c of ["salary", "utility_bill", "transport", "misc"]) {
    assert.ok(!NON_OPERATING_EXPENSE_CATEGORIES.includes(c), c);
  }
});

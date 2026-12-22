import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  reportBalanceAmount,
  resolveReportPeriodRange,
  buildSalesReportQuery,
  pnlDiscountAmount,
  pnlRepairRefundsAmount
} from "../src/utils/reportFigures.js";

// Financial reports audit 23 Dec 2026: F1, F3, F4, F8 (frontend).

const here = dirname(fileURLToPath(import.meta.url));
const reportsPage = readFileSync(join(here, "../src/pages/ReportsPage.jsx"), "utf8");
const apiJs = readFileSync(join(here, "../src/api.js"), "utf8");

test("F1: balance_amount is read first, legacy fields are fallback only", () => {
  assert.equal(reportBalanceAmount({ balance_amount: 1600 }), 1600);
  assert.equal(reportBalanceAmount({ balance_amount: "5000.00" }), 5000);
  assert.equal(reportBalanceAmount({ balance_amount: 0, balance_due: 99 }), 0);
  assert.equal(reportBalanceAmount({ balance_due: 250 }), 250);
  assert.equal(reportBalanceAmount({ balance: 125 }), 125);
  assert.equal(reportBalanceAmount({}), 0);
  assert.equal(reportBalanceAmount(null), 0);
  // No screen site still reads the old fields directly.
  assert.doesNotMatch(reportsPage, /balance_due \|\| .*\.balance/);
  // Row cells read it directly (2); summaries moved to
  // utils/reportFilters.js summarizeBalanceRows (23 Dec 2026).
  assert.equal((reportsPage.match(/reportBalanceAmount\(/g) || []).length, 2);
});

test("F3: period pills resolve to the backend period ranges", () => {
  const now = new Date(2026, 11, 23); // 23 Dec 2026 local
  assert.deepEqual(resolveReportPeriodRange("this_month", "", "", now).startDate, "2026-12-01");
  assert.equal(resolveReportPeriodRange("this_month", "", "", now).endDate, "2026-12-31");
  assert.equal(resolveReportPeriodRange("last_month", "", "", now).startDate, "2026-11-01");
  assert.equal(resolveReportPeriodRange("last_month", "", "", now).endDate, "2026-11-30");
  assert.equal(resolveReportPeriodRange("this_quarter", "", "", now).startDate, "2026-10-01");
  assert.equal(resolveReportPeriodRange("this_quarter", "", "", now).endDate, "2026-12-31");
  assert.equal(resolveReportPeriodRange("last_quarter", "", "", now).startDate, "2026-07-01");
  assert.equal(resolveReportPeriodRange("last_quarter", "", "", now).endDate, "2026-09-30");
  assert.equal(resolveReportPeriodRange("this_year", "", "", now).startDate, "2026-01-01");
  assert.equal(resolveReportPeriodRange("this_year", "", "", now).endDate, "2026-12-31");
  const custom = resolveReportPeriodRange("custom", "2026-12-01", "2026-12-31", now);
  assert.equal(custom.startDate, "2026-12-01");
  assert.equal(custom.endDate, "2026-12-31");
  // Quarter wrap across the year boundary.
  const jan = new Date(2027, 0, 15);
  assert.equal(resolveReportPeriodRange("last_quarter", "", "", jan).startDate, "2026-10-01");
  assert.equal(resolveReportPeriodRange("last_quarter", "", "", jan).endDate, "2026-12-31");
});

test("F3: sales query carries branch, counted status and full period, no limit", () => {
  const now = new Date(2026, 11, 23);
  const q = new URLSearchParams(
    buildSalesReportQuery({ branchId: "7", period: "this_month", now }).slice(1)
  );
  assert.equal(q.get("branchId"), "7");
  assert.equal(q.get("status"), "active");
  assert.equal(q.get("startDate"), "2026-12-01");
  assert.equal(q.get("endDate"), "2026-12-31");
  assert.equal(q.get("from"), "2026-12-01");
  assert.equal(q.get("to"), "2026-12-31");
  assert.equal(q.get("limit"), null);

  const all = new URLSearchParams(
    buildSalesReportQuery({ branchId: "all", period: "custom", customStart: "2026-12-01", customEnd: "2026-12-31", now }).slice(1)
  );
  assert.equal(all.get("branchId"), null);
  assert.equal(all.get("startDate"), "2026-12-01");
  assert.equal(all.get("endDate"), "2026-12-31");

  assert.doesNotMatch(reportsPage, /limit=100|Audited Turnover Sample|SAMPLED/);
  assert.doesNotMatch(reportsPage, /salesReport\.slice\(/);
});

test("F4: inventory/receivables/payables accept branchId, omitted for all", () => {
  for (const fn of ["reportInventory", "reportReceivables", "reportPayables"]) {
    assert.match(apiJs, new RegExp(`${fn}: \\(branchId\\) =>`));
    assert.match(reportsPage, new RegExp(`api\\.${fn}\\(reportBranchId\\)`));
  }
  assert.match(apiJs, /branchId !== "all"/);
});

test("F8: discount and repair-refund lines foot to adjusted revenue", () => {
  // Audit scenario: gross 7,000 (incl. discount 0 seeded; use a discount
  // case here), refunds 1,000, repair 5,000, repair refunds 500.
  const fin = {
    grossSales: 7500,
    totalDiscounts: 500,
    saleRefunds: 1000,
    repairRevenue: 5000,
    repairRefunds: 500,
    adjustedRevenue: 10500
  };
  assert.equal(pnlDiscountAmount(fin), 500);
  assert.equal(pnlRepairRefundsAmount(fin), 500);
  assert.equal(
    fin.grossSales - pnlDiscountAmount(fin) - fin.saleRefunds +
      fin.repairRevenue - pnlRepairRefundsAmount(fin),
    fin.adjustedRevenue
  );
  // Defensive aliases / missing fields.
  assert.equal(pnlDiscountAmount({ total_discounts: 40 }), 40);
  assert.equal(pnlRepairRefundsAmount({ repair_refunds: 30 }), 30);
  assert.equal(pnlDiscountAmount(null), 0);
  assert.equal(pnlRepairRefundsAmount(undefined), 0);
  // Both lines present on screen and in CSV export.
  assert.equal((reportsPage.match(/Less: Discount/g) || []).length, 2);
  assert.equal((reportsPage.match(/Less: Repair Refunds/g) || []).length, 2);
});

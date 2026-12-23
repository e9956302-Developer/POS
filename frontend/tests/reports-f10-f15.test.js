import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveReportPeriodRange } from "../src/utils/reportFigures.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("F14: frontend report period uses Karachi month boundary", () => {
  const range = resolveReportPeriodRange("this_month", "", "", new Date("2026-12-31T19:01:00Z"));
  assert.equal(range.startDate, "2027-01-01");
  assert.equal(range.endDate, "2027-01-31");
});

test("F10: dashboard labels exact, profit chart not floored", () => {
  const dash = read("../src/pages/DashboardPage.jsx");
  assert.match(dash, /Collections received \(all methods\)/);
  assert.match(dash, /Due In Selected Period/);
  assert.match(dash, /Overdue Before Selected Period/);
  assert.match(dash, /Handsets In Hand/);
  assert.doesNotMatch(dash, /Math\.max\(0, Number\(summary\.profit\.(grossProfit|netProfit)/);
  assert.doesNotMatch(dash, /label="Due Today"|label: "Cash Collected"/);
  const charts = read("../src/components/Charts.jsx");
  assert.match(charts, /minValue/);
  assert.match(charts, /val < 0/);
});

test("F11: expenses period resolved directly, stale responses guarded", () => {
  const reports = read("../src/pages/ReportsPage.jsx");
  assert.doesNotMatch(reports, /pnlData\?\.period\?\.startDate/);
  assert.match(reports, /resolveReportPeriodRange\(resolvedPeriod, startDate, endDate\)/);
  assert.match(reports, /loadSeq !== loadSeqRef\.current/);
});

test("F12: dividend preview shows branch, dates and actual totals", () => {
  const panel = read("../src/components/PartnerDividendsPanel.jsx");
  assert.match(panel, /totalDistributablePreview/);
  assert.match(panel, /not payable until declared/);
  assert.match(panel, /totalExistingDividendPayable/);
  assert.match(panel, /data\?\.period\?\.startDate/);
});

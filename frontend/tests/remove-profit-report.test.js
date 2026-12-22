import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), "utf8");
const app = read("../src/App.jsx");
const reportsPage = read("../src/pages/ReportsPage.jsx");
const dashboard = read("../src/pages/DashboardPage.jsx");
const api = read("../src/api.js");
const translations = read("../src/i18n/translations.js");
const backendReports = read("../../backend/src/routes/modules/reports.js");

test("no Profit Report tab, menu entry, screen or label anywhere", () => {
  for (const src of [app, reportsPage, dashboard, translations]) {
    assert.doesNotMatch(src, /label: "Profit Report"/);
    assert.doesNotMatch(src, /Open Full Profit Report/);
  }
  assert.doesNotMatch(reportsPage, /key: "profit"/);
  assert.doesNotMatch(reportsPage, /activeTab === "profit"/);
  assert.doesNotMatch(reportsPage, /profitData|handleExportProfitCSV/);
  assert.doesNotMatch(dashboard, /reports_profit/);
  // Profit & Loss remains the one profit report.
  assert.match(app, /key: "reports_pnl", subKey: "pnl", label: "Profit & Loss"/);
  assert.match(reportsPage, /key: "pnl", subKey: "pnl", label: "Profit & Loss"/);
  assert.match(dashboard, /onNavigate\("reports_pnl"\)/);
});

test("exclusive Profit Report endpoint and API client removed, shared calc kept", () => {
  assert.doesNotMatch(api, /reportProfit|\/reports\/profit/);
  assert.doesNotMatch(backendReports, /"\/profit"/);
  assert.match(backendReports, /"\/pnl"/);
  assert.match(backendReports, /computeBranchProfitBreakdown/);
  assert.match(api, /reportPnL/);
});

test("legacy Profit Report route redirects to Profit & Loss", () => {
  assert.match(app, /export function normalizeLegacyTabKey/);
  assert.match(app, /clean === "reports_profit" \|\| clean === "profit"\) return "reports_pnl"/);
  assert.match(reportsPage, /export function normalizeReportSubPage/);
  assert.match(reportsPage, /subPage === "profit"\) return "pnl"/);
});

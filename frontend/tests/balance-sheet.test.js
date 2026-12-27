import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const app = read("../src/App.jsx");
const api = read("../src/api.js");
const reportsPage = read("../src/pages/ReportsPage.jsx");
const panel = read("../src/components/BalanceSheetPanel.jsx");
const rights = read("../src/services/rightsManagementService.js");

test("Balance Sheet is in Reports navigation with its own permission key", () => {
  assert.match(app, /key: "reports_balance_sheet", subKey: "balance_sheet", label: "Balance Sheet"/);
  assert.match(app, /reports_balance_sheet: "reports"/);
  assert.match(reportsPage, /key: "balance_sheet", subKey: "balance_sheet", label: "Balance Sheet"/);
  assert.match(rights, /id: "reports_balance_sheet"/);
  assert.match(rights, /rights: \["view", "edit", "export"\]/);
});

test("Balance Sheet API client hits balance-sheet endpoints", () => {
  assert.match(api, /reportBalanceSheet:.*\/reports\/balance-sheet/);
  assert.match(api, /accountOpeningBalances:.*\/reports\/balance-sheet\/opening-balances/);
  assert.match(api, /saveAccountOpeningBalance:[\s\S]*method: "PUT"/);
});

test("panel has as-of and comparison dates, drill-down, difference, CSV and print", () => {
  assert.match(panel, /As of:/);
  assert.match(panel, /Compare with:/);
  assert.match(panel, /previousMonthDate/);
  assert.match(panel, /openLines/);
  assert.match(panel, /Difference \(Assets/);
  assert.match(panel, /Not balanced/);
  assert.match(panel, /exportToCSV\("Balance_Sheet"/);
  assert.match(panel, /window\.print\(\)/);
  assert.match(panel, /Opening cash and bank balances/);
});

test("manager gets no branch selector and no branch label on Balance Sheet", () => {
  // Reports toolbar branch selector is hidden for staff on every tab
  // (single-branch staff cleanup), including Balance Sheet.
  assert.match(reportsPage, /\{!isStaff && \(/);
  assert.match(reportsPage, /const isStaff = context\?\.isSingleBranchStaff/);
  // Panel sends no branchId for non-admin and titles carry no branch name.
  assert.match(panel, /if \(!isCompanyAdmin\) return "";/);
  assert.match(panel, /data\.showBranchLabel/);
  assert.match(panel, /branchName: data\.showBranchLabel \?/);
  // Opening-balance branch column/selector are admin-only.
  assert.match(panel, /\{isCompanyAdmin && <th>Branch<\/th>\}/);
});

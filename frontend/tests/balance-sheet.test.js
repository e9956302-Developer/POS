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

test("every consolidated head expands whole-row to structured details", () => {
  assert.match(api, /reportBalanceSheetDetails:.*\/reports\/balance-sheet\/details/);
  // Whole head row is the toggle, keyboard accessible, for every line —
  // no longer only when inline details happen to exist.
  assert.match(panel, /onClick=\{\(\) => toggleLine\(lineItem\.key\)\}/);
  assert.match(panel, /onKeyDown=\{rowKeyboard\(\(\) => toggleLine\(lineItem\.key\)\)\}/);
  assert.match(panel, /aria-expanded=\{Boolean\(openLines\[lineItem\.key\]\)\}/);
  assert.match(panel, /aria-controls=\{`balance-sheet-detail-\$\{lineItem\.key\}`\}/);
  assert.doesNotMatch(panel, /lineItem\.details\?\.length \?/);
  assert.match(panel, /Expand all/);
  assert.match(panel, /Collapse all/);
  assert.match(panel, /toggleSection\(sectionKey\)/);
  assert.match(panel, /No details/);
  assert.match(panel, /Loading details/);
  assert.match(panel, /Retry/);
  assert.match(panel, /Search details:/);
  assert.match(panel, /Filtered subtotal:/);
  assert.match(panel, /Reconciliation difference:/);
  assert.match(panel, /Previous/);
  assert.match(panel, /Next/);
  // Difference expands to Assets / Liabilities + Equity / Difference.
  assert.match(panel, /balance-sheet-difference-detail/);
  assert.match(panel, /Total assets/);
  // Head labels print as plain text, never inside a no-print button.
  assert.doesNotMatch(panel, /ghost-btn btn-sm no-print"[\s\S]{0,200}lineItem\.label/);
  assert.match(panel, /className="print-only"/);
  // CSV fetches full details for every head regardless of expansion.
  assert.match(panel, /fetchAllDetailRows\(lineItem\.key\)/);
  assert.match(panel, /pageSize: "500"/);
  assert.match(panel, /omitBranch: !data\.showBranchLabel/);
  // Inventory detail names open item history where IDs exist.
  assert.match(panel, /row\.itemHistory && onOpenItemHistory/);
  assert.match(reportsPage, /<BalanceSheetPanel[^>]*onOpenItemHistory=\{onOpenItemHistory\}/);
});

test("main heads first: only ASSETS/LIABILITIES/EQUITY amounts until clicked", () => {
  // Sections start collapsed; consolidated lines render only when their
  // main head is open, so collapsed print shows main heads only.
  assert.match(panel, /const \[openSections, setOpenSections\] = useState\(\{\}\);/);
  assert.match(panel, /aria-expanded=\{Boolean\(openSections\[sectionKey\]\)\}/);
  assert.match(panel, /\{openSections\[sectionKey\] && data\.sections\[sectionKey\]\.lines\.map/);
  assert.match(panel, /\{openSections\[sectionKey\] && \(/);
  // Main head row itself carries total + comparison + change amounts.
  assert.match(panel, /\{sectionLabel\}[\s\S]{0,400}money\(data\.sections\[sectionKey\]\.total\)/);
  assert.doesNotMatch(panel, /<td colSpan=\{4\}>\s*<span className="no-print" aria-hidden="true">\s*\{data\.sections/);
  // Expand all opens sections and lines; Collapse all returns to main heads.
  assert.match(panel, /setOpenSections\(Object\.fromEntries\(SECTIONS\.map/);
  assert.match(panel, /function collapseAll\(\) \{\s*setOpenSections\(\{\}\);\s*setOpenLines\(\{\}\);/);
  // Liabilities + Equity and Difference stay visible while collapsed.
  assert.match(panel, /Liabilities \+ Equity/);
  assert.match(panel, /totals\.balanced \? " — Balanced"/);
});

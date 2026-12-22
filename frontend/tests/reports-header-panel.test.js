import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const reportsPage = readFileSync(join(here, "../src/pages/ReportsPage.jsx"), "utf8");
const styles = readFileSync(join(here, "../src/styles.css"), "utf8");

test("letterhead hidden on screen for every report tab, no per-tab condition", () => {
  // All eight report tabs are present (Profit Report removed 23 Dec 2026).
  for (const tab of ["pnl", "sales", "expenses", "inventory", "receivables", "payables", "salaries", "dividends"]) {
    assert.match(reportsPage, new RegExp(`key: "${tab}"`));
  }
  // The letterhead wrapper is unconditionally print-only.
  assert.match(reportsPage, /<div className="report-letterhead-print-only">\s*<ReportLetterhead/);
  // No tab list or activeTab condition gates the hiding.
  assert.doesNotMatch(reportsPage, /SCREEN_HEADER_HIDDEN_TABS/);
  assert.doesNotMatch(reportsPage, /includes\(activeTab\) \? "report-letterhead-print-only"/);
});

test("hide rule is screen-only, print keeps the letterhead", () => {
  assert.match(
    styles,
    /@media screen \{\s*\.report-letterhead-print-only \{\s*display: none;\s*\}\s*\}/
  );
  // Print block still styles the letterhead header.
  assert.match(styles, /@media print \{[\s\S]*\.report-pdf-header-container \{/);
});

test("letterhead, filters, summary ribbons and CSV export remain in place", () => {
  assert.match(reportsPage, /<ReportLetterhead/);
  assert.match(reportsPage, /accounting-filter-toolbar no-print/);
  assert.match(reportsPage, /<AccountingSummaryRibbon/);
  assert.match(reportsPage, /handleActiveExport/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const reportsPage = readFileSync(join(here, "../src/pages/ReportsPage.jsx"), "utf8");
const styles = readFileSync(join(here, "../src/styles.css"), "utf8");

test("letterhead hidden on screen only for P&L, Salaries & Payroll, Partner Dividends", () => {
  assert.match(
    reportsPage,
    /SCREEN_HEADER_HIDDEN_TABS = \["pnl", "salaries", "dividends"\]/
  );
  assert.match(
    reportsPage,
    /SCREEN_HEADER_HIDDEN_TABS\.includes\(activeTab\) \? "report-letterhead-print-only"/
  );
  // No other report tab is in the hidden list.
  for (const tab of ["profit", "sales", "expenses", "inventory", "receivables", "payables"]) {
    assert.doesNotMatch(
      reportsPage,
      new RegExp(`SCREEN_HEADER_HIDDEN_TABS = \\[[^\\]]*"${tab}"`)
    );
  }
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

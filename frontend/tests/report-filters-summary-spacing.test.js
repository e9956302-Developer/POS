import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  filterReportRows,
  summarizeBalanceRows,
  summarizeSalesRows,
  summarizeSalaryRows,
  summarizeProfitRows
} from "../src/utils/reportFilters.js";
import { summarizeInventory } from "../src/utils/inventorySummary.js";

// Owner report 23 Dec 2026: selecting a party in Receivables filtered the
// rows but Balance Due sum and summary boxes stayed at the full total.
// Locked rule: rows = sums = summary = CSV = print, same filtered set.

const here = dirname(fileURLToPath(import.meta.url));
const reportsPage = readFileSync(join(here, "../src/pages/ReportsPage.jsx"), "utf8");
const styles = readFileSync(join(here, "../src/styles.css"), "utf8");
const dividendsPanel = readFileSync(join(here, "../src/components/PartnerDividendsPanel.jsx"), "utf8");

test("receivables: 6,600 total, party filter 1,600 everywhere, clear restores", () => {
  const rows = [
    { id: 1, customer_name: "Cust One", phone: "0300-1", invoice_number: "INV-1", balance_amount: 1600, due_date: "2026-12-01" },
    { id: 2, customer_name: "Cust Two", phone: "0300-2", invoice_number: "INV-2", balance_amount: 5000, due_date: "2027-01-01" }
  ];
  const fields = ["customer_name", "party_name", "phone", "customer_phone", "invoice_number"];
  const all = summarizeBalanceRows(filterReportRows(rows, "", fields), { nameFields: ["customer_name"] });
  assert.equal(all.totalBalance, 6600);
  assert.equal(all.totalParties, 2);

  const filtered = filterReportRows(rows, "Cust One", fields);
  const summary = summarizeBalanceRows(filtered, { nameFields: ["customer_name"], today: "2026-12-23" });
  assert.equal(filtered.length, 1);
  assert.equal(summary.totalBalance, 1600);
  assert.equal(summary.totalParties, 1);
  assert.equal(summary.recordCount, 1);
  assert.equal(summary.overdueCount, 1);
  // CSV/print use the same filtered array in the page.
  assert.match(reportsPage, /exportToCSV\("Customer_Receivables_Report", filteredReceivables/);
  assert.match(reportsPage, /filteredReceivables\.map/);
  assert.doesNotMatch(reportsPage, /receivablesReport\s*\n\s*\.filter/);

  const cleared = summarizeBalanceRows(filterReportRows(rows, "", fields), { nameFields: ["customer_name"] });
  assert.equal(cleared.totalBalance, 6600);
});

test("payables/sales/salaries/profit/inventory summaries follow the filter", () => {
  const payables = [
    { vendor_name: "Vendor A", balance_amount: 2000 },
    { vendor_name: "Vendor B", balance_amount: 3000 }
  ];
  const payFiltered = filterReportRows(payables, "Vendor A", ["vendor_name", "party_name", "phone", "invoice_number"]);
  assert.equal(summarizeBalanceRows(payFiltered, { nameFields: ["vendor_name"] }).totalBalance, 2000);

  const sales = [
    { invoice_number: "S1", customer_name: "Ali", final_total: 4000 },
    { invoice_number: "S2", customer_name: "Bilal", final_total: 3000 }
  ];
  const salesFiltered = filterReportRows(sales, "Ali", ["invoice_number", "customer_name"]);
  assert.deepEqual(summarizeSalesRows(salesFiltered), { totalSalesRev: 4000, count: 1, avgSaleVal: 4000 });
  assert.equal(summarizeSalesRows(sales).totalSalesRev, 7000);

  const salaries = [
    { employee_name: "Ahmed", base_salary: 50000, bonus: 5000, advance_deduction: 10000, deductions: 0, net_salary: 45000 },
    { employee_name: "Usman", base_salary: 40000, bonus: 0, advance_deduction: 0, deductions: 2000, net_salary: 38000 }
  ];
  const salFiltered = filterReportRows(salaries, "Ahmed", ["employee_name"]);
  assert.equal(summarizeSalaryRows(salFiltered).totalNet, 45000);
  assert.equal(summarizeSalaryRows(salaries).totalNet, 83000);
  // Page salary summary must read the filtered set, not salaryReport.
  assert.match(reportsPage, /for \(const s of filteredSalaryReport\)/);

  const invoices = [
    { invoice_number: "I1", customer_name: "Ali", sale_amount: 4000, total_cogs: 2500, gross_profit: 1500 },
    { invoice_number: "I2", customer_name: "Bilal", sale_amount: 3000, total_cogs: 2000, gross_profit: 1000 }
  ];
  const invFiltered = filterReportRows(invoices, "Ali", ["invoice_number", "customer_name"]);
  const profit = summarizeProfitRows(invFiltered, { revenue: "sale_amount", cost: "total_cogs", profit: "gross_profit" });
  assert.equal(profit.totalRevenue, 4000);
  assert.equal(profit.totalProfit, 1500);
  assert.equal(profit.marginPct, "37.50");

  const inventory = [
    { branch_name: "Main", company: "Samsung", model_name: "A15", quantity: 2, stock_value: 40000, retail_value: 50000 },
    { branch_name: "Main", company: "Apple", model_name: "iPhone", quantity: 1, stock_value: 44800, retail_value: null }
  ];
  const invFiltered2 = filterReportRows(inventory, "Samsung", ["branch_name", "company", "model_name"]);
  assert.equal(summarizeInventory(invFiltered2).totalCostVal, 40000);
  assert.equal(summarizeInventory(inventory).totalCostVal, 84800);
});

test("every report export uses its filtered set; no inline row-only filters remain", () => {
  for (const name of ["filteredInventory", "filteredReceivables", "filteredPayables", "filteredSales", "filteredExpenses", "filteredSalaryReport", "filteredProfitInvoices", "filteredProfitProducts", "filteredProfitDaily"]) {
    assert.match(reportsPage, new RegExp(name), name);
  }
  assert.doesNotMatch(reportsPage, /(receivablesReport|payablesReport|salesReport|inventoryReport)\s*\n\s*\.filter/);
  assert.doesNotMatch(reportsPage, /profitData\.(invoices|productProfitability|dailyTrend)\s*\n\s*\.filter/);
  // Filtered indicator with clear action; search clears on tab change.
  assert.match(reportsPage, /report-filtered-indicator/);
  assert.match(reportsPage, /Clear filter/);
  assert.match(reportsPage, /function handleTabChange\(tabKey\) \{\s*\n\s*setSearch\(""\)/);
  // Dividends history: server-filtered rows, total footer and clear action.
  assert.match(dividendsPanel, /TOTAL \(\{history\.length\} records\)/);
  assert.match(dividendsPanel, /Clear filter/);
});

test("spacing: one compact report rhythm, no stacked dead margins", () => {
  assert.match(styles, /\.report-page \{[^}]*--report-gap: 0\.75rem/);
  assert.match(styles, /\.report-page \.accounting-filter-toolbar,\s*\n\.report-page \.accounting-summary-ribbon \{\s*\n\s*margin-bottom: 0;/);
  assert.match(reportsPage, /className="report-page"/);
  assert.doesNotMatch(reportsPage, /gap: "16px"|marginBottom: "16px"|marginBottom: "1rem"/);
  assert.match(styles, /\.report-search-bar \{[^}]*margin-bottom: var\(--report-gap/);
});

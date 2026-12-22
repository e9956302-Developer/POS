// One filtered dataset per report (owner ruling, 23 Dec 2026): rows,
// column sums, summary boxes, CSV and print must all describe the same
// filtered set. These helpers are the single place search filtering and
// filtered totals are computed for ReportsPage.
import { reportBalanceAmount } from "./reportFigures.js";

export function filterReportRows(rows, search, fields) {
  const list = Array.isArray(rows) ? rows : [];
  const q = String(search || "").trim().toLowerCase();
  if (!q) return list;
  return list.filter((row) =>
    fields.some((field) => {
      const value = typeof field === "function" ? field(row) : row?.[field];
      return value != null && String(value).toLowerCase().includes(q);
    })
  );
}

export function sumReportField(rows, field) {
  return (Array.isArray(rows) ? rows : []).reduce(
    (sum, row) => sum + Number((typeof field === "function" ? field(row) : row?.[field]) || 0),
    0
  );
}

// Receivables / payables summary over the filtered rows only.
export function summarizeBalanceRows(rows, { nameFields = [], today = new Date().toISOString().slice(0, 10) } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  let totalBalance = 0;
  let overdueCount = 0;
  const parties = new Set();
  for (const row of list) {
    totalBalance += reportBalanceAmount(row);
    if (row.due_date && String(row.due_date).slice(0, 10) < today) overdueCount += 1;
    const name = nameFields.map((f) => row?.[f]).find(Boolean);
    parties.add(name ? String(name).trim().toLowerCase() : `row-${row.id ?? parties.size}`);
  }
  return {
    totalBalance,
    overdueCount,
    totalParties: parties.size,
    recordCount: list.length
  };
}

export function summarizeSalesRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const totalSalesRev = sumReportField(list, (r) => r.final_total ?? r.total_amount);
  return {
    totalSalesRev,
    count: list.length,
    avgSaleVal: list.length > 0 ? Math.round(totalSalesRev / list.length) : 0
  };
}

export function summarizeSalaryRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    count: list.length,
    totalBase: sumReportField(list, "base_salary"),
    totalBonus: sumReportField(list, "bonus"),
    totalAdvance: sumReportField(list, "advance_deduction"),
    totalDeductions: sumReportField(list, "deductions"),
    totalNet: sumReportField(list, "net_salary")
  };
}

// Profit view totals over filtered rows; margin from the same rows.
export function summarizeProfitRows(rows, { revenue, cost, profit, units } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const totalRevenue = sumReportField(list, revenue);
  const totalCost = sumReportField(list, cost);
  const totalProfit = sumReportField(list, profit);
  return {
    count: list.length,
    totalRevenue,
    totalCost,
    totalProfit,
    totalUnits: units ? sumReportField(list, units) : list.length,
    marginPct: totalRevenue > 0 ? ((totalProfit / totalRevenue) * 100).toFixed(2) : "0.00"
  };
}

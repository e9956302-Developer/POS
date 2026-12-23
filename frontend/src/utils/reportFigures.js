// Receivables/payables API rows carry the outstanding amount as
// `balance_amount`; older payloads used `balance_due` / `balance`.
export function reportBalanceAmount(row) {
  const value = Number(row?.balance_amount ?? row?.balance_due ?? row?.balance ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function formatReportDate(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
export function karachiParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  return { year: get("year"), month: get("month") - 1, day: get("day") };
}

// Mirror of the backend resolvePeriod() in reports.js so the Sales tab
// (which reads /sales, not a /reports endpoint) filters the same range
// the period pills select on the other tabs.
export function resolveReportPeriodRange(period = "this_month", customStart = "", customEnd = "", now = new Date()) {
  const { year, month, day } = karachiParts(now);
  const monthLabel = (d) => d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

  switch (period) {
    case "custom": {
      const startDate = customStart || formatReportDate(new Date(Date.UTC(year, month, 1)));
      const endDate = customEnd || formatReportDate(new Date(Date.UTC(year, month, day)));
      return { key: "custom", label: `Custom Period (${startDate} to ${endDate})`, startDate, endDate };
    }
    case "last_month": {
      const start = new Date(Date.UTC(year, month - 1, 1));
      return { key: "last_month", label: monthLabel(start), startDate: formatReportDate(start), endDate: formatReportDate(new Date(Date.UTC(year, month, 0))) };
    }
    case "this_quarter":
    case "last_quarter": {
      let qIndex = Math.floor(month / 3) - (period === "last_quarter" ? 1 : 0);
      let qYear = year;
      if (qIndex < 0) { qIndex = 3; qYear -= 1; }
      const start = new Date(Date.UTC(qYear, qIndex * 3, 1));
      const end = new Date(Date.UTC(qYear, qIndex * 3 + 3, 0));
      const label = `Q${qIndex + 1} ${qYear} (${start.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })} - ${end.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })})`;
      return { key: period, label, startDate: formatReportDate(start), endDate: formatReportDate(end) };
    }
    case "this_year":
      return { key: "this_year", label: `Full Year ${year}`, startDate: formatReportDate(new Date(Date.UTC(year, 0, 1))), endDate: formatReportDate(new Date(Date.UTC(year, 11, 31))) };
    case "this_month":
    default: {
      const start = new Date(Date.UTC(year, month, 1));
      return { key: "this_month", label: monthLabel(start), startDate: formatReportDate(start), endDate: formatReportDate(new Date(Date.UTC(year, month + 1, 0))) };
    }
  }
}

// Sales report query: selected branch (omitted for all outlets), counted
// (non-voided) sales only, and the full resolved period range — no limit,
// so totals/chart/CSV cover every sale in the period. `from`/`to` are the
// parameter names GET /sales currently reads; `startDate`/`endDate` match
// the /reports period convention.
export function buildSalesReportQuery({ branchId, period, customStart, customEnd, now } = {}) {
  const range = resolveReportPeriodRange(period, customStart, customEnd, now);
  const q = new URLSearchParams();
  if (branchId && branchId !== "all") q.append("branchId", String(branchId));
  q.append("status", "active");
  q.append("startDate", range.startDate);
  q.append("endDate", range.endDate);
  q.append("from", range.startDate);
  q.append("to", range.endDate);
  return `?${q.toString()}`;
}

// P&L footing lines. Backend financials (computeBranchProfitBreakdown)
// carry `totalDiscounts` and `repairRefunds`; aliases are defensive only.
// grossSales - totalDiscounts - saleRefunds + repairRevenue - repairRefunds
// = adjustedRevenue.
export function pnlDiscountAmount(fin) {
  const value = Number(fin?.totalDiscounts ?? fin?.total_discounts ?? fin?.discounts ?? fin?.discountAmount ?? fin?.discount_amount ?? 0);
  return Number.isFinite(value) ? value : 0;
}

export function pnlRepairRefundsAmount(fin) {
  const value = Number(fin?.repairRefunds ?? fin?.repair_refunds ?? fin?.repairRefundAmount ?? fin?.repair_refund_amount ?? 0);
  return Number.isFinite(value) ? value : 0;
}

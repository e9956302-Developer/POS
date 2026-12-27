import { useEffect, useState } from "react";
import { api } from "../api.js";
import { SectionCard } from "../components/SectionCard.jsx";
import { StatCard } from "../components/StatCard.jsx";
import { BarChart, DonutChart } from "../components/Charts.jsx";
import { getTodayDateStringPK } from "../utils/date.js";
import { Ban, Building2, Coins, TriangleAlert } from "lucide-react";

function formatDisplayDate(dateStr) {
  if (!dateStr) return "";
  const [year, month, day] = dateStr.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dd = String(day).padStart(2, "0");
  const mmm = months[month - 1] || "";
  return `${dd} ${mmm} ${year}`;
}

export function getPeriodCaption(from, to, today) {
  if (!from || !to) return "";
  if (from === to && from === today) {
    return `Showing figures for today (${formatDisplayDate(from)})`;
  }
  if (from === to) {
    return `Showing figures for ${formatDisplayDate(from)}`;
  }
  return `Showing figures for ${formatDisplayDate(from)} \u2013 ${formatDisplayDate(to)}`;
}

// The Stock Value card is hidden in the Manager portal only (owner ruling,
// 22 Dec 2026); every other portal/role keeps it exactly as before.
export function shouldShowStockValue(role) {
  return role !== "manager";
}

export function DashboardPage({ context, onNavigate }) {
  const role = context.session?.role_name || context.session?.roleName || context.user?.role_name || context.user?.roleName;
  const isCompanyAdmin = ["business_super_admin", "admin"].includes(role);
  const showStockValue = shouldShowStockValue(role);

  const today = getTodayDateStringPK();
  const [branchId, setBranchId] = useState(context.session.branch_id || context.session.branchId || "");
  const [date, setDate] = useState(today);
  const [dateFrom, setDateFrom] = useState(today);
  const [dateTo, setDateTo] = useState(today);
  const [dateError, setDateError] = useState("");
  const [appliedPeriod, setAppliedPeriod] = useState({ dateFrom: today, dateTo: today });
  const [summary, setSummary] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let isCancelled = false;
    setIsLoading(true);
    setError("");

    const reqPromise = isCompanyAdmin
      ? api.dashboard({ dateFrom: appliedPeriod.dateFrom, dateTo: appliedPeriod.dateTo, branchId })
      : api.dashboard({ dateFrom: date, dateTo: date, branchId });

    reqPromise
      .then((data) => {
        if (!isCancelled) {
          setSummary(data);
          setIsLoading(false);
        }
      })
      .catch((loadError) => {
        if (!isCancelled) {
          setError(loadError.message);
          setIsLoading(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [isCompanyAdmin, appliedPeriod.dateFrom, appliedPeriod.dateTo, branchId, date]);

  const handleDateFromChange = (e) => {
    const newFrom = e.target.value;
    setDateFrom(newFrom);
    if (!newFrom || !dateTo) {
      return;
    }
    if (newFrom > dateTo) {
      setDateError("Date From cannot be after Date To");
    } else {
      setDateError("");
      setAppliedPeriod({ dateFrom: newFrom, dateTo });
    }
  };

  const handleDateToChange = (e) => {
    let newTo = e.target.value;
    if (newTo && newTo > today) {
      newTo = today;
    }
    setDateTo(newTo);
    if (!dateFrom || !newTo) {
      return;
    }
    if (dateFrom > newTo) {
      setDateError("Date From cannot be after Date To");
    } else {
      setDateError("");
      setAppliedPeriod({ dateFrom, dateTo: newTo });
    }
  };

  const handleResetToday = () => {
    setDateFrom(today);
    setDateTo(today);
    setDateError("");
    setAppliedPeriod({ dateFrom: today, dateTo: today });
  };

  const selectedBranch = context.branches?.find((b) => String(b.id) === String(branchId));
  const isSelectedBranchExpired = selectedBranch && (selectedBranch.is_expired || selectedBranch.effective_status === "expired");

  const displayPeriodStr = isCompanyAdmin
    ? appliedPeriod.dateFrom === appliedPeriod.dateTo
      ? appliedPeriod.dateFrom
      : `${appliedPeriod.dateFrom} to ${appliedPeriod.dateTo}`
    : date;

  if (!summary && error) {
    return (
      <div className="page-grid">
        <SectionCard
          title="Daily Dashboard"
          subtitle="Current day sales, purchases, stock, dues, and reminders."
          action={
            <div className="toolbar">
              {isCompanyAdmin && (
            <select value={branchId} onChange={(event) => setBranchId(event.target.value)}>
                <option value="">All branches</option>
                {context.branches?.map((branch) => {
                  const isExp = branch.is_expired || branch.isExpired || branch.effective_status === "expired" || branch.subscription_status === "expired";
                  return (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}{isExp ? " [Expired]" : ""}
                    </option>
                  );
                })}
              </select>
              )}
              {!isCompanyAdmin && (
                <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
              )}
            </div>
          }
        >
          {isCompanyAdmin && (
            <div className="dashboard-filter-container">
              <div className="dashboard-filter-row">
                <div className="dashboard-filter-field">
                  <label htmlFor="dashboard-date-from-err">Date From</label>
                  <input
                    id="dashboard-date-from-err"
                    type="date"
                    value={dateFrom}
                    onChange={handleDateFromChange}
                  />
                </div>
                <div className="dashboard-filter-field">
                  <label htmlFor="dashboard-date-to-err">Date To</label>
                  <input
                    id="dashboard-date-to-err"
                    type="date"
                    max={today}
                    value={dateTo}
                    onChange={handleDateToChange}
                  />
                </div>
                <button
                  type="button"
                  className="secondary-btn dashboard-today-btn"
                  onClick={handleResetToday}
                >
                  Today
                </button>
                {dateError && (
                  <div className="dashboard-date-inline-error" role="alert">
                    <span><TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span> {dateError}
                  </div>
                )}
              </div>
              <div className="dashboard-period-caption">
                {getPeriodCaption(appliedPeriod.dateFrom, appliedPeriod.dateTo, today)}
              </div>
            </div>
          )}
          <div className="alert error">{error}</div>
        </SectionCard>
      </div>
    );
  }

  if (!summary) {
    return <div className="panel-loading">Loading dashboard...</div>;
  }

  const comparisonChartData = [
    { label: "Sales", value: Number(summary.sales?.totalSales || 0) },
    { label: "Collected", value: Number(summary.sales?.collected || 0) },
    ...(summary.profit
      ? [
          { label: "COGS", value: Number(summary.profit.totalCogs || 0) },
          { label: "Gross Profit", value: Number(summary.profit.grossProfit || 0), tone: Number(summary.profit.grossProfit || 0) < 0 ? "danger" : "positive" },
          { label: "Net Profit", value: Number(summary.profit.netProfit || 0), tone: Number(summary.profit.netProfit || 0) < 0 ? "danger" : "positive" }
        ]
      : []),
    { label: "Purchases", value: Number(summary.purchases?.totalPurchases || 0) },
    { label: "Expenses", value: Number(summary.expenses?.totalExpenses || 0) }
  ];

  const financialFlowDonut = [
    { label: "Collections received (all methods)", value: Number(summary.sales?.collected || 0), color: "var(--positive)" },
    { label: "Receivables Pending", value: Number(summary.receivables?.pendingReceivables || 0), color: "var(--info)" },
    { label: "Purchases Paid", value: Number(summary.purchases?.paidOut || 0), color: "var(--warning)" },
    { label: "Expenses", value: Number(summary.expenses?.totalExpenses || 0), color: "var(--danger)" }
  ].filter((d) => d.value > 0);

  return (
    <div className="page-grid">
      <SectionCard
        title="Daily Dashboard"
        subtitle="Current day sales, purchases, stock, dues, and reminders."
        action={
          <div className="toolbar">
            {isCompanyAdmin && (
            <select value={branchId} onChange={(event) => setBranchId(event.target.value)}>
              <option value="">All branches</option>
              {context.branches?.map((branch) => {
                const isExp = branch.is_expired || branch.isExpired || branch.effective_status === "expired" || branch.subscription_status === "expired";
                return (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}{isExp ? " [Expired]" : ""}
                  </option>
                );
              })}
            </select>
            )}
            {!isCompanyAdmin && (
              <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            )}
          </div>
        }
      >
        {isCompanyAdmin && isSelectedBranchExpired && (
          <div
            className="alert-banner"
            style={{
              background: "var(--danger-bg)",
              border: "1px solid var(--danger-border)",
              borderRadius: "10px",
              padding: "0.75rem 1rem",
              marginBottom: "1rem",
              display: "flex",
              alignItems: "center",
              gap: "0.75rem"
            }}
          >
            <span style={{ fontSize: "1.2rem" }}><Building2 size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
            <div style={{ fontSize: "0.88rem" }}>
              <strong>Notice:</strong> Branch <strong>{selectedBranch.name} ({selectedBranch.code})</strong> subscription is currently expired. Operational checkout and inventory modifications are restricted for staff, but comprehensive dashboard metrics, historical sales, and financial balances remain fully accessible to the Company Admin.
            </div>
          </div>
        )}
        {error ? <div className="alert error">{error}</div> : null}

        {isCompanyAdmin && (
          <div className="dashboard-filter-container">
            <div className="dashboard-filter-row">
              <div className="dashboard-filter-field">
                <label htmlFor="dashboard-date-from">Date From</label>
                <input
                  id="dashboard-date-from"
                  type="date"
                  value={dateFrom}
                  onChange={handleDateFromChange}
                />
              </div>
              <div className="dashboard-filter-field">
                <label htmlFor="dashboard-date-to">Date To</label>
                <input
                  id="dashboard-date-to"
                  type="date"
                  max={today}
                  value={dateTo}
                  onChange={handleDateToChange}
                />
              </div>
              <button
                type="button"
                className="secondary-btn dashboard-today-btn"
                onClick={handleResetToday}
              >
                Today
              </button>
              {dateError && (
                <div className="dashboard-date-inline-error" role="alert">
                  <span><TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span> {dateError}
                </div>
              )}
            </div>
            <div className="dashboard-period-caption">
              {getPeriodCaption(appliedPeriod.dateFrom, appliedPeriod.dateTo, today)}
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="panel-loading">Loading dashboard...</div>
        ) : (
          <div className="stats-grid">
            {summary.profit && (
              <>
                <StatCard
                  label="Net Operating Profit"
                  value={`PKR ${Number(summary.profit.netProfit).toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                  tone={summary.profit.isProfitable ? "positive" : "danger"}
                  badge={summary.profit.isProfitable ? "PROFIT" : "LOSS"}
                  subtitle={`Net Margin: ${summary.profit.netMarginPct}% • Month to ${summary.profit.mtd?.monthToDate || displayPeriodStr}: PKR ${Number(summary.profit.mtd?.netProfit || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                />
                <StatCard
                  label="Gross Trading Profit"
                  value={`PKR ${Number(summary.profit.grossProfit).toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                  tone={summary.profit.grossProfit >= 0 ? "positive" : "danger"}
                  subtitle={`Gross Margin: ${summary.profit.grossMarginPct}% on Turnover`}
                />
                <StatCard
                  label="Cost of Goods Sold (COGS)"
                  value={`PKR ${Number(summary.profit.totalCogs).toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                  tone="warning"
                  subtitle={`Cost of items sold in selected period (${displayPeriodStr})`}
                />
              </>
            )}
            <StatCard label="Total Sales" value={`PKR ${Number(summary.sales.totalSales).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} tone="positive" />
            <StatCard label="Total Purchases" value={`PKR ${Number(summary.purchases.totalPurchases).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} />
            <StatCard label="Collections Received" value={`PKR ${Number(summary.sales.collected).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} tone="positive" subtitle="All payment methods, selected period" />
            <StatCard label="Payments Made" value={`PKR ${Number(summary.purchases.paidOut).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} />
            <StatCard label="Total Expenses" value={`PKR ${Number(summary.expenses.totalExpenses).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} tone="warning" />
            <StatCard label="Handsets In Hand" value={`${summary.stock.inHandCount} units`} subtitle={`Accessories: ${Number(summary.stock.accessoryUnits || 0)} units • In transit: ${Number(summary.stock.inTransitUnits || 0)} units`} />
            {showStockValue && (
              <StatCard label="Stock Value" value={`PKR ${Number(summary.stock.stockValue).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} subtitle={`Handsets PKR ${Number(summary.stock.handsetStockValue || 0).toLocaleString()} • Accessories PKR ${Number(summary.stock.accessoryStockValue || 0).toLocaleString()} • In transit PKR ${Number(summary.stock.inTransitStockValue || 0).toLocaleString()}`} />
            )}
            <StatCard label="Pending Receivables" value={`PKR ${Number(summary.receivables.pendingReceivables).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} tone="positive" />
            <StatCard label="Pending Payables" value={`PKR ${Number(summary.payables.pendingPayables).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} tone="warning" />
            <StatCard label="Due In Selected Period" value={`PKR ${Number(summary.receivables.dueInSelectedPeriod ?? summary.receivables.dueToday).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} tone="warning" subtitle={displayPeriodStr} />
            <StatCard label="Overdue Before Selected Period" value={`PKR ${Number(summary.receivables.overdueBeforeSelectedPeriod ?? summary.receivables.overdue).toLocaleString(undefined, { maximumFractionDigits: 2 })}`} tone="danger" />
          </div>
        )}
      </SectionCard>

      {/* Company Admin Profit & Margins Executive Center */}
      {!isLoading && summary.profit && (
        <SectionCard
          title="Company Profitability & Trading Margin Audit"
          subtitle={`Audited daily profit equation and Month-to-Date (MTD) cumulative yield for ${displayPeriodStr}.`}
          action={
            <div style={{ display: "flex", gap: "8px" }}>
              <button
                type="button"
                className="secondary-btn btn-sm"
                onClick={() => onNavigate && onNavigate("reports_pnl")}
                style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}
                title="Open Profit & Loss in Reports section"
              >
                <Coins size={18} strokeWidth={1.5} aria-hidden="true" /> Open Profit & Loss →
              </button>
            </div>
          }
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "20px" }}>
            {/* Daily Profit Breakdown Card */}
            <div
              style={{
                border: "1px solid var(--border)",
                borderRadius: "10px",
                padding: "16px",
                background: "var(--card-bg)",
                display: "flex",
                flexDirection: "column",
                gap: "8px"
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 600, fontSize: "0.95rem" }}>Daily Profit Waterfall ({displayPeriodStr})</span>
                <span
                  className={`status-pill ${summary.profit.isProfitable ? "status-success" : "status-danger"}`}
                  style={{ fontSize: "0.75rem", padding: "2px 8px" }}
                >
                  {summary.profit.isProfitable ? "● Net Profitable" : "Operating Loss"}
                </span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "0.88rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span className="muted">Gross Billed Sales:</span>
                  <strong>PKR {Number(summary.profit.grossSales).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong>
                </div>
                {summary.profit.saleRefunds > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--danger)" }}>
                    <span>Less: Customer Refunds:</span>
                    <span>-PKR {Number(summary.profit.saleRefunds).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                  </div>
                )}
                {summary.profit.repairRevenue > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--positive)" }}>
                    <span>Add: Delivered Repairs:</span>
                    <span>+PKR {Number(summary.profit.repairRevenue).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px dashed var(--border)", paddingTop: "4px" }}>
                  <span className="muted">Net Operating Turnover:</span>
                  <strong style={{ color: "var(--info)" }}>PKR {Number(summary.profit.netTurnover).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", color: "var(--warning)" }}>
                  <span>Less: Cost of Goods (COGS):</span>
                  <span>-PKR {Number(summary.profit.totalCogs).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid var(--border)", paddingTop: "4px" }}>
                  <span>Gross Trading Profit:</span>
                  <strong style={{ color: summary.profit.grossProfit >= 0 ? "var(--positive)" : "var(--danger)" }}>
                    PKR {Number(summary.profit.grossProfit).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    <span style={{ fontSize: "0.75rem", marginLeft: "4px", opacity: 0.85 }}>({summary.profit.grossMarginPct}%)</span>
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", color: "var(--danger)" }}>
                  <span>Less: Operating Expenses:</span>
                  <span>-PKR {Number(summary.profit.totalExpenses).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    borderTop: "2px solid var(--border)",
                    paddingTop: "8px",
                    marginTop: "4px",
                    fontSize: "1.05rem"
                  }}
                >
                  <strong>Net Operating Profit:</strong>
                  <strong style={{ color: summary.profit.netProfit >= 0 ? "var(--positive)" : "var(--danger)" }}>
                    PKR {Number(summary.profit.netProfit).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    <span style={{ fontSize: "0.78rem", marginLeft: "4px", opacity: 0.85 }}>({summary.profit.netMarginPct}%)</span>
                  </strong>
                </div>
              </div>
            </div>

            {/* MTD Cumulative Performance Card */}
            {summary.profit.mtd && (
              <div
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "16px",
                  background: "var(--card-bg)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px"
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontWeight: 600, fontSize: "0.95rem" }}>Month-to-Date (MTD) Profit Performance</span>
                  <span
                    className={`status-pill ${summary.profit.mtd.isProfitable ? "status-success" : "status-danger"}`}
                    style={{ fontSize: "0.75rem", padding: "2px 8px" }}
                  >
                    MTD: {summary.profit.mtd.isProfitable ? "Profitable" : "Loss"}
                  </span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "0.88rem" }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span className="muted">MTD Net Turnover:</span>
                    <strong>PKR {Number(summary.profit.mtd.netTurnover).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--warning)" }}>
                    <span>MTD Total COGS:</span>
                    <span>-PKR {Number(summary.profit.mtd.totalCogs).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid var(--border)", paddingTop: "4px" }}>
                    <span>MTD Gross Trading Profit:</span>
                    <strong style={{ color: summary.profit.mtd.grossProfit >= 0 ? "var(--positive)" : "var(--danger)" }}>
                      PKR {Number(summary.profit.mtd.grossProfit).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      <span style={{ fontSize: "0.75rem", marginLeft: "4px", opacity: 0.85 }}>({summary.profit.mtd.grossMarginPct}%)</span>
                    </strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--danger)" }}>
                    <span>MTD Operating Expenses:</span>
                    <span>-PKR {Number(summary.profit.mtd.expenses).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      borderTop: "2px solid var(--border)",
                      paddingTop: "8px",
                      marginTop: "4px",
                      fontSize: "1.05rem"
                    }}
                  >
                    <strong>MTD Net Operating Profit:</strong>
                    <strong style={{ color: summary.profit.mtd.netProfit >= 0 ? "var(--positive)" : "var(--danger)" }}>
                      PKR {Number(summary.profit.mtd.netProfit).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      <span style={{ fontSize: "0.78rem", marginLeft: "4px", opacity: 0.85 }}>({summary.profit.mtd.netMarginPct}%)</span>
                    </strong>
                  </div>
                  <div style={{ marginTop: "8px", fontSize: "0.8rem", color: "var(--text-muted)", background: "var(--info-bg)", padding: "8px 12px", borderRadius: "6px", border: "1px solid var(--info-border)" }}>
                     <strong>Profit Margin Tip:</strong> Net profit margin measures the actual profit kept from each rupee of turnover after accounting for cost of goods sold and operating overheads.
                  </div>
                </div>
              </div>
            )}
          </div>
        </SectionCard>
      )}

      {/* Visual Analytics Charts */}
      {!isLoading && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "20px" }}>
          <SectionCard title="Financial Flow Comparison" subtitle="Daily turnover, procurement, and overhead metrics.">
            <BarChart data={comparisonChartData} height={220} color="var(--info)" />
          </SectionCard>

          <SectionCard title="Cash & Working Capital Balance" subtitle="Breakdown of collections, dues, and operating expenses.">
            <DonutChart data={financialFlowDonut} size={180} />
          </SectionCard>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "20px" }}>
        {/* Branch Subscription Health Card */}
        {isCompanyAdmin && context.branches && context.branches.length > 0 && (
          <SectionCard
            title="Branch Subscriptions Health"
            subtitle="Current SaaS license and renewal status per store location."
          >
            <div className="stack-list">
              {context.branches.map((b) => {
                const isExp = b.is_expired || b.effective_status === "expired";
                const isGrace = b.is_grace || b.effective_status === "grace";
                const isTrial = b.effective_status === "trialing";
                const isSoon = b.is_expiring_soon;

                return (
                  <div
                    key={b.id}
                    className="list-row"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      borderLeft: isExp ? "4px solid var(--danger)" : isGrace ? "4px solid var(--warning)" : "4px solid var(--positive)",
                      paddingLeft: "12px"
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <strong>{b.name}</strong>
                        <span className="small muted font-mono">({b.code})</span>
                      </div>
                      <div style={{ fontSize: "0.82rem", color: "var(--text-muted)", marginTop: "2px" }}>
                        Package: {b.plan_name || "Starter"}
                        {b.current_period_ends_on && ` • Ends: ${new Date(b.current_period_ends_on).toLocaleDateString()}`}
                        {b.trial_ends_on && !b.current_period_ends_on && ` • Trial: ${new Date(b.trial_ends_on).toLocaleDateString()}`}
                      </div>
                    </div>
                    <div>
                      {isExp ? (
                        <span className="status-pill status-danger" style={{ fontSize: "0.75rem", padding: "3px 8px" }}>
                          <Ban size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Expired
                        </span>
                      ) : isGrace ? (
                        <span className="status-pill status-warning" style={{ fontSize: "0.75rem", padding: "3px 8px" }}>
                          <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Grace Period
                        </span>
                      ) : isSoon ? (
                        <span className="status-pill status-warning" style={{ fontSize: "0.75rem", padding: "3px 8px" }}>
                          <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Expiring Soon ({b.days_left}d)
                        </span>
                      ) : isTrial ? (
                        <span className="status-pill status-info" style={{ fontSize: "0.75rem", padding: "3px 8px" }}>
                          Trial ({b.days_left !== null ? `${b.days_left}d left` : "Active"})
                        </span>
                      ) : (
                        <span className="status-pill status-success" style={{ fontSize: "0.75rem", padding: "3px 8px" }}>
                          ● Active
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </SectionCard>
        )}

        <SectionCard title="Unread Notifications" subtitle={isCompanyAdmin ? "Branch alerts, due dates, and reminders." : "Alerts, due dates, and reminders."}>
          <div className="stack-list">
            {summary.notifications.length ? (
              summary.notifications.map((notification) => (
                <article key={notification.id} className="list-row" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem" }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap", marginBottom: "4px" }}>
                      <strong>{notification.title}</strong>
                      {isCompanyAdmin && notification.branch_name && (
                        <span
                          className="badge"
                          style={{
                            fontSize: "0.72rem",
                            padding: "1px 4px",
                            background: "var(--info-bg)",
                            color: "var(--info)",
                            border: "1px solid var(--info-border)",
                            borderRadius: "4px"
                          }}
                        >
                          {notification.branch_name} {notification.branch_code ? `(${notification.branch_code})` : ""}
                        </span>
                      )}
                    </div>
                    <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--text-muted)" }}>{notification.message}</p>
                  </div>
                  <span className="muted small" style={{ whiteSpace: "nowrap" }}>{notification.due_date || "No due date"}</span>
                </article>
              ))
            ) : (
              <p className="muted">No pending notifications.</p>
            )}
          </div>
        </SectionCard>
      </div>
    </div>
  );
}

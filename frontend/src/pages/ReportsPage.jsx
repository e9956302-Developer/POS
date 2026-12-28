import { useEffect, useState, useMemo, useRef } from "react";
import { isSingleBranchStaff } from "../utils/roles.js";
import { api } from "../api.js";
import { SectionCard } from "../components/SectionCard.jsx";
import { BarChart, DonutChart } from "../components/Charts.jsx";
import { exportToCSV } from "../utils/export.js";
import { formatDatePK, formatReportDateTime, getTodayDateStringPK } from "../utils/date.js";
import { summarizeInventory } from "../utils/inventorySummary.js";
import {
  reportBalanceAmount,
  resolveReportPeriodRange,
  buildSalesReportQuery,
  pnlDiscountAmount,
  pnlRepairRefundsAmount
} from "../utils/reportFigures.js";
import { openWhatsAppReminder } from "../utils/whatsapp.js";
import {
  filterReportRows,
  summarizeBalanceRows,
  summarizeSalesRows,
  summarizeSalaryRows,
} from "../utils/reportFilters.js";
import { SalaryVoucherModal } from "../components/SalaryVoucherModal.jsx";
import { PartnerDividendsPanel } from "../components/PartnerDividendsPanel.jsx";
import { BalanceSheetPanel } from "../components/BalanceSheetPanel.jsx";
import { LedgerPanel } from "../components/LedgerPanel.jsx";
import { ledgerBySubKey } from "../utils/ledgers.js";
import { ReportLetterhead, AccountingSummaryRibbon, ReportSignatures } from "../components/ReportTemplate.jsx";
import { Banknote, BarChart3, Coins, CreditCard, Download, Globe, Handshake, Hourglass, Package, Scale, TrendingDown, TrendingUp, TriangleAlert, Truck } from "lucide-react";

export const REPORT_TABS = [
  { key: "pnl", subKey: "pnl", label: "Profit & Loss", icon: <BarChart3 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Official Income Statement & Margins" },
  { key: "balance_sheet", subKey: "balance_sheet", label: "Balance Sheet", icon: <Scale size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Assets, Liabilities & Equity" },
  { key: "sales", subKey: "sales", label: "Sales & Turnover", icon: <TrendingUp size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Daily Turnover & Sales Trajectory" },
  { key: "expenses", subKey: "expenses", label: "Operating Expenses", icon: <TrendingDown size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Shop Overheads & Itemized Ledger" },
  { key: "inventory", subKey: "inventory", label: "Inventory Valuation", icon: <Package size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Physical Stock Asset Audit" },
  { key: "receivables", subKey: "receivables", label: "Accounts Receivable", icon: <CreditCard size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Customer Debts & Aging Schedule" },
  { key: "payables", subKey: "payables", label: "Accounts Payable", icon: <Truck size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Supplier Procurement Liabilities" },
  { key: "salaries", subKey: "payroll", label: "Salaries & Payroll", icon: <Banknote size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Staff Payroll Disbursement Ledger" },
  { key: "dividends", subKey: "dividends", label: "Partner Dividends", icon: <Handshake size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, subtitle: "Branch Equity & Profit Allocation" }];

export function normalizeReportSubPage(subPage) {
  // Separate Profit Report removed 23 Dec 2026: legacy links land on P&L.
  if (!subPage || subPage === "profit") return "pnl";
  if (subPage === "ledgers") return "ledgers_party";
  return subPage === "payroll" ? "salaries" : subPage;
}

export function ReportsPage({ context, activeSubPage, onNavigateSubPage, onOpenItemHistory }) {
  const isStaff = context?.isSingleBranchStaff ?? isSingleBranchStaff(context?.session);
  const [activeTab, setActiveTab] = useState(() => {
    const initial = normalizeReportSubPage(activeSubPage);
    return isStaff && initial === "dividends" ? "pnl" : initial;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [showSalesChart, setShowSalesChart] = useState(false);
  const [showBrandChart, setShowBrandChart] = useState(false);

  // Sync activeTab with activeSubPage from sidebar
  useEffect(() => {
    if (activeSubPage) {
      const normalized = normalizeReportSubPage(activeSubPage);
      const target = isStaff && normalized === "dividends" ? "pnl" : normalized;
      if (target !== activeTab) {
        setActiveTab(target);
      }
    }
  }, [activeSubPage]);

  const activeLedger = ledgerBySubKey(activeTab);

  function handleTabChange(tabKey) {
    if (isStaff && tabKey === "dividends") tabKey = "pnl";
    setSearch("");
    setActiveTab(tabKey);
    if (onNavigateSubPage) {
      const subKey = tabKey === "salaries" ? "payroll" : tabKey;
      onNavigateSubPage(subKey);
    }
  }

  const defaultBranchId = context?.session?.branch_id || context?.session?.branchId || (context?.branches?.[0]?.id ? String(context.branches[0].id) : "all");

  // Filter States
  const [reportBranchId, setReportBranchId] = useState(defaultBranchId);
  const [reportPeriod, setReportPeriod] = useState("this_month");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");

  useEffect(() => {
    if (activeTab === "dividends" && reportBranchId === "all" && context?.branches?.length) {
      const preferredBranch = context?.session?.branch_id || context.branches[0].id;
      setReportBranchId(String(preferredBranch));
    }
  }, [activeTab, reportBranchId, context?.branches, context?.session?.branch_id]);

  // Data States
  const [pnlData, setPnlData] = useState(null);
  const [expenseList, setExpenseList] = useState([]);
  const [expenseCategoryFilter, setExpenseCategoryFilter] = useState("all");
  const [dividendData, setDividendData] = useState(null);
  const [inventoryReport, setInventoryReport] = useState([]);
  const [receivablesReport, setReceivablesReport] = useState([]);
  const [payablesReport, setPayablesReport] = useState([]);
  const [salesReport, setSalesReport] = useState([]);

  // Salaries & Payroll Report States
  const [salaryReport, setSalaryReport] = useState([]);
  const [salaryMonthFilter, setSalaryMonthFilter] = useState(getTodayDateStringPK().slice(0, 7));
  const [salaryTimeScope, setSalaryTimeScope] = useState("month"); // "month" | "all"
  const [salarySearch, setSalarySearch] = useState("");
  const [viewingSalaryVoucher, setViewingSalaryVoucher] = useState(null);

  const [search, setSearch] = useState("");

  const companyName = context?.companyName || context?.session?.business_name || context?.session?.businessName || "DigitalMarkaz360";
  const companyLogo = context?.companyLogo || context?.session?.business_logo || context?.session?.logo_url || (typeof window !== "undefined" && window.__POS_COMPANY_LOGO__) || null;
  const branchName = context?.session?.branch_name || context?.session?.branchName || "All Outlets";
  const softwareName = context?.session?.business_software_name || context?.session?.software_name || "DigitalMarkaz360";

  const activeBranchName = useMemo(() => {
    if (reportBranchId === "all") return "All Store Outlets";
    const b = context.branches?.find((item) => String(item.id) === String(reportBranchId));
    return b?.name || branchName;
  }, [reportBranchId, context.branches, branchName]);

  const activeBranch = useMemo(() => {
    if (!reportBranchId || reportBranchId === "all") return null;
    return context.branches?.find((item) => String(item.id) === String(reportBranchId)) || null;
  }, [reportBranchId, context.branches]);

  const currentPeriodLabel = useMemo(() => {
    if (activeTab === "pnl") return pnlData?.period?.label || (reportPeriod === "this_month" ? "This Month" : reportPeriod);
    if (activeTab === "dividends") return dividendData?.period?.label || "Current Period";
    if (activeLedger) return activeLedger.label;
    if (activeTab === "salaries") return salaryTimeScope === "month" ? `Month: ${salaryMonthFilter}` : "All Historical Months";
    if (activeTab === "expenses") return resolveReportPeriodRange(reportPeriod, customStart, customEnd).label;
    if (activeTab === "sales") return resolveReportPeriodRange(reportPeriod, customStart, customEnd).label;
    return `As of ${formatDatePK(new Date())}`;
  }, [activeTab, pnlData, dividendData, salaryTimeScope, salaryMonthFilter, reportPeriod, customStart, customEnd]);

  const exportMeta = {
    companyName,
    branchName: activeBranchName,
    omitBranch: isStaff,
    softwareName,
    reportTitle: activeLedger
      ? activeLedger.label
      : activeTab === "pnl"
        ? `Profit & Loss Statement (${pnlData?.period?.label || "Report"})`
        : activeTab === "expenses"
        ? "Operating Expenses Breakdown"
        : activeTab === "dividends"
        ? `Branch Dividend Payout & Profit Distribution (${dividendData?.period?.label || "Report"})`
        : activeTab === "inventory"
        ? "Inventory Valuation Report"
        : activeTab === "receivables"
        ? "Customer Receivables Ledger"
        : activeTab === "payables"
        ? "Supplier Accounts Payable Report"
        : activeTab === "salaries"
        ? `Staff Salaries & Payroll Disbursement Ledger (${salaryTimeScope === "month" ? salaryMonthFilter : "All Months"})`
        : "Revenue Trajectory Report"
  };

  useEffect(() => {
    loadActiveReport();
  }, [activeTab, reportBranchId, reportPeriod, salaryMonthFilter, salaryTimeScope]);

  const loadSeqRef = useRef(0);
  async function loadActiveReport(rangeOverride = null) {
    const loadSeq = ++loadSeqRef.current;
    setLoading(true);
    setError("");
    try {
      const q = new URLSearchParams();
      if (reportBranchId && reportBranchId !== "all") q.append("branchId", String(reportBranchId));
      const hasRangeOverride = typeof rangeOverride?.startDate === "string" || typeof rangeOverride?.endDate === "string";
      const resolvedPeriod = hasRangeOverride ? "custom" : reportPeriod;
      if (resolvedPeriod) q.append("period", resolvedPeriod);
      const startDate = (hasRangeOverride && rangeOverride.startDate) || customStart;
      const endDate = (hasRangeOverride && rangeOverride.endDate) || customEnd;
      if (resolvedPeriod === "custom" && startDate) q.append("startDate", startDate);
      if (resolvedPeriod === "custom" && endDate) q.append("endDate", endDate);

      if (activeTab === "balance_sheet") {
        // BalanceSheetPanel loads itself (as-of/comparison dates).
      } else if (activeTab === "pnl") {
        const data = await api.reportPnL(`?${q.toString()}`);
        if (loadSeq !== loadSeqRef.current) return;
        setPnlData(data);
      } else if (activeTab === "dividends" && !isStaff) {
        const data = await api.reportDividends(`?${q.toString()}`);
        if (loadSeq !== loadSeqRef.current) return;
        setDividendData(data);
      } else if (activeTab === "expenses") {
        const expQuery = new URLSearchParams();
        if (reportBranchId && reportBranchId !== "all") expQuery.append("branchId", String(reportBranchId));
        const range = resolveReportPeriodRange(resolvedPeriod, startDate, endDate);
        expQuery.append("from", range.startDate);
        expQuery.append("to", range.endDate);
        const data = await api.expenses(`?${expQuery.toString()}`);
        if (loadSeq !== loadSeqRef.current) return;
        setExpenseList(Array.isArray(data) ? data : []);
      } else if (activeTab === "inventory") {
        const data = await api.reportInventory(reportBranchId);
        if (loadSeq !== loadSeqRef.current) return;
        setInventoryReport(Array.isArray(data) ? data : (data.rows || []));
      } else if (activeTab === "receivables") {
        const data = await api.reportReceivables(reportBranchId);
        if (loadSeq !== loadSeqRef.current) return;
        setReceivablesReport(Array.isArray(data) ? data : (data.rows || []));
      } else if (activeTab === "payables") {
        const data = await api.reportPayables(reportBranchId);
        if (loadSeq !== loadSeqRef.current) return;
        setPayablesReport(Array.isArray(data) ? data : (data.rows || []));
      } else if (activeTab === "sales") {
        const data = await api.sales(
          buildSalesReportQuery({
            branchId: reportBranchId,
            period: resolvedPeriod,
            customStart: startDate,
            customEnd: endDate
          })
        );
        if (loadSeq !== loadSeqRef.current) return;
        setSalesReport(data.data || (Array.isArray(data) ? data : []));
      } else if (activeTab === "salaries") {
        const salParams = new URLSearchParams();
        if (reportBranchId && reportBranchId !== "all") salParams.append("branchId", String(reportBranchId));
        if (salaryTimeScope === "month" && salaryMonthFilter) salParams.append("month", salaryMonthFilter);
        const salData = await api.salaries(salParams.toString() ? `?${salParams.toString()}` : "");
        if (loadSeq !== loadSeqRef.current) return;
        setSalaryReport(Array.isArray(salData) ? salData : []);
      }
    } catch (err) {
      if (loadSeq === loadSeqRef.current) setError(err.message || "Failed to load report data.");
    } finally {
      if (loadSeq === loadSeqRef.current) setLoading(false);
    }
  }

  // --- ONE FILTERED DATASET PER REPORT (23 Dec 2026) ---
  // Rows, sums, summary boxes, CSV and print all use these filtered sets.
  const filteredInventory = useMemo(
    () => filterReportRows(inventoryReport, search, ["branch_name", "company", "model_name", "item_type"]),
    [inventoryReport, search]
  );
  const invSummary = useMemo(() => summarizeInventory(filteredInventory), [filteredInventory]);

  const filteredReceivables = useMemo(
    () => filterReportRows(receivablesReport, search, ["customer_name", "party_name", "phone", "customer_phone", "invoice_number"]),
    [receivablesReport, search]
  );
  const recSummary = useMemo(
    () => summarizeBalanceRows(filteredReceivables, { nameFields: ["customer_name", "party_name"] }),
    [filteredReceivables]
  );

  const filteredPayables = useMemo(
    () => filterReportRows(payablesReport, search, ["vendor_name", "party_name", "phone", "invoice_number"]),
    [payablesReport, search]
  );
  const paySummary = useMemo(() => {
    const summary = summarizeBalanceRows(filteredPayables, { nameFields: ["vendor_name", "party_name"] });
    return { totalPayable: summary.totalBalance, totalVendors: summary.totalParties, recordCount: summary.recordCount };
  }, [filteredPayables]);

  const filteredSales = useMemo(
    () => filterReportRows(salesReport, search, ["invoice_number", "customer_name", "customer_phone", "payment_method"]),
    [salesReport, search]
  );
  const salesSummary = useMemo(() => summarizeSalesRows(filteredSales), [filteredSales]);

  const isSearchFiltered = search.trim().length > 0;

  // --- SALES TREND DATA (filtered set) ---
  const salesChartData = useMemo(() => {
    const dayMap = {};
    for (const s of filteredSales) {
      const day = String(s.sale_date || "").slice(0, 10);
      if (day) {
        dayMap[day] = (dayMap[day] || 0) + Number(s.final_total || s.total_amount || 0);
      }
    }
    return Object.entries(dayMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, value]) => ({ label, value }));
  }, [filteredSales]);

  function triggerPrint() {
    window.print();
  }

  function handleExportPnLCSV() {
    if (!pnlData) return;
    const fin = pnlData.financials;
    const rows = [
      { LineItem: "Gross Sales Revenue", Amount: Math.round(fin.grossSales) },
      { LineItem: "Less: Discount", Amount: -Math.round(pnlDiscountAmount(fin)) },
      { LineItem: "Less: Customer Sale Returns / Refunds", Amount: -Math.round(fin.saleRefunds) },
      { LineItem: "Add: Delivered Repair Service Income", Amount: Math.round(fin.repairRevenue) },
      { LineItem: "Less: Repair Refunds", Amount: -Math.round(pnlRepairRefundsAmount(fin)) },
      { LineItem: "Net Operating Trading Revenue", Amount: Math.round(fin.adjustedRevenue) },
      { LineItem: "Less: Cost of Goods Sold (COGS)", Amount: -Math.round(fin.totalCogs) },
      { LineItem: "Gross Trading Profit", Amount: Math.round(fin.grossProfit) },
      { LineItem: "Gross Profit Margin (%)", Amount: `${fin.grossMarginPct}%` },
      ...(fin.expenseBreakdown || []).map((e) => ({
        LineItem: `Operating Expense: ${e.category}`,
        Amount: -Math.round(Number(e.amount || 0))
      })),
      { LineItem: "Total Operating Expenses & Payroll", Amount: -Math.round(fin.totalExpenses) },
      { LineItem: "Net Operating Profit / (Loss)", Amount: Math.round(fin.netProfit) },
      { LineItem: "Net Profit Margin (%)", Amount: `${fin.netMarginPct}%` }
    ];

    exportToCSV("Profit_And_Loss_Statement", rows, [], exportMeta);
  }

  function handleExportDividendCSV() {
    if (!dividendData) return;
    const exportRows = (dividendData.dividends?.partnerDistributions || []).map((p) => ({
      "Partner Name": p.partnerName,
      "Phone": p.phone || "—",
      "CNIC": p.cnic || "—",
      "Branch Equity Share (%)": `${p.sharePercentage.toFixed(2)}%`,
      "Net Dividend Payout (Rs.)": Math.round(p.dividendAmount || 0),
      "Loss Share Allocated (Rs.)": Math.round(p.lossShareAmount || 0),
      "Distribution Status": p.status
    }));

    exportToCSV("Branch_Dividend_Payout_Report", exportRows, [], exportMeta);
  }

  // --- OPERATING EXPENSES FILTERED LEDGER ---
  const filteredExpenses = useMemo(() => {
    return expenseList.filter((exp) => {
      if (expenseCategoryFilter !== "all" && exp.category !== expenseCategoryFilter) return false;
      if (!search) return true;
      const q = search.toLowerCase();
      return (
        (exp.title && exp.title.toLowerCase().includes(q)) ||
        (exp.notes && exp.notes.toLowerCase().includes(q)) ||
        (exp.category && exp.category.toLowerCase().includes(q))
      );
    });
  }, [expenseList, expenseCategoryFilter, search]);

  const totalFilteredExpenseAmount = useMemo(() => {
    return filteredExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  }, [filteredExpenses]);

  // --- SALARIES & PAYROLL SUMMARY ---
  const filteredSalaryReport = useMemo(() => {
    if (!salarySearch.trim()) return salaryReport;
    const q = salarySearch.toLowerCase().trim();
    return salaryReport.filter(
      (s) =>
        s.employee_name?.toLowerCase().includes(q) ||
        String(s.employee_id).includes(q) ||
        s.designation?.toLowerCase().includes(q) ||
        s.branch_name?.toLowerCase().includes(q) ||
        s.payment_method?.toLowerCase().includes(q) ||
        s.notes?.toLowerCase().includes(q)
    );
  }, [salaryReport, salarySearch]);

  const salSummary = useMemo(() => {
    let totalBase = 0;
    let totalBonus = 0;
    let totalAdvance = 0;
    let totalDeductions = 0;
    let totalNet = 0;

    for (const s of filteredSalaryReport) {
      totalBase += Number(s.base_salary || 0);
      totalBonus += Number(s.bonus || 0);
      totalAdvance += Number(s.advance_deduction || 0);
      totalDeductions += Number(s.deductions || 0);
      totalNet += Number(s.net_salary || 0);
    }

    return {
      count: filteredSalaryReport.length,
      totalBase,
      totalBonus,
      totalAdvance,
      totalDeductions,
      totalNet
    };
  }, [filteredSalaryReport]);

  function handleExportSalaryCSV() {
    const cols = [
      { key: "id", label: "VOUCHER #" },
      { key: "salary_month", label: "SALARY MONTH" },
      { key: "payment_date", label: "PAYMENT DATE" },
      { key: "employee_name", label: "EMPLOYEE NAME" },
      { key: "designation", label: "DESIGNATION" },
      { key: "branch_name", label: "BRANCH" },
      { key: "base_salary", label: "BASE SALARY" },
      { key: "bonus", label: "BONUS (+)" },
      { key: "advance_deduction", label: "ADVANCE DEDUCTED (-)" },
      { key: "deductions", label: "OTHER DEDUCTIONS (-)" },
      { key: "net_salary", label: "NET SALARY PAID" },
      { key: "payment_method", label: "PAYMENT METHOD" },
      { key: "paid_by_name", label: "AUTHORIZED BY" },
      { key: "notes", label: "NOTES" }
    ];
    exportToCSV(
      `Salary_Payroll_Report_${salaryTimeScope === "month" ? salaryMonthFilter : "All_Months"}`,
      filteredSalaryReport,
      cols,
      {
        ...exportMeta,
        reportTitle: `Salaries & Payroll Disbursement Report (${salaryTimeScope === "month" ? `Month: ${salaryMonthFilter}` : "All Historical Records"})`
      }
    );
  }

  function handleActiveExport() {
    if (activeTab === "pnl") {
      handleExportPnLCSV();
    } else if (activeTab === "dividends") {
      handleExportDividendCSV();
    } else if (activeTab === "expenses") {
      exportToCSV("Expenses_Ledger_Report", filteredExpenses, [], exportMeta);
    } else if (activeTab === "inventory") {
      exportToCSV("Inventory_Valuation_Report", filteredInventory, [], exportMeta);
    } else if (activeTab === "receivables") {
      exportToCSV("Customer_Receivables_Report", filteredReceivables, [], exportMeta);
    } else if (activeTab === "payables") {
      exportToCSV("Supplier_Payables_Report", filteredPayables, [], exportMeta);
    } else if (activeTab === "sales") {
      exportToCSV("Sales_Revenue_Ledger", filteredSales, [], exportMeta);
    } else if (activeTab === "salaries") {
      handleExportSalaryCSV();
    }
  }

  return (
    <div className="report-page">
      {/* Accounting Filter & Action Bar */}

      {/* 2. Streamlined Accounting Filter & Action Bar */}
      <div className="accounting-filter-toolbar no-print">
        <div className="accounting-filter-controls">
          {/* Store / Branch Selector: Company Admin only — staff are
              linked to one branch, no selection on any tab (incl. Balance Sheet). */}
          {!isStaff && (
          <label className="accounting-filter-label">
            <span>Store:</span>
            <select
              value={reportBranchId}
              onChange={(e) => setReportBranchId(e.target.value)}
              className="accounting-filter-select"
            >
              {activeTab !== "dividends" && <option value="all">All Store Outlets</option>}
              {context.branches?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          </label>
          )}

          {/* Period Selector for P&L, Expenses, Dividends, Sales */}
          {["pnl", "expenses", "dividends", "sales"].includes(activeTab) && (
            <div className="accounting-period-pills">
              {[
                { key: "this_month", label: "This Month" },
                { key: "last_month", label: "Last Month" },
                { key: "this_quarter", label: "This Quarter" },
                { key: "last_quarter", label: "Last Quarter" },
                { key: "this_year", label: "Full Year" },
                { key: "custom", label: "Custom" }
              ].map((p) => (
                <button
                  key={p.key}
                  type="button"
                  className={`accounting-period-pill ${reportPeriod === p.key ? "active" : ""}`}
                  onClick={() => setReportPeriod(p.key)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}

          {/* Custom Date Inputs */}
          {reportPeriod === "custom" && ["pnl", "expenses", "dividends", "sales"].includes(activeTab) && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="accounting-filter-input"
              />
              <span style={{ fontSize: "0.8rem", color: "var(--muted)" }}>to</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="accounting-filter-input"
              />
              <button
                type="button"
                className="primary-btn btn-sm"
                onClick={loadActiveReport}
              >
                Apply
              </button>
            </div>
          )}

          {/* Scope & Month selector for Salaries */}
          {activeTab === "salaries" && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
              <select
                value={salaryTimeScope}
                onChange={(e) => setSalaryTimeScope(e.target.value)}
                className="accounting-filter-select"
              >
                <option value="month">Specific Month</option>
                <option value="all">All Historical Months</option>
              </select>
              {salaryTimeScope === "month" && (
                <input
                  type="month"
                  value={salaryMonthFilter}
                  onChange={(e) => setSalaryMonthFilter(e.target.value)}
                  className="accounting-filter-input"
                />
              )}
            </div>
          )}
        </div>

        {/* Accounting Action Buttons (ledger shell carries its own) */}
        {!activeLedger && (
        <div className="accounting-toolbar-actions">
          <button
            type="button"
            className="secondary-btn btn-sm"
            onClick={triggerPrint}
            title="Print formal accounting statement on A4 or export to PDF"
          >
            Print Statement (A4)
          </button>
          <button
            type="button"
            className="secondary-btn btn-sm"
            onClick={handleActiveExport}
            title="Download CSV statement"
          >
            Export CSV
          </button>
        </div>
        )}
      </div>

      {!activeLedger && (isSearchFiltered || salarySearch.trim() || expenseCategoryFilter !== "all") && (
        <div className="report-filtered-indicator no-print" role="status">
          <span>Filtered{search.trim() ? `: “${search.trim()}”` : ""}{salarySearch.trim() ? `: “${salarySearch.trim()}”` : ""}{expenseCategoryFilter !== "all" ? ` · Category: ${expenseCategoryFilter}` : ""} — rows, sums and summary show the filtered set only.</span>
          <button type="button" className="ghost-btn btn-sm" onClick={() => { setSearch(""); setSalarySearch(""); setExpenseCategoryFilter("all"); }}>Clear filter</button>
        </div>
      )}

      {/* 3. Executive Corporate Letterhead for Statement Presentation.
          Hidden on screen for every report tab (owner ruling 22 Dec 2026);
          print rendering is unchanged for every report. */}
      <div className="report-letterhead-print-only">
      <ReportLetterhead
        context={context}
        activeBranchName={activeBranchName}
        activeBranch={activeBranch}
        periodLabel={currentPeriodLabel}
        title={
          activeLedger
            ? activeLedger.label.toUpperCase()
            : activeTab === "pnl"
            ? "STATEMENT OF PROFIT & LOSS / COMPREHENSIVE INCOME"
            : activeTab === "expenses"
            ? "OPERATING EXPENSES & OVERHEADS AUDIT LEDGER"
            : activeTab === "balance_sheet"
            ? "BALANCE SHEET"
            : activeTab === "dividends"
            ? "BRANCH EQUITY & PARTNER DIVIDEND DISTRIBUTION"
            : activeTab === "inventory"
            ? "INVENTORY ASSET VALUATION & STOCK LEVEL AUDIT"
            : activeTab === "receivables"
            ? "ACCOUNTS RECEIVABLE & DEBT AGING SCHEDULE"
            : activeTab === "payables"
            ? "SUPPLIER ACCOUNTS PAYABLE & PROCUREMENT AGING"
            : activeTab === "salaries"
            ? "EXECUTIVE SALARIES & PAYROLL DISBURSEMENT STATEMENT"
            : "SALES REVENUE & TURNOVER ANALYTICS REPORT"
        }
        subtitle={
          activeLedger
            ? "Opening Balance, Movements & Running Balance"
            : activeTab === "pnl"
            ? "Official Audited Income Statement & Profit Margins"
            : activeTab === "expenses"
            ? "Detailed Chronological Audit of Operating Costs & Overhead Expenses"
            : activeTab === "balance_sheet"
            ? "Assets, Liabilities & Equity As Of Date"
            : activeTab === "dividends"
            ? "Partner Dividend Allocations Computed From Certified Net Profit"
            : activeTab === "inventory"
            ? "Physical Stock Valuation & Potential Retail Turnover Audit"
            : activeTab === "receivables"
            ? "Outstanding Customer Credit Balances & Aging Analysis"
            : activeTab === "payables"
            ? "Outstanding Supplier Procurement Liabilities & Settlement Schedule"
            : activeTab === "salaries"
            ? "Itemized Payroll Audit with Bonuses, Advances & Net Cash Disbursed"
            : "Daily Turnover Performance, Volume & Payment Channels"
        }
        docRef={
          activeLedger ? `REP-LEDGER-${activeLedger.id.toUpperCase()}` :
          activeTab === "pnl" ? `REP-PNL-${(reportPeriod || "CUR").toUpperCase()}` :
          activeTab === "salaries" ? `REP-PAYROLL-${salaryTimeScope === "month" ? salaryMonthFilter.replace("-", "") : "ALL"}` :
          activeTab === "balance_sheet" ? "REP-BALANCE-SHEET" :
          activeTab === "dividends" ? `REP-DIV-${reportBranchId}` :
          activeTab === "inventory" ? "REP-INV-ASSETS" :
          activeTab === "receivables" ? "REP-AR-AGING" :
          activeTab === "payables" ? "REP-AP-LEDGER" :
          activeTab === "expenses" ? "REP-EXP-AUDIT" :
          "REP-REV-TRAJECTORY"
        }
      />
      </div>

      {error && <div className="alert-banner alert-error no-print">{error}</div>}

      {/* ======================================================== */}
      {/* TAB 1: PROFIT & LOSS (INCOME STATEMENT) */}
      {/* ======================================================== */}
      {/* ======================================================== */}
      {/* TAB 1: PROFIT & LOSS (INCOME STATEMENT) */}
      {/* ======================================================== */}
      {activeTab === "pnl" && (
        <>
          {/* Executive P&L Key Financial Metrics */}
          <AccountingSummaryRibbon
            title="Executive Income & Margin Summary"
            items={[
              {
                label: "Net Operating Turnover",
                value: `Rs. ${Math.round(pnlData?.financials?.adjustedRevenue || 0).toLocaleString()}`,
                subtitle: `${pnlData?.financials?.totalOrders || 0} orders • Refunds: Rs. ${Math.round(pnlData?.financials?.saleRefunds || 0).toLocaleString()}`,
                tone: "info"
              },
              {
                label: "Cost of Goods Sold (COGS)",
                value: `(Rs. ${Math.round(pnlData?.financials?.totalCogs || 0).toLocaleString()})`,
                subtitle: `Gross Profit: Rs. ${Math.round(pnlData?.financials?.grossProfit || 0).toLocaleString()}`,
                tone: "warning"
              },
              {
                label: "Gross Trading Margin",
                value: `${pnlData?.financials?.grossMarginPct || "0.00"}%`,
                subtitle: `Gross Profit / Net Revenue`,
                tone: (pnlData?.financials?.grossProfit || 0) >= 0 ? "success" : "danger"
              },
              {
                label: "Operating Overheads",
                value: `(Rs. ${Math.round(pnlData?.financials?.totalExpenses || 0).toLocaleString()})`,
                subtitle: `${pnlData?.financials?.expenseBreakdown?.length || 0} cost heads audited`,
                tone: "danger"
              },
              {
                label: "Net Operating Profit / (Loss)",
                value: `Rs. ${Math.round(pnlData?.financials?.netProfit || 0).toLocaleString()}`,
                subtitle: `Net Margin: ${pnlData?.financials?.netMarginPct || "0.00"}%`,
                tone: (pnlData?.financials?.netProfit || 0) >= 0 ? "success" : "danger",
                badge: (pnlData?.financials?.netProfit || 0) >= 0 ? "NET PROFIT" : "NET LOSS"
              }
            ]}
          />

          {/* Detailed Accounting Income Statement */}
          <SectionCard
            title={isStaff ? "Profit & Loss Statement" : `Profit & Loss Statement — ${pnlData?.branch?.name || activeBranchName}`}
            subtitle={`Official Income Statement covering ${pnlData?.period?.label || "Period"}.`}
            action={
              <div style={{ display: "flex", gap: "8px" }} className="no-print">
                <button className="secondary-btn btn-sm" onClick={triggerPrint} title="Print statement">
                  Print
                </button>
                <button className="secondary-btn btn-sm" onClick={handleExportPnLCSV}>
                  Export CSV
                </button>
              </div>
            }
          >
            <div className="table-responsive">
              <table className="accounting-data-table">
                <thead>
                  <tr>
                    <th style={{ width: "65%" }}>Financial Line Item</th>
                    <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", width: "20%" }}>Amount (PKR)</th>
                    <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", width: "15%" }}>% of Net Turnover</th>
                  </tr>
                </thead>
                <tbody>
                  {/* REVENUE SECTION */}
                  <tr style={{ background: "var(--info-bg)", fontWeight: 600 }}>
                    <td colSpan={3}>1. OPERATING REVENUE & TURNOVER</td>
                  </tr>
                  <tr>
                    <td className="accounting-indent-1">Gross Billed Sales</td>
                    <td className="num-cell">
                      Rs. {Math.round(pnlData?.financials?.grossSales || 0).toLocaleString()}
                    </td>
                    <td className="num-cell muted">—</td>
                  </tr>
                  <tr>
                    <td className="accounting-indent-1 negative-amount">
                      Less: Discount
                    </td>
                    <td className="num-cell negative-amount">
                      (Rs. {Math.round(pnlDiscountAmount(pnlData?.financials)).toLocaleString()})
                    </td>
                    <td className="num-cell muted">—</td>
                  </tr>
                  <tr>
                    <td className="accounting-indent-1 negative-amount">
                      Less: Customer Sale Returns / Refunds
                    </td>
                    <td className="num-cell negative-amount">
                      (Rs. {Math.round(pnlData?.financials?.saleRefunds || 0).toLocaleString()})
                    </td>
                    <td className="num-cell muted">—</td>
                  </tr>
                  <tr>
                    <td className="accounting-indent-1 positive-amount">
                      Add: Delivered Repair Service Revenue
                    </td>
                    <td className="num-cell positive-amount">
                      +Rs. {Math.round(pnlData?.financials?.repairRevenue || 0).toLocaleString()}
                    </td>
                    <td className="num-cell muted">—</td>
                  </tr>
                  <tr>
                    <td className="accounting-indent-1 negative-amount">
                      Less: Repair Refunds
                    </td>
                    <td className="num-cell negative-amount">
                      (Rs. {Math.round(pnlRepairRefundsAmount(pnlData?.financials)).toLocaleString()})
                    </td>
                    <td className="num-cell muted">—</td>
                  </tr>
                  <tr className="accounting-subtotal-row">
                    <td>Total net operating turnover</td>
                    <td className="num-cell" style={{ fontSize: "1rem" }}>
                      Rs. {Math.round(pnlData?.financials?.adjustedRevenue || 0).toLocaleString()}
                    </td>
                    <td className="num-cell">100.00%</td>
                  </tr>

                  {/* COGS SECTION */}
                  <tr style={{ background: "var(--warning-bg)", fontWeight: 600 }}>
                    <td colSpan={3}>2. COST OF GOODS SOLD (COGS)</td>
                  </tr>
                  <tr>
                    <td className="accounting-indent-1 negative-amount">
                      Cost of Sold Handsets (IMEI) & Accessory Stock
                    </td>
                    <td className="num-cell negative-amount">
                      (Rs. {Math.round(pnlData?.financials?.totalCogs || 0).toLocaleString()})
                    </td>
                    <td className="num-cell">
                      {(pnlData?.financials?.adjustedRevenue || 0) > 0
                        ? `${(((pnlData?.financials?.totalCogs || 0) / pnlData.financials.adjustedRevenue) * 100).toFixed(2)}%`
                        : "0.00%"}
                    </td>
                  </tr>
                  <tr className="accounting-subtotal-row">
                    <td>Gross trading profit</td>
                    <td className={`num-cell ${(pnlData?.financials?.grossProfit || 0) >= 0 ? "positive-amount" : "negative-amount"}`}>
                      Rs. {Math.round(pnlData?.financials?.grossProfit || 0).toLocaleString()}
                    </td>
                    <td className="num-cell" style={{ fontWeight: 600 }}>
                      {pnlData?.financials?.grossMarginPct || "0.00"}%
                    </td>
                  </tr>

                  {/* OPERATING EXPENSES SECTION */}
                  <tr style={{ background: "var(--danger-bg)", fontWeight: 600 }}>
                    <td colSpan={3}>3. OPERATING EXPENSES & OVERHEADS</td>
                  </tr>
                  {(pnlData?.financials?.expenseBreakdown || []).map((exp, idx) => (
                    <tr key={idx}>
                      <td className="accounting-indent-1" style={{ textTransform: "capitalize" }}>
                        {exp.category === "salaries" ? "Staff Salaries & Payroll" :
                         exp.category === "rent" ? "Shop Rent" :
                         exp.category === "utilities" ? "Utilities & Bills" :
                         exp.category === "marketing" ? "Advertising & Marketing" :
                         exp.category === "maintenance" ? "Maintenance & Repairs" :
                         `${exp.category}`}
                      </td>
                      <td className="num-cell negative-amount">
                        (Rs. {Math.round(Number(exp.amount || 0)).toLocaleString()})
                      </td>
                      <td className="num-cell muted">
                        {(pnlData?.financials?.adjustedRevenue || 0) > 0
                          ? `${((Number(exp.amount || 0) / pnlData.financials.adjustedRevenue) * 100).toFixed(2)}%`
                          : "—"}
                      </td>
                    </tr>
                  ))}
                  <tr className="accounting-subtotal-row">
                    <td>Total operating expenses</td>
                    <td className="num-cell negative-amount">
                      (Rs. {Math.round(pnlData?.financials?.totalExpenses || 0).toLocaleString()})
                    </td>
                    <td className="num-cell">
                      {(pnlData?.financials?.adjustedRevenue || 0) > 0
                        ? `${(((pnlData?.financials?.totalExpenses || 0) / pnlData.financials.adjustedRevenue) * 100).toFixed(2)}%`
                        : "0.00%"}
                    </td>
                  </tr>

                  {/* NET OPERATING PROFIT / LOSS - DOUBLE UNDERLINE */}
                  <tr className="accounting-grand-total-row">
                    <td>NET OPERATING PROFIT / (LOSS)</td>
                    <td className={`num-cell ${(pnlData?.financials?.netProfit || 0) >= 0 ? "positive-amount" : "negative-amount"}`}>
                      Rs. {Math.round(pnlData?.financials?.netProfit || 0).toLocaleString()}
                    </td>
                    <td className={`num-cell ${(pnlData?.financials?.netProfit || 0) >= 0 ? "positive-amount" : "negative-amount"}`}>
                      {pnlData?.financials?.netMarginPct || "0.00"}%
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </SectionCard>

          {/* Audit Verification & Authorization Signatures Block */}
          <ReportSignatures docType="Income Statement & Operating Financial Audit" />
        </>
      )}

      {/* ======================================================== */}
      {/* TAB 2: OPERATING EXPENSES REPORT */}
      {/* ======================================================== */}
      {activeTab === "expenses" && (
        <>
          {/* Executive Expense Key Financial Metrics */}
          <AccountingSummaryRibbon
            title="Operating Expenses & Overheads Summary"
            items={[
              {
                label: "Total Operating Overheads",
                value: `Rs. ${Math.round(totalFilteredExpenseAmount).toLocaleString()}`,
                subtitle: `${filteredExpenses.length} entries recorded`,
                tone: "danger"
              },
              {
                label: "Audited Ledger Entries",
                value: `${filteredExpenses.length} Records`,
                subtitle: expenseCategoryFilter === "all" ? "All active categories" : `Category: ${expenseCategoryFilter}`,
                tone: "info"
              },
              {
                label: "Active Cost Heads",
                value: `${new Set(filteredExpenses.map((e) => e.category)).size} Categories`,
                subtitle: "Rent, utilities, payroll, repairs",
                tone: "neutral"
              },
              {
                label: "Average Cost / Entry",
                value: `Rs. ${filteredExpenses.length > 0 ? Math.round(totalFilteredExpenseAmount / filteredExpenses.length).toLocaleString() : 0}`,
                subtitle: "Operational cost intensity",
                tone: "warning"
              }
            ]}
          />

          <SectionCard
            title="Operating Expenses Ledger"
            subtitle="Full itemized audit log of shop expenses and operating costs."
            action={
              <div style={{ display: "flex", gap: "8px" }} className="no-print">
                <button className="secondary-btn btn-sm" onClick={triggerPrint} title="Print expenses">
                  Print
                </button>
                <button
                  className="secondary-btn btn-sm"
                  onClick={() => exportToCSV("Expenses_Ledger_Report", filteredExpenses, [], exportMeta)}
                >
                  Export CSV
                </button>
              </div>
            }
          >
            {/* Filter by Category & Search */}
            <div className="report-search-bar no-print">
              <label style={{ flex: 1, minWidth: "200px" }}>
                <input
                  type="text"
                  placeholder={isStaff ? "Search expense title or notes..." : "Search expense title, notes, or branch..."}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="accounting-filter-input"
                  style={{ width: "100%" }}
                />
              </label>
              <select
                value={expenseCategoryFilter}
                onChange={(e) => setExpenseCategoryFilter(e.target.value)}
                className="accounting-filter-select"
              >
                <option value="all">All Categories</option>
                {Array.from(new Set(expenseList.map((e) => e.category))).filter(Boolean).map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="table-responsive">
              <table className="accounting-data-table">
                <thead>
                  <tr>
                    <th style={{ width: "15%" }}>Expense Date</th>
                    <th style={{ width: "20%" }}>Category</th>
                    <th style={{ width: "45%" }}>Title / Description / Notes</th>
                    <th style={{ width: "20%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Amount (PKR)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)" }}>
                        No operating expenses found for this period filter.
                      </td>
                    </tr>
                  ) : (
                    filteredExpenses.map((exp, idx) => (
                      <tr key={idx}>
                        <td style={{ fontFamily: "var(--font-mono, monospace)", fontSize: "0.85rem" }}>
                          {exp.expense_date ? formatReportDateTime(exp.expense_date) : "—"}
                        </td>
                        <td>
                          <span
                            style={{
                              background: "var(--surface)",
                              border: "1px solid var(--border)",
                              padding: "2px 8px",
                              borderRadius: "4px",
                              fontSize: "0.78rem",
                              fontWeight: "600",
                              textTransform: "capitalize"
                            }}
                          >
                            {exp.category}
                          </span>
                        </td>
                        <td>
                          <strong>{exp.title || exp.category}</strong>
                          {exp.notes && <div style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "2px" }}>{exp.notes}</div>}
                        </td>
                        <td className="num-cell negative-amount" style={{ fontWeight: 600 }}>
                          Rs. {Math.round(Number(exp.amount || 0)).toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot>
                  <tr className="accounting-grand-total-row">
                    <td colSpan={3} style={{ fontWeight: 600 }}>
                      GRAND TOTAL OPERATING EXPENSES ({filteredExpenses.length} Records)
                    </td>
                    <td className="num-cell negative-amount" style={{ fontSize: "1.05rem", fontWeight: 600 }}>
                      Rs. {Math.round(totalFilteredExpenseAmount).toLocaleString()}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </SectionCard>

          {/* Audit Verification & Authorization Signatures Block */}
          <ReportSignatures docType="Operating Overheads & Expenses Audit Ledger" />
        </>
      )}

      {/* ======================================================== */}
      {/* TAB 3: BRANCH DIVIDEND PAYOUT & PROFIT DISTRIBUTION */}
      {/* ======================================================== */}
      {/* ======================================================== */}
      {/* TAB 3: BRANCH DIVIDEND PAYOUT & PROFIT DISTRIBUTION */}
      {/* ======================================================== */}
      {!isStaff && activeTab === "dividends" && (
        <PartnerDividendsPanel
          data={dividendData}
          branchId={reportBranchId}
          branchName={activeBranchName}
          companyName={companyName}
          companyLogo={companyLogo}
          onRefresh={loadActiveReport}
          onApplyRange={(startDate, endDate) => {
            setCustomStart(startDate);
            setCustomEnd(endDate);
            setReportPeriod("custom");
            loadActiveReport({ startDate, endDate });
          }}
        />
      )}

      {/* ======================================================== */}
      {/* TAB 4: INVENTORY ASSET VALUATION */}
      {/* ======================================================== */}
      {activeTab === "inventory" && (
        <>
          {/* Executive Inventory Asset Accounting Ribbon */}
          <AccountingSummaryRibbon
            items={[
              {
                label: "Total In-Stock Units",
                value: `${invSummary.totalUnits.toLocaleString()} Pcs`,
                aux: `${filteredInventory.length} Inventory Lines${isSearchFiltered ? ` of ${inventoryReport.length} — filtered` : ""}`
              },
              {
                label: "Total Cost Valuation",
                value: `Rs. ${Math.round(invSummary.totalCostVal).toLocaleString()}`,
                aux: "Capital Invested"
              },
              {
                label: "Projected Retail Turnover",
                value: `Rs. ${Math.round(invSummary.totalRetailVal).toLocaleString()}`,
                aux: invSummary.excludedUnits > 0
                  ? `Priced stock only · ${invSummary.excludedUnits.toLocaleString()} unpriced units excl.`
                  : "Est. Gross Sales"
              },
              {
                label: "Unrealized Margin",
                value: `Rs. ${Math.round(invSummary.projectedProfit).toLocaleString()}`,
                tone: invSummary.projectedProfit >= 0 ? "success" : "danger",
                aux: invSummary.totalRetailVal > 0
                  ? `${((invSummary.projectedProfit / invSummary.totalRetailVal) * 100).toFixed(1)}% Margin${invSummary.excludedUnits > 0 ? " · priced stock only" : ""}`
                  : undefined
              }
            ]}
          />

          {showBrandChart && (
            <div className="no-print">
              <SectionCard
                title="Brand Distribution (Auxiliary Chart)"
                subtitle="Stock count segmented by manufacturer."
                action={
                  <button
                    type="button"
                    className="ghost-btn btn-sm"
                    onClick={() => setShowBrandChart(false)}
                  >
                    Close Chart
                  </button>
                }
              >
                <div style={{ display: "flex", justifyContent: "center", padding: "8px" }}>
                  <DonutChart data={invSummary.brandChartData} size={190} />
                </div>
              </SectionCard>
            </div>
          )}

          <SectionCard
            title="Inventory Asset Valuation Schedule"
            subtitle="Itemized audit of handset, accessory, and repair-part stock on hand and cost valuation."
            action={
              <div style={{ display: "flex", gap: "8px" }} className="no-print">
                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={() => setShowBrandChart(!showBrandChart)}
                  title="Toggle brand distribution chart"
                >
                  {showBrandChart ? "Hide Chart" : "Brand Chart"}
                </button>
                <button className="ghost-btn btn-sm" onClick={triggerPrint} title="Print inventory valuation">
                  Print
                </button>
                <button
                  className="ghost-btn btn-sm"
                  onClick={() => exportToCSV("Inventory_Valuation_Report", filteredInventory, [], exportMeta)}
                >
                  Export CSV
                </button>
              </div>
            }
          >
            <div className="report-search-bar no-print">
              <input
                type="text"
                placeholder={isStaff ? "Filter by brand or model..." : "Filter by brand, model, or branch..."}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid var(--border)" }}
              />
            </div>

            <div className="table-responsive">
              <table className="accounting-data-table">
                <thead>
                  <tr>
                    {!isStaff && <th style={{ width: "20%" }}>Branch Outlet</th>}
                    <th style={{ width: "20%" }}>Brand / Category</th>
                    <th style={{ width: "35%" }}>Model / Product</th>
                    <th style={{ width: "10%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>In-Stock Qty</th>
                    <th style={{ width: "15%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Cost Valuation (PKR)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredInventory.map((row, idx) => (
                      <tr key={idx}>
                        {!isStaff && <td>{row.branch_name || "Main Branch"}</td>}
                        <td style={{ fontWeight: 600 }}>{row.company}</td>
                        <td>{onOpenItemHistory && (row.product_id || row.model_id) ? (
                          <button
                            type="button" className="link-btn"
                            title="View inventory history"
                            onClick={() => onOpenItemHistory(row.product_id
                              ? { kind: "product", id: row.product_id, name: row.model_name, branchId: isStaff ? undefined : row.branch_id }
                              : { kind: "model", id: row.model_id, name: `${row.company || ""} ${row.model_name || ""}`.trim(), branchId: isStaff ? undefined : row.branch_id })}
                          >
                            {row.model_name}
                          </button>
                        ) : row.model_name}</td>
                        <td className="num-cell" style={{ fontWeight: "600" }}>{row.quantity}</td>
                        <td className="num-cell" style={{ fontWeight: 600 }}>
                          Rs. {Math.round(Number(row.stock_value || 0)).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                </tbody>
                <tfoot>
                  <tr className="accounting-grand-total-row">
                    <td colSpan={isStaff ? 2 : 3} style={{ fontWeight: 600 }}>
                      GRAND TOTAL INVENTORY ASSET VALUATION
                    </td>
                    <td className="num-cell" style={{ fontWeight: 600 }}>
                      {invSummary.totalUnits.toLocaleString()} Pcs
                    </td>
                    <td className="num-cell" style={{ fontWeight: 600, fontSize: "1.05rem" }}>
                      Rs. {Math.round(invSummary.totalCostVal).toLocaleString()}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </SectionCard>

          {/* Audit Verification & Authorization Signatures Block */}
          <ReportSignatures docType="Inventory Stock Valuation & Asset Verification Audit" />
        </>
      )}

      {/* ======================================================== */}
      {/* TAB 5: CUSTOMER RECEIVABLES */}
      {/* ======================================================== */}
      {activeTab === "receivables" && (
        <>
          <AccountingSummaryRibbon
            items={[
              {
                label: "Total Accounts Receivable",
                value: `Rs. ${Math.round(recSummary.totalBalance).toLocaleString()}`,
                tone: "negative",
                aux: `${recSummary.totalParties} Active Debtors${isSearchFiltered ? " — filtered" : ""}`
              },
              {
                label: "Overdue Invoices",
                value: `${recSummary.overdueCount} Invoices`,
                tone: recSummary.overdueCount > 0 ? "negative" : "positive",
                aux: recSummary.overdueCount > 0 ? "Maturity Elapsed" : "All On-Schedule"
              },
              {
                label: "Average Debtor Exposure",
                value: `Rs. ${recSummary.totalParties > 0 ? Math.round(recSummary.totalBalance / recSummary.totalParties).toLocaleString() : 0}`,
                aux: "Per Debtor Client"
              },
              {
                label: "Debtor Portfolio Status",
                value: recSummary.overdueCount === 0 ? "100% Current" : `${recSummary.overdueCount} Delinquent`,
                tone: recSummary.overdueCount === 0 ? "positive" : "negative"
              }
            ]}
          />

          <SectionCard
            title="Customer Accounts Receivable & Credit Aging Schedule"
            subtitle="Itemized audit of outstanding sales credits, debtor contact records, and scheduled maturity dates."
            action={
              <div style={{ display: "flex", gap: "8px" }} className="no-print">
                <button
                  className="ghost-btn btn-sm"
                  onClick={triggerPrint}
                  title="Print customer receivables"
                >
                  Print
                </button>
                <button
                  className="ghost-btn btn-sm"
                  onClick={() => exportToCSV("Customer_Receivables_Report", filteredReceivables, [], exportMeta)}
                >
                  Export CSV
                </button>
              </div>
            }
          >
            <div className="report-search-bar no-print">
              <input
                type="text"
                placeholder="Search debtor name, phone, or invoice #..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid var(--border)" }}
              />
            </div>

            <div className="table-responsive">
              <table className="accounting-data-table">
                <thead>
                  <tr>
                    <th style={{ width: "24%" }}>Customer Debtor</th>
                    <th style={{ width: "16%" }}>Phone Number</th>
                    <th style={{ width: "14%" }}>Invoice Reference</th>
                    <th style={{ width: "18%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Balance Due (PKR)</th>
                    <th style={{ width: "14%" }}>Due Date</th>
                    <th style={{ width: "14%" }}>Aging Status</th>
                    <th className="no-print" style={{ textAlign: "center" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReceivables.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: "center", padding: "2.5rem", color: "var(--text-muted)" }}>
                        No outstanding customer receivable balances on record.
                      </td>
                    </tr>
                  ) : (
                    filteredReceivables.map((row, idx) => {
                        const bal = reportBalanceAmount(row);
                        const isOverdue = row.due_date && row.due_date < new Date().toISOString().slice(0, 10);
                        const name = row.customer_name || row.party_name || "Customer";
                        const phone = row.phone || row.customer_phone || "";

                        return (
                          <tr key={idx}>
                            <td style={{ fontWeight: 600 }} className="cell-truncate" title={name}>{name}</td>
                            <td style={{ fontFamily: "var(--font-mono, monospace)", fontSize: "0.85rem" }}>{phone || "—"}</td>
                            <td style={{ fontFamily: "var(--font-mono, monospace)", fontWeight: "600" }}>{row.invoice_number || `#${row.id}`}</td>
                            <td className="num-cell negative-amount" style={{ fontWeight: 600 }}>
                              Rs. {bal.toLocaleString()}
                            </td>
                            <td>{row.due_date ? formatDatePK(row.due_date) : "—"}</td>
                            <td>
                              {isOverdue ? (
                                <span className="status-pill status-danger"><TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Overdue</span>
                              ) : (
                                <span className="status-pill status-warning">Pending</span>
                              )}
                            </td>
                            <td className="no-print" style={{ textAlign: "center" }}>
                              {phone ? (
                                <button
                                  className="ghost-btn"
                                  style={{
                                    padding: "3px 8px",
                                    fontSize: "0.75rem",
                                    color: "var(--positive)",
                                    borderColor: "var(--positive)"
                                  }}
                                  onClick={() =>
                                    openWhatsAppReminder({
                                      phone,
                                      customerName: name,
                                      invoiceNumber: row.invoice_number,
                                      balance: bal,
                                      dueDate: row.due_date,
                                      shopName: companyName
                                    })
                                  }
                                >
                                  WhatsApp
                                </button>
                              ) : (
                                <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                  )}
                </tbody>
                <tfoot>
                  <tr className="accounting-grand-total-row">
                    <td colSpan={3} style={{ fontWeight: 600 }}>
                      GRAND TOTAL ACCOUNTS RECEIVABLE ({recSummary.totalParties} Debtors{isSearchFiltered ? ` — filtered, ${recSummary.recordCount} of ${receivablesReport.length} records` : ""})
                    </td>
                    <td className="num-cell negative-amount" style={{ fontWeight: 600, fontSize: "1.05rem" }}>
                      Rs. {Math.round(recSummary.totalBalance).toLocaleString()}
                    </td>
                    <td colSpan={2} style={{ color: "var(--text-muted)", fontSize: "0.8rem" }}>
                      {recSummary.overdueCount} invoice(s) past maturity
                    </td>
                    <td className="no-print"></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </SectionCard>

          <ReportSignatures docType="Customer Accounts Receivable & Credit Schedule Audit" />
        </>
      )}

      {/* ======================================================== */}
      {/* TAB 6: SUPPLIER PAYABLES */}
      {/* ======================================================== */}
      {activeTab === "payables" && (
        <>
          <AccountingSummaryRibbon
            items={[
              {
                label: "Total Accounts Payable",
                value: `Rs. ${Math.round(paySummary.totalPayable).toLocaleString()}`,
                tone: "negative",
                aux: "Procurement Liabilities"
              },
              {
                label: "Creditor Vendors",
                value: `${paySummary.totalVendors} Suppliers`,
                aux: "Active Vendor Accounts"
              },
              {
                label: "Average Liability / Supplier",
                value: `Rs. ${paySummary.totalVendors > 0 ? Math.round(paySummary.totalPayable / paySummary.totalVendors).toLocaleString() : 0}`,
                aux: "Per Vendor Exposure"
              },
              {
                label: "Payable Ledger Status",
                value: paySummary.totalPayable > 0 ? "Outstanding Balances" : "All Accounts Cleared",
                tone: paySummary.totalPayable > 0 ? "negative" : "positive"
              }
            ]}
          />

          <SectionCard
            title="Supplier Accounts Payable & Procurement Liabilities Ledger"
            subtitle="Itemized audit of outstanding trade balances owed to parts distributors, phone suppliers, and vendors."
            action={
              <div style={{ display: "flex", gap: "8px" }} className="no-print">
                <button
                  className="ghost-btn btn-sm"
                  onClick={triggerPrint}
                  title="Print supplier payables"
                >
                  Print
                </button>
                <button
                  className="ghost-btn btn-sm"
                  onClick={() => exportToCSV("Supplier_Payables_Report", filteredPayables, [], exportMeta)}
                >
                  Export CSV
                </button>
              </div>
            }
          >
            <div className="report-search-bar no-print">
              <input
                type="text"
                placeholder="Search vendor name, contact, or PO/bill #..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid var(--border)" }}
              />
            </div>

            <div className="table-responsive">
              <table className="accounting-data-table">
                <thead>
                  <tr>
                    <th style={{ width: "28%" }}>Supplier / Vendor Entity</th>
                    <th style={{ width: "18%" }}>Contact Phone</th>
                    <th style={{ width: "22%" }}>Purchase Order / Bill Reference</th>
                    <th style={{ width: "18%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Balance Due (PKR)</th>
                    <th style={{ width: "14%" }}>Maturity Date</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPayables.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: "center", padding: "2.5rem", color: "var(--text-muted)" }}>
                        No outstanding supplier payable liabilities found.
                      </td>
                    </tr>
                  ) : (
                    filteredPayables.map((row, idx) => (
                        <tr key={idx}>
                          <td style={{ fontWeight: 600 }} className="cell-truncate" title={row.vendor_name || row.party_name || "Supplier"}>
                            {row.vendor_name || row.party_name || "Supplier"}
                          </td>
                          <td style={{ fontFamily: "var(--font-mono, monospace)", fontSize: "0.85rem" }}>{row.phone || "—"}</td>
                          <td style={{ fontFamily: "var(--font-mono, monospace)", fontWeight: "600" }}>{row.invoice_number || `#${row.id}`}</td>
                          <td className="num-cell negative-amount" style={{ fontWeight: 600 }}>
                            Rs. {reportBalanceAmount(row).toLocaleString()}
                          </td>
                          <td>{row.due_date ? formatDatePK(row.due_date) : "—"}</td>
                        </tr>
                      ))
                  )}
                </tbody>
                <tfoot>
                  <tr className="accounting-grand-total-row">
                    <td colSpan={3} style={{ fontWeight: 600 }}>
                      GRAND TOTAL SUPPLIER TRADE PAYABLES ({paySummary.totalVendors} Vendors{isSearchFiltered ? ` — filtered, ${paySummary.recordCount} of ${payablesReport.length} records` : ""})
                    </td>
                    <td className="num-cell negative-amount" style={{ fontWeight: 600, fontSize: "1.05rem" }}>
                      Rs. {Math.round(paySummary.totalPayable).toLocaleString()}
                    </td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </SectionCard>

          <ReportSignatures docType="Supplier Accounts Payable & Procurement Liability Audit" />
        </>
      )}

      {/* ======================================================== */}
      {/* TAB 7: REVENUE & SALES TURNOVER */}
      {/* ======================================================== */}
      {activeTab === "sales" && (
        <>
          {(() => {
            const totalSalesRev = salesSummary.totalSalesRev;
            const avgSaleVal = salesSummary.avgSaleVal;
            return (
              <AccountingSummaryRibbon
                items={[
                  {
                    label: "Total Sales Turnover",
                    value: `Rs. ${Math.round(totalSalesRev).toLocaleString()}`,
                    aux: "Gross POS Volume"
                  },
                  {
                    label: "Billed Transactions Count",
                    value: `${salesSummary.count} Orders`,
                    aux: "Customer Checkout Events"
                  },
                  {
                    label: "Average Order Value (AOV)",
                    value: `Rs. ${avgSaleVal.toLocaleString()}`,
                    aux: "Ticket Size Per Sale"
                  },
                  {
                    label: "Operational Velocity",
                    value: "Active Trading",
                    tone: "positive",
                    aux: "Point-of-Sale Register"
                  }
                ]}
              />
            );
          })()}

          {showSalesChart && (
            <div className="no-print">
              <SectionCard
                title="Revenue Trajectory Chart (Auxiliary)"
                subtitle="Daily transaction turnover progression."
                action={
                  <button
                    type="button"
                    className="ghost-btn btn-sm"
                    onClick={() => setShowSalesChart(false)}
                  >
                    Close Chart
                  </button>
                }
              >
                <div style={{ padding: "8px 0" }}>
                  <BarChart data={salesChartData} height={220} color="var(--info)" title="Daily Turnover Trend (Rs.)" />
                </div>
              </SectionCard>
            </div>
          )}

          <SectionCard
            title="Sales Revenue & Point-of-Sale Turnover Ledger"
            subtitle="Itemized audit of sales orders in the selected period, payment channels, invoice reference numbers, and billed totals."
            action={
              <div style={{ display: "flex", gap: "8px" }} className="no-print">
                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={() => setShowSalesChart(!showSalesChart)}
                  title="Toggle turnover bar chart"
                >
                  {showSalesChart ? "Hide Chart" : "Turnover Chart"}
                </button>
                <button
                  className="ghost-btn btn-sm"
                  onClick={triggerPrint}
                  title="Print revenue report"
                >
                  Print
                </button>
                <button
                  className="ghost-btn btn-sm"
                  onClick={() => exportToCSV("Sales_Turnover_Report", filteredSales, [], exportMeta)}
                  title="Export sales ledger to CSV"
                >
                  Export CSV
                </button>
              </div>
            }
          >
            <div className="report-search-bar no-print">
              <input
                type="text"
                placeholder="Search invoice #, customer name, phone, or payment method..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid var(--border)" }}
              />
            </div>

            <div className="table-responsive">
              <table className="accounting-data-table">
                <thead>
                  <tr>
                    <th style={{ width: "16%" }}>Transaction Date</th>
                    <th style={{ width: "14%" }}>Invoice Reference</th>
                    <th style={{ width: "25%" }}>Customer Account</th>
                    <th style={{ width: "15%" }}>Payment Channel</th>
                    <th style={{ width: "12%", textAlign: "center" }}>Status</th>
                    <th style={{ width: "18%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Billed Amount (PKR)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSales.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "2.5rem", color: "var(--text-muted)" }}>
                        No sales transactions in the selected period.
                      </td>
                    </tr>
                  ) : (
                    filteredSales.map((sale, idx) => {
                        const amount = Number(sale.final_total || sale.total_amount || 0);
                        return (
                          <tr key={sale.id || idx}>
                            <td>{sale.sale_date ? formatReportDateTime(sale.sale_date) : "—"}</td>
                            <td style={{ fontFamily: "var(--font-mono, monospace)", fontWeight: 600 }}>{sale.invoice_number || `#${sale.id}`}</td>
                            <td>
                              <strong>{sale.customer_name || "Walk-in Customer"}</strong>
                              {sale.customer_phone && <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>{sale.customer_phone}</div>}
                            </td>
                            <td>
                              <span className="status-pill status-info">
                                {String(sale.payment_method || "cash").toUpperCase()}
                              </span>
                            </td>
                            <td style={{ textAlign: "center" }}>
                              <span className="status-pill status-positive">Settled</span>
                            </td>
                            <td className="num-cell" style={{ fontWeight: 600 }}>
                              Rs. {Math.round(amount).toLocaleString()}
                            </td>
                          </tr>
                        );
                      })
                  )}
                </tbody>
                <tfoot>
                  <tr className="accounting-grand-total-row">
                    <td colSpan={5} style={{ fontWeight: 600 }}>
                      GRAND TOTAL SALES REVENUE ({salesSummary.count} Orders{isSearchFiltered ? ` of ${salesReport.length} — filtered` : ""})
                    </td>
                    <td className="num-cell" style={{ fontWeight: 600, fontSize: "1.05rem" }}>
                      Rs. {Math.round(salesSummary.totalSalesRev).toLocaleString()}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </SectionCard>

          <ReportSignatures docType="Sales Revenue & Turnover Verification Audit" />
        </>
      )}

      {/* ======================================================== */}
      {/* TAB 8: SALARIES & PAYROLL REPORT */}
      {/* ======================================================== */}
      {activeTab === "salaries" && (
        <>
          {/* Summary Executive Accounting Ribbon */}
          <AccountingSummaryRibbon
            items={[
              {
                label: "Total Net Payroll Disbursed",
                value: `Rs. ${Math.round(salSummary.totalNet).toLocaleString()}`,
                tone: "positive",
                aux: `${salSummary.count} Vouchers Audited`
              },
              {
                label: "Gross Base Salaries",
                value: `Rs. ${Math.round(salSummary.totalBase).toLocaleString()}`,
                aux: "Contractual Wages"
              },
              {
                label: "Performance Bonuses",
                value: `+Rs. ${Math.round(salSummary.totalBonus).toLocaleString()}`,
                tone: "positive",
                aux: "Incentives Awarded"
              },
              {
                label: "Advance Recoveries",
                value: `-Rs. ${Math.round(salSummary.totalAdvance).toLocaleString()}`,
                tone: "negative",
                aux: "Repayments Deducted"
              },
              {
                label: "Statutory Deductions",
                value: `-Rs. ${Math.round(salSummary.totalDeductions).toLocaleString()}`,
                tone: "negative",
                aux: "Withholdings & Penalties"
              }
            ]}
          />

          <SectionCard
            title="Staff Salaries & Payroll Disbursement Ledger"
            subtitle="Itemized audit of employee monthly base salaries, bonuses, advance deductions, and net payouts."
            action={
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }} className="no-print">
                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={loadActiveReport}
                  title="Refresh records"
                >
                  Refresh
                </button>

                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={triggerPrint}
                  title="Print salary report"
                >
                  Print
                </button>

                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={handleExportSalaryCSV}
                  disabled={filteredSalaryReport.length === 0}
                  title="Export to CSV spreadsheet"
                >
                  Export CSV
                </button>
              </div>
            }
          >
            {/* Filter Search */}
            <div className="report-search-bar report-search-bar-split no-print">
              <input
                type="text"
                placeholder="Search disbursed records by staff name, ID, or notes..."
                value={salarySearch}
                onChange={(e) => setSalarySearch(e.target.value)}
                className="input-text"
                style={{ maxWidth: "380px" }}
              />
              <span style={{ fontSize: "0.84rem", color: "var(--text-muted)" }}>
                Showing {filteredSalaryReport.length} of {salaryReport.length} record(s) {salaryTimeScope === "month" ? `for ${salaryMonthFilter}` : "across all months"}
              </span>
            </div>

            {/* Historical Salaries Accounting Table */}
            <div className="table-responsive" style={{ overflowX: "auto", width: "100%" }}>
              <table className="accounting-data-table" style={{ minWidth: "1350px", width: "100%" }}>
                <thead>
                  <tr>
                    <th style={{ width: "40px", minWidth: "40px", textAlign: "center", whiteSpace: "nowrap" }}>#</th>
                    <th style={{ minWidth: "110px", whiteSpace: "nowrap" }}>Payment Date</th>
                    <th style={{ minWidth: "110px", whiteSpace: "nowrap" }}>Salary Month</th>
                    <th style={{ minWidth: "150px", whiteSpace: "nowrap" }}>Employee Staff</th>
                    <th style={{ minWidth: "120px", whiteSpace: "nowrap" }}>Designation</th>
                    {!isStaff && <th style={{ minWidth: "120px", whiteSpace: "nowrap" }}>Branch Outlet</th>}
                    <th style={{ minWidth: "110px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Base Salary</th>
                    <th style={{ minWidth: "100px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Bonus (+)</th>
                    <th style={{ minWidth: "110px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Advance (-)</th>
                    <th style={{ minWidth: "110px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Other Ded. (-)</th>
                    <th style={{ minWidth: "120px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Net Disbursed</th>
                    <th style={{ minWidth: "100px", whiteSpace: "nowrap" }}>Method</th>
                    <th style={{ minWidth: "150px", whiteSpace: "nowrap" }}>Audit Notes</th>
                    <th style={{ minWidth: "65px", textAlign: "center", whiteSpace: "nowrap" }} className="no-print">Slip</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={isStaff ? 13 : 14} style={{ textAlign: "center", padding: "2.5rem", color: "var(--text-muted)" }}>
                        <Hourglass size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Loading disbursed salary audit records...
                      </td>
                    </tr>
                  ) : filteredSalaryReport.length === 0 ? (
                    <tr>
                      <td colSpan={isStaff ? 13 : 14} style={{ textAlign: "center", padding: "2.5rem", color: "var(--text-muted)" }}>
                        <div style={{ fontWeight: 600, fontSize: "1rem", color: "var(--text-primary)" }}>
                          {salaryTimeScope === "month"
                            ? `No Salary Records Found For ${salaryMonthFilter}`
                            : "No Historical Salary Disbursements Found"}
                        </div>
                        <p style={{ margin: "4px 0 12px 0", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                          {salaryTimeScope === "month"
                            ? `Salaries for ${salaryMonthFilter} have not been recorded or disbursed yet.`
                            : "No salary disbursements have been entered into the system."}
                        </p>
                        {salaryTimeScope === "month" && (
                          <button
                            type="button"
                            className="ghost-btn btn-sm"
                            onClick={() => setSalaryTimeScope("all")}
                          >
                            View All Months History
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredSalaryReport.map((s, idx) => (
                      <tr key={s.id}>
                        <td style={{ textAlign: "center", color: "var(--text-muted)", fontSize: "0.82rem" }}>
                          {idx + 1}
                        </td>
                        <td>{formatReportDateTime(s.payment_date)}</td>
                        <td style={{ fontWeight: 600 }}>{s.salary_month}</td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{s.employee_name}</div>
                          <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>ID: #{s.employee_id}</span>
                        </td>
                        <td>{s.designation}</td>
                        {!isStaff && <td>{s.branch_name}</td>}
                        <td className="num-cell">Rs. {Number(s.base_salary || 0).toLocaleString()}</td>
                        <td className="num-cell positive-amount">
                          {Number(s.bonus || 0) > 0 ? `+Rs. ${Number(s.bonus).toLocaleString()}` : "Rs. 0"}
                        </td>
                        <td className="num-cell negative-amount">
                          {Number(s.advance_deduction || 0) > 0 ? `-Rs. ${Number(s.advance_deduction).toLocaleString()}` : "Rs. 0"}
                        </td>
                        <td className="num-cell negative-amount">
                          {Number(s.deductions || 0) > 0 ? `-Rs. ${Number(s.deductions).toLocaleString()}` : "Rs. 0"}
                        </td>
                        <td className="num-cell" style={{ fontWeight: 600 }}>
                          Rs. {Number(s.net_salary || 0).toLocaleString()}
                        </td>
                        <td>
                          <span className="status-pill status-info">
                            {String(s.payment_method || "cash").toUpperCase()}
                          </span>
                        </td>
                        <td style={{ fontSize: "0.82rem", color: "var(--text-muted)" }}>
                          <div>{s.notes || "—"}</div>
                          {s.paid_by_name && (
                            <span style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>By: {s.paid_by_name}</span>
                          )}
                        </td>
                        <td style={{ textAlign: "center" }} className="no-print">
                          <button
                            type="button"
                            className="ghost-btn btn-sm"
                            onClick={() => setViewingSalaryVoucher(s)}
                            title="View & print official salary payment voucher slip"
                          >
                            Slip
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot>
                  <tr className="accounting-grand-total-row">
                    <td colSpan={isStaff ? 5 : 6} style={{ fontWeight: 600 }}>
                      GRAND TOTAL PAYROLL DISBURSEMENT ({filteredSalaryReport.length} Staff)
                    </td>
                    <td className="num-cell" style={{ fontWeight: 600 }}>
                      Rs. {Math.round(filteredSalaryReport.reduce((s, r) => s + Number(r.base_salary || 0), 0)).toLocaleString()}
                    </td>
                    <td className="num-cell positive-amount" style={{ fontWeight: 600 }}>
                      +Rs. {Math.round(filteredSalaryReport.reduce((s, r) => s + Number(r.bonus || 0), 0)).toLocaleString()}
                    </td>
                    <td className="num-cell negative-amount" style={{ fontWeight: 600 }}>
                      -Rs. {Math.round(filteredSalaryReport.reduce((s, r) => s + Number(r.advance_deduction || 0), 0)).toLocaleString()}
                    </td>
                    <td className="num-cell negative-amount" style={{ fontWeight: 600 }}>
                      -Rs. {Math.round(filteredSalaryReport.reduce((s, r) => s + Number(r.deductions || 0), 0)).toLocaleString()}
                    </td>
                    <td className="num-cell" style={{ fontWeight: 600, fontSize: "1.05rem" }}>
                      Rs. {Math.round(filteredSalaryReport.reduce((s, r) => s + Number(r.net_salary || 0), 0)).toLocaleString()}
                    </td>
                    <td colSpan={2} style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
                      Audit Certified
                    </td>
                    <td className="no-print"></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </SectionCard>

          <ReportSignatures docType="Staff Salaries & Payroll Disbursement Audit" />
        </>
      )}

      {activeTab === "balance_sheet" && (
        <BalanceSheetPanel context={context} branchId={reportBranchId} onOpenItemHistory={onOpenItemHistory} />
      )}

      {activeLedger && (
        <LedgerPanel
          ledger={activeLedger}
          branchId={reportBranchId}
          isStaff={isStaff}
          companyName={companyName}
          branchName={activeBranchName}
          softwareName={softwareName}
        />
      )}

      {/* Official Printable Salary Voucher Slip Modal */}
      {viewingSalaryVoucher && (
        <SalaryVoucherModal
          voucher={viewingSalaryVoucher}
          onClose={() => setViewingSalaryVoucher(null)}
          shopName={companyName}
          companyLogo={companyLogo}
        />
      )}

    </div>
  );
}

import { Fragment, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { SectionCard } from "./SectionCard.jsx";
import { exportToCSV } from "../utils/export.js";
import { getTodayDateStringPK } from "../utils/date.js";
import { Scale } from "lucide-react";

// Balance Sheet (owner-approved 27 Dec 2026; drill-down + main heads
// first 28 Dec 2026): as-of + comparison date, Assets = Liabilities +
// Equity, difference shown plainly. Initially only the main heads
// (ASSETS / LIABILITIES / EQUITY) with their amounts are visible, plus
// Liabilities + Equity and Difference. Clicking a main head expands its
// consolidated lines; clicking a line expands inline to the structured
// records behind it, with comparison/change, search, sorting, pagination
// and a plain reconciliation difference. Print follows what is visible:
// collapsed prints main heads only, expanded prints the visible lines.
// Company Admin chooses branch/all (branchId prop from Reports toolbar);
// Manager/employee always own branch — no selector, no branch label.

const ACCOUNT_LABELS = {
  cash: "Cash",
  bank_transfer: "Bank",
  mobile_wallet: "Mobile wallet",
  cheque: "Cheque",
  card: "Card",
  other: "Other"
};

const SECTIONS = [["assets", "ASSETS"], ["liabilities", "LIABILITIES"], ["equity", "EQUITY"]];
const DETAIL_PAGE_SIZE = 25;

export function accountLabel(account) {
  return ACCOUNT_LABELS[account] || String(account || "Cash").replace(/_/g, " ");
}

export function previousMonthDate(dateString) {
  const [year, month, day] = String(dateString).split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 2, 1));
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}

function money(value) {
  const amount = Math.round(Number(value || 0));
  return amount < 0 ? `(Rs. ${Math.abs(amount).toLocaleString()})` : `Rs. ${amount.toLocaleString()}`;
}

function formatField(value, column) {
  if (value === null || value === undefined || value === "") return "—";
  if (column.type === "money") return money(value);
  if (column.type === "number") return Number(value).toLocaleString();
  return String(value);
}

function rowKeyboard(action) {
  return (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      action();
    }
  };
}

function BalanceSheetDetail({ lineItem, state, data, onFetch, onSearchChange, onOpenItemHistory }) {
  const detail = state?.data;
  const columns = detail?.columns || [];
  const sort = state?.sort || "amount";
  const direction = state?.direction || "desc";
  const sortMark = (key) => (sort === key ? (direction === "asc" ? " ↑" : " ↓") : "");
  const toggleSort = (key) => {
    const nextDirection = sort === key && direction === "desc" ? "asc" : "desc";
    onFetch(lineItem.key, { sort: key, direction: nextDirection, page: 1 });
  };
  const firstRow = detail?.count ? (detail.page - 1) * detail.pageSize + 1 : 0;
  const lastRow = detail ? Math.min(detail.count, detail.page * detail.pageSize) : 0;

  return (
    <div id={`balance-sheet-detail-${lineItem.key}`} style={{ padding: "0.5rem 0.25rem" }}>
      <div className="no-print" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "end", marginBottom: "0.5rem" }}>
        <label className="accounting-filter-label">
          <span>Search details:</span>
          <input
            type="search"
            className="accounting-filter-input"
            value={state?.search || ""}
            placeholder={lineItem.label}
            onChange={(event) => onSearchChange(lineItem.key, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onFetch(lineItem.key, { search: state?.search || "", page: 1 });
              }
            }}
          />
        </label>
        <button type="button" className="secondary-btn btn-sm"
          onClick={() => onFetch(lineItem.key, { search: state?.search || "", page: 1 })}>
          Search
        </button>
        {detail && (
          <span className="muted">
            {detail.count} of {detail.totalCount} records
          </span>
        )}
      </div>

      {state?.loading && <p className="muted" role="status">Loading details…</p>}
      {state?.error && (
        <div className="alert-banner alert-error">
          {state.error}{" "}
          <button type="button" className="secondary-btn btn-sm no-print"
            onClick={() => onFetch(lineItem.key, {})}>
            Retry
          </button>
        </div>
      )}
      {detail?.note && <p className="muted" style={{ fontSize: "0.85rem" }}>{detail.note}</p>}
      {detail && detail.count === 0 && !state?.loading && <p className="muted">No details</p>}

      {detail && detail.count > 0 && (
        <>
          <div className="table-responsive">
            <table className="accounting-data-table">
              <thead>
                <tr>
                  <th>
                    <button type="button" className="ghost-btn btn-sm no-print" onClick={() => toggleSort("label")}>
                      Detail{sortMark("label")}
                    </button>
                    <span className="print-only">Detail</span>
                  </th>
                  {columns.map((column) => (
                    <th key={column.key} style={{ textAlign: column.type === "money" || column.type === "number" ? "right" : "left" }}>
                      <button type="button" className="ghost-btn btn-sm no-print" onClick={() => toggleSort(column.key)}>
                        {column.label}{sortMark(column.key)}
                      </button>
                      <span className="print-only">{column.label}</span>
                    </th>
                  ))}
                  <th style={{ textAlign: "right" }}>
                    <button type="button" className="ghost-btn btn-sm no-print" onClick={() => toggleSort("amount")}>
                      As of {data.asOf}{sortMark("amount")}
                    </button>
                    <span className="print-only">As of {data.asOf}</span>
                  </th>
                  <th style={{ textAlign: "right" }}>
                    <button type="button" className="ghost-btn btn-sm no-print" onClick={() => toggleSort("comparisonAmount")}>
                      {data.comparisonDate || "Comparison"}{sortMark("comparisonAmount")}
                    </button>
                    <span className="print-only">{data.comparisonDate || "Comparison"}</span>
                  </th>
                  <th style={{ textAlign: "right" }}>
                    <button type="button" className="ghost-btn btn-sm no-print" onClick={() => toggleSort("change")}>
                      Change{sortMark("change")}
                    </button>
                    <span className="print-only">Change</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {detail.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="accounting-indent-1">
                      {row.itemHistory && onOpenItemHistory ? (
                        <button type="button" className="link-btn" title="View inventory history"
                          onClick={() => onOpenItemHistory({
                            kind: row.itemHistory.kind,
                            id: row.itemHistory.id,
                            name: row.itemHistory.name,
                            branchId: data.showBranchLabel ? row.itemHistory.branchId : undefined
                          })}>
                          {row.label}
                        </button>
                      ) : row.label}
                    </td>
                    {columns.map((column) => (
                      <td key={column.key}
                        className={column.type === "money" || column.type === "number" ? "num-cell" : undefined}>
                        {formatField(row.fields?.[column.key], column)}
                      </td>
                    ))}
                    <td className="num-cell">{money(row.amount)}</td>
                    <td className="num-cell">{money(row.comparisonAmount)}</td>
                    <td className="num-cell">{money(row.change)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", marginTop: "0.5rem", fontSize: "0.9rem" }}>
            <span>Showing {firstRow}–{lastRow} of {detail.count}</span>
            <span>Filtered subtotal: <strong>{money(detail.filteredTotal)}</strong></span>
            <span>Detail total: <strong>{money(detail.detailTotal)}</strong></span>
            <span>{lineItem.label}: <strong>{money(detail.headAmount)}</strong></span>
            {Math.abs(detail.reconciliationDifference) >= 0.01 && (
              <span className="negative-amount">
                Reconciliation difference: <strong>{money(detail.reconciliationDifference)}</strong>
              </span>
            )}
            <span className="no-print">
              <button type="button" className="secondary-btn btn-sm" disabled={detail.page <= 1 || state?.loading}
                onClick={() => onFetch(lineItem.key, { page: detail.page - 1 })}>
                Previous
              </button>{" "}
              Page {detail.page} of {detail.totalPages}{" "}
              <button type="button" className="secondary-btn btn-sm" disabled={detail.page >= detail.totalPages || state?.loading}
                onClick={() => onFetch(lineItem.key, { page: detail.page + 1 })}>
                Next
              </button>
            </span>
          </div>
        </>
      )}
    </div>
  );
}

export function BalanceSheetPanel({ context, branchId, onOpenItemHistory }) {
  const role = context?.session?.role_name || context?.session?.roleName;
  const isCompanyAdmin = ["business_super_admin", "admin"].includes(role);
  const canEditOpening = isCompanyAdmin || Boolean(
    context?.session?.permissions?.some(
      (row) => (row.page_key || row.pageKey) === "reports_balance_sheet" &&
        (row.action_key || row.actionKey) === "edit" &&
        Number(row.is_allowed ?? row.isAllowed) === 1
    )
  );

  const today = getTodayDateStringPK();
  const [asOf, setAsOf] = useState(today);
  const [comparisonDate, setComparisonDate] = useState(() => previousMonthDate(today));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Main heads first: every section starts collapsed, showing only
  // ASSETS / LIABILITIES / EQUITY with their amounts.
  const [openSections, setOpenSections] = useState({});
  const [openLines, setOpenLines] = useState({});
  const [detailStates, setDetailStates] = useState({});
  const [differenceOpen, setDifferenceOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [openingRows, setOpeningRows] = useState([]);
  const [openingForm, setOpeningForm] = useState({
    branchId: "",
    account: "cash",
    openingAmount: "",
    balanceDate: today,
    notes: ""
  });
  const [openingMessage, setOpeningMessage] = useState("");
  const [savingOpening, setSavingOpening] = useState(false);

  const branchQuery = useMemo(() => {
    if (!isCompanyAdmin) return "";
    return branchId ? `&branchId=${encodeURIComponent(branchId)}` : "&branchId=all";
  }, [isCompanyAdmin, branchId]);

  async function fetchDetail(lineKey, overrides = {}, sheet = data) {
    const previous = detailStates[lineKey] || {};
    const request = {
      search: previous.search || "",
      sort: previous.sort || "amount",
      direction: previous.direction || "desc",
      page: previous.data?.page || 1,
      ...overrides
    };
    setDetailStates((prev) => ({
      ...prev,
      [lineKey]: { ...prev[lineKey], ...request, loading: true, error: "" }
    }));
    const params = new URLSearchParams({
      line: lineKey,
      asOf: sheet?.asOf || asOf,
      comparisonDate: sheet?.comparisonDate || comparisonDate,
      search: request.search,
      sort: request.sort,
      direction: request.direction,
      page: String(request.page),
      pageSize: String(DETAIL_PAGE_SIZE)
    });
    try {
      const result = await api.reportBalanceSheetDetails(`?${params.toString()}${branchQuery}`);
      setDetailStates((prev) => ({
        ...prev,
        [lineKey]: { ...prev[lineKey], ...request, data: result, loading: false, error: "" }
      }));
      return result;
    } catch (err) {
      setDetailStates((prev) => ({
        ...prev,
        [lineKey]: {
          ...prev[lineKey], ...request, loading: false,
          error: err.message || "Could not load details."
        }
      }));
      return null;
    }
  }

  async function loadSheet() {
    setLoading(true);
    setError("");
    try {
      const query = `?asOf=${encodeURIComponent(asOf)}&comparisonDate=${encodeURIComponent(comparisonDate)}${branchQuery}`;
      const result = await api.reportBalanceSheet(query);
      setData(result);
      // Open heads stay open across date/branch reloads, with fresh details.
      for (const lineKey of Object.keys(openLines).filter((key) => openLines[key])) {
        fetchDetail(lineKey, { page: 1 }, result);
      }
      return result;
    } catch (err) {
      setError(err.message || "Failed to load balance sheet.");
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function loadOpening() {
    try {
      const result = await api.accountOpeningBalances(branchQuery ? `?${branchQuery.slice(1)}` : "");
      setOpeningRows(result.openingBalances || []);
    } catch {
      setOpeningRows([]);
    }
  }

  useEffect(() => {
    loadSheet();
    loadOpening();
    // Reload when the admin branch choice changes; dates apply on button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchQuery]);

  async function saveOpening(event) {
    event.preventDefault();
    setSavingOpening(true);
    setOpeningMessage("");
    try {
      const body = {
        account: openingForm.account,
        openingAmount: Number(openingForm.openingAmount),
        balanceDate: openingForm.balanceDate,
        notes: openingForm.notes || null
      };
      if (isCompanyAdmin) body.branchId = openingForm.branchId || (branchId !== "all" ? branchId : "");
      await api.saveAccountOpeningBalance(body);
      setOpeningMessage("Opening balance saved.");
      await loadOpening();
      await loadSheet();
    } catch (err) {
      setOpeningMessage(err.message || "Could not save opening balance.");
    } finally {
      setSavingOpening(false);
    }
  }

  function toggleLine(lineKey) {
    const opening = !openLines[lineKey];
    setOpenLines((prev) => ({ ...prev, [lineKey]: opening }));
    if (opening && !detailStates[lineKey]?.data && !detailStates[lineKey]?.loading) {
      fetchDetail(lineKey, { page: 1 });
    }
  }

  function setLinesOpen(lineKeys, opening) {
    setOpenLines((prev) => {
      const next = { ...prev };
      for (const key of lineKeys) next[key] = opening;
      return next;
    });
    if (opening) {
      for (const key of lineKeys) {
        if (!detailStates[key]?.data && !detailStates[key]?.loading) {
          fetchDetail(key, { page: 1 });
        }
      }
    }
  }

  function toggleSection(sectionKey) {
    setOpenSections((prev) => ({ ...prev, [sectionKey]: !prev[sectionKey] }));
  }

  function expandAll() {
    setOpenSections(Object.fromEntries(SECTIONS.map(([key]) => [key, true])));
    setLinesOpen(SECTIONS.flatMap(([key]) => data.sections[key].lines.map((line) => line.key)), true);
    setDifferenceOpen(true);
  }

  function collapseAll() {
    setOpenSections({});
    setOpenLines({});
    setDifferenceOpen(false);
  }

  async function fetchAllDetailRows(lineKey) {
    const rows = [];
    let page = 1;
    let detail = null;
    do {
      const params = new URLSearchParams({
        line: lineKey,
        asOf: data.asOf,
        comparisonDate: data.comparisonDate || "",
        sort: "amount",
        direction: "desc",
        page: String(page),
        pageSize: "500"
      });
      detail = await api.reportBalanceSheetDetails(`?${params.toString()}${branchQuery}`);
      rows.push(...detail.rows);
      page += 1;
    } while (page <= detail.totalPages);
    return { detail, rows };
  }

  async function handleExportCSV() {
    if (!data || exporting) return;
    setExporting(true);
    setError("");
    try {
      // CSV carries every head's full structured details, whether or not
      // the head is expanded on screen.
      const rows = [];
      const fieldLabels = [];
      const asOfKey = `As of ${data.asOf}`;
      const comparisonKey = `Comparison ${data.comparisonDate || ""}`;
      for (const [sectionKey, sectionLabel] of SECTIONS) {
        for (const lineItem of data.sections[sectionKey].lines) {
          const { detail, rows: detailRows } = await fetchAllDetailRows(lineItem.key);
          for (const column of detail.columns) {
            if (!fieldLabels.includes(column.label)) fieldLabels.push(column.label);
          }
          rows.push({
            Section: sectionLabel,
            Line: lineItem.label,
            Detail: "",
            [asOfKey]: Math.round(lineItem.amount),
            [comparisonKey]: Math.round(lineItem.comparisonAmount || 0),
            Change: Math.round(lineItem.change || 0),
            "Detail total": Math.round(detail.detailTotal),
            "Reconciliation difference": Math.round(detail.reconciliationDifference)
          });
          for (const item of detailRows) {
            const row = {
              Section: sectionLabel,
              Line: lineItem.label,
              Detail: item.label,
              [asOfKey]: Math.round(item.amount),
              [comparisonKey]: Math.round(item.comparisonAmount || 0),
              Change: Math.round(item.change || 0),
              "Detail total": "",
              "Reconciliation difference": ""
            };
            for (const column of detail.columns) {
              const value = item.fields?.[column.key];
              row[column.label] = column.type === "money" && value !== null && value !== undefined
                ? Math.round(Number(value))
                : (value ?? "");
            }
            rows.push(row);
          }
          if (Math.abs(detail.reconciliationDifference) >= 0.01) {
            rows.push({
              Section: sectionLabel,
              Line: lineItem.label,
              Detail: "Reconciliation difference (head - detail total)",
              [asOfKey]: Math.round(detail.reconciliationDifference),
              [comparisonKey]: Math.round(detail.comparisonReconciliationDifference || 0),
              Change: "",
              "Detail total": Math.round(detail.detailTotal),
              "Reconciliation difference": Math.round(detail.reconciliationDifference)
            });
          }
        }
        rows.push({
          Section: sectionLabel,
          Line: `Total ${sectionLabel.toLowerCase()}`,
          Detail: "",
          [asOfKey]: Math.round(data.sections[sectionKey].total),
          [comparisonKey]: Math.round(data.comparison?.sections?.[sectionKey]?.total || 0),
          Change: Math.round(data.sections[sectionKey].total - (data.comparison?.sections?.[sectionKey]?.total || 0)),
          "Detail total": "",
          "Reconciliation difference": ""
        });
      }
      rows.push({
        Section: "Check", Line: "Liabilities + Equity", Detail: "",
        [asOfKey]: Math.round(data.totals.liabilitiesAndEquity),
        [comparisonKey]: Math.round(data.comparison?.totals?.liabilitiesAndEquity || 0),
        Change: "", "Detail total": "", "Reconciliation difference": ""
      });
      rows.push({
        Section: "Check", Line: "Difference (Assets - Liabilities - Equity)", Detail: "",
        [asOfKey]: Math.round(data.totals.difference),
        [comparisonKey]: Math.round(data.comparison?.totals?.difference || 0),
        Change: "", "Detail total": "", "Reconciliation difference": ""
      });
      const columns = ["Section", "Line", "Detail", ...fieldLabels, asOfKey, comparisonKey,
        "Change", "Detail total", "Reconciliation difference"]
        .map((label) => ({ key: label, label }));
      exportToCSV("Balance_Sheet", rows, columns, {
        companyName: context?.companyName || context?.session?.business_name || "",
        // Manager CSV carries no branch label.
        branchName: data.showBranchLabel ? (data.branch?.name || "All Store Outlets") : "",
        omitBranch: !data.showBranchLabel,
        reportTitle: `Balance Sheet as of ${data.asOf}`
      });
    } catch (err) {
      setError(err.message || "Could not export balance sheet details.");
    } finally {
      setExporting(false);
    }
  }

  const totals = data?.totals;

  return (
    <>
      <div className="accounting-filter-toolbar no-print" style={{ marginBottom: "1rem" }}>
        <div className="accounting-filter-controls">
          <label className="accounting-filter-label">
            <span>As of:</span>
            <input type="date" className="accounting-filter-input" value={asOf}
              onChange={(e) => setAsOf(e.target.value)} />
          </label>
          <label className="accounting-filter-label">
            <span>Compare with:</span>
            <input type="date" className="accounting-filter-input" value={comparisonDate}
              onChange={(e) => setComparisonDate(e.target.value)} />
          </label>
          <button type="button" className="primary-btn btn-sm" onClick={loadSheet} disabled={loading}>
            {loading ? "Loading…" : "Apply"}
          </button>
        </div>
        <div className="accounting-toolbar-actions">
          <button type="button" className="secondary-btn btn-sm" onClick={expandAll} disabled={!data}>
            Expand all
          </button>
          <button type="button" className="secondary-btn btn-sm" onClick={collapseAll} disabled={!data}>
            Collapse all
          </button>
          <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}>
            Print Statement (A4)
          </button>
          <button type="button" className="secondary-btn btn-sm" onClick={handleExportCSV} disabled={!data || exporting}>
            {exporting ? "Exporting…" : "Export CSV"}
          </button>
        </div>
      </div>

      {error && <div className="alert-banner alert-error no-print">{error}</div>}

      {data && (
        <SectionCard
          title={data.showBranchLabel
            ? `Balance Sheet — ${data.branch?.name || "All Store Outlets"}`
            : "Balance Sheet"}
          subtitle={`As of ${data.asOf}, compared with ${data.comparisonDate || "—"}. Assets = Liabilities + Equity. Click a main head for its lines, then a line for its details.`}
        >
          <div className="table-responsive">
            <table className="accounting-data-table">
              <thead>
                <tr>
                  <th>Line</th>
                  <th style={{ textAlign: "right" }}>As of {data.asOf}</th>
                  <th style={{ textAlign: "right" }}>{data.comparisonDate || "Comparison"}</th>
                  <th style={{ textAlign: "right" }}>Change</th>
                </tr>
              </thead>
              <tbody>
                {SECTIONS.map(([sectionKey, sectionLabel]) => (
                  <Fragment key={sectionKey}>
                    <tr key={`${sectionKey}-head`}
                      style={{ background: "var(--info-bg)", fontWeight: 700, cursor: "pointer" }}
                      tabIndex={0} role="button"
                      aria-expanded={Boolean(openSections[sectionKey])}
                      title={`Show or hide ${sectionLabel.toLowerCase()} lines`}
                      onClick={() => toggleSection(sectionKey)}
                      onKeyDown={rowKeyboard(() => toggleSection(sectionKey))}>
                      <td>
                        <span className="no-print" aria-hidden="true">
                          {openSections[sectionKey] ? "▾ " : "▸ "}
                        </span>
                        {sectionLabel}
                      </td>
                      <td className="num-cell">{money(data.sections[sectionKey].total)}</td>
                      <td className="num-cell">{money(data.comparison?.sections?.[sectionKey]?.total || 0)}</td>
                      <td className="num-cell">{money(data.sections[sectionKey].total - (data.comparison?.sections?.[sectionKey]?.total || 0))}</td>
                    </tr>
                    {openSections[sectionKey] && data.sections[sectionKey].lines.map((lineItem) => (
                      <Fragment key={lineItem.key}>
                        <tr key={lineItem.key}
                          style={{ cursor: "pointer" }}
                          tabIndex={0} role="button"
                          aria-expanded={Boolean(openLines[lineItem.key])}
                          aria-controls={`balance-sheet-detail-${lineItem.key}`}
                          title={`Show details behind ${lineItem.label}`}
                          onClick={() => toggleLine(lineItem.key)}
                          onKeyDown={rowKeyboard(() => toggleLine(lineItem.key))}>
                          <td className="accounting-indent-1">
                            <span className="no-print" aria-hidden="true">
                              {openLines[lineItem.key] ? "▾ " : "▸ "}
                            </span>
                            {lineItem.label}
                            {detailStates[lineItem.key]?.data && (
                              <span className="muted no-print"> ({detailStates[lineItem.key].data.totalCount})</span>
                            )}
                          </td>
                          <td className="num-cell">{money(lineItem.amount)}</td>
                          <td className="num-cell">{money(lineItem.comparisonAmount || 0)}</td>
                          <td className="num-cell">{money(lineItem.change || 0)}</td>
                        </tr>
                        {openLines[lineItem.key] && (
                          <tr key={`${lineItem.key}-detail`}>
                            <td colSpan={4}>
                              <BalanceSheetDetail
                                lineItem={lineItem}
                                state={detailStates[lineItem.key]}
                                data={data}
                                onFetch={fetchDetail}
                                onSearchChange={(key, search) => setDetailStates((prev) => ({
                                  ...prev, [key]: { ...prev[key], search }
                                }))}
                                onOpenItemHistory={onOpenItemHistory}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                    {openSections[sectionKey] && (
                    <tr key={`${sectionKey}-total`} className="accounting-subtotal-row"
                      style={{ cursor: "pointer" }}
                      tabIndex={0} role="button"
                      aria-expanded={Boolean(openSections[sectionKey])}
                      title={`Hide ${sectionLabel.toLowerCase()} lines`}
                      onClick={() => toggleSection(sectionKey)}
                      onKeyDown={rowKeyboard(() => toggleSection(sectionKey))}>
                      <td>Total {sectionLabel.toLowerCase()}</td>
                      <td className="num-cell">{money(data.sections[sectionKey].total)}</td>
                      <td className="num-cell">{money(data.comparison?.sections?.[sectionKey]?.total || 0)}</td>
                      <td className="num-cell">{money(data.sections[sectionKey].total - (data.comparison?.sections?.[sectionKey]?.total || 0))}</td>
                    </tr>
                    )}
                  </Fragment>
                ))}
                <tr className="accounting-subtotal-row">
                  <td>Liabilities + Equity</td>
                  <td className="num-cell">{money(totals.liabilitiesAndEquity)}</td>
                  <td className="num-cell">{money(data.comparison?.totals?.liabilitiesAndEquity || 0)}</td>
                  <td className="num-cell">{money(totals.liabilitiesAndEquity - (data.comparison?.totals?.liabilitiesAndEquity || 0))}</td>
                </tr>
                <tr style={{ fontWeight: 700, cursor: "pointer" }}
                  tabIndex={0} role="button" aria-expanded={differenceOpen}
                  aria-controls="balance-sheet-difference-detail"
                  title="Show Assets, Liabilities + Equity and Difference"
                  onClick={() => setDifferenceOpen((open) => !open)}
                  onKeyDown={rowKeyboard(() => setDifferenceOpen((open) => !open))}>
                  <td>
                    <span className="no-print" aria-hidden="true">{differenceOpen ? "▾ " : "▸ "}</span>
                    <Scale size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em" }} />{" "}
                    Difference (Assets − Liabilities − Equity)
                  </td>
                  <td className={`num-cell ${totals.balanced ? "positive-amount" : "negative-amount"}`}>
                    {money(totals.difference)}{totals.balanced ? " — Balanced" : " — Not balanced"}
                  </td>
                  <td className="num-cell">{money(data.comparison?.totals?.difference || 0)}</td>
                  <td className="num-cell muted">—</td>
                </tr>
                {differenceOpen && (
                  <tr>
                    <td colSpan={4}>
                      <div id="balance-sheet-difference-detail" style={{ padding: "0.5rem 0.25rem" }}>
                        <table className="accounting-data-table">
                          <tbody>
                            <tr>
                              <td className="accounting-indent-1">Total assets</td>
                              <td className="num-cell">{money(totals.assets)}</td>
                              <td className="num-cell">{money(data.comparison?.totals?.assets || 0)}</td>
                              <td className="num-cell">{money(totals.assets - (data.comparison?.totals?.assets || 0))}</td>
                            </tr>
                            <tr>
                              <td className="accounting-indent-1">Total liabilities</td>
                              <td className="num-cell">{money(totals.liabilities)}</td>
                              <td className="num-cell">{money(data.comparison?.totals?.liabilities || 0)}</td>
                              <td className="num-cell">{money(totals.liabilities - (data.comparison?.totals?.liabilities || 0))}</td>
                            </tr>
                            <tr>
                              <td className="accounting-indent-1">Total equity</td>
                              <td className="num-cell">{money(totals.equity)}</td>
                              <td className="num-cell">{money(data.comparison?.totals?.equity || 0)}</td>
                              <td className="num-cell">{money(totals.equity - (data.comparison?.totals?.equity || 0))}</td>
                            </tr>
                            <tr>
                              <td className="accounting-indent-1">Liabilities + Equity</td>
                              <td className="num-cell">{money(totals.liabilitiesAndEquity)}</td>
                              <td className="num-cell">{money(data.comparison?.totals?.liabilitiesAndEquity || 0)}</td>
                              <td className="num-cell">{money(totals.liabilitiesAndEquity - (data.comparison?.totals?.liabilitiesAndEquity || 0))}</td>
                            </tr>
                            <tr style={{ fontWeight: 700 }}>
                              <td className="accounting-indent-1">Difference</td>
                              <td className="num-cell">{money(totals.difference)}</td>
                              <td className="num-cell">{money(data.comparison?.totals?.difference || 0)}</td>
                              <td className="num-cell">{money(totals.difference - (data.comparison?.totals?.difference || 0))}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <ul className="muted" style={{ marginTop: "0.75rem", fontSize: "0.85rem" }}>
            {(data.notes || []).map((note) => <li key={note}>{note}</li>)}
          </ul>
        </SectionCard>
      )}

      <SectionCard
        title="Opening cash and bank balances"
        subtitle="One opening balance per account. It is counted from its date in the Balance Sheet."
      >
        {openingRows.length ? (
          <div className="table-responsive">
            <table className="accounting-data-table">
              <thead>
                <tr>
                  {isCompanyAdmin && <th>Branch</th>}
                  <th>Account</th>
                  <th style={{ textAlign: "right" }}>Opening amount</th>
                  <th>Date</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {openingRows.map((row) => (
                  <tr key={row.id}>
                    {isCompanyAdmin && <td>{row.branch_name}</td>}
                    <td>{accountLabel(row.account)}</td>
                    <td className="num-cell">{money(row.opening_amount)}</td>
                    <td>{String(row.balance_date).slice(0, 10)}</td>
                    <td>{row.notes || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No opening balances set yet.</p>
        )}

        {canEditOpening && (
          <form onSubmit={saveOpening} className="no-print" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "1rem", alignItems: "end" }}>
            {isCompanyAdmin && (
              <label className="accounting-filter-label">
                <span>Branch:</span>
                <select className="accounting-filter-select" required
                  value={openingForm.branchId || (branchId !== "all" ? branchId : "")}
                  onChange={(e) => setOpeningForm((f) => ({ ...f, branchId: e.target.value }))}>
                  <option value="">Select branch</option>
                  {context.branches?.map((b) => (
                    <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
                  ))}
                </select>
              </label>
            )}
            <label className="accounting-filter-label">
              <span>Account:</span>
              <select className="accounting-filter-select" value={openingForm.account}
                onChange={(e) => setOpeningForm((f) => ({ ...f, account: e.target.value }))}>
                {Object.keys(ACCOUNT_LABELS).map((account) => (
                  <option key={account} value={account}>{ACCOUNT_LABELS[account]}</option>
                ))}
              </select>
            </label>
            <label className="accounting-filter-label">
              <span>Opening amount (Rs.):</span>
              <input type="number" step="0.01" required className="accounting-filter-input"
                value={openingForm.openingAmount}
                onChange={(e) => setOpeningForm((f) => ({ ...f, openingAmount: e.target.value }))} />
            </label>
            <label className="accounting-filter-label">
              <span>Date:</span>
              <input type="date" required className="accounting-filter-input"
                value={openingForm.balanceDate}
                onChange={(e) => setOpeningForm((f) => ({ ...f, balanceDate: e.target.value }))} />
            </label>
            <label className="accounting-filter-label">
              <span>Notes:</span>
              <input type="text" className="accounting-filter-input" value={openingForm.notes}
                onChange={(e) => setOpeningForm((f) => ({ ...f, notes: e.target.value }))} />
            </label>
            <button type="submit" className="primary-btn btn-sm" disabled={savingOpening}>
              {savingOpening ? "Saving…" : "Save opening balance"}
            </button>
            {openingMessage && <span role="status">{openingMessage}</span>}
          </form>
        )}
      </SectionCard>
    </>
  );
}

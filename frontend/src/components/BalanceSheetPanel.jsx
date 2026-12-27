import { Fragment, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { SectionCard } from "./SectionCard.jsx";
import { exportToCSV } from "../utils/export.js";
import { getTodayDateStringPK } from "../utils/date.js";
import { Scale } from "lucide-react";

// Balance Sheet (owner-approved 27 Dec 2026): as-of + comparison date,
// Assets = Liabilities + Equity, difference shown plainly, drill-down per
// line, print + CSV, opening balance per cash/bank account.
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

export function BalanceSheetPanel({ context, branchId }) {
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
  const [openLines, setOpenLines] = useState({});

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

  async function loadSheet() {
    setLoading(true);
    setError("");
    try {
      const query = `?asOf=${encodeURIComponent(asOf)}&comparisonDate=${encodeURIComponent(comparisonDate)}${branchQuery}`;
      const result = await api.reportBalanceSheet(query);
      setData(result);
    } catch (err) {
      setError(err.message || "Failed to load balance sheet.");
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

  function handleExportCSV() {
    if (!data) return;
    const rows = [];
    for (const [sectionKey, sectionLabel] of [["assets", "Assets"], ["liabilities", "Liabilities"], ["equity", "Equity"]]) {
      for (const lineItem of data.sections[sectionKey].lines) {
        rows.push({
          Section: sectionLabel,
          Line: lineItem.label,
          [`As of ${data.asOf}`]: Math.round(lineItem.amount),
          [`Comparison ${data.comparisonDate || ""}`]: Math.round(lineItem.comparisonAmount || 0),
          Change: Math.round(lineItem.change || 0)
        });
        for (const item of lineItem.details || []) {
          rows.push({
            Section: sectionLabel,
            Line: `  ${item.label}`,
            [`As of ${data.asOf}`]: Math.round(item.amount),
            [`Comparison ${data.comparisonDate || ""}`]: "",
            Change: ""
          });
        }
      }
      rows.push({
        Section: sectionLabel,
        Line: `Total ${sectionLabel.toLowerCase()}`,
        [`As of ${data.asOf}`]: Math.round(data.sections[sectionKey].total),
        [`Comparison ${data.comparisonDate || ""}`]: Math.round(data.comparison?.sections?.[sectionKey]?.total || 0),
        Change: Math.round(data.sections[sectionKey].total - (data.comparison?.sections?.[sectionKey]?.total || 0))
      });
    }
    rows.push({
      Section: "Check",
      Line: "Liabilities + Equity",
      [`As of ${data.asOf}`]: Math.round(data.totals.liabilitiesAndEquity),
      [`Comparison ${data.comparisonDate || ""}`]: Math.round(data.comparison?.totals?.liabilitiesAndEquity || 0),
      Change: ""
    });
    rows.push({
      Section: "Check",
      Line: "Difference (Assets - Liabilities - Equity)",
      [`As of ${data.asOf}`]: Math.round(data.totals.difference),
      [`Comparison ${data.comparisonDate || ""}`]: Math.round(data.comparison?.totals?.difference || 0),
      Change: ""
    });
    exportToCSV("Balance_Sheet", rows, [], {
      companyName: context?.companyName || context?.session?.business_name || "",
      // Manager CSV carries no branch label.
      branchName: data.showBranchLabel ? (data.branch?.name || "All Store Outlets") : "",
      reportTitle: `Balance Sheet as of ${data.asOf}`
    });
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
          <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}>
            Print Statement (A4)
          </button>
          <button type="button" className="secondary-btn btn-sm" onClick={handleExportCSV} disabled={!data}>
            Export CSV
          </button>
        </div>
      </div>

      {error && <div className="alert-banner alert-error no-print">{error}</div>}

      {data && (
        <SectionCard
          title={data.showBranchLabel
            ? `Balance Sheet — ${data.branch?.name || "All Store Outlets"}`
            : "Balance Sheet"}
          subtitle={`As of ${data.asOf}, compared with ${data.comparisonDate || "—"}. Assets = Liabilities + Equity.`}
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
                {[["assets", "ASSETS"], ["liabilities", "LIABILITIES"], ["equity", "EQUITY"]].map(([sectionKey, sectionLabel]) => (
                  <Fragment key={sectionKey}>
                    <tr key={`${sectionKey}-head`} style={{ background: "var(--info-bg)", fontWeight: 600 }}>
                      <td colSpan={4}>{sectionLabel}</td>
                    </tr>
                    {data.sections[sectionKey].lines.map((lineItem) => (
                      <Fragment key={lineItem.key}>
                        <tr key={lineItem.key}>
                          <td>
                            {lineItem.details?.length ? (
                              <button
                                type="button"
                                className="ghost-btn btn-sm no-print"
                                aria-expanded={Boolean(openLines[lineItem.key])}
                                onClick={() => setOpenLines((prev) => ({ ...prev, [lineItem.key]: !prev[lineItem.key] }))}
                              >
                                {openLines[lineItem.key] ? "▾" : "▸"} {lineItem.label}
                              </button>
                            ) : lineItem.label}
                          </td>
                          <td className="num-cell">{money(lineItem.amount)}</td>
                          <td className="num-cell">{money(lineItem.comparisonAmount || 0)}</td>
                          <td className="num-cell">{money(lineItem.change || 0)}</td>
                        </tr>
                        {openLines[lineItem.key] && (lineItem.details || []).map((item, index) => (
                          <tr key={`${lineItem.key}-${index}`}>
                            <td className="accounting-indent-1">{item.label}</td>
                            <td className="num-cell">{money(item.amount)}</td>
                            <td className="num-cell muted">—</td>
                            <td className="num-cell muted">—</td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                    <tr key={`${sectionKey}-total`} className="accounting-subtotal-row">
                      <td>Total {sectionLabel.toLowerCase()}</td>
                      <td className="num-cell">{money(data.sections[sectionKey].total)}</td>
                      <td className="num-cell">{money(data.comparison?.sections?.[sectionKey]?.total || 0)}</td>
                      <td className="num-cell">{money(data.sections[sectionKey].total - (data.comparison?.sections?.[sectionKey]?.total || 0))}</td>
                    </tr>
                  </Fragment>
                ))}
                <tr className="accounting-subtotal-row">
                  <td>Liabilities + Equity</td>
                  <td className="num-cell">{money(totals.liabilitiesAndEquity)}</td>
                  <td className="num-cell">{money(data.comparison?.totals?.liabilitiesAndEquity || 0)}</td>
                  <td className="num-cell">{money(totals.liabilitiesAndEquity - (data.comparison?.totals?.liabilitiesAndEquity || 0))}</td>
                </tr>
                <tr style={{ fontWeight: 700 }}>
                  <td>
                    <Scale size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em" }} />{" "}
                    Difference (Assets − Liabilities − Equity)
                  </td>
                  <td className={`num-cell ${totals.balanced ? "positive-amount" : "negative-amount"}`}>
                    {money(totals.difference)}{totals.balanced ? " — Balanced" : " — Not balanced"}
                  </td>
                  <td className="num-cell">{money(data.comparison?.totals?.difference || 0)}</td>
                  <td className="num-cell muted">—</td>
                </tr>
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

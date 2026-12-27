import { useEffect, useMemo, useState } from "react";
import { Download, Printer } from "lucide-react";
import { api } from "../api.js";
import { exportToCSV } from "../utils/export.js";
import { formatDatePK } from "../utils/date.js";
import { computeLedgerRows, filterLedgerRows, ledgerTotals } from "../utils/ledgers.js";

// Shared Ledgers shell (Batch 0): date range + Previous Balance row,
// search, date-order running balance (Date header asc/desc reverses the
// whole sequence; other columns unsorted), filtered totals, print/CSV
// with the same figures, empty state. Batches 1-3 feed real rows per
// ledger; Batch 0 verifies per-ledger backend access and renders the
// shell with no rows rather than inventing figures.

function money(value) {
  const amount = Number(value) || 0;
  return `Rs. ${amount.toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
}

export function LedgerPanel({
  ledger,
  branchId = "all",
  isStaff = false,
  companyName = "",
  branchName = "",
  softwareName = "",
  rows: suppliedRows = null,
  previousBalance: suppliedPreviousBalance = null
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [direction, setDirection] = useState("asc");
  const [loading, setLoading] = useState(suppliedRows === null);
  const [error, setError] = useState("");
  const [access, setAccess] = useState(null);

  useEffect(() => {
    setFrom("");
    setTo("");
    setSearch("");
    setDirection("asc");
  }, [ledger?.id]);

  useEffect(() => {
    if (suppliedRows !== null || !ledger?.id) return undefined;
    let cancelled = false;
    setLoading(true);
    setError("");
    const query = !isStaff && branchId && branchId !== "all" ? `?branchId=${encodeURIComponent(branchId)}` : "";
    api
      .ledgerAccess(ledger.id, query)
      .then((data) => {
        if (!cancelled) setAccess(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || "You do not have access to this ledger.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ledger?.id, branchId, isStaff, suppliedRows]);

  const rows = suppliedRows ?? access?.rows ?? [];
  const previousBalance = suppliedPreviousBalance ?? access?.previousBalance ?? 0;

  const filtered = useMemo(
    () => filterLedgerRows(rows, { from, to, search }),
    [rows, from, to, search]
  );
  const displayRows = useMemo(
    () => computeLedgerRows(filtered, previousBalance, direction),
    [filtered, previousBalance, direction]
  );
  const totals = useMemo(
    () => ledgerTotals(filtered, previousBalance),
    [filtered, previousBalance]
  );

  function handleExportCSV() {
    const exportRows = [
      { date: "", document: "", description: "Previous Balance", debit: "", credit: "", balance: previousBalance },
      ...computeLedgerRows(filtered, previousBalance, "asc").map((row) => ({
        date: row.date,
        document: row.document || "",
        description: row.description || row.name || "",
        debit: row.debit || "",
        credit: row.credit || "",
        balance: row.balance
      })),
      {
        date: "",
        document: "",
        description: `Total (${totals.count} records)`,
        debit: totals.debit,
        credit: totals.credit,
        balance: totals.closingBalance
      }
    ];
    exportToCSV(
      `${ledger.label.replace(/[^A-Za-z0-9]+/g, "_")}`,
      exportRows,
      [
        { key: "date", label: "Date" },
        { key: "document", label: "Document" },
        { key: "description", label: "Description" },
        { key: "debit", label: "Debit" },
        { key: "credit", label: "Credit" },
        { key: "balance", label: "Balance" }
      ],
      {
        companyName,
        branchName,
        omitBranch: isStaff,
        softwareName,
        reportTitle: ledger.label
      }
    );
  }

  const previousRow = (
    <tr className="ledger-previous-row">
      <td colSpan={3}>Previous Balance</td>
      <td />
      <td />
      <td className="ledger-amount">{money(previousBalance)}</td>
    </tr>
  );

  return (
    <section className="section-card ledger-panel" aria-label={ledger.label}>
      <div className="ledger-toolbar no-print">
        <label>
          <span>From</span>
          <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label>
          <span>To</span>
          <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
        <label className="ledger-search">
          <span>Search</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Document or description"
          />
        </label>
        <div className="ledger-toolbar-actions">
          <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}>
            <Printer size={16} strokeWidth={1.5} aria-hidden="true" /> Print
          </button>
          <button type="button" className="secondary-btn btn-sm" onClick={handleExportCSV}>
            <Download size={16} strokeWidth={1.5} aria-hidden="true" /> Export CSV
          </button>
        </div>
      </div>

      {error && <div className="alert-banner alert-error no-print" role="alert">{error}</div>}

      <div className="ledger-table-wrap">
        <table className="ledger-table">
          <thead>
            <tr>
              <th aria-sort={direction === "asc" ? "ascending" : "descending"}>
                <button
                  type="button"
                  className="ledger-date-sort"
                  onClick={() => setDirection((value) => (value === "asc" ? "desc" : "asc"))}
                  aria-label={`Sort by date, currently ${direction === "asc" ? "oldest first" : "newest first"}`}
                >
                  Date {direction === "asc" ? "↑" : "↓"}
                </button>
              </th>
              <th>Document</th>
              <th>Description</th>
              <th className="ledger-amount">Debit</th>
              <th className="ledger-amount">Credit</th>
              <th className="ledger-amount">Balance</th>
            </tr>
          </thead>
          <tbody>
            {direction === "asc" && previousRow}
            {loading ? (
              <tr><td colSpan={6} className="ledger-empty">Loading…</td></tr>
            ) : displayRows.length === 0 ? (
              <tr><td colSpan={6} className="ledger-empty">No details</td></tr>
            ) : (
              displayRows.map((row, index) => (
                <tr key={row.id ?? `${row.date}-${row.document || ""}-${index}`}>
                  <td>{row.date ? formatDatePK(row.date) : "—"}</td>
                  <td>{row.document || "—"}</td>
                  <td>{row.description || row.name || "—"}</td>
                  <td className="ledger-amount">{row.debit ? money(row.debit) : "—"}</td>
                  <td className="ledger-amount">{row.credit ? money(row.credit) : "—"}</td>
                  <td className="ledger-amount">{money(row.balance)}</td>
                </tr>
              ))
            )}
            {direction === "desc" && previousRow}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>Total ({totals.count} records)</td>
              <td className="ledger-amount">{money(totals.debit)}</td>
              <td className="ledger-amount">{money(totals.credit)}</td>
              <td className="ledger-amount">{money(totals.closingBalance)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

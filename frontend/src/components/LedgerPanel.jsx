import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Printer } from "lucide-react";
import { api } from "../api.js";
import { exportToCSV } from "../utils/export.js";
import { formatDatePK } from "../utils/date.js";
import { computeLedgerRows, filterLedgerRows, ledgerTotals } from "../utils/ledgers.js";

// Ledgers Batch 0 shell + Batch 1 real data (Party/Partner/Employee) +
// Batch 2 Cash/Bank + Batch 3 Receivable/Payable/Dividend: entity
// selector where applicable, date range,
// Previous Balance per section, search, running balance, filtered
// totals, print/CSV same figures. Sections never netted.
const ENTITY_LEDGERS = ["party", "partner", "employee"];
const DATA_LEDGERS = [...ENTITY_LEDGERS, "cash", "bank", "receivables", "payables", "dividend"];
const ENTITY_LABELS = { party: "Party", partner: "Partner", employee: "Employee" };
const SUMMARY_LABELS = {
  receivableBalance: "Receivable Balance", payableBalance: "Payable Balance",
  advanceBalance: "Advance Balance", capitalBalance: "Capital",
  currentProfitBalance: "Current Profit", dividendPayableBalance: "Dividend Payable",
  netPartnerEquity: "Net Partner Equity", unpaidSalary: "Unpaid Salary",
  pendingAdvance: "Pending Advance", closingBalance: "Closing Balance",
  totalIn: "Total In", totalOut: "Total Out",
  customerAdvanceBalance: "Customer Advances", supplierAdvanceBalance: "Supplier Advances",
  totalDeclared: "Total Declared", totalDividendPaid: "Total Dividend Paid"
};
function money(value) {
  return `Rs. ${(Number(value) || 0).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
}

export function LedgerPanel({
  ledger, branchId = "all", isStaff = false, companyName = "", branchName = "",
  softwareName = "", rows: suppliedRows = null, sections: suppliedSections = null,
  previousBalance: suppliedPreviousBalance = null
}) {
  const supplied = suppliedRows !== null || suppliedSections !== null;
  const isDataLedger = DATA_LEDGERS.includes(ledger?.id);
  const isEntityLedger = ENTITY_LEDGERS.includes(ledger?.id);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [entitySearch, setEntitySearch] = useState("");
  const [entityId, setEntityId] = useState("");
  const [direction, setDirection] = useState("asc");
  const [loading, setLoading] = useState(!supplied);
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const seqRef = useRef(0);

  useEffect(() => {
    setFrom(""); setTo(""); setSearch(""); setEntitySearch("");
    setEntityId(""); setDirection("asc"); setData(null);
  }, [ledger?.id, branchId]);

  useEffect(() => {
    if (supplied || !ledger?.id) return undefined;
    const seq = ++seqRef.current;
    setLoading(true); setError("");
    const query = new URLSearchParams();
    if (!isStaff && branchId && branchId !== "all") query.set("branchId", String(branchId));
    let request;
    if (isDataLedger) {
      if (isEntityLedger && entityId) query.set("entityId", String(entityId));
      if (from) query.set("from", from);
      if (to) query.set("to", to);
      request = api.ledgerData(ledger.id, `?${query.toString()}`);
    } else {
      request = api.ledgerAccess(ledger.id, query.toString() ? `?${query.toString()}` : "");
    }
    request.then((result) => {
      if (seqRef.current !== seq) return;
      setData(result);
      if (isEntityLedger && !entityId && result?.entities?.length) setEntityId(String(result.entities[0].id));
    }).catch((err) => {
      if (seqRef.current === seq) setError(err.message || "You do not have access to this ledger.");
    }).finally(() => {
      if (seqRef.current === seq) setLoading(false);
    });
    return undefined;
  }, [ledger?.id, branchId, isStaff, supplied, isDataLedger, isEntityLedger, entityId, from, to]);

  const sections = useMemo(() => {
    if (suppliedSections) return suppliedSections;
    if (suppliedRows) return [{ id: "ledger", label: ledger?.label || "Ledger", previousBalance: suppliedPreviousBalance ?? 0, rows: suppliedRows }];
    if (data?.sections?.length) return data.sections;
    return [{ id: "ledger", label: ledger?.label || "Ledger", previousBalance: data?.previousBalance ?? 0, rows: data?.rows ?? [] }];
  }, [suppliedSections, suppliedRows, suppliedPreviousBalance, data, ledger?.label]);

  const entities = data?.entities ?? [];
  const visibleEntities = useMemo(() => {
    const needle = entitySearch.trim().toLowerCase();
    if (!needle) return entities;
    return entities.filter((e) => String(e.id) === String(entityId) ||
      `${e.label} ${e.sublabel || ""}`.toLowerCase().includes(needle));
  }, [entities, entitySearch, entityId]);

  const summaryEntries = useMemo(() => !data?.summary ? [] :
    Object.entries(SUMMARY_LABELS)
      .filter(([key]) => data.summary[key] !== undefined && data.summary[key] !== null)
      .map(([key, label]) => ({ key, label, value: data.summary[key] })), [data]);

  const showBranch = !isStaff && sections.some((s) => (s.rows || []).some((r) => r.branchName));
  const showAccount = sections.some((s) => (s.rows || []).some((r) => r.account));
  const colCount = 6 + (showBranch ? 1 : 0) + (showAccount ? 1 : 0);

  function sectionView(section) {
    const filtered = filterLedgerRows(section.rows || [], {
      from: supplied ? from : "", to: supplied ? to : "", search
    });
    return {
      filtered,
      displayRows: computeLedgerRows(filtered, section.previousBalance || 0, direction),
      totals: ledgerTotals(filtered, section.previousBalance || 0)
    };
  }

  function handleExportCSV() {
    const exportRows = [];
    for (const section of sections) {
      const { filtered, totals } = sectionView(section);
      exportRows.push({ section: section.label, date: "", document: "", description: "Previous Balance", branch: "", account: "", debit: "", credit: "", balance: section.previousBalance || 0 });
      for (const row of computeLedgerRows(filtered, section.previousBalance || 0, "asc")) {
        exportRows.push({
          section: section.label, date: row.date, document: row.document || "",
          description: row.description || row.name || "", branch: isStaff ? "" : row.branchName || "",
          account: row.account || "", debit: row.debit || "", credit: row.credit || "", balance: row.balance
        });
      }
      exportRows.push({ section: section.label, date: "", document: "", description: `Total (${totals.count} records)`, branch: "", account: "", debit: totals.debit, credit: totals.credit, balance: totals.closingBalance });
    }
    const entityName = data?.selectedEntity?.label;
    exportToCSV(
      `${ledger.label.replace(/[^A-Za-z0-9]+/g, "_")}${entityName ? `_${entityName.replace(/[^A-Za-z0-9]+/g, "_")}` : ""}`,
      exportRows,
      [
        { key: "section", label: "Section" }, { key: "date", label: "Date" },
        { key: "document", label: "Document" }, { key: "description", label: "Description" },
        ...(isStaff ? [] : [{ key: "branch", label: "Branch" }]),
        { key: "account", label: "Account" }, { key: "debit", label: "Debit" },
        { key: "credit", label: "Credit" }, { key: "balance", label: "Balance" }
      ],
      { companyName, branchName, omitBranch: isStaff, softwareName, reportTitle: entityName ? `${ledger.label} — ${entityName}` : ledger.label }
    );
  }

  return (
    <section className="section-card ledger-panel" aria-label={ledger.label}>
      <div className="ledger-toolbar no-print">
        {isEntityLedger && !supplied && (
          <>
            <label className="ledger-entity-search"><span>Search {ENTITY_LABELS[ledger.id]}</span>
              <input type="search" value={entitySearch} onChange={(e) => setEntitySearch(e.target.value)} placeholder={`${ENTITY_LABELS[ledger.id]} name`} />
            </label>
            <label className="ledger-entity"><span>{ENTITY_LABELS[ledger.id]}</span>
              <select value={entityId} onChange={(e) => setEntityId(e.target.value)} aria-label={ENTITY_LABELS[ledger.id]}>
                {visibleEntities.length === 0 && <option value="">No {ENTITY_LABELS[ledger.id].toLowerCase()} found</option>}
                {visibleEntities.map((entity) => (
                  <option key={entity.id} value={entity.id}>{entity.label}{entity.sublabel ? ` — ${entity.sublabel}` : ""}</option>
                ))}
              </select>
            </label>
          </>
        )}
        <label><span>From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span>To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="ledger-search"><span>Search</span>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Document or description" />
        </label>
        <div className="ledger-toolbar-actions">
          <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}><Printer size={16} strokeWidth={1.5} aria-hidden="true" /> Print</button>
          <button type="button" className="secondary-btn btn-sm" onClick={handleExportCSV}><Download size={16} strokeWidth={1.5} aria-hidden="true" /> Export CSV</button>
        </div>
      </div>

      {data?.selectedEntity && (
        <div className="ledger-entity-title"><strong>{data.selectedEntity.label}</strong>
          {data.selectedEntity.sublabel && <span> — {data.selectedEntity.sublabel}</span>}
        </div>
      )}
      {summaryEntries.length > 0 && (
        <div className="ledger-summary">
          {summaryEntries.map((entry) => (
            <div key={entry.key} className="ledger-summary-item"><span>{entry.label}</span><strong>{money(entry.value)}</strong></div>
          ))}
        </div>
      )}
      {error && <div className="alert-banner alert-error no-print" role="alert">{error}</div>}

      {sections.map((section) => {
        const { displayRows, totals } = sectionView(section);
        const previousRow = (
          <tr className="ledger-previous-row">
            <td colSpan={colCount - 3}>Previous Balance</td><td /><td />
            <td className="ledger-amount">{money(section.previousBalance || 0)}</td>
          </tr>
        );
        return (
          <div key={section.id} className="ledger-section">
            {sections.length > 1 && <h3 className="ledger-section-title">{section.label}</h3>}
            <div className="ledger-table-wrap">
              <table className="ledger-table">
                <thead><tr>
                  <th aria-sort={direction === "asc" ? "ascending" : "descending"}>
                    <button type="button" className="ledger-date-sort"
                      onClick={() => setDirection((v) => (v === "asc" ? "desc" : "asc"))}
                      aria-label={`Sort by date, currently ${direction === "asc" ? "oldest first" : "newest first"}`}>
                      Date {direction === "asc" ? "↑" : "↓"}
                    </button>
                  </th>
                  <th>Document</th><th>Description</th>
                  {showBranch && <th>Branch</th>}
                  {showAccount && <th>Account</th>}
                  <th className="ledger-amount">Debit</th>
                  <th className="ledger-amount">Credit</th>
                  <th className="ledger-amount">Balance</th>
                </tr></thead>
                <tbody>
                  {direction === "asc" && previousRow}
                  {loading ? (
                    <tr><td colSpan={colCount} className="ledger-empty">Loading…</td></tr>
                  ) : displayRows.length === 0 ? (
                    <tr><td colSpan={colCount} className="ledger-empty">No details</td></tr>
                  ) : displayRows.map((row, index) => (
                    <tr key={row.id ?? `${row.date}-${row.document || ""}-${index}`}>
                      <td>{row.date ? formatDatePK(row.date) : "—"}</td>
                      <td>{row.document || "—"}</td>
                      <td>{row.description || row.name || "—"}</td>
                      {showBranch && <td>{row.branchName || "—"}</td>}
                      {showAccount && <td>{row.account || "—"}</td>}
                      <td className="ledger-amount">{row.debit ? money(row.debit) : "—"}</td>
                      <td className="ledger-amount">{row.credit ? money(row.credit) : "—"}</td>
                      <td className="ledger-amount">{money(row.balance)}</td>
                    </tr>
                  ))}
                  {direction === "desc" && previousRow}
                </tbody>
                <tfoot><tr>
                  <td colSpan={colCount - 3}>Total ({totals.count} records)</td>
                  <td className="ledger-amount">{money(totals.debit)}</td>
                  <td className="ledger-amount">{money(totals.credit)}</td>
                  <td className="ledger-amount">{money(totals.closingBalance)}</td>
                </tr></tfoot>
              </table>
            </div>
          </div>
        );
      })}
    </section>
  );
}

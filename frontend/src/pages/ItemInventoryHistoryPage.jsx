import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Printer } from "lucide-react";
import { api } from "../api.js";
import { SectionCard } from "../components/SectionCard.jsx";
import { exportToCSV } from "../utils/export.js";
import { getTodayDateStringPK } from "../utils/date.js";
import { isSingleBranchStaff } from "../utils/roles.js";

// Item inventory history (owner-approved 27 Dec 2026): click any product /
// handset-model name in inventory, accessories or reports -> this page.
// Period presets + custom range, opening -> closing summary, movement
// table with running balance, document links, filters, print/CSV, IMEI
// list for handsets. Staff own branch, no branch selector/label; Company
// Admin branch/all selector.

export const MOVEMENT_LABELS = {
  opening: "Opening stock",
  purchase: "Purchase",
  sale: "Sale",
  sale_return: "Sale return",
  purchase_return: "Purchase return",
  transfer_in: "Transfer in",
  transfer_out: "Transfer out",
  adjustment_in: "Adjustment in",
  adjustment_out: "Adjustment out"
};

export function historyPresetRange(preset, today) {
  const [year, month, day] = today.split("-").map(Number);
  const fmt = (d) => d.toISOString().slice(0, 10);
  if (preset === "today") return { from: today, to: today };
  if (preset === "week") {
    const date = new Date(Date.UTC(year, month - 1, day));
    const dow = (date.getUTCDay() + 6) % 7; // Monday start
    date.setUTCDate(date.getUTCDate() - dow);
    return { from: fmt(date), to: today };
  }
  if (preset === "last_month") {
    const first = new Date(Date.UTC(year, month - 2, 1));
    const last = new Date(Date.UTC(year, month - 1, 0));
    return { from: fmt(first), to: fmt(last) };
  }
  // this_month default
  return { from: `${year}-${String(month).padStart(2, "0")}-01`, to: today };
}

const SUMMARY_CARDS = [
  ["opening", "Opening"],
  ["openingStock", "Opening stock added"],
  ["purchased", "Purchased"],
  ["sold", "Sold"],
  ["saleReturns", "Sale returns"],
  ["purchaseReturns", "Purchase returns"],
  ["transfersIn", "Transfers in"],
  ["transfersOut", "Transfers out"],
  ["adjustmentsIn", "Adjustments in"],
  ["adjustmentsOut", "Adjustments out"],
  ["closing", "Closing"]
];

export function ItemInventoryHistoryPage({ context, target, onBack, onOpenDocument }) {
  const isStaff = context?.isSingleBranchStaff ?? isSingleBranchStaff(context?.session);
  const today = getTodayDateStringPK();
  const [preset, setPreset] = useState("this_month");
  const [range, setRange] = useState(() => historyPresetRange("this_month", today));
  const [branchId, setBranchId] = useState(target?.branchId ? String(target.branchId) : "all");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    if (!target?.kind || !target?.id) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ from: range.from, to: range.to });
      if (!isStaff) params.set("branchId", branchId || "all");
      setData(await api.itemHistory(target.kind, target.id, `?${params.toString()}`));
    } catch (loadError) {
      setError(loadError.message || "Could not load item history");
    } finally {
      setLoading(false);
    }
  }, [target, range, branchId, isStaff]);

  useEffect(() => { load(); }, [load]);

  function applyPreset(next) {
    setPreset(next);
    if (next !== "custom") setRange(historyPresetRange(next, today));
  }

  const movements = useMemo(() => {
    const rows = data?.movements || [];
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (typeFilter && row.type !== typeFilter) return false;
      if (!q) return true;
      return [row.documentNumber, row.party, row.imei, row.otherBranchName, row.user]
        .some((value) => String(value || "").toLowerCase().includes(q));
    });
  }, [data, typeFilter, search]);

  const filteredTotals = useMemo(() => ({
    qtyIn: movements.reduce((sum, row) => sum + Number(row.qtyIn || 0), 0),
    qtyOut: movements.reduce((sum, row) => sum + Number(row.qtyOut || 0), 0)
  }), [movements]);

  const item = data?.item;
  const summary = data?.summary || {};
  const difference = Number(data?.reconciliation?.difference || 0);

  function exportCsv() {
    exportToCSV(
      `Item_History_${(item?.name || "item").replace(/[^\w]+/g, "_")}`,
      movements.map((row) => ({
        date: row.date,
        type: MOVEMENT_LABELS[row.type] || row.type,
        document: row.documentNumber,
        party_or_branch: row.party || row.otherBranchName || "",
        branch_name: row.branchName || "",
        imei: row.imei || "",
        qty_in: row.qtyIn || "",
        qty_out: row.qtyOut || "",
        rate: row.rate ?? "",
        balance: row.balance,
        user: row.user || ""
      })),
      [],
      { omitBranch: isStaff, reportTitle: `Item inventory history — ${item?.name || ""} (${range.from} to ${range.to})` }
    );
  }

  return (
    <div className="item-history-page">
      <div className="row-actions no-print" style={{ marginBottom: "0.75rem" }}>
        <button type="button" className="ghost-btn btn-sm" onClick={onBack}>
          <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" /> Back
        </button>
      </div>

      <SectionCard
        title={item?.name || target?.name || "Item inventory history"}
        subtitle={[
          item?.category,
          item?.sku ? `SKU ${item.sku}` : null,
          item?.barcode ? `Barcode ${item.barcode}` : null,
          item ? `Current stock ${item.currentStock}` : null,
          item ? `Avg cost Rs. ${Math.round(Number(item.avgCost || 0)).toLocaleString()}` : null
        ].filter(Boolean).join(" · ")}
        action={(
          <div style={{ display: "flex", gap: "8px" }} className="no-print">
            <button type="button" className="ghost-btn btn-sm" onClick={() => window.print()}>
              <Printer size={16} strokeWidth={1.5} aria-hidden="true" /> Print
            </button>
            <button type="button" className="ghost-btn btn-sm" onClick={exportCsv} disabled={!movements.length}>
              Export CSV
            </button>
          </div>
        )}
      >
        <div className="form-grid no-print" style={{ marginBottom: "1rem" }}>
          <label>
            Period
            <select value={preset} onChange={(event) => applyPreset(event.target.value)}>
              <option value="today">Today</option>
              <option value="week">This Week</option>
              <option value="this_month">This Month</option>
              <option value="last_month">Last Month</option>
              <option value="custom">Custom</option>
            </select>
          </label>
          <label>
            From
            <input
              type="date" value={range.from}
              onChange={(event) => { setPreset("custom"); setRange((r) => ({ ...r, from: event.target.value })); }}
            />
          </label>
          <label>
            To
            <input
              type="date" value={range.to}
              onChange={(event) => { setPreset("custom"); setRange((r) => ({ ...r, to: event.target.value })); }}
            />
          </label>
          {!isStaff && (
            <label>
              Branch
              <select value={branchId} onChange={(event) => setBranchId(event.target.value)}>
                <option value="all">All branches</option>
                {(context?.branches || []).map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Movement type
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
              <option value="">All movements</option>
              {Object.entries(MOVEMENT_LABELS).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            Search
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Document, party, IMEI…"
            />
          </label>
        </div>

        {error && <div className="alert error">{error}</div>}
        {loading && <p className="muted">Loading…</p>}

        {data && !loading && (
          <>
            <div className="accounting-summary-grid" style={{ marginBottom: "1rem" }}>
              {SUMMARY_CARDS
                .filter(([key]) => key === "opening" || key === "closing" || Number(summary[key] || 0) !== 0)
                .map(([key, label]) => (
                  <div key={key} className="summary-card">
                    <span className="muted small">{label}</span>
                    <strong style={{ display: "block", fontSize: "1.15rem" }}>
                      {Number(summary[key] || 0).toLocaleString()}
                    </strong>
                  </div>
                ))}
            </div>

            {difference !== 0 && (
              <div className="alert" role="status">
                Current stock {data.reconciliation.currentStock} vs ledger closing{" "}
                {data.reconciliation.ledgerClosingAllTime} — difference {difference}.
                Older adjustments or opening-stock edits were not recorded as movements.
              </div>
            )}

            <div className="table-responsive">
              <table className="accounting-data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th>Document</th>
                    <th>Party / Other branch</th>
                    {!isStaff && <th>Branch</th>}
                    <th>IMEI</th>
                    <th style={{ textAlign: "right" }}>Qty In</th>
                    <th style={{ textAlign: "right" }}>Qty Out</th>
                    <th style={{ textAlign: "right" }}>Rate</th>
                    <th style={{ textAlign: "right" }}>Balance</th>
                    <th>User</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((row, index) => (
                    <tr key={`${row.type}-${row.documentId}-${row.imei || ""}-${index}`}>
                      <td>{row.date}</td>
                      <td>{MOVEMENT_LABELS[row.type] || row.type}</td>
                      <td>
                        {onOpenDocument && ["sale", "purchase", "transfer", "return"].includes(row.documentType) ? (
                          <button
                            type="button" className="link-btn"
                            onClick={() => onOpenDocument(row)}
                            title={`Open ${row.documentNumber}`}
                          >
                            {row.documentNumber}
                          </button>
                        ) : row.documentNumber}
                      </td>
                      <td>{row.party || row.otherBranchName || "—"}</td>
                      {!isStaff && <td>{row.branchName || "—"}</td>}
                      <td>{row.imei || "—"}</td>
                      <td className="num-cell">{row.qtyIn ? row.qtyIn : "—"}</td>
                      <td className="num-cell">{row.qtyOut ? row.qtyOut : "—"}</td>
                      <td className="num-cell">
                        {row.rate == null ? "—" : `Rs. ${Number(row.rate).toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                      </td>
                      <td className="num-cell" style={{ fontWeight: 600 }}>{row.balance}</td>
                      <td>{row.user || "—"}</td>
                    </tr>
                  ))}
                  {!movements.length && (
                    <tr><td colSpan={isStaff ? 10 : 11} className="muted">No movements in this period.</td></tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="accounting-grand-total-row">
                    <td colSpan={isStaff ? 5 : 6}>TOTAL (filtered)</td>
                    <td className="num-cell">{filteredTotals.qtyIn}</td>
                    <td className="num-cell">{filteredTotals.qtyOut}</td>
                    <td />
                    <td className="num-cell">{summary.closing ?? "—"}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>

            {data.units?.length > 0 && (
              <>
                <h4 style={{ marginTop: "1.25rem" }}>IMEI units ({data.units.length})</h4>
                <div className="table-responsive">
                  <table className="accounting-data-table">
                    <thead>
                      <tr>
                        <th>IMEI</th><th>Status</th>
                        {!isStaff && <th>Branch</th>}
                        <th style={{ textAlign: "right" }}>Cost</th>
                        <th style={{ textAlign: "right" }}>Sale price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.units.map((unit) => (
                        <tr key={unit.imei}>
                          <td>{unit.imei}</td>
                          <td><span className={`status-pill ${unit.status || ""}`}>{unit.status}</span></td>
                          {!isStaff && <td>{unit.branchName || "—"}</td>}
                          <td className="num-cell">Rs. {Number(unit.costPrice || 0).toLocaleString()}</td>
                          <td className="num-cell">
                            {unit.salePrice == null ? "—" : `Rs. ${Number(unit.salePrice).toLocaleString()}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </SectionCard>
    </div>
  );
}

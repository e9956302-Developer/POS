import { useEffect, useState } from "react";
import { api } from "../api.js";
import { exportToCSV } from "../utils/export.js";
import { formatReportDateTime } from "../utils/date.js";
import { dividendStatusLabel, dividendHistoryTotals } from "../utils/dividends.js";
import { PartnerDividendPayoutModal } from "./PartnerDividendPayoutModal.jsx";
import { PartnerVoucherModal } from "./PartnerVoucherModal.jsx";
import { ConfirmModal } from "./ConfirmModal.jsx";

function money(value) {
  return `PKR ${Math.round(Number(value || 0)).toLocaleString()}`;
}

function dateLabel(value) {
  return formatReportDateTime(value);
}

function accountLabel(value) {
  const labels = {
    cash: "Cash",
    bank_transfer: "Bank",
    bank: "Bank",
    mobile_wallet: "Mobile Wallet",
    wallet: "Mobile Wallet",
    online: "Mobile Wallet",
    cheque: "Cheque",
    card: "Card",
    other: "Other"
  };
  return labels[String(value || "cash").toLowerCase()] || String(value);
}

export function PartnerDividendsPanel({
  data,
  branchId,
  branchName,
  companyName,
  companyLogo,
  onApplyRange,
  onRefresh
}) {
  const [periodStart, setPeriodStart] = useState(data?.period?.startDate || "");
  const [periodEnd, setPeriodEnd] = useState(data?.period?.endDate || "");
  const [declaredTotal, setDeclaredTotal] = useState("");
  const [declarations, setDeclarations] = useState([]);
  const [partners, setPartners] = useState([]);
  const [history, setHistory] = useState([]);
  const [historyPartnerId, setHistoryPartnerId] = useState("all");
  const [historyDeclarationId, setHistoryDeclarationId] = useState("all");
  const [historyEventType, setHistoryEventType] = useState("all");
  const [historyStatus, setHistoryStatus] = useState("all");
  const [historyFrom, setHistoryFrom] = useState("");
  const [historyTo, setHistoryTo] = useState("");
  const [declarationDetail, setDeclarationDetail] = useState(null);
  const [eventDetail, setEventDetail] = useState(null);
  const [partnerHistory, setPartnerHistory] = useState(null);
  const [payoutPartner, setPayoutPartner] = useState(null);
  const [voucher, setVoucher] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [legacyPayouts, setLegacyPayouts] = useState([]);
  const [legacyForms, setLegacyForms] = useState({});
  const [legacyReverseRow, setLegacyReverseRow] = useState(null);
  const [legacyReverseReason, setLegacyReverseReason] = useState("");
  const [declarationReverse, setDeclarationReverse] = useState(null);
  const [declarationReverseReason, setDeclarationReverseReason] = useState("");
  const [historyAction, setHistoryAction] = useState(null);
  const [historyReason, setHistoryReason] = useState("");
  const [historyCorrected, setHistoryCorrected] = useState({});

  useEffect(() => {
    setPeriodStart(data?.period?.startDate || "");
    setPeriodEnd(data?.period?.endDate || "");
  }, [data?.period?.startDate, data?.period?.endDate]);

  useEffect(() => {
    let active = true;
    const declarationQuery = new URLSearchParams();
    const partnerQuery = new URLSearchParams();
    const historyQuery = new URLSearchParams();
    if (branchId && branchId !== "all") {
      declarationQuery.set("branchId", String(branchId));
      partnerQuery.set("branchId", String(branchId));
      historyQuery.set("branchId", String(branchId));
    }
    if (historyPartnerId !== "all") historyQuery.set("partnerId", historyPartnerId);
    if (historyDeclarationId !== "all") historyQuery.set("declarationId", historyDeclarationId);
    if (historyEventType !== "all") historyQuery.set("eventType", historyEventType);
    if (historyStatus !== "all") historyQuery.set("status", historyStatus);
    if (historyFrom) historyQuery.set("from", historyFrom);
    if (historyTo) historyQuery.set("to", historyTo);

    Promise.all([
      api.dividendDeclarations(declarationQuery.toString() ? `?${declarationQuery}` : ""),
      api.partners(partnerQuery.toString() ? `?${partnerQuery}` : ""),
      api.dividendHistory(historyQuery.toString() ? `?${historyQuery}` : ""),
      api.legacyDividendPayouts().catch(() => [])
    ])
      .then(([declarationRows, partnerRows, historyRows, legacyRows]) => {
        if (active) setLegacyPayouts(Array.isArray(legacyRows) ? legacyRows : []);
        if (!active) return;
        setDeclarations(Array.isArray(declarationRows) ? declarationRows : []);
        setPartners(Array.isArray(partnerRows) ? partnerRows : []);
        setHistory(Array.isArray(historyRows) ? historyRows : []);
      })
      .catch((err) => {
        if (active) setError(err.message || "Failed to load partner dividend records");
      });

    return () => {
      active = false;
    };
  }, [branchId, historyPartnerId, historyDeclarationId, historyEventType, historyStatus, historyFrom, historyTo, refreshToken]);

  const canDeclare = Boolean(
    data?.branch?.id &&
    periodStart &&
    periodEnd &&
    periodStart === data?.period?.startDate &&
    periodEnd === data?.period?.endDate &&
    !data?.overlapConflict &&
    !data?.legacyReviewBlocking
  );

  // Refetch any open detail views so figures never stay frozen at
  // pre-mutation values (payout success previously left the open
  // declaration detail showing Paid 0 / Unpaid after a partial payout).
  async function refreshOpenDetails() {
    const jobs = [];
    if (declarationDetail?.declaration?.id) {
      jobs.push(
        api.dividendDeclarationDetail(declarationDetail.declaration.id)
          .then((detail) => setDeclarationDetail(detail))
          .catch(() => {})
      );
    }
    if (eventDetail?.event?.id) {
      jobs.push(
        api.dividendHistoryEvent(eventDetail.event.id)
          .then((detail) => setEventDetail(detail))
          .catch(() => {})
      );
    }
    if (partnerHistory?.partner?.id) {
      const partner = partnerHistory.partner;
      jobs.push(
        api.partnerDividendHistory(partner.id)
          .then((detail) => setPartnerHistory({ partner, ...detail }))
          .catch(() => {})
      );
    }
    await Promise.all(jobs);
  }

  async function reloadData() {
    setError("");
    setRefreshToken((value) => value + 1);
    await onRefresh?.();
    await refreshOpenDetails();
  }

  async function resolveLegacy(row) {
    const form = legacyForms[row.id] || {};
    if (!form.periodStart || !form.periodEnd || !String(form.reason || "").trim()) {
      setError(`Enter period start, period end, and reason for legacy payout ${row.voucher_number}.`);
      return;
    }
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api.resolveLegacyDividendPayout(row.id, {
        periodStart: form.periodStart, periodEnd: form.periodEnd, reason: form.reason.trim()
      });
      setMessage(`${row.voucher_number} resolved as ${result.declarationNumber}. Branch unblocked.`);
      await reloadData();
    } catch (err) {
      setError(err.message || "Failed to resolve legacy payout");
    } finally { setBusy(false); }
  }

  async function reverseLegacy() {
    const row = legacyReverseRow;
    const reason = legacyReverseReason.trim();
    if (!row || !reason) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await api.reversePartnerTransaction(row.id, reason);
      setLegacyReverseRow(null);
      setLegacyReverseReason("");
      setMessage(`${row.voucher_number} reversed. Branch unblocked.`);
      await reloadData();
    } catch (err) {
      setError(err.message || "Failed to reverse legacy payout");
    } finally { setBusy(false); }
  }

  async function createDeclaration(isLoss) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const payload = {
        branchId: Number(data.branch.id),
        startDate: periodStart,
        endDate: periodEnd,
        periodLabel: data.period?.label || `${periodStart} to ${periodEnd}`
      };
      if (!isLoss) {
        const total = Number(declaredTotal === "" ? data.dividends?.totalDistributable : declaredTotal);
        if (!Number.isFinite(total) || total < 0) throw new Error("Enter a valid non-negative declared dividend total.");
        payload.declaredTotal = total;
      }
      const result = await api.declareDividend(payload);
      setMessage(`${result.declarationNumber} saved: ${result.message}.`);
      setDeclaredTotal("");
      await reloadData();
      if (result.id) {
        const detail = await api.dividendDeclarationDetail(result.id);
        setDeclarationDetail(detail);
      }
    } catch (err) {
      setError(err.message || "Failed to save dividend declaration");
    } finally {
      setBusy(false);
    }
  }

  async function openDeclaration(id) {
    setError("");
    try {
      setDeclarationDetail(await api.dividendDeclarationDetail(id));
    } catch (err) {
      setError(err.message || "Failed to load declaration detail");
    }
  }

  // Reverse opens a centred popup naming the declaration and every
  // payment recorded against it. Confirming reverses those payments
  // first, then the declaration, in one server transaction; the
  // period is then free to recalculate and declare again.
  async function openDeclarationReverse(declaration) {
    setError("");
    setMessage("");
    setDeclarationReverseReason("");
    setBusy(true);
    try {
      const detail = await api.dividendDeclarationDetail(declaration.id);
      setDeclarationReverse({
        declaration: detail.declaration,
        payments: Array.isArray(detail.payments) ? detail.payments : []
      });
    } catch (err) {
      setError(err.message || "Failed to load declaration payments");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeclarationReverse() {
    const declaration = declarationReverse?.declaration;
    const reason = declarationReverseReason.trim();
    if (!declaration || !reason) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api.reverseDividendDeclaration(declaration.id, reason);
      const paymentCount = result.reversedPayments?.length || 0;
      setDeclarationReverse(null);
      setDeclarationReverseReason("");
      if (result.periodStart && result.periodEnd) {
        setPeriodStart(result.periodStart);
        setPeriodEnd(result.periodEnd);
        setDeclaredTotal("");
      }
      setMessage(
        `${declaration.declaration_number} reversed${paymentCount ? `; ${paymentCount} dividend payment(s) reversed first` : ""}. ` +
        `Period ${dateLabel(result.periodStart)} to ${dateLabel(result.periodEnd)} is free — recalculate this period and declare again.`
      );
      await reloadData();
    } catch (err) {
      // Popup stays open with the error inside it; nothing was reversed.
      setError(err.message || "Failed to reverse declaration");
    } finally {
      setBusy(false);
    }
  }

  // Per-entry Reverse/Edit in Dividend History. Edit is reverse +
  // corrected entry in the same branch, atomically on the server;
  // the original entry stays in history/audit.
  function openHistoryAction(mode, event) {
    setError("");
    setMessage("");
    setHistoryReason("");
    const account = ["cash", "bank_transfer", "mobile_wallet", "cheque"].includes(event.account)
      ? event.account
      : "cash";
    setHistoryCorrected({
      declaredTotal: String(Math.round(Number(event.declaration_total_declared ?? event.amount ?? 0))),
      amount: String(Math.round(Number(event.transaction_amount ?? event.amount ?? 0))),
      adjustmentAmount: String(Number(event.amount ?? 0)),
      account,
      payoutDate: event.transaction_date || "",
      periodStart: event.period_start || event.declaration_period_start || "",
      periodEnd: event.period_end || event.declaration_period_end || ""
    });
    setHistoryAction({ mode, event });
  }

  async function confirmHistoryAction() {
    const action = historyAction;
    const reason = historyReason.trim();
    if (!action || !reason) return;
    const { mode, event } = action;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (mode === "reverse") {
        await api.reverseDividendHistoryEntry(event.id, reason);
        setMessage(`${event.event_title} entry reversed.`);
      } else {
        const corrected = { branchId: event.branch_id };
        if (event.event_type === "dividend_declared") {
          corrected.declaredTotal = Number(historyCorrected.declaredTotal);
        } else if (event.event_type === "payable_adjustment") {
          corrected.amount = Number(historyCorrected.adjustmentAmount);
        } else if (event.event_type !== "loss_allocated") {
          corrected.amount = Number(historyCorrected.amount);
          corrected.account = historyCorrected.account;
          corrected.payoutDate = historyCorrected.payoutDate;
          if (event.event_type === "legacy_resolved") {
            corrected.periodStart = historyCorrected.periodStart;
            corrected.periodEnd = historyCorrected.periodEnd;
          }
        }
        await api.editDividendHistoryEntry(event.id, reason, corrected);
        setMessage(`${event.event_title} entry edited: original reversed, corrected entry recorded in ${event.branch_name}.`);
      }
      setHistoryAction(null);
      setHistoryReason("");
      await reloadData();
    } catch (err) {
      // Popup stays open with the error inside it; nothing changed.
      setError(err.message || `Failed to ${mode} history entry`);
    } finally {
      setBusy(false);
    }
  }

  async function openHistoryEvent(eventId) {
    setError("");
    try {
      setEventDetail(await api.dividendHistoryEvent(eventId));
    } catch (err) {
      setError(err.message || "Failed to load dividend history event");
    }
  }

  async function openPartnerHistory(partner) {
    setError("");
    try {
      setPartnerHistory({
        partner,
        ...(await api.partnerDividendHistory(partner.id))
      });
    } catch (err) {
      setError(err.message || "Failed to load partner dividend history");
    }
  }

  async function handlePayoutSuccess(partner, result) {
    await reloadData();
    const details = await api.partnerTransactionDetail(result.id);
    setVoucher({ ...details.transaction, allocations: details.allocations || [] });
    setPayoutPartner(null);
    setMessage(`Dividend payout ${result.voucherNumber} recorded for ${partner.name}.`);
  }

  function exportRows(filename, rows, title) {
    exportToCSV(filename, rows, [], {
      companyName: companyName || "DigitalMarkaz360",
      branchName,
      reportTitle: title
    });
  }

  // History totals split by event kind — Declared and Paid must never
  // be added together into one TOTAL.
  const historyTotals = dividendHistoryTotals(history);
  const historyTotalsText = historyTotals
    .map((bucket) => `${bucket.label} ${money(bucket.total)}`)
    .join(" · ");

  const financialRows = [
    ["Gross Sales", data?.financials?.grossSales],
    ["Sales Discounts", data?.financials?.totalDiscounts],
    ["Sale Returns / Refunds", data?.financials?.saleRefunds],
    ["Net Sales", data?.financials?.netSales],
    ["Repair Revenue", data?.financials?.repairRevenue],
    ["Cost of Goods Sold", data?.financials?.totalCogs],
    ["Gross Profit", data?.financials?.grossProfit],
    ["Operating Expenses", data?.financials?.totalExpenses],
    ["Net Profit / (Loss)", data?.financials?.netProfit]
  ];

  return (
    <div className="report-stack">
      {error && <div className="alert error" role="alert">{error}</div>}
      {message && <div className="alert success" role="status">{message}</div>}

      <section className="section-card">
        <div className="section-card-header">
          <div>
            <h3>Profit preview and period</h3>
            <p className="muted small">{data?.branch?.name || branchName} · {dateLabel(data?.period?.startDate)} to {dateLabel(data?.period?.endDate)} · Distributable preview {money(data?.dividends?.totalDistributablePreview ?? data?.dividends?.totalDistributable)} (not payable until declared) · Existing payable {money(data?.dividends?.totalExistingDividendPayable ?? data?.dividends?.totalDividendPayable)} · Disbursed {money(data?.dividends?.totalDividendDisbursed)} · Retained after full declaration {money(data?.dividends?.retainedAfterFullDeclaration ?? data?.dividends?.retainedEarnings)}</p>
          </div>
          <div className="no-print" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}>Print</button>
            <button
              type="button"
              className="secondary-btn btn-sm"
              onClick={() => exportRows(
                "Dividend_Profit_Breakdown",
                financialRows.map(([label, amount]) => ({ Item: label, Amount: Number(amount || 0) })),
                "Dividend Profit Breakdown"
              )}
            >
              Export CSV
            </button>
          </div>
        </div>
        <div className="form-grid">
          <label>
            <span>Period Start *</span>
            <input type="date" value={periodStart} onChange={(event) => setPeriodStart(event.target.value)} />
          </label>
          <label>
            <span>Period End *</span>
            <input type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} />
          </label>
          <div style={{ alignSelf: "end" }}>
            <button
              type="button"
              className="primary-btn btn-sm"
              disabled={!periodStart || !periodEnd || periodStart > periodEnd}
              onClick={() => onApplyRange?.(periodStart, periodEnd)}
            >
              Recalculate this period
            </button>
          </div>
        </div>
        <div className="table-responsive" style={{ marginTop: "0.75rem" }}>
          <table className="accounting-data-table" style={{ width: "100%" }}>
            <tbody>
              {financialRows.map(([label, amount]) => (
                <tr key={label}>
                  <th style={{ textAlign: "left" }}>{label}</th>
                  <td className="num-cell">{money(amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {Number(data?.financials?.unassignedExpenses || 0) > 0 && (
          <div className="alert warning" style={{ marginTop: "0.75rem" }}>
            Unassigned/shared expenses of {money(data.financials.unassignedExpenses)} are not included in this branch calculation.
          </div>
        )}
        {data?.overlapConflict && (
          <div className="alert warning" style={{ marginTop: "0.75rem" }}>
            This period overlaps {data.overlapConflict.declarationNumber} ({dateLabel(data.overlapConflict.periodStart)} to {dateLabel(data.overlapConflict.periodEnd)}). Resolve the existing declaration before creating another.
          </div>
        )}
        {data?.legacyReviewBlocking && (
          <div className="alert warning" style={{ marginTop: "0.75rem" }}>
            New declarations are blocked until legacy payout {data.legacyReviewBlocking} has its correct period dates reviewed.
          </div>
        )}
        {legacyPayouts.length > 0 && (
          <div className="no-print" style={{ marginTop: "0.75rem" }}>
            <strong>Legacy payouts — assign period dates</strong>
            <div className="table-responsive">
              <table className="accounting-data-table" style={{ width: "100%" }}>
                <thead><tr><th>Voucher</th><th>Partner</th><th>Branch</th><th className="num-cell">Amount</th><th>Period Start</th><th>Period End</th><th>Reason</th><th>Action</th></tr></thead>
                <tbody>
                  {legacyPayouts.map((row) => {
                    const form = legacyForms[row.id] || {};
                    const setForm = (patch) => setLegacyForms((prev) => ({ ...prev, [row.id]: { ...form, ...patch } }));
                    return (
                      <tr key={row.id}>
                        <td>{row.voucher_number}</td><td>{row.partner_name}</td><td>{row.branch_name}</td>
                        <td className="num-cell">{money(row.amount)}</td>
                        <td><input type="date" value={form.periodStart || ""} onChange={(e) => setForm({ periodStart: e.target.value })} /></td>
                        <td><input type="date" value={form.periodEnd || ""} onChange={(e) => setForm({ periodEnd: e.target.value })} /></td>
                        <td><input type="text" value={form.reason || ""} onChange={(e) => setForm({ reason: e.target.value })} /></td>
                        <td>
                          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                            <button type="button" className="secondary-btn btn-sm" disabled={busy} onClick={() => resolveLegacy(row)}>Resolve</button>
                            <button type="button" className="secondary-btn btn-sm" disabled={busy} onClick={() => { setError(""); setLegacyReverseReason(""); setLegacyReverseRow(row); }}>Reverse</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {periodStart !== data?.period?.startDate || periodEnd !== data?.period?.endDate ? (
          <div className="alert warning" role="status">
            Recalculate the edited period before declaring or allocating a loss.
          </div>
        ) : null}
        <div className="no-print" style={{ display: "flex", gap: "0.75rem", alignItems: "end", flexWrap: "wrap", marginTop: "0.75rem" }}>
          {Number(data?.financials?.netProfit || 0) > 0 ? (
            <>
              <label>
                <span>Declare total (up to {money(data?.dividends?.totalDistributable)})</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={declaredTotal}
                  placeholder={String(Math.round(data?.dividends?.totalDistributable || 0))}
                  onChange={(event) => setDeclaredTotal(event.target.value)}
                />
              </label>
              <button type="button" className="primary-btn" disabled={!canDeclare || busy} onClick={() => createDeclaration(false)}>
                {busy ? "Saving..." : "Declare Dividend"}
              </button>
            </>
          ) : (
            <button type="button" className="primary-btn" disabled={!canDeclare || busy} onClick={() => createDeclaration(true)}>
              {busy ? "Saving..." : "Allocate Loss"}
            </button>
          )}
        </div>
      </section>

      <section className="section-card">
        <div className="section-card-header">
          <div>
            <h3>Partner balances and period allocation</h3>
            <p className="muted small">Declared balances are paid from declaration lines; un-declared preview profit is not payable yet.</p>
          </div>
        </div>
        <div className="table-responsive">
          <table className="accounting-data-table" style={{ width: "100%" }}>
            <thead>
              <tr>
                <th>Partner</th>
                <th className="num-cell">Share</th>
                <th className="num-cell">Current / Profit Account</th>
                <th className="num-cell">Period profit / loss</th>
                <th className="num-cell">Dividend Payable</th>
                <th>Status</th>
                <th className="no-print">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(data?.dividends?.partnerDistributions || []).map((preview) => {
                const current = partners.find((partner) => Number(partner.id) === Number(preview.partnerId));
                const payable = Number(current?.dividendPayable || 0);
                return (
                  <tr key={preview.partnerId}>
                    <td>{preview.partnerName}</td>
                    <td className="num-cell">{Number(preview.sharePercentage || 0).toFixed(2)}%</td>
                    <td className="num-cell">{money(current?.currentProfitAccount)}</td>
                    <td className="num-cell">{money(preview.periodProfitOrLoss)}</td>
                    <td className="num-cell">{money(payable)}</td>
                    <td>{payable > 0 ? "Payable" : preview.status}</td>
                    <td className="no-print">
                      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                        {payable > 0 && (
                          <button
                            type="button"
                            className="primary-btn btn-sm"
                            onClick={() => setPayoutPartner({ id: preview.partnerId, name: preview.partnerName })}
                          >
                            Pay Dividend
                          </button>
                        )}
                        <button type="button" className="ghost-btn btn-sm" onClick={() => openPartnerHistory({ id: preview.partnerId, name: preview.partnerName })}>
                          Partner History
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!(data?.dividends?.partnerDistributions || []).length && (
                <tr><td colSpan={7}>No active partners are configured for this branch.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ marginTop: "0.5rem" }}>
          Status legend: <strong>Payable</strong> = declared and unpaid; <strong>Distributable</strong> = preview profit not yet declared; <strong>Loss Period</strong> = loss allocation available.
        </p>
      </section>

      <section className="section-card">
        <div className="section-card-header">
          <div>
            <h3>Dividend declarations</h3>
            <p className="muted small">Open a declaration for its saved partner amounts, payout timeline, and any recalculation variance.</p>
          </div>
          <button
            type="button"
            className="secondary-btn btn-sm no-print"
            onClick={() => exportRows(
              "Dividend_Declarations",
              declarations.map((item) => ({
                Declaration: item.declaration_number,
                Branch: item.branch_name,
                Period: item.period_label,
                Status: dividendStatusLabel(item.status),
                Declared: Number(item.total_declared || 0),
                Retained: Number(item.retained_amount || 0)
              })),
              "Dividend Declarations"
            )}
          >
            Export declarations CSV
          </button>
        </div>
        <div className="table-responsive">
          <table className="accounting-data-table" style={{ width: "100%" }}>
            <thead>
              <tr><th>Declaration</th><th>Branch</th><th>Period</th><th>Status</th><th className="num-cell">Declared</th><th>Action</th></tr>
            </thead>
            <tbody>
              {declarations.map((item) => (
                <tr key={item.id}>
                  <td>{item.declaration_number}</td>
                  <td>{item.branch_name}</td>
                  <td>{item.period_label || `${dateLabel(item.period_start)} to ${dateLabel(item.period_end)}`}</td>
                  <td>{dividendStatusLabel(item.status)}</td>
                  <td className="num-cell">{money(item.total_declared)}</td>
                  <td style={{ display: "flex", gap: "0.5rem" }}>
                    <button type="button" className="ghost-btn btn-sm" onClick={() => openDeclaration(item.id)}>Details</button>
                    {!item.is_reversed && (
                      <button type="button" className="secondary-btn btn-sm" disabled={busy} onClick={() => openDeclarationReverse(item)}>
                        Reverse
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!declarations.length && <tr><td colSpan={6}>No dividend declarations recorded.</td></tr>}
            </tbody>
          </table>
        </div>
        {declarationDetail && (
          <div style={{ marginTop: "1rem", padding: "1rem", border: "1px solid var(--border)", borderRadius: "0.5rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
              <div>
                <h4>{declarationDetail.declaration?.declaration_number} — {dividendStatusLabel(declarationDetail.declaration?.status)}</h4>
                <p className="muted small">
                  {dateLabel(declarationDetail.declaration?.period_start)} to {dateLabel(declarationDetail.declaration?.period_end)} · Declared {money(declarationDetail.declaration?.total_declared)} · Retained {money(declarationDetail.declaration?.retained_amount)}
                </p>
              </div>
              <div className="no-print" style={{ display: "flex", gap: "0.5rem", alignItems: "start", flexWrap: "wrap" }}>
                {!declarationDetail.declaration?.is_reversed && (
                  <button type="button" className="secondary-btn btn-sm" disabled={busy} onClick={() => openDeclarationReverse(declarationDetail.declaration)}>
                    Reverse declaration
                  </button>
                )}
                <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}>Print detail</button>
                <button
                  type="button"
                  className="secondary-btn btn-sm"
                  onClick={() => exportRows(
                    `Dividend_${declarationDetail.declaration?.declaration_number}`,
                    (declarationDetail.lines || []).map((line) => ({
                      Partner: line.partner_name,
                      Share: Number(line.share_percentage || 0),
                      Allocated: Number(line.allocated_amount || 0),
                      Declared: Number(line.declared_amount || 0),
                      Paid: Number(line.paid_amount || 0),
                      Remaining: Number(line.remaining_payable || 0),
                      PreviousRemaining: Number(line.previous_remaining || 0),
                      TotalRemainingPayable: Number(line.total_remaining_payable ?? line.remaining_payable ?? 0),
                      Status: dividendStatusLabel(line.status)
                    })),
                    `Dividend Declaration ${declarationDetail.declaration?.declaration_number}`
                  )}
                >
                  Export detail
                </button>
              </div>
              <button type="button" className="ghost-btn btn-sm no-print" onClick={() => setDeclarationDetail(null)}>Close</button>
            </div>
            {declarationDetail.varianceWarning && (
              <div className="alert warning">
                Profit changed since declaration: saved {money(declarationDetail.varianceWarning.snapshotProfit)}, recalculated {money(declarationDetail.varianceWarning.recalculatedProfit)}, difference {money(declarationDetail.varianceWarning.difference)}. Reverse this declaration (payments reverse first), then recalculate and declare again for the same period.
              </div>
            )}
            <div className="table-responsive">
              <table className="accounting-data-table" style={{ width: "100%" }}>
                <thead><tr><th>Partner</th><th className="num-cell">Share</th><th className="num-cell">Allocated</th><th className="num-cell">Declared</th><th className="num-cell">Paid</th><th className="num-cell">Remaining</th><th className="num-cell">Previous Remaining</th><th className="num-cell">Total Remaining Payable</th><th>Status</th></tr></thead>
                <tbody>
                  {(declarationDetail.lines || []).map((line) => (
                    <tr key={line.id}>
                      <td>{line.partner_name}</td><td className="num-cell">{Number(line.share_percentage).toFixed(2)}%</td>
                      <td className="num-cell">{money(line.allocated_amount)}</td><td className="num-cell">{money(line.declared_amount)}</td>
                      <td className="num-cell">{money(line.paid_amount)}</td><td className="num-cell">{money(line.remaining_payable)}</td>
                      <td className="num-cell">{money(line.previous_remaining)}</td>
                      <td className="num-cell">{money(line.total_remaining_payable ?? line.remaining_payable)}</td>
                      <td>{dividendStatusLabel(line.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h4>Timeline</h4>
            <ul>{(declarationDetail.timeline || []).map((event) => <li key={event.id}>{formatReportDateTime(event.created_at)} — {event.event_title}: {money(event.amount)} {event.voucher_number ? `(${event.voucher_number})` : ""}</li>)}</ul>
          </div>
        )}
      </section>

      <section className="section-card">
        <div className="section-card-header">
          <div>
            <h3>Dividend history</h3>
            <p className="muted small">History records are append-only and include saved balance snapshots. Edit reverses the entry and records a corrected entry in the same branch.</p>
          </div>
          <div className="no-print" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}>Print history</button>
            <button
              type="button"
              className="secondary-btn btn-sm"
              onClick={() => exportRows(
                "Dividend_History",
                [
                  ...history.map((event) => ({
                    Date: formatReportDateTime(event.created_at),
                    Branch: event.branch_name,
                    Declaration: event.declaration_number,
                    Partner: event.partner_name,
                    Event: event.event_title,
                    Voucher: event.voucher_number,
                    Amount: Number(event.amount || 0),
                    Notes: event.notes
                  })),
                  ...historyTotals.map((bucket) => ({
                    Date: "",
                    Branch: "",
                    Declaration: "",
                    Partner: "",
                    Event: `TOTAL — ${bucket.label} (${history.length} records)`,
                    Voucher: "",
                    Amount: bucket.total,
                    Notes: ""
                  }))
                ],
                "Dividend History"
              )}
            >
              Export history CSV
            </button>
          </div>
        </div>
        <div className="form-grid no-print">
          <label><span>Partner filter</span>
            <select value={historyPartnerId} onChange={(event) => setHistoryPartnerId(event.target.value)}>
              <option value="all">All partners</option>
              {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
            </select>
          </label>
          <label><span>Declaration</span>
            <select value={historyDeclarationId} onChange={(event) => setHistoryDeclarationId(event.target.value)}>
              <option value="all">All declarations</option>
              {declarations.map((declaration) => <option key={declaration.id} value={declaration.id}>{declaration.declaration_number}</option>)}
            </select>
          </label>
          <label><span>Event type</span>
            <select value={historyEventType} onChange={(event) => setHistoryEventType(event.target.value)}>
              <option value="all">All events</option>
              {["dividend_declared", "loss_allocated", "dividend_paid_full", "dividend_paid_partial", "payout_reversed", "declaration_reversed", "legacy_resolved", "legacy_reversed", "payable_adjustment"].map((type) => (
                <option key={type} value={type}>{dividendStatusLabel(type)}</option>
              ))}
            </select>
          </label>
          <label><span>Status</span>
            <select value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value)}>
              <option value="all">All statuses</option>
              {["unpaid", "partially_paid", "paid", "loss_allocated", "reversed"].map((status) => (
                <option key={status} value={status}>{dividendStatusLabel(status)}</option>
              ))}
            </select>
          </label>
          <label><span>From</span><input type="date" value={historyFrom} onChange={(event) => setHistoryFrom(event.target.value)} /></label>
          <label><span>To</span><input type="date" value={historyTo} onChange={(event) => setHistoryTo(event.target.value)} /></label>
        </div>
        {(historyPartnerId !== "all" || historyDeclarationId !== "all" || historyEventType !== "all" || historyStatus !== "all" || historyFrom || historyTo) && (
          <div className="report-filtered-indicator no-print" role="status">
            <span>Filtered — {history.length} record(s){historyTotalsText ? `, ${historyTotalsText}` : ""}. Rows, totals and CSV show the filtered set only.</span>
            <button type="button" className="ghost-btn btn-sm" onClick={() => { setHistoryPartnerId("all"); setHistoryDeclarationId("all"); setHistoryEventType("all"); setHistoryStatus("all"); setHistoryFrom(""); setHistoryTo(""); }}>Clear filter</button>
          </div>
        )}
        <div className="table-responsive">
          <table className="accounting-data-table" style={{ width: "100%" }}>
            <thead><tr><th>Date</th><th>Branch</th><th>Declaration</th><th>Partner</th><th>Event</th><th>Voucher</th><th className="num-cell">Amount</th><th className="no-print">Actions</th></tr></thead>
            <tbody>
              {history.map((event) => (
                <tr key={event.id}>
                  <td>{dateLabel(event.created_at)}</td><td>{event.branch_name}</td><td>{event.declaration_number || "—"}</td>
                  <td>{event.partner_name || "All partners"}</td><td>{event.event_title}</td><td>{event.voucher_number || "—"}</td>
                  <td className="num-cell">{money(event.amount)}</td>
                  <td className="no-print">
                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                      <button type="button" className="ghost-btn btn-sm" onClick={() => openHistoryEvent(event.id)}>Snapshot</button>
                      {event.can_reverse_edit && (
                        <>
                          <button type="button" className="secondary-btn btn-sm" disabled={busy} onClick={() => openHistoryAction("edit", event)}>Edit</button>
                          <button type="button" className="secondary-btn btn-sm" disabled={busy} onClick={() => openHistoryAction("reverse", event)}>Reverse</button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!history.length && <tr><td colSpan={8}>No matching history events.</td></tr>}
            </tbody>
            {history.length > 0 && (
              <tfoot>
                {historyTotals.map((bucket, index) => (
                  <tr key={bucket.key} className="accounting-grand-total-row">
                    <td colSpan={6}>{index === 0 ? `TOTAL (${history.length} records) — ` : ""}{bucket.label}</td>
                    <td className="num-cell">{money(bucket.total)}</td><td></td>
                  </tr>
                ))}
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <ConfirmModal
        isOpen={Boolean(legacyReverseRow)}
        title="Reverse legacy payout"
        message={legacyReverseRow ? (
          <p>
            Reverse {legacyReverseRow.voucher_number} — {legacyReverseRow.partner_name}, {legacyReverseRow.branch_name}, {money(legacyReverseRow.amount)}?
            The payout stays in history/audit, its equity and cash effect is undone, and the branch is unblocked.
          </p>
        ) : null}
        confirmText={busy ? "Reversing..." : "Reverse payout"}
        confirmDisabled={busy || !legacyReverseReason.trim()}
        onConfirm={reverseLegacy}
        onCancel={() => { if (!busy) { setLegacyReverseRow(null); setLegacyReverseReason(""); } }}
      >
        <label style={{ display: "block", marginTop: "0.75rem" }}>
          <span>Reason *</span>
          <input
            type="text"
            value={legacyReverseReason}
            onChange={(event) => setLegacyReverseReason(event.target.value)}
            placeholder="Why was this payout entered wrongly?"
            style={{ width: "100%", marginTop: "0.25rem" }}
          />
        </label>
        {error && <div className="alert error" role="alert" style={{ marginTop: "0.75rem" }}>{error}</div>}
      </ConfirmModal>
      <ConfirmModal
        isOpen={Boolean(declarationReverse)}
        title="Reverse dividend declaration"
        message={declarationReverse ? (
          <div>
            <p>
              Reverse {declarationReverse.declaration.declaration_number}
              {declarationReverse.declaration.branch_name ? ` — ${declarationReverse.declaration.branch_name}` : ""},
              period {dateLabel(declarationReverse.declaration.period_start)} to {dateLabel(declarationReverse.declaration.period_end)},
              declared {money(declarationReverse.declaration.total_declared)} ({dividendStatusLabel(declarationReverse.declaration.status)})?
            </p>
            {declarationReverse.payments.length > 0 ? (
              <>
                <p><strong>Payment already made — will be reversed first</strong>, restoring the cash/bank account each was paid from:</p>
                <ul style={{ margin: "0.5rem 0", paddingInlineStart: "1.25rem" }}>
                  {declarationReverse.payments.map((payment) => (
                    <li key={payment.allocation_id} style={{ marginBottom: "0.5rem" }}>
                      <strong>{payment.voucher_number}</strong> · {dateLabel(payment.transaction_date)}
                      <br />
                      {payment.partner_name} — <strong>{money(payment.allocated_amount)}</strong> from {accountLabel(payment.account || payment.payment_method)}
                      {Number(payment.transaction_amount) !== Number(payment.allocated_amount)
                        ? ` (payment total ${money(payment.transaction_amount)}; the whole payment will be reversed)`
                        : ""}
                      {Number(payment.other_declaration_allocations || 0) > 0
                        ? ` — also covers ${money(payment.other_declaration_amount)} on another declaration, which becomes payable again`
                        : ""}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>No dividend payments are recorded against this declaration.</p>
            )}
            <p>
              Then the declaration is reversed. History and audit stay recorded, and the period is freed
              so you can recalculate it and declare again.
            </p>
          </div>
        ) : null}
        confirmText={busy ? "Reversing..." : "Reverse payments and declaration"}
        confirmDisabled={busy || !declarationReverseReason.trim()}
        onConfirm={confirmDeclarationReverse}
        onCancel={() => { if (!busy) { setDeclarationReverse(null); setDeclarationReverseReason(""); } }}
      >
        <label style={{ display: "block", marginTop: "0.75rem" }}>
          <span>Reason *</span>
          <input
            type="text"
            value={declarationReverseReason}
            onChange={(event) => setDeclarationReverseReason(event.target.value)}
            placeholder="Why is this declaration being reversed? e.g. order updated, recalculate"
            style={{ width: "100%", marginTop: "0.25rem" }}
          />
        </label>
        {error && <div className="alert error" role="alert" style={{ marginTop: "0.75rem" }}>{error}</div>}
      </ConfirmModal>
      <ConfirmModal
        isOpen={Boolean(historyAction)}
        title={historyAction?.mode === "edit" ? "Edit dividend history entry" : "Reverse dividend history entry"}
        message={historyAction ? (
          <div>
            <p>
              <strong>{historyAction.event.event_title}</strong>
              {historyAction.event.declaration_number ? ` — ${historyAction.event.declaration_number}` : ""}
              {historyAction.event.voucher_number ? ` · ${historyAction.event.voucher_number}` : ""}
              <br />
              {historyAction.event.branch_name}
              {historyAction.event.partner_name ? ` · ${historyAction.event.partner_name}` : " · All partners"}
              {" · "}{money(historyAction.event.amount)}
              {historyAction.event.account ? ` from ${accountLabel(historyAction.event.account)}` : ""}
              {historyAction.event.transaction_date ? ` · ${dateLabel(historyAction.event.transaction_date)}` : ` · ${dateLabel(historyAction.event.created_at)}`}
            </p>
            {historyAction.mode === "edit" ? (
              <p>
                Edit reverses this entry and records a corrected entry in the same branch
                ({historyAction.event.branch_name}), in one step. If the corrected entry is
                not valid, nothing changes. Original stays in history/audit.
              </p>
            ) : (
              <p>
                Reverse undoes this entry
                {historyAction.event.event_type === "dividend_declared" || historyAction.event.event_type === "loss_allocated"
                  ? ", including payments recorded against the declaration first"
                  : ""}
                . It stays in history/audit.
              </p>
            )}
          </div>
        ) : null}
        confirmText={busy ? "Saving..." : historyAction?.mode === "edit" ? "Reverse and record corrected entry" : "Reverse entry"}
        confirmDisabled={busy || !historyReason.trim()}
        onConfirm={confirmHistoryAction}
        onCancel={() => { if (!busy) { setHistoryAction(null); setHistoryReason(""); } }}
      >
        {historyAction?.mode === "edit" && historyAction.event.event_type === "dividend_declared" && (
          <label style={{ display: "block", marginTop: "0.75rem" }}>
            <span>Corrected declared total (PKR) *</span>
            <input
              type="number" min="0" step="1"
              value={historyCorrected.declaredTotal || ""}
              onChange={(e) => setHistoryCorrected((prev) => ({ ...prev, declaredTotal: e.target.value }))}
              style={{ width: "100%", marginTop: "0.25rem" }}
            />
            <span className="muted small">Same branch, same period {dateLabel(historyAction.event.declaration_period_start)} to {dateLabel(historyAction.event.declaration_period_end)}; profit recalculated.</span>
          </label>
        )}
        {historyAction?.mode === "edit" && historyAction.event.event_type === "loss_allocated" && (
          <p className="muted small" style={{ marginTop: "0.75rem" }}>
            Corrected loss is recalculated for the same branch and period {dateLabel(historyAction.event.declaration_period_start)} to {dateLabel(historyAction.event.declaration_period_end)}.
          </p>
        )}
        {historyAction?.mode === "edit" && ["dividend_paid_full", "dividend_paid_partial", "legacy_resolved"].includes(historyAction.event.event_type) && (
          <div style={{ display: "grid", gap: "0.75rem", marginTop: "0.75rem" }}>
            <label>
              <span>Corrected amount (PKR) *</span>
              <input
                type="number" min="1" step="1"
                value={historyCorrected.amount || ""}
                onChange={(e) => setHistoryCorrected((prev) => ({ ...prev, amount: e.target.value }))}
                style={{ width: "100%", marginTop: "0.25rem" }}
              />
            </label>
            <label>
              <span>Paid From (Account) *</span>
              <select
                value={historyCorrected.account || "cash"}
                onChange={(e) => setHistoryCorrected((prev) => ({ ...prev, account: e.target.value }))}
                style={{ width: "100%", marginTop: "0.25rem" }}
              >
                <option value="cash">Cash Drawer</option>
                <option value="bank_transfer">Bank Account</option>
                <option value="mobile_wallet">Mobile Wallet</option>
                <option value="cheque">Cheque</option>
              </select>
            </label>
            <label>
              <span>Corrected payment date *</span>
              <input
                type="date"
                value={historyCorrected.payoutDate || ""}
                onChange={(e) => setHistoryCorrected((prev) => ({ ...prev, payoutDate: e.target.value }))}
                style={{ width: "100%", marginTop: "0.25rem" }}
              />
            </label>
            {historyAction.event.event_type === "legacy_resolved" && (
              <>
                <label>
                  <span>Corrected period start *</span>
                  <input
                    type="date"
                    value={historyCorrected.periodStart || ""}
                    onChange={(e) => setHistoryCorrected((prev) => ({ ...prev, periodStart: e.target.value }))}
                    style={{ width: "100%", marginTop: "0.25rem" }}
                  />
                </label>
                <label>
                  <span>Corrected period end *</span>
                  <input
                    type="date"
                    value={historyCorrected.periodEnd || ""}
                    onChange={(e) => setHistoryCorrected((prev) => ({ ...prev, periodEnd: e.target.value }))}
                    style={{ width: "100%", marginTop: "0.25rem" }}
                  />
                </label>
              </>
            )}
          </div>
        )}
        {historyAction?.mode === "edit" && historyAction.event.event_type === "payable_adjustment" && (
          <label style={{ display: "block", marginTop: "0.75rem" }}>
            <span>Corrected adjustment amount (PKR, + or −) *</span>
            <input
              type="number" step="1"
              value={historyCorrected.adjustmentAmount || ""}
              onChange={(e) => setHistoryCorrected((prev) => ({ ...prev, adjustmentAmount: e.target.value }))}
              style={{ width: "100%", marginTop: "0.25rem" }}
            />
          </label>
        )}
        <label style={{ display: "block", marginTop: "0.75rem" }}>
          <span>Reason *</span>
          <input
            type="text"
            value={historyReason}
            onChange={(event) => setHistoryReason(event.target.value)}
            placeholder="Why is this entry being corrected?"
            style={{ width: "100%", marginTop: "0.25rem" }}
          />
        </label>
        {error && <div className="alert error" role="alert" style={{ marginTop: "0.75rem" }}>{error}</div>}
      </ConfirmModal>
      {payoutPartner && (
        <PartnerDividendPayoutModal
          isOpen
          partner={payoutPartner}
          branchId={branchId}
          onClose={() => setPayoutPartner(null)}
          onSuccess={(result) => handlePayoutSuccess(payoutPartner, result)}
        />
      )}
      {voucher && (
        <PartnerVoucherModal
          voucher={voucher}
          onClose={() => setVoucher(null)}
          shopName={companyName}
          companyLogo={companyLogo}
        />
      )}
      {eventDetail && (
        <div className="modal-backdrop" onClick={() => setEventDetail(null)} style={{ zIndex: 1140 }}>
          <div className="modal-dialog modal-large" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h3>{eventDetail.event?.event_title || "Dividend event snapshot"}</h3>
              <button type="button" className="close-btn" onClick={() => setEventDetail(null)}>×</button>
            </div>
            <div className="modal-body table-responsive">
              <p>{formatReportDateTime(eventDetail.event?.created_at)} · {eventDetail.event?.branch_name} · {eventDetail.event?.voucher_number || "No voucher"}</p>
              <table className="accounting-data-table" style={{ width: "100%" }}>
                <thead><tr><th>Partner</th><th>Share</th><th>Declared</th><th>Paid before</th><th>Paid in event</th><th>Paid after</th><th>Remaining before</th><th>Remaining after</th><th>Status</th></tr></thead>
                <tbody>{(eventDetail.snapshots || []).map((snapshot) => (
                  <tr key={snapshot.id}>
                    <td>{snapshot.partner_name}</td><td>{Number(snapshot.share_percentage).toFixed(2)}%</td>
                    <td>{money(snapshot.declared_amount)}</td><td>{money(snapshot.paid_before)}</td>
                    <td>{money(snapshot.paid_in_event)}</td><td>{money(snapshot.paid_after)}</td>
                    <td>{money(snapshot.remaining_before)}</td><td>{money(snapshot.remaining_after)}</td>
                    <td>{dividendStatusLabel(snapshot.status_after)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {partnerHistory && (
        <div className="modal-backdrop" onClick={() => setPartnerHistory(null)} style={{ zIndex: 1140 }}>
          <div className="modal-dialog modal-large" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h3>{partnerHistory.partner.name} — Dividend History</h3>
              <div className="no-print" style={{ display: "flex", gap: "0.5rem" }}>
                <button type="button" className="secondary-btn btn-sm" onClick={() => window.print()}>Print history</button>
                <button
                  type="button"
                  className="secondary-btn btn-sm"
                  onClick={() => exportRows(
                    `Partner_${partnerHistory.partner.name}_Dividend_History`,
                    (partnerHistory.events || []).map((event) => ({
                      Date: formatReportDateTime(event.created_at),
                      Event: event.event_title,
                      Declaration: event.declaration_number,
                      Voucher: event.voucher_number,
                      Amount: Number(event.amount || 0),
                      RemainingBefore: Number(event.remaining_before || 0),
                      RemainingAfter: Number(event.remaining_after || 0),
                      Notes: event.notes
                    })),
                    `${partnerHistory.partner.name} Dividend History`
                  )}
                >
                  Export history
                </button>
              </div>
              <button type="button" className="close-btn" onClick={() => setPartnerHistory(null)}>×</button>
            </div>
            <div className="modal-body">
              <h4>Declaration balances</h4>
              <div className="table-responsive">
                <table className="accounting-data-table" style={{ width: "100%" }}>
                  <thead><tr><th>Declaration</th><th>Branch</th><th>Period</th><th>Declared</th><th>Paid</th><th>Remaining</th><th>Status</th></tr></thead>
                  <tbody>{(partnerHistory.allLines || []).map((line) => (
                    <tr key={line.id}><td>{line.declaration_number}</td><td>{line.branch_name}</td>
                      <td>{dateLabel(line.period_start)} to {dateLabel(line.period_end)}</td>
                      <td>{money(line.declared_amount)}</td><td>{money(line.paid_amount)}</td>
                      <td>{money(line.remaining_payable)}</td><td>{dividendStatusLabel(line.status)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
              <h4>Chronological events</h4>
              <ul>{(partnerHistory.events || []).map((event) => (
                <li key={event.id}>{formatReportDateTime(event.created_at)} — {event.event_title} — {event.voucher_number || "No voucher"} — {money(event.amount)}</li>
              ))}</ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

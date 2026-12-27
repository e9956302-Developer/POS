import React, { useState, useEffect, useMemo, useCallback } from "react";
import { api } from "../api.js";
import { dividendStatusLabel } from "../utils/dividends.js";
import { Hourglass, X } from "lucide-react";

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function PartnerDividendPayoutModal({
  isOpen,
  onClose,
  partner,
  branchId = null,
  onSuccess
}) {
  const todayStr = new Date().toISOString().slice(0, 10);
  const [payoutDate, setPayoutDate] = useState(todayStr);
  const [amountInput, setAmountInput] = useState("");
  const [account, setAccount] = useState("cash");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [referenceDetails, setReferenceDetails] = useState("");
  const [notes, setNotes] = useState("");

  const [loading, setLoading] = useState(false);
  const [openLines, setOpenLines] = useState([]);
  const [allDeclarationLines, setAllDeclarationLines] = useState([]);
  const [historyEvents, setHistoryEvents] = useState([]);
  const [summary, setSummary] = useState(null);
  const [showPaidRows, setShowPaidRows] = useState(false);
  const [selectedBranchId, setSelectedBranchId] = useState(branchId && branchId !== "all" ? String(branchId) : "");
  const [accountBalance, setAccountBalance] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const applyFIFO = useCallback((targetAmt, rows) => {
    let rem = Math.max(0, round2(targetAmt));
    return rows.map((r) => {
      if (r.isManual) return r;
      const take = round2(Math.min(Number(r.remaining_payable || 0), rem));
      rem = round2(Math.max(0, rem - take));
      return { ...r, appliedAmount: take };
    });
  }, []);

  useEffect(() => {
    if (!isOpen || !partner?.id) {
      setOpenLines([]);
      setAllDeclarationLines([]);
      setHistoryEvents([]);
      setAmountInput("");
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    api
      .partnerDividendHistory(partner.id)
      .then((res) => {
        const allLines = (res?.allLines || []).map((l) => ({ ...l, appliedAmount: 0, isManual: false }));
        const branchIds = [...new Set(allLines.map((l) => String(l.branch_id)))];
        const activeBranchId = branchId && branchId !== "all"
          ? String(branchId)
          : branchIds.length === 1
          ? branchIds[0]
          : "";
        setSelectedBranchId(activeBranchId);
        setAllDeclarationLines(allLines);
        const lines = allLines.filter((l) => !activeBranchId || String(l.branch_id) === activeBranchId);
        setOpenLines(lines);
        setHistoryEvents(res?.events || []);
        setSummary(res?.summary || null);
      })
      .catch((err) => setError(err.message || "Failed to load open dividend balances"))
      .finally(() => setLoading(false));
  }, [isOpen, partner?.id, branchId]);

  useEffect(() => {
    if (!isOpen || !selectedBranchId || !account) {
      setAccountBalance(null);
      return;
    }
    let active = true;
    api.partnerAccountBalance(selectedBranchId, account)
      .then((res) => {
        if (active) setAccountBalance(Number(res.balance));
      })
      .catch((err) => {
        if (active) {
          setAccountBalance(null);
          setError(err.message || "Failed to load account balance");
        }
      });
    return () => {
      active = false;
    };
  }, [isOpen, selectedBranchId, account]);

  const branchOptions = useMemo(
    () => [...new Map(allDeclarationLines.map((line) => [String(line.branch_id), { id: String(line.branch_id), name: line.branch_name }])).values()],
    [allDeclarationLines]
  );

  const totalRemaining = useMemo(
    () => round2(openLines.reduce((s, l) => s + Number(l.remaining_payable || 0), 0)),
    [openLines]
  );

  const overallDeclared = summary?.totalDeclaredSoFar ?? round2(allDeclarationLines.reduce((sum, l) => sum + Number(l.declared_amount || 0), 0));
  const overallTakenOut = summary?.totalTakenOutSoFar ?? round2(allDeclarationLines.reduce((sum, l) => sum + Number(l.paid_amount || 0), 0));
  const overallBalance = summary?.currentBalancePayable ?? round2(allDeclarationLines.reduce((sum, l) => sum + Number(l.remaining_payable || 0), 0));
  const retainedProfit = summary?.retainedProfit ?? 0;
  const branchSubtotals = useMemo(() => {
    const map = new Map();
    for (const l of allDeclarationLines) {
      const key = String(l.branch_id);
      const row = map.get(key) || { branchId: key, branchName: l.branch_name, declared: 0, takenOut: 0, balance: 0 };
      row.declared = round2(row.declared + Number(l.declared_amount || 0));
      row.takenOut = round2(row.takenOut + Number(l.paid_amount || 0));
      row.balance = round2(row.balance + Number(l.remaining_payable || 0));
      map.set(key, row);
    }
    return [...map.values()];
  }, [allDeclarationLines]);
  const visibleLines = showPaidRows ? openLines : openLines.filter((l) => Number(l.remaining_payable || 0) > 0);
  // Previous balance = remaining on older declarations; the newest
  // declaration line is the current one. FIFO allocation is unchanged.
  const openRemainingLines = openLines.filter((l) => Number(l.remaining_payable || 0) > 0);
  // Lines arrive oldest-period first, so the last remaining line is
  // the latest declaration; every earlier remaining line is previous.
  const latestLineId = openRemainingLines.length
    ? openRemainingLines[openRemainingLines.length - 1].id
    : null;
  const previousRemaining = round2(
    openRemainingLines
      .filter((l) => l.id !== latestLineId)
      .reduce((s, l) => s + Number(l.remaining_payable || 0), 0)
  );
  const latestRemaining = round2(totalRemaining - previousRemaining);

  const totalAllocated = useMemo(
    () => round2(openLines.reduce((s, l) => s + Number(l.appliedAmount || 0), 0)),
    [openLines]
  );

  function handleAmountChange(e) {
    const val = e.target.value;
    setAmountInput(val);
    setError("");
    const num = Number(val);
    if (!isNaN(num) && num >= 0) {
      const manualSum = openLines.filter((r) => r.isManual).reduce((s, r) => s + Number(r.appliedAmount || 0), 0);
      const rem = Math.max(0, round2(num - manualSum));
      let left = rem;
      setOpenLines((prev) =>
        prev.map((r) => {
          if (r.isManual) return r;
          const take = round2(Math.min(Number(r.remaining_payable || 0), left));
          left = round2(Math.max(0, left - take));
          return { ...r, appliedAmount: take };
        })
      );
    }
  }

  function handleLineChange(lineId, val) {
    const num = val === "" ? 0 : Math.max(0, round2(val));
    setOpenLines((prev) =>
      prev.map((r) => (r.id === lineId ? { ...r, appliedAmount: num, isManual: true } : r))
    );
  }

  function handleResetFIFO() {
    setOpenLines((prev) => applyFIFO(amountInput, prev.map((r) => ({ ...r, isManual: false }))));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    const numAmt = round2(amountInput);
    if (!numAmt || numAmt <= 0) {
      setError("Payout amount must be greater than zero.");
      return;
    }
    if (!selectedBranchId) {
      setError("Select a branch before paying dividends.");
      return;
    }
    if (numAmt > totalRemaining) {
      setError(`Payout amount (PKR ${numAmt.toLocaleString()}) exceeds ${partner.name}'s remaining Dividend Payable (PKR ${totalRemaining.toLocaleString()}).`);
      return;
    }
    if (accountBalance !== null && numAmt > accountBalance) {
      setError(`Insufficient balance in account "${account}": available PKR ${accountBalance.toLocaleString()}, required PKR ${numAmt.toLocaleString()}.`);
      return;
    }
    if (Math.abs(totalAllocated - numAmt) > 0.01) {
      setError(`Total allocated (PKR ${totalAllocated.toLocaleString()}) must equal payout amount (PKR ${numAmt.toLocaleString()}).`);
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.payPartnerDividend(partner.id, {
        branchId: Number(selectedBranchId),
        payoutDate,
        amount: numAmt,
        account,
        paymentMethod,
        referenceDetails: referenceDetails.trim() || undefined,
        notes: notes.trim() || undefined,
        allocations: openLines
          .filter((l) => Number(l.appliedAmount || 0) > 0)
          .map((l) => ({ declarationLineId: l.id, allocatedAmount: round2(l.appliedAmount) }))
      });
      if (onSuccess) await onSuccess(res);
      onClose();
    } catch (err) {
      setError(err.message || "Failed to record dividend payout");
    } finally {
      setSubmitting(false);
    }
  }

  if (!isOpen || !partner) return null;

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ zIndex: 1120 }}>
      <div
        className="modal-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ width: "clamp(20rem, 92vw, 48rem)", maxWidth: "96vw", maxHeight: "92vh", display: "flex", flexDirection: "column" }}
      >
        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", maxHeight: "92vh" }}>
          <div className="modal-header">
            <div>
              <h3 style={{ margin: 0 }}>Pay Dividend — {partner.name}</h3>
              <span className="muted small">
                Total Remaining Dividend Payable: <strong>PKR {totalRemaining.toLocaleString()}</strong>
              </span>
            </div>
            <button aria-label="Close" type="button" className="close-btn" onClick={onClose}><X size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></button>
          </div>

          <div className="modal-body" style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: "1rem" }}>
            {error && <div className="alert error" role="alert">{error}</div>}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(clamp(9rem, 22%, 13rem), 1fr))", gap: "0.5rem" }}>
              <div><span className="muted small">Total Profit Share Declared So Far</span><br /><strong>PKR {Number(overallDeclared).toLocaleString()}</strong></div>
              <div><span className="muted small">Total Taken Out So Far</span><br /><strong>PKR {Number(overallTakenOut).toLocaleString()}</strong></div>
              <div><span className="muted small">Current Balance Payable</span><br /><strong>PKR {Number(overallBalance).toLocaleString()}</strong></div>
              {Number(retainedProfit) !== 0 && (
                <div><span className="muted small">Retained Profit (allocated, not yet declared)</span><br /><strong>PKR {Number(retainedProfit).toLocaleString()}</strong></div>
              )}
            </div>
            {branchSubtotals.length > 1 && (
              <div className="muted small">
                {branchSubtotals.map((b) => `${b.branchName}: declared PKR ${b.declared.toLocaleString()} · taken out PKR ${b.takenOut.toLocaleString()} · balance PKR ${b.balance.toLocaleString()}`).join("  |  ")}
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(clamp(10rem, 28%, 14rem), 1fr))", gap: "0.75rem" }}>
              <label>
                <span>Branch *</span>
                <select
                  value={selectedBranchId}
                  onChange={(e) => {
                    const nextBranchId = e.target.value;
                    setSelectedBranchId(nextBranchId);
                    setAmountInput("");
                    setOpenLines(
                      allDeclarationLines
                        .filter((line) => !nextBranchId || String(line.branch_id) === nextBranchId)
                        .map((line) => ({ ...line, appliedAmount: 0, isManual: false }))
                    );
                  }}
                  required
                >
                  <option value="">Select a branch</option>
                  {branchOptions.map((branch) => (
                    <option key={branch.id} value={branch.id}>{branch.name}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Payout Date *</span>
                <input type="date" max={todayStr} value={payoutDate} onChange={(e) => setPayoutDate(e.target.value)} required />
              </label>
              <label>
                <span>Amount (PKR) *</span>
                <input type="number" min="1" step="any" placeholder="0" value={amountInput} onChange={handleAmountChange} required />
              </label>
              <label>
                <span>Paid From (Account) *{accountBalance !== null ? ` — Balance PKR ${accountBalance.toLocaleString()}` : ""}</span>
                <select value={account} onChange={(e) => { setAccount(e.target.value); setPaymentMethod(e.target.value); }}>
                  <option value="cash">Cash Drawer</option>
                  <option value="bank_transfer">Bank Account</option>
                  <option value="mobile_wallet">Mobile Wallet</option>
                  <option value="cheque">Cheque</option>
                </select>
              </label>
              <label>
                <span>Payment Method</span>
                <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  <option value="cash">Cash</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="cheque">Cheque</option>
                  <option value="online">Online / Wallet</option>
                </select>
              </label>
              <label>
                <span>Reference Details</span>
                <input type="text" placeholder="Cheque # / IBFT ID..." value={referenceDetails} onChange={(e) => setReferenceDetails(e.target.value)} />
              </label>
              <label>
                <span>Notes</span>
                <input type="text" placeholder="Optional remarks..." value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: "0.9rem" }}>Declaration-Wise Allocation (Oldest First / FIFO)</strong>
              <span style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                <label className="small"><input type="checkbox" checked={showPaidRows} onChange={(e) => setShowPaidRows(e.target.checked)} /> Show fully paid</label>
                <button type="button" className="secondary-btn btn-sm" onClick={handleResetFIFO}>Reset to FIFO</button>
              </span>
            </div>
            {previousRemaining > 0 && (
              <div className="muted small">
                Previous Remaining Balance (older declarations): <strong>PKR {previousRemaining.toLocaleString()}</strong> ·
                Latest Declaration Remaining: <strong>PKR {latestRemaining.toLocaleString()}</strong> ·
                Total Remaining Payable: <strong>PKR {totalRemaining.toLocaleString()}</strong>
              </div>
            )}
            <div className="muted small">
              After this payout: Dividend Payable PKR {Math.max(0, totalRemaining - totalAllocated).toLocaleString()} ·
              Account balance PKR {accountBalance === null ? "—" : Math.max(0, accountBalance - Number(amountInput || 0)).toLocaleString()}
            </div>
            {accountBalance !== null && Number(amountInput || 0) > accountBalance && (
              <div className="alert error" role="alert">
                Account balance is insufficient for this payout.
              </div>
            )}

            <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: "0.5rem" }}>
              {loading ? (
                <div style={{ padding: "1.5rem", textAlign: "center" }}><Hourglass size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Loading open declarations...</div>
              ) : openLines.length === 0 ? (
                <div style={{ padding: "1.5rem", textAlign: "center" }} className="muted">No unpaid dividend declarations found.</div>
              ) : (
                <table className="data-table" style={{ width: "100%", margin: 0, fontSize: "0.84rem" }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: "left" }}>Declaration #</th>
                      <th style={{ textAlign: "left" }}>Branch</th>
                      <th style={{ textAlign: "left" }}>Profit Period</th>
                      <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Share %</th>
                      <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Declared</th>
                      <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Taken Out</th>
                      <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Remaining</th>
                      <th>Status</th>
                      <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Take Out Now</th>
                      <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Balance After</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleLines.map((l) => (
                      <tr key={l.id}>
                        <td><strong>{l.declaration_number}</strong>{Number(l.remaining_payable || 0) > 0 && l.id !== latestLineId ? <><br /><span className="muted small">Previous balance</span></> : null}</td>
                        <td>{l.branch_name}</td>
                        <td>{l.period_start ? `${String(l.period_start).slice(0, 10)} to ${String(l.period_end).slice(0, 10)}` : "—"}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{Number(l.share_percentage || 0).toFixed(2)}%</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>PKR {Number(l.declared_amount).toLocaleString()}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>PKR {Number(l.paid_amount).toLocaleString()}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--warning)", fontWeight: 600 }}>
                          PKR {Number(l.remaining_payable).toLocaleString()}
                        </td>
                        <td>{dividendStatusLabel(l.status)}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <input
                            type="number"
                            min="0"
                            max={l.remaining_payable}
                            step="any"
                            value={l.appliedAmount}
                            onChange={(e) => handleLineChange(l.id, e.target.value)}
                            disabled={Number(l.remaining_payable) <= 0}
                            style={{ width: "7rem", textAlign: "right", fontVariantNumeric: "tabular-nums" }}
                          />
                        </td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>PKR {Math.max(0, round2(Number(l.remaining_payable || 0) - Number(l.appliedAmount || 0))).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div>
              <strong>Recent payout history</strong>
              {historyEvents.filter((event) => String(event.event_type || "").startsWith("dividend_paid")).slice(-5).reverse().length === 0 ? (
                <p className="muted small">No dividend payouts recorded yet.</p>
              ) : (
                <ul className="small">
                  {historyEvents.filter((event) => String(event.event_type || "").startsWith("dividend_paid")).slice(-5).reverse().map((event) => (
                    <li key={event.id}>
                      {String(event.created_at || "").slice(0, 10)} — {event.voucher_number || "No voucher"} — taken out PKR {Number(event.amount || 0).toLocaleString()}
                      {event.consolidated_payable_after !== undefined && event.consolidated_payable_after !== null
                        ? ` — balance after PKR ${Number(event.consolidated_payable_after).toLocaleString()}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="modal-footer" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="small muted">Allocated: <strong>PKR {totalAllocated.toLocaleString()}</strong></span>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button type="button" className="ghost-btn" onClick={onClose} disabled={submitting}>Cancel</button>
              <button type="submit" className="primary-btn" disabled={submitting || totalRemaining <= 0 || !selectedBranchId || (accountBalance !== null && Number(amountInput || 0) > accountBalance)}>
                {submitting ? "Paying..." : "Confirm Payout"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

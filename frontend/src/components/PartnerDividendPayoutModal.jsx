import React, { useState, useEffect, useMemo, useCallback } from "react";
import { api } from "../api.js";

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
      setAmountInput("");
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    api
      .partnerDividendHistory(partner.id)
      .then((res) => {
        const lines = (res?.openBreakup || [])
          .filter((l) => !branchId || branchId === "all" || Number(l.branch_id) === Number(branchId))
          .map((l) => ({ ...l, appliedAmount: 0, isManual: false }));
        setOpenLines(lines);
      })
      .catch((err) => setError(err.message || "Failed to load open dividend balances"))
      .finally(() => setLoading(false));
  }, [isOpen, partner?.id, branchId]);

  const totalRemaining = useMemo(
    () => round2(openLines.reduce((s, l) => s + Number(l.remaining_payable || 0), 0)),
    [openLines]
  );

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
    if (numAmt > totalRemaining) {
      setError(`Payout amount (PKR ${numAmt.toLocaleString()}) exceeds ${partner.name}'s remaining Dividend Payable (PKR ${totalRemaining.toLocaleString()}).`);
      return;
    }
    if (Math.abs(totalAllocated - numAmt) > 0.01) {
      setError(`Total allocated (PKR ${totalAllocated.toLocaleString()}) must equal payout amount (PKR ${numAmt.toLocaleString()}).`);
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.payPartnerDividend(partner.id, {
        branchId: branchId && branchId !== "all" ? Number(branchId) : undefined,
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
      if (onSuccess) onSuccess(res);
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
              <h3 style={{ margin: 0 }}>💵 Pay Dividend — {partner.name}</h3>
              <span className="muted small">
                Total Remaining Dividend Payable: <strong>PKR {totalRemaining.toLocaleString()}</strong>
              </span>
            </div>
            <button type="button" className="close-btn" onClick={onClose}>✕</button>
          </div>

          <div className="modal-body" style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
            {error && <div className="alert error" role="alert">{error}</div>}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(clamp(10rem, 28%, 14rem), 1fr))", gap: "0.75rem" }}>
              <label>
                <span>Payout Date *</span>
                <input type="date" max={todayStr} value={payoutDate} onChange={(e) => setPayoutDate(e.target.value)} required />
              </label>
              <label>
                <span>Amount (PKR) *</span>
                <input type="number" min="1" step="any" placeholder="0" value={amountInput} onChange={handleAmountChange} required />
              </label>
              <label>
                <span>Paid From (Account) *</span>
                <select value={account} onChange={(e) => { setAccount(e.target.value); setPaymentMethod(e.target.value); }}>
                  <option value="cash">💵 Cash Drawer</option>
                  <option value="bank_transfer">🏦 Bank Account</option>
                  <option value="mobile_wallet">📱 Mobile Wallet</option>
                  <option value="cheque">📑 Cheque</option>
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
              <button type="button" className="secondary-btn btn-sm" onClick={handleResetFIFO}>🔄 Reset to FIFO</button>
            </div>

            <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: "0.5rem" }}>
              {loading ? (
                <div style={{ padding: "1.5rem", textAlign: "center" }}>⏳ Loading open declarations...</div>
              ) : openLines.length === 0 ? (
                <div style={{ padding: "1.5rem", textAlign: "center" }} className="muted">No unpaid dividend declarations found.</div>
              ) : (
                <table className="data-table" style={{ width: "100%", margin: 0, fontSize: "0.84rem" }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: "left" }}>Declaration #</th>
                      <th style={{ textAlign: "left" }}>Branch</th>
                      <th style={{ textAlign: "right" }}>Declared</th>
                      <th style={{ textAlign: "right" }}>Remaining</th>
                      <th style={{ textAlign: "right" }}>Pay Now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openLines.map((l) => (
                      <tr key={l.id}>
                        <td><strong>{l.declaration_number}</strong></td>
                        <td>{l.branch_name}</td>
                        <td style={{ textAlign: "right" }}>PKR {Number(l.declared_amount).toLocaleString()}</td>
                        <td style={{ textAlign: "right", color: "#f59e0b", fontWeight: 700 }}>
                          PKR {Number(l.remaining_payable).toLocaleString()}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <input
                            type="number"
                            min="0"
                            max={l.remaining_payable}
                            step="any"
                            value={l.appliedAmount}
                            onChange={(e) => handleLineChange(l.id, e.target.value)}
                            style={{ width: "7rem", textAlign: "right" }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          <div className="modal-footer" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="small muted">Allocated: <strong>PKR {totalAllocated.toLocaleString()}</strong></span>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button type="button" className="ghost-btn" onClick={onClose} disabled={submitting}>Cancel</button>
              <button type="submit" className="primary-btn" disabled={submitting || openLines.length === 0}>
                {submitting ? "Paying..." : "💾 Confirm Payout"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

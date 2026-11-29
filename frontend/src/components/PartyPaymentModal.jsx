import React, { useState, useEffect, useMemo, useCallback } from "react";
import { api } from "../api.js";
import { useLanguage } from "../context/LanguageContext.jsx";
import { SearchableSelect } from "./SearchableSelect.jsx";

const ACCOUNT_OPTIONS = [
  { id: "cash", label: "Cash Drawer / Cash in Hand", icon: "💵" },
  { id: "bank_transfer", label: "Bank Account", icon: "🏦" },
  { id: "mobile_wallet", label: "Mobile Wallet (EasyPaisa/JazzCash)", icon: "📱" },
  { id: "cheque", label: "Cheque Clearing", icon: "📑" }
];

const PAYMENT_METHODS = [
  { id: "cash", label: "Cash", icon: "💵" },
  { id: "bank_transfer", label: "Bank Transfer", icon: "🏦" },
  { id: "mobile_wallet", label: "Mobile Wallet", icon: "📱" },
  { id: "cheque", label: "Cheque", icon: "📑" }
];

export function PartyPaymentModal({
  isOpen,
  onClose,
  parties = [],
  branches = [],
  preselectedPartyId = null,
  initialDirection = null, // "in" (customer receipt) | "out" (supplier payment)
  initialTransaction = null, // { referenceType: "sale"|"purchase", referenceId, transactionNumber, balanceDue }
  onPaymentSuccess
}) {
  const { t, language } = useLanguage();
  const isUrdu = language === "ur";

  // Form State
  const [selectedPartyId, setSelectedPartyId] = useState(preselectedPartyId ? String(preselectedPartyId) : "");
  const [direction, setDirection] = useState(initialDirection || "in");
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amountInput, setAmountInput] = useState("");
  const [account, setAccount] = useState("cash");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [notes, setNotes] = useState("");

  // Open transactions & allocation state
  const [loadingOpenTx, setLoadingOpenTx] = useState(false);
  const [openTransactions, setOpenTransactions] = useState([]);
  const [partyInfo, setPartyInfo] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [rowErrors, setRowErrors] = useState({});

  // Auto-detect direction from party or preselection
  useEffect(() => {
    if (preselectedPartyId) {
      setSelectedPartyId(String(preselectedPartyId));
    }
  }, [preselectedPartyId]);

  useEffect(() => {
    if (initialDirection) {
      setDirection(initialDirection);
    }
  }, [initialDirection]);

  // Set initial amount if opening for a specific transaction
  useEffect(() => {
    if (initialTransaction && initialTransaction.balanceDue && !amountInput) {
      setAmountInput(String(initialTransaction.balanceDue));
    }
  }, [initialTransaction]);

  // Fetch open transactions when party or direction changes
  const fetchOpenTransactions = useCallback(async (pId, dir) => {
    if (!pId) {
      setOpenTransactions([]);
      setPartyInfo(null);
      return;
    }
    setLoadingOpenTx(true);
    setSubmitError("");
    setRowErrors({});
    try {
      const res = await api.partyOpenTransactions(pId, `?direction=${dir}`);
      setPartyInfo(res.party || null);
      
      const txs = (res.openTransactions || []).map((tx) => ({
        ...tx,
        appliedAmount: 0,
        isManual: false
      }));

      setOpenTransactions(txs);
    } catch (err) {
      setSubmitError(err.message || "Failed to load open transactions for party");
      setOpenTransactions([]);
    } finally {
      setLoadingOpenTx(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen && selectedPartyId) {
      fetchOpenTransactions(selectedPartyId, direction);
    }
  }, [isOpen, selectedPartyId, direction, fetchOpenTransactions]);

  // FIFO Calculation Algorithm:
  // Fills untouched rows in row order with whatever remains after manual rows
  const applyFIFO = useCallback((targetAmount, currentRows) => {
    const totalPayment = Math.max(0, Number(targetAmount) || 0);

    // Sum all manually set rows
    let manualSum = 0;
    for (const r of currentRows) {
      if (r.isManual) {
        manualSum += Number(r.appliedAmount || 0);
      }
    }

    let remainingForUntouched = Math.max(0, totalPayment - manualSum);

    return currentRows.map((row) => {
      if (row.isManual) {
        return row; // Keep exact user-typed value
      }
      const alloc = Math.min(Number(row.balanceDue || 0), remainingForUntouched);
      remainingForUntouched = Math.max(0, remainingForUntouched - alloc);
      return {
        ...row,
        appliedAmount: alloc
      };
    });
  }, []);

  // When Amount field changes, re-run FIFO on untouched rows
  const handleAmountChange = (e) => {
    const val = e.target.value;
    setAmountInput(val);
    setSubmitError("");

    setOpenTransactions((prevRows) => {
      return applyFIFO(val, prevRows);
    });
  };

  // When a staff member manually edits an Apply field
  const handleRowApplyChange = (rowId, inputVal) => {
    setSubmitError("");
    const numericVal = inputVal === "" ? 0 : parseFloat(inputVal);
    const safeVal = isNaN(numericVal) ? 0 : Math.max(0, numericVal);

    setOpenTransactions((prevRows) =>
      prevRows.map((r) => {
        if (r.id === rowId) {
          return {
            ...r,
            appliedAmount: safeVal,
            isManual: true // Mark as manually set
          };
        }
        return r;
      })
    );

    // Check inline validation for this row
    setOpenTransactions((rows) => {
      const targetRow = rows.find((r) => r.id === rowId);
      if (targetRow) {
        if (safeVal > targetRow.balanceDue) {
          setRowErrors((prev) => ({
            ...prev,
            [rowId]: `${targetRow.transactionNumber} — applied amount cannot be more than its balance of ${targetRow.balanceDue.toLocaleString()}`
          }));
        } else {
          setRowErrors((prev) => {
            const next = { ...prev };
            delete next[rowId];
            return next;
          });
        }
      }
      return rows;
    });
  };

  // Reset to FIFO: clears all manual edits and reapplies pure FIFO
  const handleResetToFIFO = () => {
    setRowErrors({});
    setSubmitError("");
    setOpenTransactions((prevRows) => {
      const cleared = prevRows.map((r) => ({ ...r, isManual: false }));
      return applyFIFO(amountInput, cleared);
    });
  };

  // Calculations for Totals Area
  const paymentAmountNum = Math.max(0, Number(amountInput) || 0);
  const totalApplied = useMemo(() => {
    return openTransactions.reduce((sum, r) => sum + Number(r.appliedAmount || 0), 0);
  }, [openTransactions]);

  const unappliedAmount = Math.max(0, paymentAmountNum - totalApplied);
  const appliedCount = useMemo(() => {
    return openTransactions.filter((r) => Number(r.appliedAmount || 0) > 0).length;
  }, [openTransactions]);

  // Plain words confirmation summary
  const confirmationText = useMemo(() => {
    if (paymentAmountNum <= 0) return "";
    const isCustomer = direction === "in";
    const verb = isCustomer ? (isUrdu ? "وصول ہوگی" : "will be received") : (isUrdu ? "ادا ہوگی" : "will be paid");
    const formattedAmount = paymentAmountNum.toLocaleString();
    const formattedApplied = totalApplied.toLocaleString();
    const formattedAdvance = unappliedAmount.toLocaleString();

    if (unappliedAmount > 0 && appliedCount > 0) {
      return `PKR ${formattedAmount} ${verb}: PKR ${formattedApplied} applied to ${appliedCount} transaction${appliedCount > 1 ? "s" : ""}, PKR ${formattedAdvance} kept as advance.`;
    }
    if (unappliedAmount > 0 && appliedCount === 0) {
      return `PKR ${formattedAmount} ${verb} and kept as advance on-account balance.`;
    }
    return `PKR ${formattedAmount} ${verb} and fully applied to ${appliedCount} transaction${appliedCount > 1 ? "s" : ""}.`;
  }, [paymentAmountNum, totalApplied, unappliedAmount, appliedCount, direction, isUrdu]);

  // Form submission
  const handleSavePayment = async (e) => {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    setSubmitError("");

    if (!selectedPartyId) {
      setSubmitError("Please select a party.");
      return;
    }
    if (paymentAmountNum <= 0) {
      setSubmitError("Payment Amount must be greater than zero.");
      return;
    }
    if (totalApplied > paymentAmountNum) {
      setSubmitError(`Total Applied (${totalApplied.toLocaleString()}) cannot exceed the Payment Amount (${paymentAmountNum.toLocaleString()}).`);
      return;
    }

    // Check per-row limits
    for (const r of openTransactions) {
      if (Number(r.appliedAmount || 0) > Number(r.balanceDue || 0)) {
        setSubmitError(`${r.transactionNumber} — applied amount cannot be more than its balance of ${r.balanceDue.toLocaleString()}`);
        return;
      }
    }

    const allocationsPayload = openTransactions
      .filter((r) => Number(r.appliedAmount || 0) > 0)
      .map((r) => ({
        referenceType: r.referenceType,
        referenceId: r.referenceId,
        referenceNumber: r.transactionNumber,
        appliedAmount: Number(r.appliedAmount)
      }));

    setIsSubmitting(true);
    try {
      const payload = {
        partyId: Number(selectedPartyId),
        direction,
        amount: paymentAmountNum,
        paymentDate,
        account,
        paymentMethod,
        notes: notes.trim(),
        branchId: partyInfo?.branchId || undefined,
        allocations: allocationsPayload
      };

      const res = await api.createPayment(payload);
      if (onPaymentSuccess) {
        onPaymentSuccess(res);
      }
      onClose();
    } catch (err) {
      setSubmitError(err.message || "Failed to record payment");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const partyOptions = parties.map((p) => ({
    value: String(p.id),
    label: `${p.name} (${p.party_type || "party"})${p.phone ? ` - ${p.phone}` : ""}`
  }));

  const isCustomerPayment = direction === "in";
  const titleText = isCustomerPayment
    ? (isUrdu ? "رقم وصول کریں (کسٹمر)" : "Receive Payment (Customer)")
    : (isUrdu ? "رقم ادا کریں (سپلائر)" : "Make Payment (Supplier)");

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ zIndex: 1100 }}>
      <div
        className="modal-dialog party-payment-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "clamp(320px, 92vw, 920px)",
          maxWidth: "920px",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          borderRadius: "14px",
          overflow: "hidden"
        }}
      >
        {/* Header */}
        <div className="modal-header" style={{ padding: "0.85rem 1.25rem", borderBottom: "1px solid var(--border)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <span style={{ fontSize: "1.35rem" }}>{isCustomerPayment ? "📥" : "📤"}</span>
            <div>
              <h3 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 700 }}>{titleText}</h3>
              <span className="muted small">
                {isCustomerPayment
                  ? "Record incoming payments against credit sales with FIFO allocation"
                  : "Record outgoing payments against credit purchases with FIFO allocation"}
              </span>
            </div>
          </div>
          <button type="button" className="close-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>

        {/* Scrollable Modal Body */}
        <div
          className="modal-body"
          style={{
            padding: "1.1rem 1.25rem",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "1rem"
          }}
        >
          {submitError && (
            <div className="alert danger" style={{ padding: "0.6rem 0.85rem", fontSize: "0.85rem", margin: 0 }}>
              ⚠️ {submitError}
            </div>
          )}

          {/* Section 1: Top Fields */}
          <div
            className="payment-top-fields"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(clamp(11rem, 28%, 15rem), 1fr))",
              gap: "0.75rem",
              background: "var(--surface-sunken, rgba(0,0,0,0.06))",
              padding: "0.85rem",
              borderRadius: "10px",
              border: "1px solid var(--border)"
            }}
          >
            {/* 1. Party */}
            <div>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                {isCustomerPayment ? "Customer Profile" : "Supplier Profile"} *
              </label>
              <SearchableSelect
                options={partyOptions}
                value={selectedPartyId}
                onChange={(val) => {
                  setSelectedPartyId(val);
                  const p = parties.find((item) => String(item.id) === String(val));
                  if (p && !initialDirection) {
                    setDirection(p.party_type === "vendor" ? "out" : "in");
                  }
                }}
                placeholder={isCustomerPayment ? "Select or search customer..." : "Select or search supplier..."}
              />
            </div>

            {/* 2. Date */}
            <div>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Payment Date *
              </label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                style={{ width: "100%", padding: "0.4rem 0.6rem", fontSize: "0.88rem", borderRadius: "8px", border: "1px solid var(--border)" }}
              />
            </div>

            {/* 3. Amount */}
            <div>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Payment Amount (PKR) *
              </label>
              <input
                type="number"
                min="0.01"
                step="any"
                required
                placeholder="0.00"
                value={amountInput}
                onChange={handleAmountChange}
                style={{
                  width: "100%",
                  padding: "0.4rem 0.6rem",
                  fontSize: "0.95rem",
                  fontWeight: 700,
                  borderRadius: "8px",
                  border: "1px solid var(--border)",
                  color: "var(--primary)"
                }}
              />
            </div>

            {/* 4. Account (Received In / Paid From) */}
            <div>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                {isCustomerPayment ? "Received In (Account) *" : "Paid From (Account) *"}
              </label>
              <select
                value={account}
                onChange={(e) => {
                  setAccount(e.target.value);
                  setPaymentMethod(e.target.value);
                }}
                style={{ width: "100%", padding: "0.45rem 0.6rem", fontSize: "0.88rem", borderRadius: "8px", border: "1px solid var(--border)" }}
              >
                {ACCOUNT_OPTIONS.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.icon} {acc.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 5. Payment Method */}
            <div>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Payment Method
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                style={{ width: "100%", padding: "0.45rem 0.6rem", fontSize: "0.88rem", borderRadius: "8px", border: "1px solid var(--border)" }}
              >
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.icon} {pm.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 6. Notes */}
            <div style={{ gridColumn: "1 / -1" }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Notes / Reference Memo (Optional)
              </label>
              <input
                type="text"
                placeholder="Bank cheque #, online receipt ID, transfer details..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                style={{ width: "100%", padding: "0.4rem 0.6rem", fontSize: "0.85rem", borderRadius: "8px", border: "1px solid var(--border)" }}
              />
            </div>
          </div>

          {/* Section 2: Allocation Table Header & Action */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
            <div>
              <strong style={{ fontSize: "0.95rem" }}>Open Dues & Allocation (FIFO)</strong>
              <div className="muted small">
                {openTransactions.length === 0
                  ? "No unpaid transactions with balance due found for this party."
                  : "Amounts auto-allocated oldest-first. You can freely edit any row."}
              </div>
            </div>
            {openTransactions.length > 0 && (
              <button
                type="button"
                className="secondary-btn btn-sm"
                onClick={handleResetToFIFO}
                title="Clear manual edits and re-apply pure oldest-first FIFO suggestion"
                style={{ fontSize: "0.78rem", padding: "0.3rem 0.65rem" }}
              >
                🔄 Reset to FIFO
              </button>
            )}
          </div>

          {/* Section 3: Allocation Table */}
          <div
            className="table-wrap payment-allocations-table-wrap"
            style={{
              margin: 0,
              maxHeight: "clamp(12rem, 32vh, 22rem)",
              overflowY: "auto",
              border: "1px solid var(--border)",
              borderRadius: "8px"
            }}
          >
            {loadingOpenTx ? (
              <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                ⏳ Loading open transactions...
              </div>
            ) : openTransactions.length === 0 ? (
              <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                {selectedPartyId ? "No open dues found. Any recorded amount will be kept as advance." : "Select a party to view open credit transactions."}
              </div>
            ) : (
              <table className="data-table" style={{ width: "100%", margin: 0, fontSize: "0.84rem" }}>
                <thead>
                  <tr style={{ background: "var(--surface)", position: "sticky", top: 0, zIndex: 2 }}>
                    <th style={{ textAlign: "left", width: "28%" }}>Transaction</th>
                    <th style={{ textAlign: "center", width: "16%" }}>Date</th>
                    <th style={{ textAlign: "right", width: "16%" }}>Total</th>
                    <th style={{ textAlign: "right", width: "16%" }}>Already Paid</th>
                    <th style={{ textAlign: "right", width: "16%" }}>Balance Due</th>
                    <th style={{ textAlign: "right", width: "20%" }}>Apply (PKR)</th>
                  </tr>
                </thead>
                <tbody>
                  {openTransactions.map((row) => {
                    const hasError = Boolean(rowErrors[row.id]);
                    const isAllocated = Number(row.appliedAmount || 0) > 0;
                    return (
                      <tr
                        key={row.id}
                        style={{
                          background: row.isManual
                            ? "rgba(56, 189, 248, 0.05)"
                            : isAllocated
                            ? "rgba(16, 185, 129, 0.04)"
                            : "transparent"
                        }}
                      >
                        {/* Transaction Column */}
                        <td>
                          <div style={{ fontWeight: 600 }}>
                            {row.type === "opening_balance" ? (
                              <span style={{ color: "#f59e0b" }}>⭐ Opening Balance</span>
                            ) : (
                              row.transactionNumber
                            )}
                          </div>
                          <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
                            {row.type === "opening_balance"
                              ? "Party Opening Dues"
                              : row.type === "sale"
                              ? "Credit Sale"
                              : "Credit Purchase"}
                            {row.isManual && (
                              <span style={{ marginLeft: "6px", color: "var(--primary)", fontWeight: 700 }}>
                                (Manual)
                              </span>
                            )}
                          </div>
                          {hasError && (
                            <div style={{ color: "var(--danger)", fontSize: "0.72rem", marginTop: "2px" }}>
                              {rowErrors[row.id]}
                            </div>
                          )}
                        </td>

                        {/* Date Column */}
                        <td style={{ textAlign: "center" }}>{row.date || "—"}</td>

                        {/* Total Amount */}
                        <td style={{ textAlign: "right" }}>PKR {Number(row.totalAmount || 0).toLocaleString()}</td>

                        {/* Already Paid */}
                        <td style={{ textAlign: "right", color: "var(--text-muted)" }}>
                          PKR {Number(row.alreadyPaid || 0).toLocaleString()}
                        </td>

                        {/* Balance Due */}
                        <td style={{ textAlign: "right", fontWeight: 700, color: "var(--danger)" }}>
                          PKR {Number(row.balanceDue || 0).toLocaleString()}
                        </td>

                        {/* Apply Input */}
                        <td style={{ textAlign: "right" }}>
                          <input
                            type="number"
                            min="0"
                            max={row.balanceDue}
                            step="any"
                            value={row.appliedAmount === 0 ? "0" : row.appliedAmount}
                            onChange={(e) => handleRowApplyChange(row.id, e.target.value)}
                            title={`Apply amount up to ${row.balanceDue.toLocaleString()}`}
                            style={{
                              width: "clamp(5.5rem, 90%, 7.5rem)",
                              padding: "0.25rem 0.45rem",
                              fontSize: "0.85rem",
                              fontWeight: 700,
                              textAlign: "right",
                              borderRadius: "6px",
                              border: hasError ? "1px solid var(--danger)" : "1px solid var(--border)",
                              background: row.isManual ? "var(--surface)" : undefined
                            }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Section 4: Totals Area */}
          <div
            className="payment-totals-card"
            style={{
              padding: "0.75rem 1rem",
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "10px",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
              gap: "0.75rem",
              textAlign: "center"
            }}
          >
            <div>
              <span className="muted small" style={{ display: "block" }}>Payment Amount</span>
              <strong style={{ fontSize: "1.05rem", color: "var(--primary)" }}>
                PKR {paymentAmountNum.toLocaleString()}
              </strong>
            </div>

            <div>
              <span className="muted small" style={{ display: "block" }}>Total Applied</span>
              <strong style={{ fontSize: "1.05rem", color: "#10b981" }}>
                PKR {totalApplied.toLocaleString()}
              </strong>
            </div>

            <div>
              <span className="muted small" style={{ display: "block" }}>Unapplied / Advance</span>
              <strong style={{ fontSize: "1.05rem", color: unappliedAmount > 0 ? "#f59e0b" : "var(--text-muted)" }}>
                PKR {unappliedAmount.toLocaleString()}
              </strong>
            </div>
          </div>

          {/* Section 5: Confirmation Banner in Plain Words */}
          {confirmationText && (
            <div
              className="confirmation-summary-banner"
              style={{
                padding: "0.6rem 0.85rem",
                borderRadius: "8px",
                background: "rgba(16, 185, 129, 0.08)",
                border: "1px solid rgba(16, 185, 129, 0.3)",
                fontSize: "0.85rem",
                lineHeight: 1.45,
                color: "var(--text)"
              }}
            >
              ℹ️ <strong>Summary:</strong> {confirmationText}
            </div>
          )}
        </div>

        {/* Footer with Actions */}
        <div
          className="modal-footer"
          style={{
            padding: "0.75rem 1.25rem",
            borderTop: "1px solid var(--border)",
            display: "flex",
            justifyContent: "flex-end",
            alignItems: "center",
            gap: "0.75rem"
          }}
        >
          <button type="button" className="ghost-btn" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={handleSavePayment}
            disabled={isSubmitting || paymentAmountNum <= 0 || totalApplied > paymentAmountNum}
            title={
              totalApplied > paymentAmountNum
                ? "Total applied exceeds payment amount"
                : paymentAmountNum <= 0
                ? "Enter payment amount"
                : "Save payment and apply allocations"
            }
            style={{ minWidth: "140px", fontWeight: 700 }}
          >
            {isSubmitting ? "Saving..." : isCustomerPayment ? "💾 Save Receipt" : "💾 Save Payment"}
          </button>
        </div>
      </div>
    </div>
  );
}

import React, { useState, useEffect } from "react";
import { api } from "../api.js";
import { Banknote, Hourglass, Receipt, X } from "lucide-react";
import { formatReportDateTime } from "../utils/date.js";

export function PaymentDetailModal({
  isOpen,
  paymentId,
  onClose,
  canDeletePayment = false,
  hideBranch = false,
  onPaymentDeleted
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [payment, setPayment] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!isOpen || !paymentId) {
      setPayment(null);
      setError("");
      setConfirmDelete(false);
      setDeleteReason("");
      return;
    }
    let mounted = true;
    setLoading(true);
    setError("");
    api
      .getPayment(paymentId)
      .then((data) => {
        if (mounted) setPayment(data);
      })
      .catch((err) => {
        if (mounted) setError(err.message || "Failed to load payment details");
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [isOpen, paymentId]);

  async function handleDelete() {
    if (!payment?.id) return;
    setIsDeleting(true);
    setError("");
    try {
      await api.reversePayment(payment.id, deleteReason.trim());
      if (onPaymentDeleted) onPaymentDeleted();
      onClose();
    } catch (err) {
      setError(err.message || "Failed to reverse payment");
    } finally {
      setIsDeleting(false);
    }
  }

  if (!isOpen) return null;

  const isReceipt = payment?.direction === "in";

  return (
    <div className="modal-backdrop printable-modal-backdrop" onClick={onClose} style={{ zIndex: 1120 }}>
      <div
        className="modal-dialog payment-detail-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "clamp(20rem, 94vw, 54rem)",
          maxWidth: "96vw",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          borderRadius: "0.875rem",
          overflow: "hidden"
        }}
      >
        <div className="modal-header no-print" style={{ padding: "0.75rem 1.25rem", borderBottom: "1px solid var(--border)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <span style={{ fontSize: "1.3rem" }}>{isReceipt ? <Receipt size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> : <Banknote size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}</span>
            <div>
              <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600 }}>
                {payment ? `${isReceipt ? "Payment Receipt" : "Supplier Payment"} — ${payment.paymentNumber}` : "Payment Details"}
              </h3>
              {payment && (
                <span className="muted small">
                  {payment.partyName}{!hideBranch && payment.branchName ? ` • ${payment.branchName}` : ""}
                </span>
              )}
            </div>
          </div>
          <button aria-label="Close" type="button" className="close-btn" onClick={onClose} title="Close">
            <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
          </button>
        </div>

        <div className="modal-body printable-receipt-container" style={{ padding: "1rem 1.25rem", overflowY: "auto", display: "flex", flexDirection: "column", gap: "1rem" }}>
          {error && <div className="alert danger no-print">{error}</div>}
          {loading ? (
            <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
              <Hourglass size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Loading payment details...
            </div>
          ) : payment ? (
            <>
              {/* Header Details Grid */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(clamp(10rem, 28%, 14rem), 1fr))",
                  gap: "0.75rem",
                  padding: "1rem",
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  borderRadius: "0.625rem",
                  fontSize: "0.86rem"
                }}
              >
                <div>
                  <span className="muted small" style={{ display: "block" }}>Payment Number</span>
                  <strong style={{ fontFamily: "var(--font-mono, monospace)" }}>{payment.paymentNumber}</strong>
                </div>
                <div>
                  <span className="muted small" style={{ display: "block" }}>{isReceipt ? "Customer" : "Supplier"}</span>
                  <strong>{payment.partyName}</strong>
                </div>
                {!hideBranch && (
                <div>
                  <span className="muted small" style={{ display: "block" }}>Branch</span>
                  <strong>{payment.branchName}</strong>
                </div>
                )}
                <div>
                  <span className="muted small" style={{ display: "block" }}>Payment Date</span>
                  <strong>{payment.paymentDate}</strong>
                </div>
                <div>
                  <span className="muted small" style={{ display: "block" }}>Total Amount</span>
                  <strong style={{ fontSize: "1.05rem", color: "var(--primary)" }}>
                    PKR {Number(payment.amount || 0).toLocaleString()}
                  </strong>
                </div>
                <div>
                  <span className="muted small" style={{ display: "block" }}>{isReceipt ? "Received In" : "Paid From"}</span>
                  <strong style={{ textTransform: "capitalize" }}>{String(payment.account || "cash").replace(/_/g, " ")}</strong>
                </div>
                <div>
                  <span className="muted small" style={{ display: "block" }}>Payment Method</span>
                  <strong style={{ textTransform: "capitalize" }}>{String(payment.paymentMethod || "cash").replace(/_/g, " ")}</strong>
                </div>
                {payment.referenceNumber && (
                  <div>
                    <span className="muted small" style={{ display: "block" }}>Reference #</span>
                    <strong>{payment.referenceNumber}</strong>
                  </div>
                )}
                <div>
                  <span className="muted small" style={{ display: "block" }}>{isReceipt ? "Received By" : "Paid By"}</span>
                  <strong>{payment.createdByName}</strong>
                </div>
                <div>
                  <span className="muted small" style={{ display: "block" }}>Recorded At</span>
                  <strong>{payment.createdAt ? formatReportDateTime(payment.createdAt) : "—"}</strong>
                </div>
                {payment.notes && (
                  <div style={{ gridColumn: "1 / -1" }}>
                    <span className="muted small" style={{ display: "block" }}>Notes</span>
                    <span>{payment.notes}</span>
                  </div>
                )}
              </div>

              {/* Allocation Breakdown Table */}
              <div>
                <h4 style={{ margin: "0 0 0.5rem 0", fontSize: "0.95rem" }}>Allocation Breakdown</h4>
                {payment.allocations && payment.allocations.length > 0 ? (
                  <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: "0.5rem" }}>
                    <table className="data-table" style={{ width: "100%", margin: 0, fontSize: "0.84rem" }}>
                      <thead>
                        <tr>
                          <th style={{ textAlign: "left" }}>Transaction #</th>
                          <th style={{ textAlign: "center" }}>Date</th>
                          <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Balance Before</th>
                          <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Applied Amount</th>
                          <th style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Balance After</th>
                          <th style={{ textAlign: "center" }}>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {payment.allocations.map((a) => (
                          <tr key={a.id}>
                            <td><strong>{a.referenceNumber}</strong></td>
                            <td style={{ textAlign: "center" }}>{a.transactionDate || "—"}</td>
                            <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>PKR {Number(a.balanceBefore || 0).toLocaleString()}</td>
                            <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600, color: "var(--positive)" }}>
                              PKR {Number(a.appliedAmount || 0).toLocaleString()}
                            </td>
                            <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                              PKR {Number(a.balanceAfter || 0).toLocaleString()}
                            </td>
                            <td style={{ textAlign: "center" }}>{a.statusAfter}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="muted small">No transaction allocations — full amount kept as advance on account.</div>
                )}

                {Number((isReceipt ? payment.partyBalance?.receivableDue : payment.partyBalance?.payableDue) || 0) > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.5rem", fontWeight: 600, fontSize: "0.9rem" }}>
                    <span>Current Party Balance:</span>
                    <span>PKR {Number(isReceipt ? payment.partyBalance.receivableDue : payment.partyBalance.payableDue).toLocaleString()}</span>
                  </div>
                )}
                {Number(payment.partyBalance?.advanceBalance || 0) > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.25rem", fontSize: "0.9rem" }}>
                    <span>Advance Balance:</span>
                    <span>PKR {Number(payment.partyBalance.advanceBalance).toLocaleString()}</span>
                  </div>
                )}
                {Number(payment.advanceAmount || 0) > 0 && (
                  <div
                    style={{
                      marginTop: "0.5rem",
                      padding: "0.5rem 0.75rem",
                      borderRadius: "0.5rem",
                      background: "var(--warning-bg)",
                      border: "1px solid var(--warning-border)",
                      fontSize: "0.85rem"
                    }}
                  >
                    <strong>Unapplied Advance (On-Account):</strong> PKR {Number(payment.advanceAmount).toLocaleString()}
                  </div>
                )}
              </div>

              {/* Delete / Reversal Confirmation */}
              {confirmDelete && (
                <div className="alert warning no-print" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", margin: 0 }}>
                  <strong>Reverse Payment {payment.paymentNumber}?</strong>
                  <span style={{ fontSize: "0.82rem" }}>
                    This reverses all allocations, restores every bill balance and status, and adjusts cash/bank back. The voucher stays visible as Reversed for audit.
                  </span>
                  <input
                    type="text"
                    placeholder="Reason for reversal (required)..."
                    value={deleteReason}
                    onChange={(e) => setDeleteReason(e.target.value)}
                    style={{ width: "100%", padding: "0.5rem 0.5rem", borderRadius: "0.375rem", border: "1px solid var(--border)" }}
                  />
                  <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end" }}>
                    <button type="button" className="ghost-btn btn-sm" onClick={() => setConfirmDelete(false)} disabled={isDeleting}>
                      Cancel
                    </button>
                    <button type="button" className="danger-btn btn-sm" onClick={handleDelete} disabled={isDeleting || !deleteReason.trim()}>
                      {isDeleting ? "Reversing..." : "Confirm Reverse"}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="modal-footer no-print" style={{ padding: "0.75rem 1.25rem", borderTop: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
          <div>
            {canDeletePayment && payment && payment.status !== "reversed" && !confirmDelete && (
              <button type="button" className="danger-btn btn-sm" onClick={() => setConfirmDelete(true)}>
                Reverse Payment
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="button" className="ghost-btn" onClick={onClose}>
              Close
            </button>
            {payment && (
              <button type="button" className="primary-btn" onClick={() => window.print()} style={{ background: "var(--positive)", borderColor: "var(--positive)" }}>
                Print Receipt
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

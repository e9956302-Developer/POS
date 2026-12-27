import React, { useState, useEffect, useCallback } from "react";
import { accountLabel } from "../utils/accountLabel.js";
import { api } from "../api.js";
import { useLanguage } from "../context/LanguageContext.jsx";
import { PaymentDetailModal } from "./PaymentDetailModal.jsx";
import { formatReportDateTime } from "../utils/date.js";
import { BookOpen, ChevronDown, ChevronUp, Hourglass, Trash2, TriangleAlert, X } from "lucide-react";

export function PartyLedgerModal({
  isOpen,
  onClose,
  party,
  canCreatePayment = true,
  canDeletePayment = true,
  hideBranch = false,
  refreshTrigger = 0,
  onOpenPaymentModal,
  onPaymentDeleted
}) {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [ledgerData, setLedgerData] = useState(null);
  const [expandedPaymentIds, setExpandedPaymentIds] = useState(new Set());
  const [deletingPaymentId, setDeletingPaymentId] = useState(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);
  const [detailPaymentId, setDetailPaymentId] = useState(null);

  const fetchLedger = useCallback(async () => {
    if (!party?.id) return;
    setLoading(true);
    setError("");
    try {
      const data = await api.partyLedger(party.id);
      setLedgerData(data);
      const autoExpanded = new Set(
        (data?.entries || [])
          .filter(
            (e) =>
              (e.type === "payment_received" || e.type === "payment_made") &&
              ((Array.isArray(e.allocations) && e.allocations.length > 0) || Number(e.advanceAmount || 0) > 0)
          )
          .map((e) => e.paymentId)
      );
      setExpandedPaymentIds(autoExpanded);
    } catch (err) {
      setError(err.message || "Failed to load party ledger");
    } finally {
      setLoading(false);
    }
  }, [party?.id]);

  useEffect(() => {
    if (isOpen && party?.id) {
      fetchLedger();
    }
  }, [isOpen, party?.id, refreshTrigger, fetchLedger]);

  const toggleExpand = (paymentId) => {
    setExpandedPaymentIds((prev) => {
      const next = new Set(prev);
      if (next.has(paymentId)) {
        next.delete(paymentId);
      } else {
        next.add(paymentId);
      }
      return next;
    });
  };

  const handleDeletePayment = async (paymentId) => {
    setDeletingPaymentId(paymentId);
    setError("");
    try {
      await api.deletePayment(paymentId);
      setDeleteConfirmId(null);
      await fetchLedger();
      if (onPaymentDeleted) {
        onPaymentDeleted();
      }
    } catch (err) {
      setError(err.message || "Failed to delete payment");
    } finally {
      setDeletingPaymentId(null);
    }
  };

  if (!isOpen || !party) return null;

  const summary = ledgerData?.summary || {};
  const entries = ledgerData?.entries || [];
  const isCustomer = party.party_type === "customer" || party.party_type === "both";
  const isVendor = party.party_type === "vendor" || party.party_type === "both";
  const hasReceivableDue = Number(summary.currentReceivableDue || 0) > 0;
  const hasPayableDue = Number(summary.currentPayableDue || 0) > 0;

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ zIndex: 1080 }}>
      <div
        className="modal-dialog party-ledger-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "clamp(20rem, 94vw, 64rem)",
          maxWidth: "96vw",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          borderRadius: "0.875rem",
          overflow: "hidden"
        }}
      >
        {/* Header */}
        <div
          className="modal-header"
          style={{
            padding: "0.75rem 1.25rem",
            borderBottom: "1px solid var(--border)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <span style={{ fontSize: "1.4rem" }}><BookOpen size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <h3 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 600 }}>{party.name}</h3>
                <span
                  className={`status-pill ${
                    party.party_type === "customer"
                      ? "status-info"
                      : party.party_type === "vendor"
                      ? "status-warning"
                      : "status-purple"
                  }`}
                  style={{ textTransform: "capitalize", fontSize: "0.72rem" }}
                >
                  {party.party_type}
                </span>
              </div>
              <span className="muted small">
                Account Ledger & Payment Allocation History #{party.id}
                {party.phone ? ` • ${party.phone}` : ""}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            {/* Contextual Receive / Make Payment Buttons (only when money is due in that direction) */}
            {canCreatePayment && isCustomer && hasReceivableDue && (
              <button
                type="button"
                className="primary-btn btn-sm"
                onClick={() => onOpenPaymentModal(party.id, "in")}
                title="Receive payment from customer against open sales"
                style={{ fontSize: "0.82rem", padding: "0.25rem 0.75rem", background: "var(--positive)", borderColor: "var(--positive)" }}
              >
                Receive Payment
              </button>
            )}

            {canCreatePayment && isVendor && hasPayableDue && (
              <button
                type="button"
                className="primary-btn btn-sm"
                onClick={() => onOpenPaymentModal(party.id, "out")}
                title="Make payment to supplier against open purchases"
                style={{ fontSize: "0.82rem", padding: "0.25rem 0.75rem", background: "var(--primary)", borderColor: "var(--primary)" }}
              >
                Make Payment
              </button>
            )}

            <button aria-label="Close" type="button" className="close-btn" onClick={onClose} title="Close">
              <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div
          className="modal-body"
          style={{
            padding: "1rem 1.25rem",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "1rem"
          }}
        >
          {error && (
            <div className="alert danger" style={{ margin: 0, padding: "0.5rem 0.75rem", fontSize: "0.85rem" }}>
              <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> {error}
            </div>
          )}

          {/* Financial Summary Cards */}
          <div
            className="ledger-summary-grid"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
              gap: "0.75rem"
            }}
          >
            {isCustomer && (
              <div
                style={{
                  padding: "0.75rem",
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px"
                }}
              >
                <span className="muted small" style={{ display: "block" }}>Customer Dues (Receivable)</span>
                <strong style={{ fontSize: "1.1rem", color: hasReceivableDue ? "var(--warning)" : "var(--positive)" }}>
                  PKR {Number(summary.currentReceivableDue || 0).toLocaleString()}
                </strong>
              </div>
            )}

            {isVendor && (
              <div
                style={{
                  padding: "0.75rem",
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px"
                }}
              >
                <span className="muted small" style={{ display: "block" }}>Supplier Dues (Payable)</span>
                <strong style={{ fontSize: "1.1rem", color: hasPayableDue ? "var(--warning)" : "var(--positive)" }}>
                  PKR {Number(summary.currentPayableDue || 0).toLocaleString()}
                </strong>
              </div>
            )}

            <div
              style={{
                padding: "0.75rem",
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "10px"
              }}
            >
              <span className="muted small" style={{ display: "block" }}>
                {isCustomer ? "Total Received" : "Total Paid"}
              </span>
              <strong style={{ fontSize: "1.1rem", color: "var(--primary)" }}>
                PKR {Number(isCustomer ? summary.totalReceived : summary.totalPaid || 0).toLocaleString()}
              </strong>
            </div>

            <div
              style={{
                padding: "0.75rem",
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "10px"
              }}
            >
              <span className="muted small" style={{ display: "block" }}>Advance Balance (On-Account)</span>
              <strong style={{ fontSize: "1.1rem", color: Number(summary.advanceBalance || 0) > 0 ? "var(--positive)" : "var(--text-muted)" }}>
                PKR {Number(summary.advanceBalance || 0).toLocaleString()}
              </strong>
            </div>
          </div>

          {/* Delete Payment Confirmation Banner */}
          {deleteConfirmId && (
            <div
              className="alert warning"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "0.75rem 1rem",
                margin: 0
              }}
            >
              <div>
                <strong>Delete Payment Record #{deleteConfirmId}?</strong>
                <div style={{ fontSize: "0.8rem", marginTop: "2px" }}>
                  This will reverse all transaction allocations, restore balances, and adjust cash/bank accounts back atomically.
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={() => setDeleteConfirmId(null)}
                  disabled={deletingPaymentId === deleteConfirmId}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="danger-btn btn-sm"
                  onClick={() => handleDeletePayment(deleteConfirmId)}
                  disabled={deletingPaymentId === deleteConfirmId}
                >
                  {deletingPaymentId === deleteConfirmId ? "Reversing..." : "Confirm Delete"}
                </button>
              </div>
            </div>
          )}

          {/* Ledger Table */}
          <div
            className="table-wrap ledger-table-wrap"
            style={{
              margin: 0,
              maxHeight: "clamp(16rem, 48vh, 32rem)",
              overflowY: "auto",
              border: "1px solid var(--border)",
              borderRadius: "10px"
            }}
          >
            {loading ? (
              <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
                <Hourglass size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Loading ledger transactions...
              </div>
            ) : entries.length === 0 ? (
              <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
                No ledger transactions recorded for this party yet.
              </div>
            ) : (
              <table className="data-table" style={{ width: "100%", margin: 0, fontSize: "0.84rem" }}>
                <thead>
                  <tr style={{ background: "var(--surface)", position: "sticky", top: 0, zIndex: 3 }}>
                    <th style={{ width: "12%", textAlign: "center" }}>Date</th>
                    <th style={{ width: "18%", textAlign: "left" }}>Reference</th>
                    <th style={{ width: "24%", textAlign: "left" }}>Description</th>
                    <th style={{ width: "14%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Debit (PKR)</th>
                    <th style={{ width: "14%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Credit (PKR)</th>
                    <th style={{ width: "14%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Balance (PKR)</th>
                    <th style={{ width: "4%", textAlign: "center" }}></th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((row) => {
                    const isPayment = row.type === "payment_received" || row.type === "payment_made";
                    const isExpanded = expandedPaymentIds.has(row.paymentId);
                    const hasAllocations = isPayment && Array.isArray(row.allocations) && row.allocations.length > 0;
                    const hasAdvance = isPayment && Number(row.advanceAmount || 0) > 0;
                    const hasBreakdown = hasAllocations || hasAdvance;
                    const canDeleteRow = isPayment && canDeletePayment && (row.referenceType === "party" || Boolean(row.paymentNumber));

                    return (
                      <React.Fragment key={row.id}>
                        <tr
                          style={{
                            background: isPayment
                              ? row.direction === "in"
                                ? "var(--positive-bg)"
                                : "var(--primary-subtle)"
                              : row.type === "opening_balance"
                              ? "var(--warning-bg)"
                              : "transparent",
                            borderBottom: isExpanded && hasBreakdown ? "none" : "1px solid var(--border)"
                          }}
                        >
                          {/* Date */}
                          <td style={{ textAlign: "center", whiteSpace: "nowrap" }}>{formatReportDateTime(row.date)}</td>

                          {/* Reference */}
                          <td>
                            {isPayment && row.paymentId ? (
                              <button
                                type="button"
                                className="ghost-btn btn-sm"
                                onClick={() => setDetailPaymentId(row.paymentId)}
                                title="View payment details & print receipt"
                                style={{ padding: 0, fontFamily: "var(--font-mono, monospace)", fontWeight: 600, color: "var(--primary)", textDecoration: "underline" }}
                              >
                                {row.referenceNumber}
                              </button>
                            ) : (
                              <strong style={{ fontFamily: "var(--font-mono, monospace)" }}>
                                {row.referenceNumber}
                              </strong>
                            )}
                            {isPayment && (
                              <span style={{ display: "block", fontSize: "0.72rem", color: "var(--text-muted)" }}>
                                {accountLabel(row.account || row.paymentMethod)}
                              </span>
                            )}
                          </td>

                          {/* Description */}
                          <td>
                            <div>{row.description}</div>
                            {row.notes && (
                              <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontStyle: "italic" }}>
                                "{row.notes}"
                              </div>
                            )}
                            {/* Toggle Allocations Pill */}
                            {hasBreakdown && (
                              <button
                                type="button"
                                className="ghost-btn btn-sm"
                                onClick={() => toggleExpand(row.paymentId)}
                                style={{
                                  padding: "1px 4px",
                                  fontSize: "0.72rem",
                                  marginTop: "3px",
                                  color: "var(--primary)"
                                }}
                              >
                                {isExpanded
                                  ? <><ChevronUp size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Hide breakdown</>
                                  : <><ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> {row.allocations.length} Allocation{row.allocations.length === 1 ? "" : "s"}{hasAdvance ? " + Advance" : ""}</>}
                              </button>
                            )}
                          </td>

                          {/* Debit */}
                          <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: row.debit > 0 ? 600 : 400 }}>
                            {row.debit > 0 ? Number(row.debit).toLocaleString() : "—"}
                          </td>

                          {/* Credit */}
                          <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: row.credit > 0 ? 600 : 400 }}>
                            {row.credit > 0 ? Number(row.credit).toLocaleString() : "—"}
                          </td>

                          {/* Running Balance */}
                          <td
                            style={{
                              textAlign: "right",
                              fontWeight: 600,
                              color: row.runningBalance > 0 ? "var(--warning)" : row.runningBalance < 0 ? "var(--positive)" : "var(--text)"
                            }}
                          >
                            {Number(row.runningBalance || 0).toLocaleString()}
                          </td>

                          {/* Actions (Delete Payment) */}
                          <td style={{ textAlign: "center" }}>
                            {canDeleteRow && (
                              <button
                                type="button"
                                className="ghost-btn btn-sm"
                                onClick={() => setDeleteConfirmId(row.paymentId)}
                                title="Delete payment and reverse allocations atomically"
                                style={{ color: "var(--danger)", padding: "2px 4px", fontSize: "0.85rem" }}
                              >
                                <Trash2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                              </button>
                            )}
                          </td>
                        </tr>

                        {/* Indented Allocation Breakdown for Payments */}
                        {isExpanded && hasBreakdown && (
                          <tr style={{ background: "var(--surface-sunken)", borderBottom: "1px solid var(--border)" }}>
                            <td colSpan={7} style={{ padding: "0.5rem 1rem 0.75rem 2.5rem" }}>
                              <div style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--text-muted)", marginBottom: "4px" }}>
                                ↳ Allocation Breakdown for {row.referenceNumber}:
                              </div>
                              <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                                {(row.allocations || []).map((alloc) => (
                                  <div
                                    key={alloc.id}
                                    style={{
                                      display: "flex",
                                      justifyContent: "space-between",
                                      maxWidth: "26rem",
                                      padding: "2px 8px",
                                      background: "var(--surface)",
                                      borderRadius: "4px",
                                      border: "1px solid var(--border)",
                                      fontSize: "0.78rem"
                                    }}
                                  >
                                    <span>
                                      {alloc.referenceType === "opening_balance" ? "Opening Balance" : alloc.referenceNumber}
                                    </span>
                                    <strong style={{ color: "var(--positive)" }}>
                                      PKR {Number(alloc.appliedAmount).toLocaleString()}
                                    </strong>
                                  </div>
                                ))}

                                {hasAdvance && (
                                  <div
                                    style={{
                                      display: "flex",
                                      justifyContent: "space-between",
                                      maxWidth: "26rem",
                                      padding: "2px 8px",
                                      background: "var(--warning-bg)",
                                      borderRadius: "4px",
                                      border: "1px solid var(--warning-border)",
                                      fontSize: "0.78rem",
                                      color: "var(--warning)"
                                    }}
                                  >
                                    <span>Unapplied Advance (Kept on Account)</span>
                                    <strong>PKR {Number(row.advanceAmount).toLocaleString()}</strong>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          className="modal-footer"
          style={{
            padding: "0.75rem 1.25rem",
            borderTop: "1px solid var(--border)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center"
          }}
        >
          <div className="muted small">
            Live balance calculated oldest to newest. All payments atomic with automatic reversal on delete.
          </div>
          <button type="button" className="ghost-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      <PaymentDetailModal
        hideBranch={hideBranch}
        isOpen={Boolean(detailPaymentId)}
        paymentId={detailPaymentId}
        onClose={() => setDetailPaymentId(null)}
        canDeletePayment={canDeletePayment}
        onPaymentDeleted={async () => {
          await fetchLedger();
          if (onPaymentDeleted) onPaymentDeleted();
        }}
      />
    </div>
  );
}

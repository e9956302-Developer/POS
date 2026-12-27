import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { api } from "../api.js";
import { useLanguage } from "../context/LanguageContext.jsx";
import { SearchableSelect } from "./SearchableSelect.jsx";
import { Banknote, Download, FileText, Hourglass, Info, Landmark, Smartphone, TriangleAlert, Upload, X } from "lucide-react";

const ACCOUNT_OPTIONS = [
  { id: "cash", label: "Cash Drawer / Cash in Hand", icon: <Banknote size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> },
  { id: "bank_transfer", label: "Bank Account", icon: <Landmark size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> },
  { id: "mobile_wallet", label: "Mobile Wallet (EasyPaisa/JazzCash)", icon: <Smartphone size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> },
  { id: "cheque", label: "Cheque Clearing", icon: <FileText size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> }
];

const PAYMENT_METHODS = [
  { id: "cash", label: "Cash", icon: <Banknote size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> },
  { id: "bank_transfer", label: "Bank Transfer", icon: <Landmark size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> },
  { id: "mobile_wallet", label: "Mobile Wallet", icon: <Smartphone size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> },
  { id: "cheque", label: "Cheque", icon: <FileText size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> }
];

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

export function PartyPaymentModal({
  isOpen,
  onClose,
  parties = [],
  branches = [],
  defaultBranchId = null,
  hideBranchSelection = false,
  currentUserName = "",
  preselectedPartyId = null,
  initialDirection = null, // "in" (customer receipt) | "out" (supplier payment)
  initialTransaction = null, // { referenceType: "sale"|"purchase", referenceId, transactionNumber, balanceDue }
  onPaymentSuccess
}) {
  const { language } = useLanguage();
  const isUrdu = language === "ur";
  const todayStr = new Date().toISOString().slice(0, 10);

  // Form State
  const [selectedPartyId, setSelectedPartyId] = useState(preselectedPartyId ? String(preselectedPartyId) : "");
  const [selectedBranchId, setSelectedBranchId] = useState(
    defaultBranchId ? String(defaultBranchId) : branches[0]?.id ? String(branches[0].id) : ""
  );
  const [direction, setDirection] = useState(initialDirection || "in");
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amountInput, setAmountInput] = useState(() =>
    initialTransaction?.balanceDue ? String(initialTransaction.balanceDue) : ""
  );
  const [account, setAccount] = useState("cash");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [notes, setNotes] = useState("");

  // Open transactions & allocation state
  const [loadingOpenTx, setLoadingOpenTx] = useState(false);
  const [openTransactions, setOpenTransactions] = useState([]);
  const [partyInfo, setPartyInfo] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [amountError, setAmountError] = useState("");
  const [rowErrors, setRowErrors] = useState({});
  const [confirmAdvance, setConfirmAdvance] = useState(false);
  const [disputeBusyId, setDisputeBusyId] = useState(null);
  const idempotencyKeyRef = useRef(null);

  const initialTxAppliedRef = useRef(false);

  // Sync / reset props when modal opens or closes
  useEffect(() => {
    if (!isOpen) {
      initialTxAppliedRef.current = false;
      setAmountInput("");
      setReferenceNumber("");
      setNotes("");
      setAccount("cash");
      setPaymentMethod("cash");
      setPaymentDate(new Date().toISOString().slice(0, 10));
      setSubmitError("");
      setAmountError("");
      setRowErrors({});
      setConfirmAdvance(false);
      idempotencyKeyRef.current = null;
      setOpenTransactions([]);
      return;
    }
    setSelectedPartyId(preselectedPartyId ? String(preselectedPartyId) : "");
    setSelectedBranchId(defaultBranchId ? String(defaultBranchId) : branches[0]?.id ? String(branches[0].id) : "");
    setDirection(initialDirection || "in");
    setConfirmAdvance(false);
    idempotencyKeyRef.current = `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    if (initialTransaction && initialTransaction.balanceDue) {
      setAmountInput(String(initialTransaction.balanceDue));
    } else {
      setAmountInput("");
    }
  }, [isOpen, preselectedPartyId, initialDirection, initialTransaction]);

  // Pure FIFO Calculation Algorithm:
  // Fills untouched rows in row order with whatever remains after manual rows
  const applyFIFO = useCallback((targetAmount, currentRows) => {
    const parsedTarget = Number(targetAmount);
    const totalPayment = !isNaN(parsedTarget) && parsedTarget > 0 ? round2(parsedTarget) : 0;

    let manualSum = 0;
    for (const r of currentRows) {
      if (r.isManual && !r.disputed) {
        manualSum = round2(manualSum + Math.max(0, Number(r.appliedAmount || 0)));
      }
    }

    let remainingForUntouched = round2(Math.max(0, totalPayment - manualSum));

    return currentRows.map((row) => {
      if (row.disputed) {
        return { ...row, appliedAmount: 0, appliedText: "0" };
      }
      if (row.isManual) {
        return row; // Never override user-edited rows
      }
      const alloc = round2(Math.min(Number(row.balanceDue || 0), remainingForUntouched));
      remainingForUntouched = round2(Math.max(0, remainingForUntouched - alloc));
      return {
        ...row,
        appliedAmount: alloc,
        appliedText: String(alloc)
      };
    });
  }, []);

  // Fetch open transactions when party, direction, or branch changes
  const fetchOpenTransactions = useCallback(async (pId, dir, bId, seedAmount, targetTx) => {
    if (!pId) {
      setOpenTransactions([]);
      setPartyInfo(null);
      return;
    }
    setLoadingOpenTx(true);
    setSubmitError("");
    setRowErrors({});
    try {
      const qs = new URLSearchParams({ direction: dir });
      if (bId) qs.set("branchId", String(bId));
      const res = await api.partyOpenTransactions(pId, `?${qs.toString()}`);
      setPartyInfo(res.party || null);

      const rawRows = (res.openTransactions || []).map((tx) => ({
        ...tx,
        appliedAmount: 0,
        appliedText: "0",
        isManual: false
      }));

      // If opened from a specific transaction (Record Payment on a sale/purchase),
      // make sure that transaction is ready and receives its balance if there are older open rows ahead of it.
      let preparedRows = rawRows;
      if (targetTx && targetTx.referenceType && targetTx.referenceId != null && !initialTxAppliedRef.current) {
        const matchIdx = rawRows.findIndex(
          (r) => r.referenceType === targetTx.referenceType && Number(r.referenceId) === Number(targetTx.referenceId)
        );
        if (matchIdx > 0) {
          const targetRow = rawRows[matchIdx];
          const targetAmt = round2(Math.min(Number(targetRow.balanceDue || 0), Number(seedAmount || targetRow.balanceDue || 0)));
          preparedRows = rawRows.map((r, idx) =>
            idx === matchIdx
              ? { ...r, appliedAmount: targetAmt, appliedText: String(targetAmt), isManual: true }
              : r
          );
        }
        initialTxAppliedRef.current = true;
      }

      const effectiveSeed = Number(seedAmount);
      if (!isNaN(effectiveSeed) && effectiveSeed > 0) {
        setOpenTransactions(applyFIFO(effectiveSeed, preparedRows));
      } else {
        setOpenTransactions(preparedRows);
      }
    } catch (err) {
      setSubmitError(err.message || "Failed to load open transactions for party");
      setOpenTransactions([]);
    } finally {
      setLoadingOpenTx(false);
    }
  }, [applyFIFO]);

  useEffect(() => {
    if (isOpen && selectedPartyId) {
      const seedAmt = amountInput || (initialTransaction?.balanceDue ? String(initialTransaction.balanceDue) : "");
      fetchOpenTransactions(selectedPartyId, direction, selectedBranchId, seedAmt, initialTransaction);
    }
  }, [isOpen, selectedPartyId, direction, selectedBranchId, fetchOpenTransactions]); // eslint-disable-line react-hooks/exhaustive-deps

  // When Amount field changes, validate and re-run FIFO on untouched rows
  const handleAmountChange = (e) => {
    const val = e.target.value;
    setAmountInput(val);
    setSubmitError("");

    if (val === "") {
      setAmountError("");
      setOpenTransactions((prevRows) => applyFIFO(0, prevRows));
      return;
    }

    const parsed = Number(val);
    if (isNaN(parsed)) {
      setAmountError("Enter a valid payment amount.");
      return;
    }
    if (parsed < 0) {
      setAmountError("Negative amounts are not allowed.");
      setOpenTransactions((prevRows) => applyFIFO(0, prevRows));
      return;
    }

    setAmountError("");
    setOpenTransactions((prevRows) => applyFIFO(parsed, prevRows));
  };

  // When a staff member manually edits an Apply field
  const handleRowApplyChange = (rowId, inputVal) => {
    setSubmitError("");
    const trimmed = String(inputVal ?? "").trim();
    const numericVal = trimmed === "" ? 0 : Number(trimmed);

    setOpenTransactions((prevRows) => {
      const nextRows = prevRows.map((r) => {
        if (r.id !== rowId) return r;

        if (isNaN(numericVal)) {
          setRowErrors((prev) => ({
            ...prev,
            [rowId]: `${r.transactionNumber} — enter a valid non-negative amount`
          }));
          return { ...r, appliedText: inputVal, appliedAmount: 0, isManual: true };
        }

        if (numericVal < 0) {
          setRowErrors((prev) => ({
            ...prev,
            [rowId]: `${r.transactionNumber} — negative amounts are not allowed`
          }));
          return { ...r, appliedText: inputVal, appliedAmount: round2(numericVal), isManual: true };
        }

        const safeRounded = round2(numericVal);
        if (safeRounded > round2(r.balanceDue)) {
          setRowErrors((prev) => ({
            ...prev,
            [rowId]: `${r.transactionNumber} — applied amount cannot be more than its balance of ${Number(r.balanceDue).toLocaleString()}`
          }));
        } else {
          setRowErrors((prev) => {
            const next = { ...prev };
            delete next[rowId];
            return next;
          });
        }

        return {
          ...r,
          appliedAmount: safeRounded,
          appliedText: inputVal,
          isManual: true
        };
      });
      return nextRows;
    });
  };

  // Reset to FIFO: clears all manual edits and reapplies pure FIFO
  const handleResetToFIFO = () => {
    setRowErrors({});
    setSubmitError("");
    setOpenTransactions((prevRows) => {
      const cleared = prevRows.map((r) => ({ ...r, isManual: false }));
      return applyFIFO(amountError ? 0 : amountInput, cleared);
    });
  };

  const handleToggleDispute = async (row) => {
    const reason = window.prompt(
      row.disputed
        ? `Clear dispute on ${row.transactionNumber}? Enter the reason:`
        : `Mark ${row.transactionNumber} Disputed/Hold? Enter the reason:`
    );
    if (!reason || !reason.trim()) return;
    setDisputeBusyId(row.id);
    setSubmitError("");
    try {
      if (row.disputed && row.disputeId) {
        await api.clearBillDispute(row.disputeId, reason.trim());
      } else {
        await api.markBillDisputed({
          partyId: Number(selectedPartyId),
          branchId: selectedBranchId ? Number(selectedBranchId) : undefined,
          referenceType: row.referenceType,
          referenceId: row.referenceId,
          referenceNumber: row.transactionNumber,
          reason: reason.trim()
        });
      }
      await fetchOpenTransactions(selectedPartyId, direction, selectedBranchId, amountInput, null);
    } catch (err) {
      setSubmitError(err.message || "Failed to update dispute");
    } finally {
      setDisputeBusyId(null);
    }
  };

  // Calculations for Totals Area
  const rawPaymentNum = Number(amountInput);
  const paymentAmountNum = !isNaN(rawPaymentNum) && rawPaymentNum > 0 ? round2(rawPaymentNum) : 0;

  const totalOutstandingBefore = useMemo(() => {
    return round2(openTransactions.reduce((sum, r) => sum + Number(r.balanceDue || 0), 0));
  }, [openTransactions]);

  const totalApplied = useMemo(() => {
    return round2(openTransactions.reduce((sum, r) => sum + Number(r.appliedAmount || 0), 0));
  }, [openTransactions]);

  const unappliedAmount = round2(Math.max(0, paymentAmountNum - totalApplied));
  const totalOutstandingAfter = round2(Math.max(0, totalOutstandingBefore - totalApplied));
  const exceedsPaymentAmount = paymentAmountNum > 0 && totalApplied > paymentAmountNum;
  const hasNegativeApply = openTransactions.some((r) => Number(r.appliedAmount || 0) < 0);
  const hasRowErrors = Object.keys(rowErrors).length > 0;

  const appliedCount = useMemo(() => {
    return openTransactions.filter((r) => Number(r.appliedAmount || 0) > 0).length;
  }, [openTransactions]);

  // Plain words confirmation summary
  const confirmationText = useMemo(() => {
    if (paymentAmountNum <= 0 || amountError || exceedsPaymentAmount || hasNegativeApply || hasRowErrors) return "";
    const isCustomer = direction === "in";
    const verb = isCustomer ? (isUrdu ? "وصول ہوگی" : "will be received") : (isUrdu ? "ادا ہوگی" : "will be paid");
    const formattedAmount = paymentAmountNum.toLocaleString();
    const formattedApplied = totalApplied.toLocaleString();
    const formattedAdvance = unappliedAmount.toLocaleString();

    if (unappliedAmount > 0 && appliedCount > 0) {
      return `${formattedAmount} ${verb}: ${formattedApplied} applied to ${appliedCount} transaction${appliedCount > 1 ? "s" : ""}, ${formattedAdvance} kept as advance.`;
    }
    if (unappliedAmount > 0 && appliedCount === 0) {
      return `${formattedAmount} ${verb} and kept as advance on-account balance.`;
    }
    return `${formattedAmount} ${verb} and fully applied to ${appliedCount} transaction${appliedCount > 1 ? "s" : ""}.`;
  }, [paymentAmountNum, totalApplied, unappliedAmount, appliedCount, direction, isUrdu, amountError, exceedsPaymentAmount, hasNegativeApply, hasRowErrors]);

  // Form submission
  const handleSavePayment = async (e) => {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    setSubmitError("");

    if (!selectedPartyId) {
      setSubmitError("Please select a party.");
      return;
    }
    if (amountError || rawPaymentNum < 0) {
      setSubmitError(amountError || "Negative amounts are not allowed.");
      return;
    }
    if (paymentAmountNum <= 0) {
      setSubmitError("Payment Amount must be greater than zero.");
      return;
    }
    if (!paymentDate) {
      setSubmitError("Payment Date is required.");
      return;
    }
    if (paymentDate > todayStr) {
      setSubmitError("Payment Date cannot be in the future.");
      return;
    }
    if (hasNegativeApply) {
      setSubmitError("Negative applied amounts are not allowed.");
      return;
    }
    if (totalApplied > paymentAmountNum) {
      setSubmitError(`Total Applied (${totalApplied.toLocaleString()}) cannot exceed the Payment Amount (${paymentAmountNum.toLocaleString()}).`);
      return;
    }

    for (const r of openTransactions) {
      const val = Number(r.appliedAmount || 0);
      if (val < 0) {
        setSubmitError(`${r.transactionNumber} — negative amounts are not allowed`);
        return;
      }
      if (round2(val) > round2(r.balanceDue || 0)) {
        setSubmitError(`${r.transactionNumber} — applied amount cannot be more than its balance of ${Number(r.balanceDue).toLocaleString()}`);
        return;
      }
    }

    if (unappliedAmount > 0 && !confirmAdvance) {
      setSubmitError(`Unallocated amount is PKR ${unappliedAmount.toLocaleString()}. Allocate it, reduce the amount, or tick Confirm Advance.`);
      return;
    }
    if ((paymentMethod === "bank_transfer" || paymentMethod === "cheque") && !referenceNumber.trim()) {
      setSubmitError("Reference Number is required for Bank Transfer and Cheque.");
      return;
    }
    if (hasRowErrors) {
      const firstErr = Object.values(rowErrors)[0];
      setSubmitError(firstErr || "Please fix allocation errors before saving.");
      return;
    }

    const allocationsPayload = openTransactions
      .filter((r) => Number(r.appliedAmount || 0) > 0)
      .map((r) => ({
        referenceType: r.referenceType,
        referenceId: r.referenceId,
        referenceNumber: r.transactionNumber,
        appliedAmount: round2(r.appliedAmount)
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
        referenceNumber: referenceNumber.trim() || undefined,
        notes: notes.trim(),
        branchId: selectedBranchId ? Number(selectedBranchId) : partyInfo?.branchId || undefined,
        allocations: allocationsPayload,
        confirmAdvance,
        idempotencyKey: idempotencyKeyRef.current || undefined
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

  const saveBlocked =
    isSubmitting ||
    (unappliedAmount > 0 && !confirmAdvance) ||
    !selectedPartyId ||
    paymentAmountNum <= 0 ||
    Boolean(amountError) ||
    exceedsPaymentAmount ||
    hasNegativeApply ||
    hasRowErrors;

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ zIndex: 1100 }}>
      <div
        className="modal-dialog party-payment-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-header" style={{ padding: "0.75rem 1.25rem", borderBottom: "1px solid var(--border)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0 }}>
            <span style={{ fontSize: "1.35rem" }}>{isCustomerPayment ? <Download size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> : <Upload size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}</span>
            <div style={{ minWidth: 0 }}>
              <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600 }}>{titleText}</h3>
              <span className="muted small">
                {isCustomerPayment
                  ? "Record incoming payment against credit sales with FIFO allocation"
                  : "Record outgoing payment against credit purchases with FIFO allocation"}
              </span>
            </div>
          </div>
          <button aria-label="Close" type="button" className="close-btn" onClick={onClose} title="Close">
            <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
          </button>
        </div>

        {/* Scrollable Modal Body */}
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
          {submitError && (
            <div className="alert danger" role="alert" style={{ padding: "0.5rem 0.75rem", fontSize: "0.85rem", margin: 0 }}>
              <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> {submitError}
            </div>
          )}

          {/* Section 1: Top Fields in Exact Order (Party, Date, Amount, Account, Payment Method, Notes) */}
          <div
            className="payment-top-fields"
            style={{
              background: "var(--surface-sunken)",
              padding: "0.75rem",
              borderRadius: "0.625rem",
              border: "1px solid var(--border)"
            }}
          >
            {/* 0. Payment Number (generated on save) */}
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Payment Number
              </label>
              <input
                type="text"
                readOnly
                disabled
                value="(Auto-generated on save)"
                style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.84rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box", opacity: 0.75 }}
              />
            </div>

            {/* 1. Party */}
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                {isCustomerPayment ? "Customer" : "Supplier"} *
              </label>
              <SearchableSelect
                name="partyId"
                options={partyOptions}
                value={selectedPartyId}
                onChange={(e) => {
                  const val = e && typeof e === "object" && e.target ? e.target.value : e;
                  const nextId = val ? String(val) : "";
                  setSelectedPartyId(nextId);
                  setSubmitError("");
                  setRowErrors({});
                  initialTxAppliedRef.current = false;
                  const p = parties.find((item) => String(item.id) === nextId);
                  if (p && !initialDirection) {
                    setDirection(p.party_type === "vendor" ? "out" : "in");
                  }
                }}
                placeholder={isCustomerPayment ? "Select or search customer..." : "Select or search supplier..."}
              />
            </div>

            {/* 2. Payment Date */}
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Payment Date *
              </label>
              <input
                type="date"
                name="paymentDate"
                max={todayStr}
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.88rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box" }}
              />
            </div>

            {/* 3. Branch (Company Admin only; staff derive their own) */}
            {!hideBranchSelection && (
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Branch
              </label>
              <select
                name="branchId"
                value={selectedBranchId}
                onChange={(e) => {
                  setSelectedBranchId(e.target.value);
                  initialTxAppliedRef.current = false;
                }}
                style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.88rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box" }}
              >
                {branches.length === 0 && <option value="">Current Branch</option>}
                {branches.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            )}

            {/* 4. Amount Received / Paid */}
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                {isCustomerPayment ? "Amount Received (PKR) *" : "Amount Paid (PKR) *"}
              </label>
              <input
                type="number"
                name="amount"
                min="1"
                step="1"
                required
                placeholder="0.00"
                value={amountInput}
                onChange={handleAmountChange}
                style={{
                  width: "100%",
                  padding: "0.5rem 0.5rem",
                  fontSize: "0.95rem",
                  fontWeight: 600,
                  borderRadius: "0.5rem",
                  border: amountError ? "1px solid var(--danger)" : "1px solid var(--border)",
                  color: "var(--primary)",
                  boxSizing: "border-box"
                }}
              />
              {amountError && (
                <div role="alert" style={{ color: "var(--danger)", fontSize: "0.75rem", marginTop: "0.25rem" }}>
                  {amountError}
                </div>
              )}
            </div>

            {/* 4. Account (Received In / Paid From) */}
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                {isCustomerPayment ? "Received In" : "Paid From"} *
              </label>
              <select
                name="account"
                value={account}
                onChange={(e) => {
                  setAccount(e.target.value);
                  setPaymentMethod(e.target.value);
                }}
                style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.88rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box" }}
              >
                {ACCOUNT_OPTIONS.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 5. Payment Method */}
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Payment Method
              </label>
              <select
                name="paymentMethod"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.88rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box" }}
              >
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 6. {paymentMethod === "bank_transfer" || paymentMethod === "cheque" ? "Reference Number *" : "Reference Number (Optional)"} */}
            <div style={{ minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                {paymentMethod === "bank_transfer" || paymentMethod === "cheque" ? "Reference Number *" : "Reference Number (Optional)"}
              </label>
              <input
                type="text"
                name="referenceNumber"
                placeholder="Cheque #, IBFT / Trx ID..."
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.85rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box" }}
              />
            </div>

            {/* 7. Received By / Paid By (Read-only) */}
            {currentUserName && (
              <div style={{ minWidth: 0 }}>
                <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                  {isCustomerPayment ? "Received By" : "Paid By"}
                </label>
                <input
                  type="text"
                  readOnly
                  disabled
                  value={currentUserName}
                  style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.85rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box", opacity: 0.8 }}
                />
              </div>
            )}

            {/* 8. Notes */}
            <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
              <label className="muted small" style={{ display: "block", marginBottom: "0.25rem", fontWeight: 600 }}>
                Notes (Optional)
              </label>
              <input
                type="text"
                name="notes"
                placeholder="Bank cheque #, online receipt ID, transfer details..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                style={{ width: "100%", padding: "0.5rem 0.5rem", fontSize: "0.85rem", borderRadius: "0.5rem", border: "1px solid var(--border)", boxSizing: "border-box" }}
              />
            </div>
          </div>

          {/* Section 2: Allocation Table Header & Reset to FIFO */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
            <div>
              <strong style={{ fontSize: "0.95rem" }}>Open Transactions & FIFO Allocation</strong>
              <div className="muted small">
                {openTransactions.length === 0
                  ? "No unpaid transactions with balance due found for this party."
                  : "Suggested oldest-first (FIFO). Edit any Apply cell freely; untouched rows adjust automatically."}
              </div>
            </div>
            {openTransactions.length > 0 && (
              <button
                type="button"
                className="secondary-btn btn-sm"
                onClick={handleResetToFIFO}
                title="Clear manual edits and re-apply pure oldest-first FIFO suggestion"
                style={{ fontSize: "0.78rem", padding: "0.25rem 0.75rem" }}
              >
                Reset to FIFO
              </button>
            )}
          </div>

          {/* Section 3: Allocation Table */}
          <div
            className="table-wrap payment-allocations-table-wrap"
            style={{
              margin: 0,
              maxHeight: "clamp(12rem, 32vh, 22rem)",
              border: "1px solid var(--border)",
              borderRadius: "0.5rem"
            }}
          >
            {loadingOpenTx ? (
              <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                <Hourglass size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Loading open transactions...
              </div>
            ) : openTransactions.length === 0 ? (
              <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                {selectedPartyId
                  ? "No open dues found. Any recorded amount will be kept as advance on account."
                  : "Select a party to view open credit transactions."}
              </div>
            ) : (
              <table className="data-table payment-allocations-table">
                <thead>
                  <tr style={{ background: "var(--surface)", position: "sticky", top: 0, zIndex: 2 }}>
                    <th className="col-tx" style={{ textAlign: "left" }}>{isCustomerPayment ? "Sale #" : "Purchase #"}</th>
                    <th className="col-date" style={{ textAlign: "center" }}>Date</th>
                    <th className="col-total" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Total</th>
                    <th className="col-paid" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Prev. Paid</th>
                    <th className="col-due" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Bal. Before</th>
                    <th className="col-apply" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Apply Now</th>
                    <th className="col-after" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Bal. After</th>
                    <th className="col-status" style={{ textAlign: "center" }}>Status After</th>
                  </tr>
                </thead>
                <tbody>
                  {openTransactions.map((row) => {
                    const hasError = Boolean(rowErrors[row.id]);
                    const isAllocated = Number(row.appliedAmount || 0) > 0;
                    const isInitialSelected =
                      initialTransaction &&
                      initialTransaction.referenceType === row.referenceType &&
                      Number(initialTransaction.referenceId) === Number(row.referenceId);

                    return (
                      <tr
                        key={row.id}
                        data-tx-id={row.id}
                        style={{
                          background: hasError
                            ? "var(--danger-bg)"
                            : row.isManual
                            ? "var(--primary-subtle)"
                            : isAllocated
                            ? "var(--positive-bg)"
                            : "transparent"
                        }}
                      >
                        {/* Transaction Column */}
                        <td className="col-tx">
                          <div className="tx-title">
                            {row.type === "opening_balance" ? (
                              <span style={{ color: "var(--warning)" }}>Opening Balance</span>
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
                              <span style={{ marginLeft: "0.25rem", color: "var(--primary)", fontWeight: 600 }}>
                                (Manual)
                              </span>
                            )}
                            {row.disputed && (
                              <span style={{ marginLeft: "0.25rem", color: "var(--danger)", fontWeight: 600 }}>
                                (Disputed/Hold{row.disputeReason ? `: ${row.disputeReason}` : ""})
                              </span>
                            )}
                            {isInitialSelected && !row.isManual && (
                              <span style={{ marginLeft: "0.25rem", color: "var(--primary)", fontWeight: 600 }}>
                                (Selected)
                              </span>
                            )}
                          </div>
                          {hasError && (
                            <div role="alert" style={{ color: "var(--danger)", fontSize: "0.74rem", marginTop: "0.25rem", fontWeight: 600 }}>
                              {rowErrors[row.id]}
                            </div>
                          )}
                          <button
                            type="button"
                            className="ghost-btn btn-sm"
                            disabled={disputeBusyId === row.id}
                            onClick={() => handleToggleDispute(row)}
                            style={{ fontSize: "0.72rem", padding: "0.15rem 0.5rem", marginTop: "0.25rem" }}
                          >
                            {row.disputed ? "Clear Dispute" : "Mark Disputed"}
                          </button>
                        </td>

                        {/* Date Column */}
                        <td className="col-date" style={{ textAlign: "center" }}>{row.date || "—"}</td>

                        {/* Total Amount */}
                        <td className="col-total" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          PKR {Number(row.totalAmount || 0).toLocaleString()}
                        </td>

                        {/* Already Paid */}
                        <td className="col-paid" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--text-muted)" }}>
                          PKR {Number(row.alreadyPaid || 0).toLocaleString()}
                        </td>

                        {/* Balance Due */}
                        <td className="col-due" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600, color: "var(--danger)" }}>
                          PKR {Number(row.balanceDue || 0).toLocaleString()}
                        </td>

                        {/* Apply Input */}
                        <td className="col-apply" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <input
                            type="number"
                            className="apply-input"
                            aria-label={`Apply for ${row.transactionNumber}`}
                            min="0"
                            max={row.balanceDue}
                            step="1"
                            value={row.appliedText !== undefined ? row.appliedText : String(row.appliedAmount ?? 0)}
                            disabled={Boolean(row.disputed)}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => handleRowApplyChange(row.id, e.target.value)}
                            title={`Apply amount up to ${Number(row.balanceDue).toLocaleString()}`}
                            style={{
                              borderRadius: "0.375rem",
                              border: hasError ? "1px solid var(--danger)" : "1px solid var(--border)",
                              background: row.isManual ? "var(--surface)" : undefined
                            }}
                          />
                        </td>

                        {/* Balance After This Payment */}
                        {(() => {
                          const balAfter = round2(Math.max(0, Number(row.balanceDue || 0) - Number(row.appliedAmount || 0)));
                          const totalPaidAfter = round2(Number(row.alreadyPaid || 0) + Number(row.appliedAmount || 0));
                          const statusAfter =
                            balAfter <= 0 ? "Paid" : totalPaidAfter > 0 ? "Partially Paid" : "Unpaid";
                          return (
                            <>
                              <td className="col-after" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                                PKR {balAfter.toLocaleString()}
                              </td>
                              <td className="col-status" style={{ textAlign: "center" }}>
                                <span
                                  className="badge"
                                  style={{
                                    fontSize: "0.68rem",
                                    background:
                                      statusAfter === "Paid"
                                        ? "var(--positive-bg)"
                                        : statusAfter === "Partially Paid"
                                        ? "var(--warning-bg)"
                                        : "var(--danger-bg)",
                                    color:
                                      statusAfter === "Paid"
                                        ? "var(--positive)"
                                        : statusAfter === "Partially Paid"
                                        ? "var(--warning)"
                                        : "var(--danger)"
                                  }}
                                >
                                  {statusAfter}
                                </span>
                              </td>
                            </>
                          );
                        })()}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Section 4: 5 Live Totals */}
          <div
            className="payment-totals-card"
            style={{
              padding: "0.75rem 1rem",
              background: "var(--surface)",
              border: exceedsPaymentAmount ? "1px solid var(--danger)" : "1px solid var(--border)",
              borderRadius: "0.625rem",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(clamp(7rem, 18%, 11rem), 1fr))",
              gap: "0.75rem",
              textAlign: "center"
            }}
          >
            <div>
              <span className="muted small" style={{ display: "block" }}>Outstanding Before</span>
              <strong style={{ fontSize: "0.98rem" }}>
                PKR {totalOutstandingBefore.toLocaleString()}
              </strong>
            </div>

            <div>
              <span className="muted small" style={{ display: "block" }}>
                {isCustomerPayment ? "Amount Received" : "Amount Paid"}
              </span>
              <strong style={{ fontSize: "0.98rem", color: "var(--primary)" }}>
                PKR {paymentAmountNum.toLocaleString()}
              </strong>
            </div>

            <div>
              <span className="muted small" style={{ display: "block" }}>Total Applied</span>
              <strong style={{ fontSize: "0.98rem", color: exceedsPaymentAmount ? "var(--danger)" : "var(--positive)" }}>
                PKR {totalApplied.toLocaleString()}
              </strong>
            </div>

            <div>
              <span className="muted small" style={{ display: "block" }}>Unapplied Amount</span>
              <strong style={{ fontSize: "0.98rem", color: unappliedAmount > 0 ? "var(--warning)" : "var(--text-muted)" }}>
                PKR {unappliedAmount.toLocaleString()}
              </strong>
            </div>

            <div>
              <span className="muted small" style={{ display: "block" }}>Outstanding After</span>
              <strong style={{ fontSize: "0.98rem", color: totalOutstandingAfter > 0 ? "var(--warning)" : "var(--positive)" }}>
                PKR {totalOutstandingAfter.toLocaleString()}
              </strong>
            </div>
          </div>

          {/* Live Validation Error when Total Applied exceeds Payment Amount */}
          {exceedsPaymentAmount && (
            <div className="alert danger" role="alert" style={{ padding: "0.5rem 0.75rem", fontSize: "0.84rem", margin: 0 }}>
              <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Total Applied (PKR {totalApplied.toLocaleString()}) cannot exceed the Payment Amount (PKR {paymentAmountNum.toLocaleString()}).
            </div>
          )}

          <div className="muted small" aria-label="Status legend">
            Legend: <span style={{ color: "var(--positive)", fontWeight: 600 }}>Paid</span> ·{" "}
            <span style={{ color: "var(--warning)", fontWeight: 600 }}>Partially Paid</span> ·{" "}
            <span style={{ color: "var(--danger)", fontWeight: 600 }}>Disputed/Hold</span> · Reversed vouchers stay visible in history
          </div>

          {unappliedAmount > 0 && paymentAmountNum > 0 && (
            <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", fontSize: "0.85rem" }}>
              <input
                type="checkbox"
                checked={confirmAdvance}
                onChange={(e) => setConfirmAdvance(e.target.checked)}
              />
              Confirm Advance: keep PKR {unappliedAmount.toLocaleString()} as advance on account
            </label>
          )}

          {/* Section 5: Confirmation Banner in Plain Words */}
          {confirmationText && (
            <div
              className="confirmation-summary-banner"
              style={{
                padding: "0.5rem 0.75rem",
                borderRadius: "0.5rem",
                background: "var(--positive-bg)",
                border: "1px solid var(--positive-border)",
                fontSize: "0.85rem",
                lineHeight: 1.45,
                color: "var(--text)"
              }}
            >
              <Info size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> <strong>Summary:</strong> {confirmationText}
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
            gap: "0.75rem",
            flexWrap: "wrap"
          }}
        >
          <button type="button" className="ghost-btn" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={handleSavePayment}
            disabled={saveBlocked}
            title={
              exceedsPaymentAmount
                ? "Total applied exceeds payment amount"
                : hasRowErrors || hasNegativeApply
                ? "Fix allocation errors before saving"
                : paymentAmountNum <= 0
                ? "Enter payment amount"
                : "Save payment and apply allocations"
            }
            style={{ minWidth: "8.75rem", fontWeight: 600 }}
          >
            {isSubmitting ? "Saving..." : "Save Payment"}
          </button>
        </div>
      </div>
    </div>
  );
}

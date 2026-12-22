// Pure allocation logic for later credit payments (client payment allocation).
// Kept free of database access so the owner scenarios can be unit-tested
// without MySQL. The payments route uses the same rules server-side.

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function isWholeRupees(n) {
  const v = Number(n);
  return Number.isFinite(v) && Math.abs(v - Math.round(v)) < 1e-9;
}

// FIFO suggestion: fill oldest open bills first, skip disputed bills, and
// never overwrite a manually edited row. Untouched rows share whatever
// remains after manual rows, in row order (oldest first).
export function suggestAllocations(rows, voucherAmount) {
  const total = round2(Math.max(0, Number(voucherAmount) || 0));
  let manualSum = 0;
  for (const r of rows) {
    if (r.isManual && !r.disputed) {
      manualSum = round2(manualSum + Math.max(0, Number(r.appliedAmount || 0)));
    }
  }
  let remaining = round2(Math.max(0, total - manualSum));
  return rows.map((row) => {
    if (row.disputed) {
      return { ...row, appliedAmount: 0 };
    }
    if (row.isManual) {
      return row;
    }
    const alloc = round2(Math.min(Number(row.balanceDue || 0), remaining));
    remaining = round2(Math.max(0, remaining - alloc));
    return { ...row, appliedAmount: alloc };
  });
}

// Validate a voucher before saving. Returns a list of error strings;
// an empty list means the voucher may be saved. Collects every error.
export function validateVoucher({ amount, allocations = [], confirmAdvance = false, paymentMethod = "cash", referenceNumber = "" }) {
  const errors = [];
  const voucherAmount = Number(amount);
  if (!Number.isFinite(voucherAmount) || voucherAmount <= 0) {
    errors.push("Payment amount must be greater than zero");
  } else if (!isWholeRupees(voucherAmount)) {
    errors.push("Payment amount must be in whole rupees");
  }
  if (["bank_transfer", "cheque"].includes(String(paymentMethod)) && !String(referenceNumber || "").trim()) {
    errors.push("Reference number is required for Bank Transfer and Cheque payments");
  }

  let totalApplied = 0;
  for (const item of allocations) {
    const applied = Number(item.appliedAmount ?? item.amount ?? 0);
    const name = item.referenceNumber || item.transactionNumber || "Bill";
    if (!Number.isFinite(applied) || applied < 0) {
      errors.push(`${name} — negative applied amounts are not allowed`);
      continue;
    }
    if (!isWholeRupees(applied)) {
      errors.push(`${name} — applied amount must be in whole rupees`);
    }
    if (item.disputed && applied > 0) {
      errors.push(`${name} — this bill is Disputed/Hold and cannot be allocated until the dispute is cleared`);
    }
    if (item.balanceDue != null && round2(applied) > round2(item.balanceDue)) {
      errors.push(`${name} — applied amount (${applied}) cannot be more than its balance of ${round2(item.balanceDue)}`);
    }
    totalApplied = round2(totalApplied + applied);
  }

  if (Number.isFinite(voucherAmount) && totalApplied > round2(voucherAmount)) {
    errors.push(`Total applied amount (${totalApplied}) cannot exceed the Payment Amount (${round2(voucherAmount)})`);
  }

  const advanceAmount = round2(Math.max(0, round2(voucherAmount || 0) - totalApplied));
  if (advanceAmount > 0 && confirmAdvance !== true) {
    errors.push(
      `Unallocated amount is Rs ${advanceAmount}. Allocate it, reduce the voucher amount, or confirm it as Advance before saving`
    );
  }

  return { errors, totalApplied, advanceAmount };
}

// Apply a voucher's allocations to bill balances (pure, for tests/preview).
export function applyAllocations(bills, allocations) {
  const byKey = new Map(allocations.map((a) => [`${a.referenceType}:${a.referenceId}`, round2(a.appliedAmount)]));
  return bills.map((bill) => {
    const applied = byKey.get(`${bill.referenceType}:${bill.referenceId}`) || 0;
    const paidAmount = round2(Number(bill.alreadyPaid || 0) + applied);
    const balanceAmount = round2(Math.max(0, Number(bill.totalAmount || 0) - paidAmount));
    return {
      ...bill,
      appliedAmount: applied,
      paidAmount,
      balanceAmount,
      status: balanceAmount <= 0 ? "Paid" : paidAmount > 0 ? "Partially Paid" : "Unpaid"
    };
  });
}

// Reverse a voucher's allocations (pure): every bill returns to the paid
// amount and balance it had immediately before the voucher.
export function reverseAllocations(billsAfter, allocations) {
  const byKey = new Map(allocations.map((a) => [`${a.referenceType}:${a.referenceId}`, round2(a.appliedAmount)]));
  return billsAfter.map((bill) => {
    const applied = byKey.get(`${bill.referenceType}:${bill.referenceId}`) || 0;
    const paidAmount = round2(Math.max(0, Number(bill.paidAmount || 0) - applied));
    const balanceAmount = round2(Math.max(0, Number(bill.totalAmount || 0) - paidAmount));
    return {
      ...bill,
      appliedAmount: 0,
      paidAmount,
      balanceAmount,
      status: balanceAmount <= 0 ? "Paid" : paidAmount > 0 ? "Partially Paid" : "Unpaid"
    };
  });
}

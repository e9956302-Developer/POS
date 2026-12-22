import test from "node:test";
import assert from "node:assert/strict";
import {
  suggestAllocations,
  validateVoucher,
  applyAllocations,
  reverseAllocations
} from "../src/services/paymentAllocation.js";

test("owner scenario: Rs5,000 clears B1 2,000 + B3 3,000, disputed B2 2,000 skipped", () => {
  const bills = [
    { referenceType: "sale", referenceId: 1, transactionNumber: "B1", totalAmount: 2000, alreadyPaid: 0, balanceDue: 2000 },
    { referenceType: "sale", referenceId: 2, transactionNumber: "B2", totalAmount: 2000, alreadyPaid: 0, balanceDue: 2000, disputed: true },
    { referenceType: "sale", referenceId: 3, transactionNumber: "B3", totalAmount: 3000, alreadyPaid: 0, balanceDue: 3000 }
  ];
  const suggested = suggestAllocations(bills, 5000);
  assert.deepEqual(suggested.map((r) => r.appliedAmount), [2000, 0, 3000]);

  const { errors, totalApplied, advanceAmount } = validateVoucher({
    amount: 5000,
    allocations: suggested.map((r) => ({ ...r, referenceNumber: r.transactionNumber }))
  });
  assert.deepEqual(errors, []);
  assert.equal(totalApplied, 5000);
  assert.equal(advanceAmount, 0);

  const after = applyAllocations(bills, suggested);
  assert.equal(after[0].balanceAmount, 0);
  assert.equal(after[0].status, "Paid");
  assert.equal(after[1].balanceAmount, 2000);
  assert.equal(after[2].balanceAmount, 0);
  assert.equal(after[2].status, "Paid");
});

test("worked example: Rs100,000 voucher allocated 60,000 / 40,000, reversal restores", () => {
  const bills = [
    { referenceType: "sale", referenceId: 1, transactionNumber: "Sale 1", totalAmount: 75000, alreadyPaid: 15000, balanceDue: 60000 },
    { referenceType: "sale", referenceId: 2, transactionNumber: "Sale 2", totalAmount: 50000, alreadyPaid: 0, balanceDue: 50000 }
  ];
  const suggested = suggestAllocations(bills, 100000);
  assert.deepEqual(suggested.map((r) => r.appliedAmount), [60000, 40000]);

  const after = applyAllocations(bills, suggested);
  assert.equal(after[0].paidAmount, 75000);
  assert.equal(after[0].balanceAmount, 0);
  assert.equal(after[0].status, "Paid");
  assert.equal(after[1].paidAmount, 40000);
  assert.equal(after[1].balanceAmount, 10000);
  assert.equal(after[1].status, "Partially Paid");

  const restored = reverseAllocations(after, suggested);
  assert.equal(restored[0].paidAmount, 15000);
  assert.equal(restored[0].balanceAmount, 60000);
  assert.equal(restored[1].paidAmount, 0);
  assert.equal(restored[1].balanceAmount, 50000);
});

test("FIFO suggestion: dues 100 + 200, voucher 150 suggests 100 / 50; manual edit wins", () => {
  const bills = [
    { referenceType: "sale", referenceId: 1, balanceDue: 100 },
    { referenceType: "sale", referenceId: 2, balanceDue: 200 }
  ];
  assert.deepEqual(suggestAllocations(bills, 150).map((r) => r.appliedAmount), [100, 50]);

  const manual = [
    { referenceType: "sale", referenceId: 1, balanceDue: 100, appliedAmount: 50, isManual: true },
    { referenceType: "sale", referenceId: 2, balanceDue: 200 }
  ];
  assert.deepEqual(suggestAllocations(manual, 150).map((r) => r.appliedAmount), [50, 100]);
});

test("over-allocation and disputed allocation are blocked, naming the bill", () => {
  const over = validateVoucher({
    amount: 5000,
    allocations: [{ referenceType: "sale", referenceId: 1, referenceNumber: "B1", appliedAmount: 3000, balanceDue: 2000 }],
    confirmAdvance: true
  });
  assert.match(over.errors.join(" "), /B1.*cannot be more than its balance of 2000/);

  const disputed = validateVoucher({
    amount: 2000,
    allocations: [{ referenceType: "sale", referenceId: 2, referenceNumber: "B2", appliedAmount: 2000, balanceDue: 2000, disputed: true }]
  });
  assert.match(disputed.errors.join(" "), /B2.*Disputed\/Hold/);
});

test("unallocated amount blocks save until confirmed as advance", () => {
  const alloc = [{ referenceType: "sale", referenceId: 1, referenceNumber: "Sale 1", appliedAmount: 90000, balanceDue: 90000 }];
  const blocked = validateVoucher({ amount: 100000, allocations: alloc });
  assert.match(blocked.errors.join(" "), /Unallocated amount is Rs 10000/);
  assert.equal(blocked.advanceAmount, 10000);

  const confirmed = validateVoucher({ amount: 100000, allocations: alloc, confirmAdvance: true });
  assert.deepEqual(confirmed.errors, []);
  assert.equal(confirmed.advanceAmount, 10000);
});

test("whole rupees and bank/cheque reference are enforced", () => {
  const decimal = validateVoucher({ amount: 100.5, allocations: [], confirmAdvance: true });
  assert.match(decimal.errors.join(" "), /whole rupees/);

  const noRef = validateVoucher({
    amount: 1000,
    allocations: [{ referenceType: "sale", referenceId: 1, referenceNumber: "B1", appliedAmount: 1000, balanceDue: 1000 }],
    paymentMethod: "bank_transfer",
    referenceNumber: ""
  });
  assert.match(noRef.errors.join(" "), /Reference number is required/);
});

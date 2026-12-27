import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dividendStatusLabel, dividendHistoryTotals } from "../src/utils/dividends.js";

// Partner dividend fix (owner-approved audit, 28 Dec 2026): exact case
// declared PKR 145,170 (70% = 101,619 / 30% = 43,551), Shamsher paid
// 30,000 partial. Screen defects: open detail frozen at Paid 0/Unpaid,
// history TOTAL 175,170 adding Declared + Paid, no previous balance,
// raw status labels.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const panel = readFileSync(resolve(frontendRoot, "src/components/PartnerDividendsPanel.jsx"), "utf8");
const payoutModal = readFileSync(resolve(frontendRoot, "src/components/PartnerDividendPayoutModal.jsx"), "utf8");

test("history totals split Declared and Paid, never 175,170", () => {
  const totals = dividendHistoryTotals([
    { event_type: "dividend_declared", amount: 145170 },
    { event_type: "dividend_paid_partial", amount: 30000 }
  ]);
  assert.deepEqual(totals, [
    { key: "declared", label: "Declared", total: 145170, count: 1 },
    { key: "paid", label: "Paid", total: 30000, count: 1 }
  ]);
  assert.ok(!totals.some((bucket) => bucket.total === 175170));
});

test("history totals bucket full+partial paid and reversals separately", () => {
  const totals = dividendHistoryTotals([
    { event_type: "dividend_declared", amount: 145170 },
    { event_type: "dividend_paid_partial", amount: 30000 },
    { event_type: "dividend_paid_full", amount: 13551 },
    { event_type: "payout_reversed", amount: 30000 },
    { event_type: "declaration_reversed", amount: 5000 },
    { event_type: "loss_allocated", amount: 2000 }
  ]);
  const byKey = Object.fromEntries(totals.map((bucket) => [bucket.key, bucket.total]));
  assert.deepEqual(byKey, {
    declared: 145170,
    paid: 43551,
    reversed: 35000,
    loss_allocated: 2000
  });
});

test("human status labels, no raw snake_case", () => {
  assert.equal(dividendStatusLabel("unpaid"), "Unpaid");
  assert.equal(dividendStatusLabel("partially_paid"), "Partially Paid");
  assert.equal(dividendStatusLabel("paid"), "Paid");
  assert.equal(dividendStatusLabel("open"), "Open");
  assert.equal(dividendStatusLabel("partially_disbursed"), "Partially Disbursed");
  assert.equal(dividendStatusLabel("fully_disbursed"), "Fully Disbursed");
  assert.equal(dividendStatusLabel("reversed"), "Reversed");
  assert.equal(dividendStatusLabel("some_new_status"), "Some New Status");
  assert.equal(dividendStatusLabel(""), "");
  assert.doesNotMatch(panel, /replaceAll\("_", " "\)/);
  assert.doesNotMatch(payoutModal, /replaceAll\("_", " "\)/);
  assert.match(panel, /dividendStatusLabel\(declarationDetail\.declaration\?\.status\)/);
});

test("open detail refreshes after every mutation via reloadData", () => {
  assert.match(panel, /async function refreshOpenDetails\(\)/);
  assert.match(panel, /api\.dividendDeclarationDetail\(declarationDetail\.declaration\.id\)/);
  assert.match(panel, /api\.dividendHistoryEvent\(eventDetail\.event\.id\)/);
  assert.match(panel, /api\.partnerDividendHistory\(partner\.id\)/);
  // reloadData is the shared post-mutation path: payout success,
  // legacy resolve/reverse, declaration create/reverse all call it.
  assert.match(panel, /await onRefresh\?\.\(\);\s*\n\s*await refreshOpenDetails\(\);/);
  assert.match(panel, /async function handlePayoutSuccess\(partner, result\) \{\s*\n\s*await reloadData\(\);/);
});

test("declaration detail shows Previous Remaining and Total Remaining Payable", () => {
  assert.match(panel, /<th className="num-cell">Previous Remaining<\/th>/);
  assert.match(panel, /<th className="num-cell">Total Remaining Payable<\/th>/);
  assert.match(panel, /money\(line\.previous_remaining\)/);
  assert.match(panel, /money\(line\.total_remaining_payable \?\? line\.remaining_payable\)/);
  assert.match(panel, /PreviousRemaining: Number\(line\.previous_remaining \|\| 0\)/);
  assert.match(panel, /TotalRemainingPayable:/);
});

test("history footer/banner/CSV use split totals, no combined reduce", () => {
  assert.match(panel, /const historyTotals = dividendHistoryTotals\(history\);/);
  assert.doesNotMatch(panel, /history\.reduce\(\(sum, event\) => sum \+ Number\(event\.amount/);
  assert.match(panel, /TOTAL \(\$\{history\.length\} records\) — /);
  assert.match(panel, /Event: `TOTAL — \$\{bucket\.label\}/);
});

test("payout modal labels previous balance and splits remaining", () => {
  assert.match(payoutModal, /Previous Remaining Balance \(older declarations\)/);
  assert.match(payoutModal, /Latest Declaration Remaining/);
  assert.match(payoutModal, /Total Remaining Payable/);
  assert.match(payoutModal, /Previous balance/);
  assert.match(payoutModal, /dividendStatusLabel\(l\.status\)/);
});

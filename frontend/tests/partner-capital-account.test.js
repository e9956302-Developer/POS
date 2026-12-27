import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { accountLabel } from "../src/utils/accountLabel.js";

// Partner capital account fix (owner-approved plan, 28 Dec 2026):
// Capital In (Bank) and Capital In (Cash) both landed under the Cash
// head because the form had two selectors for one account and changing
// Payment Channel never updated Received In. One selector only now, in
// partner capital/drawing, dividend payout and party payment; ledger
// and voucher display the account actually used.

const testDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(root, rel), "utf8");
const partnerModal = read("src/components/PartnerTransactionModal.jsx");
const dividendModal = read("src/components/PartnerDividendPayoutModal.jsx");
const partyModal = read("src/components/PartyPaymentModal.jsx");
const voucher = read("src/components/PartnerVoucherModal.jsx");
const partyLedger = read("src/components/PartyLedgerModal.jsx");
const paymentDetail = read("src/components/PaymentDetailModal.jsx");

test("one account selector in partner, dividend and party payment forms", () => {
  for (const [name, src] of [
    ["partner", partnerModal],
    ["dividend", dividendModal],
    ["party", partyModal]
  ]) {
    assert.doesNotMatch(src, /Payment Channel/, name);
    assert.doesNotMatch(src, /const \[paymentMethod, setPaymentMethod\]/, name);
    assert.match(src, /paymentMethod: account/, name);
  }
  assert.match(partnerModal, /Received In \(Account\)/);
  assert.match(partnerModal, /Paid From \(Account\)/);
  assert.match(dividendModal, /Paid From \(Account\)/);
  assert.match(partyModal, /Received In/);
  assert.match(partyModal, /Paid From/);
  // Reference-number rule follows the one account selector.
  assert.match(partyModal, /account === "bank_transfer" \|\| account === "cheque"/);
});

test("ledger and voucher display the account actually used", () => {
  assert.match(partnerModal, /accountLabel\(tx\.account \|\| tx\.payment_method\)/);
  assert.doesNotMatch(partnerModal, /\{tx\.payment_method\}/);
  assert.match(voucher, /accountLabel\(voucherInfo\.account \|\| voucherInfo\.payment_method\)/);
  assert.doesNotMatch(voucher, /Payment Method:/);
  assert.match(partyLedger, /accountLabel\(row\.account \|\| row\.paymentMethod\)/);
  assert.match(paymentDetail, /accountLabel\(payment\.account \|\| payment\.paymentMethod\)/);
  assert.doesNotMatch(paymentDetail, /Payment Method/);
});

test("account labels canonicalise legacy aliases", () => {
  assert.equal(accountLabel("cash"), "Cash");
  assert.equal(accountLabel("bank_transfer"), "Bank");
  assert.equal(accountLabel("bank"), "Bank");
  assert.equal(accountLabel("mobile_wallet"), "Mobile Wallet");
  assert.equal(accountLabel("online"), "Mobile Wallet");
  assert.equal(accountLabel("wallet"), "Mobile Wallet");
  assert.equal(accountLabel("cheque"), "Cheque");
  assert.equal(accountLabel(null), "Cash");
});

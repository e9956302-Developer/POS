import { badRequest } from "./http.js";

// One money movement has ONE account. `account` (Received In / Paid From)
// and `paymentMethod` are two names for that same account in older API
// payloads; they must never disagree, otherwise the ledger can say Bank
// while the Balance Sheet buckets the amount under Cash (the partner
// capital defect, 28 Dec 2026). Every writer that stores both fields
// resolves them through here so the stored pair is always identical and
// canonical: cash | bank_transfer | mobile_wallet | cheque.

export const ACCOUNT_METHOD_VALUES = ["cash", "bank_transfer", "mobile_wallet", "cheque"];

const ACCOUNT_LABELS = {
  cash: "Cash",
  bank_transfer: "Bank Transfer",
  mobile_wallet: "Mobile Wallet",
  cheque: "Cheque",
  card: "Card",
  other: "Other"
};

export function accountMethodLabel(value) {
  const normalized = normalizeAccountMethod(value);
  return ACCOUNT_LABELS[normalized] || String(value || "Cash");
}

// Returns the canonical account, or null when the caller supplied nothing
// (undefined / null / blank) so the other field can supply the value.
export function normalizeAccountMethod(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const value = String(raw).trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (value === "bank") return "bank_transfer";
  if (value === "wallet" || value === "online" || value === "easypaisa" || value === "jazzcash") {
    return "mobile_wallet";
  }
  return value;
}

// Resolve a possibly-partial { account, paymentMethod } pair into the one
// canonical account, stored in both columns. A missing field is derived
// from the supplied one (bank method with no account lands in Bank, never
// silently in Cash); both missing falls back to cash; a genuine mismatch
// is rejected with a plain error instead of silently choosing one side.
export function resolveAccountMethod({ account, paymentMethod } = {}, { allowed = ACCOUNT_METHOD_VALUES } = {}) {
  const normalizedAccount = normalizeAccountMethod(account);
  const normalizedMethod = normalizeAccountMethod(paymentMethod);

  if (normalizedAccount && normalizedMethod && normalizedAccount !== normalizedMethod) {
    throw badRequest(
      `Account (${accountMethodLabel(normalizedAccount)}) and Payment Method (${accountMethodLabel(normalizedMethod)}) do not match. Select the same account for both.`
    );
  }

  const resolved = normalizedAccount || normalizedMethod || "cash";
  if (!allowed.includes(resolved)) {
    throw badRequest(
      `Unsupported account/payment method "${account ?? paymentMethod}". Use one of: ${allowed.join(", ")}.`
    );
  }
  return { account: resolved, paymentMethod: resolved };
}

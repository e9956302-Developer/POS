// Human label for the one account a money movement used. Legacy aliases
// (bank / wallet / online / easypaisa) display as the canonical account so
// ledger, voucher and Balance Sheet always name the same head.
const ACCOUNT_LABELS = {
  cash: "Cash",
  bank: "Bank",
  bank_transfer: "Bank",
  mobile_wallet: "Mobile Wallet",
  wallet: "Mobile Wallet",
  online: "Mobile Wallet",
  easypaisa: "Mobile Wallet",
  jazzcash: "Mobile Wallet",
  cheque: "Cheque",
  card: "Card",
  other: "Other",
  advance: "Advance"
};

export function accountLabel(value) {
  const key = String(value || "cash").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return ACCOUNT_LABELS[key] || key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

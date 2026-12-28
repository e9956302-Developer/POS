// Partner dividend display helpers (owner-approved fix, 28 Dec 2026).
// Human status labels everywhere (never raw snake_case), and history
// totals split by event kind: Declared and Paid are different event
// types and must never be added into one TOTAL.

const STATUS_LABELS = {
  unpaid: "Unpaid",
  partially_paid: "Partially Paid",
  paid: "Paid",
  open: "Open",
  partially_disbursed: "Partially Disbursed",
  fully_disbursed: "Fully Disbursed",
  reversed: "Reversed",
  loss_allocated: "Loss Allocated",
  dividend_declared: "Dividend Declared",
  dividend_paid_full: "Dividend Paid (Full)",
  dividend_paid_partial: "Dividend Paid (Partial)",
  payout_reversed: "Payout Reversed",
  declaration_reversed: "Declaration Reversed",
  legacy_resolved: "Legacy Resolved",
  legacy_reversed: "Legacy Payout Reversed",
  payable_adjustment: "Payable Adjustment"
};

export function dividendStatusLabel(status) {
  const key = String(status || "").trim();
  if (!key) return "";
  if (STATUS_LABELS[key]) return STATUS_LABELS[key];
  return key
    .replaceAll("_", " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const HISTORY_BUCKETS = [
  { key: "declared", label: "Declared", types: ["dividend_declared"] },
  { key: "paid", label: "Paid", types: ["dividend_paid_full", "dividend_paid_partial"] },
  { key: "reversed", label: "Reversed", types: ["payout_reversed", "declaration_reversed", "legacy_reversed"] },
  { key: "loss_allocated", label: "Loss Allocated", types: ["loss_allocated"] },
  { key: "legacy_resolved", label: "Legacy Resolved", types: ["legacy_resolved"] },
  { key: "payable_adjustment", label: "Payable Adjustment", types: ["payable_adjustment"] }
];

// Totals for the filtered history set, one bucket per event kind.
// Only kinds present in the set are returned, in fixed order; unknown
// event types get their own bucket so nothing is silently merged.
export function dividendHistoryTotals(events) {
  const buckets = new Map();
  for (const event of events || []) {
    const type = String(event?.event_type || "");
    const known = HISTORY_BUCKETS.find((bucket) => bucket.types.includes(type));
    const key = known ? known.key : type || "other";
    const label = known ? known.label : dividendStatusLabel(type) || "Other";
    const row = buckets.get(key) || { key, label, total: 0, count: 0 };
    row.total = Math.round((row.total + Number(event?.amount || 0)) * 100) / 100;
    row.count += 1;
    buckets.set(key, row);
  }
  const order = HISTORY_BUCKETS.map((bucket) => bucket.key);
  return [...buckets.values()].sort((a, b) => {
    const ai = order.indexOf(a.key);
    const bi = order.indexOf(b.key);
    return (ai === -1 ? order.length : ai) - (bi === -1 ? order.length : bi);
  });
}

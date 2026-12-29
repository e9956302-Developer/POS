import { query } from "../db/pool.js";

// Shared cash/bank account flows (Ledgers Batch 2, 28 Dec 2026).
//
// ONE definition of what moves money in/out of an account, used by the
// Balance Sheet, its drill-down, getAccountBalance (dividend payout /
// capital availability) and the Cash/Bank Ledgers, so the figures can
// never disagree:
// - account opening balances (per account, dated)
// - payments in/out, excluding reversed, advance applications and
//   payments against voided sale/purchase documents
// - expenses out (including salary-payment expenses), excluding deleted
// - partner transactions in/out, excluding reversed
// - employee salary advances granted (cash out; pending or deducted —
//   deducted ones return through the net salary expense)
// - repair advances received (cash in) and delivered-ticket refunds
//   (cash out), excluding cancelled tickets
// Account normalisation: bank -> bank_transfer, wallet/online ->
// mobile_wallet, missing -> cash; account column wins over payment_method.

export const ACCOUNT_KEYS = [
  "cash", "bank_transfer", "mobile_wallet", "cheque", "card", "other"
];

export const ACCOUNT_LABELS = {
  cash: "Cash", bank_transfer: "Bank", mobile_wallet: "Mobile wallet",
  cheque: "Cheque", card: "Card", other: "Other"
};

export function normalizeAccount(raw) {
  const value = String(raw || "cash").trim().toLowerCase();
  if (value === "bank") return "bank_transfer";
  if (value === "wallet" || value === "online") return "mobile_wallet";
  return value || "cash";
}

export function accountExpr(alias) {
  return `CASE LOWER(COALESCE(${alias}.account, ${alias}.payment_method, 'cash'))
            WHEN 'bank' THEN 'bank_transfer'
            WHEN 'wallet' THEN 'mobile_wallet'
            WHEN 'online' THEN 'mobile_wallet'
            ELSE LOWER(COALESCE(${alias}.account, ${alias}.payment_method, 'cash')) END`;
}

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const dateOnly = (value) => {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

const PARTNER_TX_LABELS = {
  capital_injection: "Capital In",
  capital_withdrawal: "Capital Withdrawn",
  drawing: "Drawing",
  dividend_payout: "Dividend Paid"
};

// Every dated money movement for a business (one branch or all), as
// signed rows: positive = money into the account, negative = out.
// `asOf` (YYYY-MM-DD) keeps movements dated on/before it, exactly like
// the Balance Sheet; null returns all movements (ledger previous
// balance is derived from the dates, not from a second query).
export async function getAccountFlowRows(businessId, branchId = null, { asOf = null, conn = null } = {}) {
  const exec = conn
    ? async (sql, params) => {
        const [rows] = await conn.execute(sql, params);
        return rows;
      }
    : (sql, params) => query(sql, params);
  const oneBranch = branchId !== null && branchId !== undefined && branchId !== "all";
  const params = { businessId };
  if (oneBranch) params.branchId = Number(branchId);
  if (asOf) params.asOf = asOf;
  const bc = (alias) => (oneBranch ? `AND ${alias}.branch_id = :branchId` : "");
  const dc = (column) => (asOf ? `AND ${column} <= :asOf` : "");

  const [openings, payments, expenses, partner, advances, repairs] = await Promise.all([
    exec(
      `SELECT aob.id, aob.account, aob.opening_amount, aob.balance_date, aob.notes,
              aob.branch_id, b.name AS branch_name
       FROM account_opening_balances aob
       JOIN branches b ON b.id = aob.branch_id
       WHERE aob.business_id = :businessId ${bc("aob")} ${dc("aob.balance_date")}
       ORDER BY aob.balance_date ASC, aob.id ASC`, params),
    exec(
      `SELECT p.id, p.payment_number, p.reference_type, p.reference_id, p.direction,
              p.amount, p.advance_amount, p.payment_date, p.notes,
              ${accountExpr("p")} AS account, p.branch_id, b.name AS branch_name,
              pt.name AS party_name,
              so.invoice_number AS sale_invoice_number,
              po.invoice_number AS purchase_invoice_number
       FROM payments p
       JOIN branches b ON b.id = p.branch_id
       LEFT JOIN parties pt ON pt.id = p.party_id
       LEFT JOIN sale_orders so ON p.reference_type = 'sale' AND so.id = p.reference_id
       LEFT JOIN purchase_orders po ON p.reference_type = 'purchase' AND po.id = p.reference_id
       WHERE b.business_id = :businessId ${bc("p")} ${dc("p.payment_date")}
         AND COALESCE(p.status, 'posted') != 'reversed'
         AND COALESCE(p.voucher_kind, 'payment') != 'advance_application'
         AND NOT EXISTS (
           SELECT 1 FROM sale_orders so_void
           WHERE p.reference_type = 'sale' AND so_void.id = p.reference_id
             AND COALESCE(so_void.is_deleted, 0) = 1)
         AND NOT EXISTS (
           SELECT 1 FROM purchase_orders po_void
           WHERE p.reference_type = 'purchase' AND po_void.id = p.reference_id
             AND COALESCE(po_void.is_deleted, 0) = 1)
       ORDER BY p.payment_date ASC, p.id ASC`, params),
    exec(
      `SELECT e.id, e.category, e.title, e.amount, e.expense_date, e.notes,
              ${accountExpr("e")} AS account, e.branch_id, b.name AS branch_name
       FROM expenses e
       JOIN branches b ON b.id = e.branch_id
       WHERE b.business_id = :businessId ${bc("e")} ${dc("e.expense_date")}
         AND COALESCE(e.is_deleted, 0) = 0
       ORDER BY e.expense_date ASC, e.id ASC`, params),
    exec(
      `SELECT pt.id, pt.transaction_type, pt.direction, pt.amount, pt.transaction_date,
              pt.voucher_number, pt.notes, pt.is_legacy_review,
              ${accountExpr("pt")} AS account, pt.branch_id, b.name AS branch_name,
              pr.name AS partner_name
       FROM partner_transactions pt
       JOIN branches b ON b.id = pt.branch_id
       LEFT JOIN partners pr ON pr.id = pt.partner_id
       WHERE pt.business_id = :businessId ${bc("pt")} ${dc("pt.transaction_date")}
         AND COALESCE(pt.is_reversed, 0) = 0
       ORDER BY pt.transaction_date ASC, pt.id ASC`, params),
    exec(
      `SELECT ea.id, ea.amount, ea.advance_date, ea.status, ea.notes,
              ea.branch_id, b.name AS branch_name, e.full_name AS employee_name
       FROM employee_advances ea
       JOIN branches b ON b.id = ea.branch_id
       LEFT JOIN employees e ON e.id = ea.employee_id
       WHERE ea.business_id = :businessId ${bc("ea")} ${dc("ea.advance_date")}
         AND ea.status IN ('pending', 'deducted')
       ORDER BY ea.advance_date ASC, ea.id ASC`, params),
    exec(
      `SELECT rt.id, rt.ticket_number, rt.customer_name, rt.advance_paid,
              rt.refund_amount, rt.status, rt.received_date, rt.delivered_date,
              rt.branch_id, b.name AS branch_name
       FROM repair_tickets rt
       JOIN branches b ON b.id = rt.branch_id
       WHERE rt.business_id = :businessId ${bc("rt")} ${dc("rt.received_date")}
         AND rt.status != 'cancelled'
       ORDER BY rt.received_date ASC, rt.id ASC`, params)
  ]);

  const rows = [];
  const push = (row) => rows.push({ ...row, account: normalizeAccount(row.account) });

  for (const row of openings) {
    push({
      id: `account-opening-${row.id}`, kind: "opening", sortRank: 0,
      account: row.account, date: dateOnly(row.balance_date),
      document: "Opening Balance",
      description: `Opening Balance — ${ACCOUNT_LABELS[normalizeAccount(row.account)] || row.account}${row.notes ? ` — ${row.notes}` : ""}`,
      signedAmount: round2(row.opening_amount),
      branchId: row.branch_id, branchName: row.branch_name
    });
  }
  for (const row of payments) {
    const against = row.sale_invoice_number || row.purchase_invoice_number ||
      (row.reference_type === "opening_balance" ? "Opening Balance" : "");
    push({
      id: `payment-${row.id}`, kind: row.direction === "in" ? "paymentsIn" : "paymentsOut", sortRank: 2,
      account: row.account, date: dateOnly(row.payment_date),
      document: row.payment_number || `PAY-${row.id}`,
      description: [
        row.direction === "in" ? "Payment Received" : "Payment Made",
        row.party_name || "",
        against ? `against ${against}` : "",
        Number(row.advance_amount) > 0 ? `advance Rs. ${round2(row.advance_amount).toLocaleString("en-PK")}` : "",
        row.notes || ""
      ].filter(Boolean).join(" — "),
      signedAmount: row.direction === "in" ? round2(row.amount) : -round2(row.amount),
      branchId: row.branch_id, branchName: row.branch_name
    });
  }
  for (const row of expenses) {
    push({
      id: `expense-${row.id}`, kind: "expenses", sortRank: 2,
      account: row.account, date: dateOnly(row.expense_date),
      document: `EXP-${row.id}`,
      description: [row.title || row.category || "Expense",
        row.category && row.title ? row.category : "", row.notes || ""]
        .filter(Boolean).join(" — "),
      signedAmount: -round2(row.amount),
      branchId: row.branch_id, branchName: row.branch_name
    });
  }
  for (const row of partner) {
    push({
      id: `partner-tx-${row.id}`, kind: row.direction === "in" ? "partnerIn" : "partnerOut", sortRank: 2,
      account: row.account, date: dateOnly(row.transaction_date),
      document: row.voucher_number || `VCH-${row.id}`,
      description: [
        PARTNER_TX_LABELS[row.transaction_type] || row.transaction_type,
        row.partner_name || "",
        Number(row.is_legacy_review) ? "Legacy payout — period not assigned" : "",
        row.notes || ""
      ].filter(Boolean).join(" — "),
      signedAmount: row.direction === "in" ? round2(row.amount) : -round2(row.amount),
      branchId: row.branch_id, branchName: row.branch_name
    });
  }
  for (const row of advances) {
    push({
      id: `salary-advance-${row.id}`, kind: "other", sortRank: 2,
      account: "cash", date: dateOnly(row.advance_date),
      document: `Advance #${row.id}`,
      description: ["Salary Advance Granted", row.employee_name || "", row.notes || ""]
        .filter(Boolean).join(" — "),
      signedAmount: -round2(row.amount),
      branchId: row.branch_id, branchName: row.branch_name
    });
  }
  for (const row of repairs) {
    if (Number(row.advance_paid) > 0) {
      push({
        id: `repair-advance-${row.id}`, kind: "other", sortRank: 2,
        account: "cash", date: dateOnly(row.received_date),
        document: row.ticket_number || `REP-${row.id}`,
        description: ["Repair Advance Received", row.customer_name || ""].filter(Boolean).join(" — "),
        signedAmount: round2(row.advance_paid),
        branchId: row.branch_id, branchName: row.branch_name
      });
    }
    if (row.status === "delivered" && Number(row.refund_amount) > 0) {
      // Dated by received_date to match the Balance Sheet definition
      // (refund counts for tickets received on/before the as-of date).
      push({
        id: `repair-refund-${row.id}`, kind: "other", sortRank: 2.5,
        account: "cash", date: dateOnly(row.received_date),
        document: row.ticket_number || `REP-${row.id}`,
        description: ["Repair Refund Paid", row.customer_name || ""].filter(Boolean).join(" — "),
        signedAmount: -round2(row.refund_amount),
        branchId: row.branch_id, branchName: row.branch_name
      });
    }
  }

  return rows.sort((a, b) =>
    a.date.localeCompare(b.date) || a.sortRank - b.sortRank ||
    String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
}

// Per-account totals in the Balance Sheet account-row shape.
export function summarizeAccountFlows(rows) {
  const accounts = new Map();
  const accountOf = (name) => {
    const key = normalizeAccount(name);
    if (!accounts.has(key)) {
      accounts.set(key, {
        account: key, opening: 0, paymentsIn: 0, paymentsOut: 0,
        expenses: 0, partnerIn: 0, partnerOut: 0, other: 0
      });
    }
    return accounts.get(key);
  };
  for (const row of rows) {
    const acc = accountOf(row.account);
    const value = Math.abs(Number(row.signedAmount) || 0);
    if (row.kind === "opening") acc.opening += Number(row.signedAmount) || 0;
    else if (row.kind === "paymentsIn") acc.paymentsIn += value;
    else if (row.kind === "paymentsOut") acc.paymentsOut += value;
    else if (row.kind === "expenses") acc.expenses += value;
    else if (row.kind === "partnerIn") acc.partnerIn += value;
    else if (row.kind === "partnerOut") acc.partnerOut += value;
    else acc.other += Number(row.signedAmount) || 0;
  }
  if (!accounts.size) accountOf("cash");
  return [...accounts.values()]
    .map((acc) => ({
      ...acc,
      opening: round2(acc.opening), paymentsIn: round2(acc.paymentsIn),
      paymentsOut: round2(acc.paymentsOut), expenses: round2(acc.expenses),
      partnerIn: round2(acc.partnerIn), partnerOut: round2(acc.partnerOut),
      other: round2(acc.other),
      balance: round2(acc.opening + acc.paymentsIn - acc.paymentsOut - acc.expenses +
        acc.partnerIn - acc.partnerOut + acc.other)
    }))
    .sort((a, b) => a.account.localeCompare(b.account));
}

export async function getSharedAccountBalance(businessId, branchId, account = "cash", conn = null) {
  const rows = await getAccountFlowRows(businessId, branchId, { conn });
  const key = normalizeAccount(account);
  return round2(rows
    .filter((row) => row.account === key)
    .reduce((sum, row) => sum + row.signedAmount, 0));
}

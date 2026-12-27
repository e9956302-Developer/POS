// Ledgers under Reports (Batch 0, 28 Dec 2026).
//
// One registry for the eight ledger routes. No new package module and no
// new rights form: every ledger is gated on the existing right/package
// that already governs its data, so adding the Ledgers head widens
// nobody's access.
//   Party -> parties, Partner/Dividend -> Company Admin only,
//   Employee -> employees, Cash -> cash_register,
//   Bank -> bank_accounts (cash_register package),
//   Receivable -> reports_receivables, Payable -> reports_payables.
// Backend mirror: LEDGER_PERMISSION_MAP in backend/src/middleware/auth.js.

export const LEDGER_DEFINITIONS = [
  { id: "party", routeKey: "reports_ledgers_party", subKey: "ledgers_party", label: "Party Ledgers", permission: "parties" },
  { id: "partner", routeKey: "reports_ledgers_partner", subKey: "ledgers_partner", label: "Partner Ledgers", permission: "admin", companyAdminOnly: true },
  { id: "employee", routeKey: "reports_ledgers_employee", subKey: "ledgers_employee", label: "Employee Ledgers", permission: "employees" },
  { id: "cash", routeKey: "reports_ledgers_cash", subKey: "ledgers_cash", label: "Cash Ledger", permission: "cash_register" },
  { id: "bank", routeKey: "reports_ledgers_bank", subKey: "ledgers_bank", label: "Bank Ledger", permission: "bank_accounts" },
  { id: "receivables", routeKey: "reports_ledgers_receivables", subKey: "ledgers_receivables", label: "Accounts Receivable Ledger", permission: "reports_receivables" },
  { id: "payables", routeKey: "reports_ledgers_payables", subKey: "ledgers_payables", label: "Accounts Payable Ledger", permission: "reports_payables" },
  { id: "dividend", routeKey: "reports_ledgers_dividend", subKey: "ledgers_dividend", label: "Dividend Ledger", permission: "admin", companyAdminOnly: true }
];

export const LEDGERS_GROUP_KEY = "reports_ledgers";

export function ledgerByRouteKey(routeKey) {
  return LEDGER_DEFINITIONS.find((ledger) => ledger.routeKey === routeKey) || null;
}

export function ledgerBySubKey(subKey) {
  return LEDGER_DEFINITIONS.find((ledger) => ledger.subKey === subKey) || null;
}

export function ledgerById(id) {
  return LEDGER_DEFINITIONS.find((ledger) => ledger.id === id) || null;
}

export function isLedgerRouteKey(routeKey) {
  return routeKey === LEDGERS_GROUP_KEY || Boolean(ledgerByRouteKey(routeKey));
}

// Package entitlement for a ledger route. Mirrors the ledger branch of
// isPackagePageAllowed in backend/src/middleware/auth.js and
// frontend/src/services/rightsManagementService.js exactly.
export function isLedgerPackageAllowed(routeKey, allowedPages) {
  if (!Array.isArray(allowedPages) || allowedPages.length === 0) return true;
  const has = (...keys) => keys.some((key) => allowedPages.includes(key));
  switch (routeKey) {
    case "reports_ledgers_party":
      return has("parties");
    case "reports_ledgers_partner":
    case "reports_ledgers_dividend":
      return has("partner_shares", "partners", "admin");
    case "reports_ledgers_employee":
      return has("employees", "salaries", "payroll", "admin");
    case "reports_ledgers_cash":
      return has("cash_register");
    case "reports_ledgers_bank":
      return has("cash_register", "admin");
    case "reports_ledgers_receivables":
      return has("reports_receivables", "reports", "parties");
    case "reports_ledgers_payables":
      return has("reports_payables", "reports", "purchases", "parties");
    case LEDGERS_GROUP_KEY:
      return LEDGER_DEFINITIONS.some((ledger) => isLedgerPackageAllowed(ledger.routeKey, allowedPages));
    default:
      return false;
  }
}

function rowDateValue(row) {
  return String(row?.date || row?.transaction_date || row?.created_at || "").slice(0, 10);
}

function rowAmount(row, key) {
  const value = Number(row?.[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}

// Chronological ledger rows with a running balance. Direction "desc"
// reverses the whole sequence for display (sorting ruling: Date header
// only, asc/desc reverses the sequence; running balances are always
// computed chronologically first, never recomputed backwards).
export function computeLedgerRows(rows = [], previousBalance = 0, direction = "asc") {
  const chronological = [...rows]
    .map((row, index) => ({ ...row, _ledgerIndex: index }))
    .sort((a, b) => {
      const byDate = rowDateValue(a).localeCompare(rowDateValue(b));
      return byDate !== 0 ? byDate : a._ledgerIndex - b._ledgerIndex;
    });
  let balance = Number(previousBalance) || 0;
  const computed = chronological.map((row) => {
    const debit = rowAmount(row, "debit");
    const credit = rowAmount(row, "credit");
    balance += debit - credit;
    return { ...row, date: rowDateValue(row), debit, credit, balance };
  });
  return direction === "desc" ? computed.reverse() : computed;
}

export function filterLedgerRows(rows = [], { from = "", to = "", search = "" } = {}) {
  const needle = String(search || "").trim().toLowerCase();
  return rows.filter((row) => {
    const date = rowDateValue(row);
    if (from && date && date < from) return false;
    if (to && date && date > to) return false;
    if (!needle) return true;
    return [row.document, row.description, row.name, row.reference, date]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(needle));
  });
}

export function ledgerTotals(rows = [], previousBalance = 0) {
  const debit = rows.reduce((sum, row) => sum + rowAmount(row, "debit"), 0);
  const credit = rows.reduce((sum, row) => sum + rowAmount(row, "credit"), 0);
  return {
    count: rows.length,
    debit,
    credit,
    closingBalance: (Number(previousBalance) || 0) + debit - credit
  };
}

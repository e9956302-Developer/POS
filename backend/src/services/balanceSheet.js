import { query } from "../db/pool.js";
import { round2, computeBranchProfitBreakdown } from "./partnerEquity.js";

// =========================================================================
// BALANCE SHEET (owner-approved defaults, 27 Dec 2026)
//
// Assets = Liabilities + Equity as of a date, for one branch or all
// branches. The difference is shown plainly; nothing is plugged.
//
// Approved defaults:
// - Opening balance is kept per cash/bank account (account_opening_balances).
// - Customer advances are a liability, supplier advances are an asset,
//   shown gross (never netted against receivables/payables).
// - Unpaid salary is a liability; salary advance still to be deducted is
//   an asset.
// - Salary cost in retained profit is gross salary + bonus (less other
//   deductions withheld); a salary advance is not a cost. The P&L report
//   itself is unchanged (F9 payroll basis left as owner ruled 23 Dec);
//   the advance-deduction adjustment is shown in the retained-profit
//   drill-down.
//
// Equity = partner capital + partner current-profit accounts +
// unallocated retained profit (cumulative profit not yet allocated by a
// dividend/loss declaration) + opening balances net (opening cash/bank +
// opening stock + opening receivables - opening payables, the pre-system
// position that cumulative profit cannot contain).
//
// Date handling: dated flows (payments, expenses, partner transactions,
// declarations, advances, salary) count up to the as-of date. Stock,
// receivables and payables use their current recorded balances for
// documents dated up to the as-of date, because the system keeps no
// historical stock/ledger snapshots; for a past as-of date the plain
// difference therefore also exposes later movements. Nothing is hidden.
// =========================================================================

export const BALANCE_SHEET_ACCOUNTS = [
  "cash",
  "bank_transfer",
  "mobile_wallet",
  "cheque",
  "card",
  "other"
];

export function normalizeAccount(raw) {
  const value = String(raw || "cash").trim().toLowerCase();
  if (value === "bank") return "bank_transfer";
  if (value === "wallet" || value === "online") return "mobile_wallet";
  return value || "cash";
}

// Same account normalisation as cash register / getAccountBalance, applied
// to every money flow so one account means one account everywhere here.
function accountExpr(alias) {
  return `CASE LOWER(COALESCE(${alias}.account, ${alias}.payment_method, 'cash'))
            WHEN 'bank' THEN 'bank_transfer'
            WHEN 'wallet' THEN 'mobile_wallet'
            WHEN 'online' THEN 'mobile_wallet'
            ELSE LOWER(COALESCE(${alias}.account, ${alias}.payment_method, 'cash')) END`;
}

function line(key, label, amount, details = []) {
  return { key, label, amount: round2(amount), details };
}

function detail(label, amount) {
  return { label, amount: round2(amount) };
}

export async function computeBalanceSheet(businessId, branchId, asOf) {
  const oneBranch = branchId !== null && branchId !== undefined && branchId !== "all";
  const params = { businessId, asOf };
  if (oneBranch) params.branchId = Number(branchId);
  // Branch condition for tables carrying branch_id directly.
  const bc = (alias) => (oneBranch ? `AND ${alias}.branch_id = :branchId` : "");
  // Party opening balances may be company-level (branch_id NULL): they count
  // in the all-branches view and in a single-branch view, never in another
  // branch's view (same convention as receivables/payables reports).
  const partyBranch = oneBranch
    ? "AND (p.branch_id = :branchId OR p.branch_id IS NULL)"
    : "";

  // ---- Cash and bank accounts, per account ------------------------------
  const openingAccounts = await query(
    `SELECT aob.account, COALESCE(SUM(aob.opening_amount), 0) AS total
     FROM account_opening_balances aob
     WHERE aob.business_id = :businessId ${bc("aob")}
       AND aob.balance_date <= :asOf
     GROUP BY aob.account`,
    params
  );
  const paymentFlows = await query(
    `SELECT ${accountExpr("p")} AS account,
            COALESCE(SUM(CASE WHEN p.direction = 'in' THEN p.amount ELSE 0 END), 0) AS total_in,
            COALESCE(SUM(CASE WHEN p.direction = 'out' THEN p.amount ELSE 0 END), 0) AS total_out
     FROM payments p
     JOIN branches b ON b.id = p.branch_id
     WHERE b.business_id = :businessId ${bc("p")}
       AND p.payment_date <= :asOf
       AND COALESCE(p.status, 'posted') != 'reversed'
       AND COALESCE(p.voucher_kind, 'payment') != 'advance_application'
       AND NOT EXISTS (
         SELECT 1 FROM sale_orders so_void
         WHERE p.reference_type = 'sale' AND so_void.id = p.reference_id
           AND COALESCE(so_void.is_deleted, 0) = 1
       )
       AND NOT EXISTS (
         SELECT 1 FROM purchase_orders po_void
         WHERE p.reference_type = 'purchase' AND po_void.id = p.reference_id
           AND COALESCE(po_void.is_deleted, 0) = 1
       )
     GROUP BY ${accountExpr("p")}`,
    params
  );
  const expenseFlows = await query(
    `SELECT ${accountExpr("e")} AS account, COALESCE(SUM(e.amount), 0) AS total
     FROM expenses e
     JOIN branches b ON b.id = e.branch_id
     WHERE b.business_id = :businessId ${bc("e")}
       AND e.expense_date <= :asOf
       AND COALESCE(e.is_deleted, 0) = 0
     GROUP BY ${accountExpr("e")}`,
    params
  );
  const partnerFlows = await query(
    `SELECT ${accountExpr("pt")} AS account,
            COALESCE(SUM(CASE WHEN pt.direction = 'in' THEN pt.amount ELSE 0 END), 0) AS total_in,
            COALESCE(SUM(CASE WHEN pt.direction = 'out' THEN pt.amount ELSE 0 END), 0) AS total_out
     FROM partner_transactions pt
     WHERE pt.business_id = :businessId ${bc("pt")}
       AND pt.transaction_date <= :asOf
       AND COALESCE(pt.is_reversed, 0) = 0
     GROUP BY ${accountExpr("pt")}`,
    params
  );
  // Salary advances are granted in cash but create no payment/expense row;
  // the cash left the drawer, so cash is reduced here and the advance is
  // shown as its own asset below. Repair advances are likewise received
  // with no payment row; undelivered advances are a liability below and
  // delivered-ticket advances/refunds are cash held/returned.
  const [advanceCashRow] = await query(
    `SELECT COALESCE(SUM(ea.amount), 0) AS total
     FROM employee_advances ea
     WHERE ea.business_id = :businessId ${bc("ea")}
       AND ea.advance_date <= :asOf
       AND ea.status IN ('pending', 'deducted')`,
    params
  );
  const [repairCashRow] = await query(
    `SELECT COALESCE(SUM(rt.advance_paid), 0) AS advances_received,
            COALESCE(SUM(CASE WHEN rt.status = 'delivered' THEN COALESCE(rt.refund_amount, 0) ELSE 0 END), 0) AS refunds_paid
     FROM repair_tickets rt
     WHERE rt.business_id = :businessId ${bc("rt")}
       AND rt.received_date <= :asOf
       AND rt.status != 'cancelled'`,
    params
  );

  const accounts = new Map();
  const accountOf = (name) => {
    const key = normalizeAccount(name);
    if (!accounts.has(key)) {
      accounts.set(key, { account: key, opening: 0, paymentsIn: 0, paymentsOut: 0, expenses: 0, partnerIn: 0, partnerOut: 0, other: 0 });
    }
    return accounts.get(key);
  };
  for (const row of openingAccounts) accountOf(row.account).opening += Number(row.total || 0);
  for (const row of paymentFlows) {
    const acc = accountOf(row.account);
    acc.paymentsIn += Number(row.total_in || 0);
    acc.paymentsOut += Number(row.total_out || 0);
  }
  for (const row of expenseFlows) accountOf(row.account).expenses += Number(row.total || 0);
  for (const row of partnerFlows) {
    const acc = accountOf(row.account);
    acc.partnerIn += Number(row.total_in || 0);
    acc.partnerOut += Number(row.total_out || 0);
  }
  const salaryAdvanceCashOut = Number(advanceCashRow?.total || 0);
  const repairCashNet = Number(repairCashRow?.advances_received || 0) - Number(repairCashRow?.refunds_paid || 0);
  if (salaryAdvanceCashOut || repairCashNet) {
    accountOf("cash").other += repairCashNet - salaryAdvanceCashOut;
  }
  if (!accounts.size) accountOf("cash");

  const accountRows = [...accounts.values()]
    .map((acc) => ({
      ...acc,
      balance: round2(
        acc.opening + acc.paymentsIn - acc.paymentsOut - acc.expenses +
        acc.partnerIn - acc.partnerOut + acc.other
      )
    }))
    .sort((a, b) => a.account.localeCompare(b.account));
  const cashAndBank = round2(accountRows.reduce((s, a) => s + a.balance, 0));
  const openingCashBank = round2(accountRows.reduce((s, a) => s + a.opening, 0));

  // ---- Inventory (current recorded stock, at cost) ----------------------
  const [handsetRow] = await query(
    `SELECT COUNT(*) AS quantity, COALESCE(SUM(mu.cost_price), 0) AS value
     FROM mobile_units mu
     JOIN purchase_orders po ON po.id = mu.purchase_order_id
     WHERE mu.business_id = :businessId ${bc("mu")}
       AND mu.current_status = 'in_stock'
       AND po.purchase_date <= :asOf`,
    params
  );
  const [productRow] = await query(
    `SELECT COALESCE(SUM(ps.quantity), 0) AS quantity,
            COALESCE(SUM(ps.quantity * COALESCE(ps.avg_cost, p.cost_price, 0)), 0) AS value
     FROM product_stocks ps
     JOIN products p ON p.id = ps.product_id AND p.business_id = ps.business_id
     WHERE ps.business_id = :businessId ${bc("ps")}
       AND p.is_active = 1
       AND p.item_type IN ('accessory', 'part')
       AND ps.quantity > 0`,
    params
  );
  const inventory = round2(Number(handsetRow?.value || 0) + Number(productRow?.value || 0));

  // ---- Receivables / payables (current balances, documents to as-of) ----
  const receivableRows = await query(
    `SELECT COALESCE(p.name, 'Walk-in customer') AS party_name,
            COALESCE(SUM(r.balance_amount), 0) AS balance
     FROM receivables r
     JOIN sale_orders so ON so.id = r.sale_order_id
     JOIN branches b ON b.id = r.branch_id
     LEFT JOIN parties p ON p.id = r.party_id
     WHERE b.business_id = :businessId ${bc("r")}
       AND r.balance_amount > 0
       AND so.sale_date <= :asOf
       AND COALESCE(so.is_deleted, 0) = 0
     GROUP BY p.id, p.name
     ORDER BY balance DESC`,
    params
  );
  const openingReceivableRows = await query(
    `SELECT p.name AS party_name,
            GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) AS balance,
            p.opening_balance AS opening_total
     FROM parties p
     WHERE p.business_id = :businessId ${partyBranch}
       AND p.opening_balance > 0
       AND (p.opening_balance_type = 'receivable'
            OR (p.opening_balance_type IS NULL AND p.party_type = 'customer'))
       AND (p.opening_balance_date IS NULL OR p.opening_balance_date <= :asOf)`,
    params
  );
  const payableRows = await query(
    `SELECT COALESCE(p.name, 'Supplier') AS party_name,
            COALESCE(SUM(pbl.balance_amount), 0) AS balance
     FROM payables pbl
     JOIN purchase_orders po ON po.id = pbl.purchase_order_id
     JOIN branches b ON b.id = pbl.branch_id
     LEFT JOIN parties p ON p.id = pbl.party_id
     WHERE b.business_id = :businessId ${bc("pbl")}
       AND pbl.balance_amount > 0
       AND po.purchase_date <= :asOf
       AND COALESCE(po.is_deleted, 0) = 0
     GROUP BY p.id, p.name
     ORDER BY balance DESC`,
    params
  );
  const openingPayableRows = await query(
    `SELECT p.name AS party_name,
            GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) AS balance,
            p.opening_balance AS opening_total
     FROM parties p
     WHERE p.business_id = :businessId ${partyBranch}
       AND p.opening_balance > 0
       AND (p.opening_balance_type = 'payable'
            OR (p.opening_balance_type IS NULL AND p.party_type = 'vendor'))
       AND (p.opening_balance_date IS NULL OR p.opening_balance_date <= :asOf)`,
    params
  );
  const sumBalance = (rows) => round2(rows.reduce((s, r) => s + Number(r.balance || 0), 0));
  const receivables = round2(sumBalance(receivableRows) + sumBalance(openingReceivableRows));
  const payables = round2(sumBalance(payableRows) + sumBalance(openingPayableRows));
  const openingReceivablesTotal = round2(openingReceivableRows.reduce((s, r) => s + Number(r.opening_total || 0), 0));
  const openingPayablesTotal = round2(openingPayableRows.reduce((s, r) => s + Number(r.opening_total || 0), 0));

  // ---- Party advances, gross by direction --------------------------------
  // Advance taken on a voucher less advance later applied to bills, both
  // dated. Direction in = customer advance (liability); out = supplier
  // advance (asset). Never netted.
  const partyAdvanceRows = await query(
    `SELECT p.direction, COALESCE(pt.name, 'Party') AS party_name,
            COALESCE(SUM(p.advance_amount), 0) AS advance_taken
     FROM payments p
     JOIN branches b ON b.id = p.branch_id
     LEFT JOIN parties pt ON pt.id = p.party_id
     WHERE b.business_id = :businessId ${bc("p")}
       AND p.payment_date <= :asOf
       AND COALESCE(p.status, 'posted') != 'reversed'
       AND COALESCE(p.voucher_kind, 'payment') != 'advance_application'
       AND COALESCE(p.advance_amount, 0) > 0
     GROUP BY p.direction, pt.id, pt.name`,
    params
  );
  const advanceAppliedRows = await query(
    `SELECT p.direction, COALESCE(pt.name, 'Party') AS party_name,
            COALESCE(SUM(p.amount), 0) AS advance_applied
     FROM payments p
     JOIN branches b ON b.id = p.branch_id
     LEFT JOIN parties pt ON pt.id = p.party_id
     WHERE b.business_id = :businessId ${bc("p")}
       AND p.payment_date <= :asOf
       AND COALESCE(p.status, 'posted') != 'reversed'
       AND COALESCE(p.voucher_kind, 'payment') = 'advance_application'
     GROUP BY p.direction, pt.id, pt.name`,
    params
  );
  const advanceByParty = new Map();
  for (const row of partyAdvanceRows) {
    const key = `${row.direction}:${row.party_name}`;
    advanceByParty.set(key, { direction: row.direction, partyName: row.party_name, balance: Number(row.advance_taken || 0) });
  }
  for (const row of advanceAppliedRows) {
    const key = `${row.direction}:${row.party_name}`;
    const existing = advanceByParty.get(key) || { direction: row.direction, partyName: row.party_name, balance: 0 };
    existing.balance -= Number(row.advance_applied || 0);
    advanceByParty.set(key, existing);
  }
  const customerAdvances = [...advanceByParty.values()].filter((a) => a.direction === "in" && a.balance > 0.004);
  const supplierAdvances = [...advanceByParty.values()].filter((a) => a.direction === "out" && a.balance > 0.004);

  // ---- Salary advances (asset) and unpaid salary (liability) -------------
  const salaryAdvanceRows = await query(
    `SELECT e.full_name AS employee_name,
            COALESCE((SELECT SUM(ea.amount) FROM employee_advances ea
                      WHERE ea.employee_id = e.id AND ea.business_id = :businessId
                        ${oneBranch ? "AND ea.branch_id = :branchId" : ""}
                        AND ea.advance_date <= :asOf
                        AND ea.status IN ('pending', 'deducted')), 0) AS granted,
            COALESCE((SELECT SUM(es.advance_deduction) FROM employee_salaries es
                      WHERE es.employee_id = e.id AND es.business_id = :businessId
                        ${oneBranch ? "AND es.branch_id = :branchId" : ""}
                        AND es.payment_date <= :asOf), 0) AS deducted
     FROM employees e
     WHERE e.business_id = :businessId ${oneBranch ? "AND e.branch_id = :branchId" : ""}`,
    params
  );
  const salaryAdvances = salaryAdvanceRows
    .map((r) => ({ employeeName: r.employee_name, balance: round2(Math.max(0, Number(r.granted || 0) - Number(r.deducted || 0))) }))
    .filter((r) => r.balance > 0.004);
  const unpaidSalaryRows = await query(
    `SELECT e.full_name AS employee_name, es.salary_month, es.net_salary AS balance
     FROM employee_salaries es
     JOIN employees e ON e.id = es.employee_id
     WHERE es.business_id = :businessId ${bc("es")}
       AND es.status = 'pending'
       AND es.payment_date <= :asOf
     ORDER BY es.salary_month, e.full_name`,
    params
  );

  // ---- Repair advances held (liability) and repair balance due -----------
  const [repairLiabilityRow] = await query(
    `SELECT COALESCE(SUM(rt.advance_paid), 0) AS advances_held,
            COALESCE(SUM(CASE WHEN rt.status = 'delivered'
                              THEN GREATEST(0, rt.actual_cost - COALESCE(rt.advance_paid, 0) - COALESCE(rt.refund_amount, 0))
                              ELSE 0 END), 0) AS balance_due
     FROM repair_tickets rt
     WHERE rt.business_id = :businessId ${bc("rt")}
       AND rt.received_date <= :asOf
       AND rt.status != 'cancelled'
       AND (rt.status != 'delivered' OR rt.delivered_date IS NULL OR rt.delivered_date <= :asOf)`,
    params
  );
  const [repairHeldRow] = await query(
    `SELECT COALESCE(SUM(rt.advance_paid), 0) AS advances_held
     FROM repair_tickets rt
     WHERE rt.business_id = :businessId ${bc("rt")}
       AND rt.received_date <= :asOf
       AND rt.status NOT IN ('cancelled', 'delivered')`,
    params
  );
  const repairAdvancesHeld = round2(repairHeldRow?.advances_held || 0);
  const repairBalanceDue = round2(repairLiabilityRow?.balance_due || 0);

  // ---- Sales tax collected (liability) -----------------------------------
  const [taxRow] = await query(
    `SELECT COALESCE(SUM(so.tax_amount), 0) AS tax_collected
     FROM sale_orders so
     JOIN branches b ON b.id = so.branch_id
     WHERE b.business_id = :businessId ${bc("so")}
       AND so.sale_date <= :asOf
       AND COALESCE(so.is_deleted, 0) = 0`,
    params
  );
  const salesTaxPayable = round2(taxRow?.tax_collected || 0);

  // ---- Partner equity as of date ------------------------------------------
  const partnerRows = await query(
    `SELECT p.id, p.name FROM partners p WHERE p.business_id = :businessId ORDER BY p.name`,
    params
  );
  const partnerOpening = await query(
    `SELECT pob.partner_id, pob.component, COALESCE(SUM(pob.amount), 0) AS total
     FROM partner_opening_balances pob
     WHERE pob.business_id = :businessId ${bc("pob")}
       AND pob.balance_date <= :asOf
     GROUP BY pob.partner_id, pob.component`,
    params
  );
  const partnerTx = await query(
    `SELECT pt.partner_id, pt.transaction_type, COALESCE(SUM(pt.amount), 0) AS total
     FROM partner_transactions pt
     WHERE pt.business_id = :businessId ${bc("pt")}
       AND pt.transaction_date <= :asOf
       AND COALESCE(pt.is_reversed, 0) = 0
     GROUP BY pt.partner_id, pt.transaction_type`,
    params
  );
  const declarationLines = await query(
    `SELECT ddl.partner_id,
            COALESCE(SUM(ddl.allocated_amount), 0) AS allocated_total,
            COALESCE(SUM(ddl.declared_amount), 0) AS declared_total
     FROM dividend_declaration_lines ddl
     JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
     WHERE ddl.business_id = :businessId ${bc("ddl")}
       AND COALESCE(dd.is_reversed, 0) = 0
       AND DATE(dd.created_at) <= :asOf
     GROUP BY ddl.partner_id`,
    params
  );
  const dividendPayouts = await query(
    `SELECT dpa.partner_id, COALESCE(SUM(dpa.allocated_amount), 0) AS paid_total
     FROM dividend_payout_allocations dpa
     JOIN partner_transactions pt ON pt.id = dpa.partner_transaction_id
     WHERE dpa.business_id = :businessId ${oneBranch ? "AND pt.branch_id = :branchId" : ""}
       AND COALESCE(dpa.is_reversed, 0) = 0
       AND COALESCE(pt.is_reversed, 0) = 0
       AND pt.transaction_date <= :asOf
     GROUP BY dpa.partner_id`,
    params
  );

  const partners = partnerRows.map((partner) => {
    const opening = partnerOpening.filter((r) => r.partner_id === partner.id);
    const tx = partnerTx.filter((r) => r.partner_id === partner.id);
    const decl = declarationLines.find((r) => r.partner_id === partner.id);
    const payout = dividendPayouts.find((r) => r.partner_id === partner.id);
    const sumOf = (rows, key, value) => rows.filter((r) => r[key] === value).reduce((s, r) => s + Number(r.total || 0), 0);
    const capital = round2(
      sumOf(opening, "component", "capital") +
      sumOf(tx, "transaction_type", "capital_injection") -
      sumOf(tx, "transaction_type", "capital_withdrawal")
    );
    const allocated = Number(decl?.allocated_total || 0);
    const declared = Number(decl?.declared_total || 0);
    const currentProfit = round2(
      sumOf(opening, "component", "current_profit") +
      allocated -
      sumOf(tx, "transaction_type", "drawing") -
      declared
    );
    const dividendPayable = round2(Math.max(0, declared - Number(payout?.paid_total || 0)));
    return { id: partner.id, name: partner.name, capital, currentProfit, dividendPayable, allocated: round2(allocated) };
  });
  const partnerCapital = round2(partners.reduce((s, p) => s + p.capital, 0));
  const partnerCurrentProfit = round2(partners.reduce((s, p) => s + p.currentProfit, 0));
  const dividendPayable = round2(partners.reduce((s, p) => s + p.dividendPayable, 0));
  const allocatedProfit = round2(partners.reduce((s, p) => s + p.allocated, 0));

  // ---- Unallocated retained profit ----------------------------------------
  const breakdown = await computeBranchProfitBreakdown(
    businessId,
    oneBranch ? Number(branchId) : null,
    "1970-01-01",
    asOf
  );
  const [salaryCostRow] = await query(
    `SELECT COALESCE(SUM(es.base_salary + es.bonus - es.deductions), 0) AS gross_cost
     FROM employee_salaries es
     WHERE es.business_id = :businessId ${bc("es")}
       AND es.payment_date <= :asOf`,
    params
  );
  const [salaryExpenseRow] = await query(
    `SELECT COALESCE(SUM(e.amount), 0) AS salary_expenses
     FROM expenses e
     JOIN branches b ON b.id = e.branch_id
     WHERE b.business_id = :businessId ${bc("e")}
       AND e.expense_date <= :asOf
       AND COALESCE(e.is_deleted, 0) = 0
       AND LOWER(COALESCE(e.category, '')) = 'salary'`,
    params
  );
  // P&L expenses carry net salary paid; retained profit must carry gross
  // salary + bonus (less deductions withheld). The gap is the salary
  // advance deducted, which is not a cost.
  const salaryAdjustment = round2(
    Number(salaryExpenseRow?.salary_expenses || 0) - Number(salaryCostRow?.gross_cost || 0)
  );
  const cumulativeProfit = round2(breakdown.netProfit + salaryAdjustment);
  const unallocatedRetained = round2(cumulativeProfit - allocatedProfit);

  // ---- Opening balances net (pre-system position) --------------------------
  const [openingStockRow] = await query(
    `SELECT COALESCE(SUM(p.opening_stock_quantity * p.opening_cost_price), 0) AS value
     FROM products p
     WHERE p.business_id = :businessId ${bc("p")}`,
    params
  );
  const openingStock = round2(openingStockRow?.value || 0);
  const openingNet = round2(
    openingCashBank + openingStock + openingReceivablesTotal - openingPayablesTotal
  );

  const assets = [
    line("cash_and_bank", "Cash and bank accounts", cashAndBank,
      accountRows.map((a) => detail(a.account, a.balance))),
    line("inventory", "Inventory at cost", inventory, [
      detail(`Handsets (${Number(handsetRow?.quantity || 0)})`, handsetRow?.value || 0),
      detail(`Accessories and parts (${Number(productRow?.quantity || 0)})`, productRow?.value || 0)
    ]),
    line("receivables", "Receivables", receivables, [
      ...receivableRows.map((r) => detail(r.party_name, r.balance)),
      ...openingReceivableRows.filter((r) => Number(r.balance) > 0).map((r) => detail(`${r.party_name} (opening)`, r.balance))
    ]),
    line("supplier_advances", "Supplier advances", round2(supplierAdvances.reduce((s, a) => s + a.balance, 0)),
      supplierAdvances.map((a) => detail(a.partyName, a.balance))),
    line("salary_advances", "Salary advances", round2(salaryAdvances.reduce((s, a) => s + a.balance, 0)),
      salaryAdvances.map((a) => detail(a.employeeName, a.balance))),
    line("repair_balance_due", "Repair balance due", repairBalanceDue)
  ];

  const liabilities = [
    line("payables", "Payables", payables, [
      ...payableRows.map((r) => detail(r.party_name, r.balance)),
      ...openingPayableRows.filter((r) => Number(r.balance) > 0).map((r) => detail(`${r.party_name} (opening)`, r.balance))
    ]),
    line("customer_advances", "Customer advances", round2(customerAdvances.reduce((s, a) => s + a.balance, 0)),
      customerAdvances.map((a) => detail(a.partyName, a.balance))),
    line("dividend_payable", "Dividend payable", dividendPayable,
      partners.filter((p) => p.dividendPayable !== 0).map((p) => detail(p.name, p.dividendPayable))),
    line("unpaid_salary", "Unpaid salary", round2(unpaidSalaryRows.reduce((s, r) => s + Number(r.balance || 0), 0)),
      unpaidSalaryRows.map((r) => detail(`${r.employee_name} (${r.salary_month})`, r.balance))),
    line("repair_advances_held", "Repair advances held", repairAdvancesHeld),
    line("sales_tax_payable", "Sales tax collected", salesTaxPayable)
  ];

  const equity = [
    line("partner_capital", "Partner capital", partnerCapital,
      partners.filter((p) => p.capital !== 0).map((p) => detail(p.name, p.capital))),
    line("partner_current_profit", "Partner current profit accounts", partnerCurrentProfit,
      partners.filter((p) => p.currentProfit !== 0).map((p) => detail(p.name, p.currentProfit))),
    line("unallocated_retained_profit", "Unallocated retained profit / (loss)", unallocatedRetained, [
      detail("Cumulative profit to date", breakdown.netProfit),
      detail("Salary advance adjustment (advance is not a cost)", salaryAdjustment),
      detail("Less: profit allocated by declarations", -allocatedProfit)
    ]),
    line("opening_balances_net", "Opening balances (net)", openingNet, [
      detail("Opening cash and bank", openingCashBank),
      detail("Opening stock", openingStock),
      detail("Opening receivables", openingReceivablesTotal),
      detail("Less: opening payables", -openingPayablesTotal)
    ])
  ];

  const totalOf = (lines) => round2(lines.reduce((s, l) => s + l.amount, 0));
  const totalAssets = totalOf(assets);
  const totalLiabilities = totalOf(liabilities);
  const totalEquity = totalOf(equity);
  const liabilitiesAndEquity = round2(totalLiabilities + totalEquity);
  const difference = round2(totalAssets - liabilitiesAndEquity);

  return {
    asOf,
    branchId: oneBranch ? Number(branchId) : null,
    accounts: accountRows,
    sections: {
      assets: { lines: assets, total: totalAssets },
      liabilities: { lines: liabilities, total: totalLiabilities },
      equity: { lines: equity, total: totalEquity }
    },
    totals: {
      assets: totalAssets,
      liabilities: totalLiabilities,
      equity: totalEquity,
      liabilitiesAndEquity,
      difference,
      balanced: Math.abs(difference) < 0.01
    },
    notes: [
      "Customer advances are a liability and supplier advances are an asset, shown gross.",
      "Unpaid salary is a liability; salary advance still to be deducted is an asset.",
      "Salary cost in retained profit is gross salary + bonus less deductions withheld; a salary advance is not a cost.",
      "Stock, receivables and payables use current recorded balances for documents dated up to the as-of date; the difference is shown plainly and is never plugged."
    ]
  };
}

export async function listAccountOpeningBalances(businessId, branchId) {
  const oneBranch = branchId !== null && branchId !== undefined && branchId !== "all";
  const params = { businessId };
  if (oneBranch) params.branchId = Number(branchId);
  const rows = await query(
    `SELECT aob.id, aob.business_id, aob.branch_id, b.name AS branch_name,
            aob.account, aob.opening_amount, aob.balance_date, aob.notes,
            aob.created_at, aob.updated_at
     FROM account_opening_balances aob
     JOIN branches b ON b.id = aob.branch_id
     WHERE aob.business_id = :businessId ${oneBranch ? "AND aob.branch_id = :branchId" : ""}
     ORDER BY b.name, aob.account`,
    params
  );
  return rows.map((row) => ({
    ...row,
    opening_amount: Number(row.opening_amount || 0),
    balance_date: row.balance_date instanceof Date
      ? row.balance_date.toISOString().slice(0, 10)
      : String(row.balance_date || "").slice(0, 10)
  }));
}

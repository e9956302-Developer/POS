import { query } from "../db/pool.js";
import { round2, computeBranchProfitBreakdown } from "./partnerEquity.js";
import { computeBalanceSheet, normalizeAccount } from "./balanceSheet.js";

// Structured drill-down for every Balance Sheet consolidated head
// (owner-approved 28 Dec 2026). Clicking a head shows the records behind
// it; detail totals reconcile to the head, and any difference caused by
// capped/excluded anomalies is returned plainly, never plugged.

export const BALANCE_SHEET_LINE_KEYS = [
  "cash_and_bank", "inventory", "receivables", "supplier_advances",
  "salary_advances", "repair_balance_due", "payables", "customer_advances",
  "dividend_payable", "unpaid_salary", "repair_advances_held",
  "sales_tax_payable", "partner_capital", "partner_current_profit",
  "unallocated_retained_profit", "opening_balances_net"
];

const ACCOUNT_LABELS = {
  cash: "Cash", bank_transfer: "Bank", mobile_wallet: "Mobile wallet",
  cheque: "Cheque", card: "Card", other: "Other"
};

const col = (key, label, type = "text") => ({ key, label, type });
const num = (value) => round2(value || 0);
const dateOnly = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};
const detailRow = (id, label, amount, fields = {}, extra = {}) => ({
  id: String(id), label, amount: num(amount), fields, ...extra
});
const eventText = (events) => events.filter(Boolean).join("; ") || null;

function accountExpr(alias) {
  return `CASE LOWER(COALESCE(${alias}.account, ${alias}.payment_method, 'cash'))
            WHEN 'bank' THEN 'bank_transfer'
            WHEN 'wallet' THEN 'mobile_wallet'
            WHEN 'online' THEN 'mobile_wallet'
            ELSE LOWER(COALESCE(${alias}.account, ${alias}.payment_method, 'cash')) END`;
}

function scopeFor(businessId, branchId, asOf) {
  const oneBranch = branchId !== null && branchId !== undefined && branchId !== "all";
  const params = { businessId, asOf };
  if (oneBranch) params.branchId = Number(branchId);
  return {
    oneBranch,
    params,
    bc: (alias) => (oneBranch ? `AND ${alias}.branch_id = :branchId` : ""),
    partyBranch: oneBranch ? "AND (p.branch_id = :branchId OR p.branch_id IS NULL)" : ""
  };
}

async function cashDetails({ params, bc }) {
  const [opening, payments, expenses, partner, salaryAdvances, repairs] = await Promise.all([
    query(
      `SELECT aob.branch_id, b.name AS branch_name, aob.account,
              COALESCE(SUM(aob.opening_amount), 0) AS total
       FROM account_opening_balances aob
       JOIN branches b ON b.id = aob.branch_id
       WHERE aob.business_id = :businessId ${bc("aob")} AND aob.balance_date <= :asOf
       GROUP BY aob.branch_id, b.name, aob.account`, params),
    query(
      `SELECT p.branch_id, b.name AS branch_name, ${accountExpr("p")} AS account,
              COALESCE(SUM(CASE WHEN p.direction = 'in' THEN p.amount ELSE 0 END), 0) AS total_in,
              COALESCE(SUM(CASE WHEN p.direction = 'out' THEN p.amount ELSE 0 END), 0) AS total_out
       FROM payments p JOIN branches b ON b.id = p.branch_id
       WHERE b.business_id = :businessId ${bc("p")} AND p.payment_date <= :asOf
         AND COALESCE(p.status, 'posted') != 'reversed'
         AND COALESCE(p.voucher_kind, 'payment') != 'advance_application'
         AND NOT EXISTS (SELECT 1 FROM sale_orders so WHERE p.reference_type = 'sale'
                           AND so.id = p.reference_id AND COALESCE(so.is_deleted, 0) = 1)
         AND NOT EXISTS (SELECT 1 FROM purchase_orders po WHERE p.reference_type = 'purchase'
                           AND po.id = p.reference_id AND COALESCE(po.is_deleted, 0) = 1)
       GROUP BY p.branch_id, b.name, ${accountExpr("p")}`, params),
    query(
      `SELECT e.branch_id, b.name AS branch_name, ${accountExpr("e")} AS account,
              COALESCE(SUM(e.amount), 0) AS total
       FROM expenses e JOIN branches b ON b.id = e.branch_id
       WHERE b.business_id = :businessId ${bc("e")} AND e.expense_date <= :asOf
         AND COALESCE(e.is_deleted, 0) = 0
       GROUP BY e.branch_id, b.name, ${accountExpr("e")}`, params),
    query(
      `SELECT pt.branch_id, b.name AS branch_name, ${accountExpr("pt")} AS account,
              COALESCE(SUM(CASE WHEN pt.direction = 'in' THEN pt.amount ELSE 0 END), 0) AS total_in,
              COALESCE(SUM(CASE WHEN pt.direction = 'out' THEN pt.amount ELSE 0 END), 0) AS total_out
       FROM partner_transactions pt JOIN branches b ON b.id = pt.branch_id
       WHERE pt.business_id = :businessId ${bc("pt")} AND pt.transaction_date <= :asOf
         AND COALESCE(pt.is_reversed, 0) = 0
       GROUP BY pt.branch_id, b.name, ${accountExpr("pt")}`, params),
    query(
      `SELECT ea.branch_id, b.name AS branch_name, COALESCE(SUM(ea.amount), 0) AS total
       FROM employee_advances ea JOIN branches b ON b.id = ea.branch_id
       WHERE ea.business_id = :businessId ${bc("ea")} AND ea.advance_date <= :asOf
         AND ea.status IN ('pending', 'deducted')
       GROUP BY ea.branch_id, b.name`, params),
    query(
      `SELECT rt.branch_id, b.name AS branch_name,
              COALESCE(SUM(rt.advance_paid), 0) AS advances_received,
              COALESCE(SUM(CASE WHEN rt.status = 'delivered'
                                THEN COALESCE(rt.refund_amount, 0) ELSE 0 END), 0) AS refunds_paid
       FROM repair_tickets rt JOIN branches b ON b.id = rt.branch_id
       WHERE rt.business_id = :businessId ${bc("rt")} AND rt.received_date <= :asOf
         AND rt.status != 'cancelled'
       GROUP BY rt.branch_id, b.name`, params)
  ]);

  const accounts = new Map();
  const accountOf = (branchId, branchName, account) => {
    const normalized = normalizeAccount(account);
    const key = `${branchId || 0}:${normalized}`;
    if (!accounts.has(key)) {
      accounts.set(key, {
        branchId: branchId || null, branch: branchName || null, account: normalized,
        opening: 0, paymentsIn: 0, paymentsOut: 0, expenses: 0,
        partnerIn: 0, partnerOut: 0, salaryAdvancesOut: 0, repairAdvancesNet: 0
      });
    }
    return accounts.get(key);
  };
  for (const r of opening) accountOf(r.branch_id, r.branch_name, r.account).opening += Number(r.total || 0);
  for (const r of payments) {
    const a = accountOf(r.branch_id, r.branch_name, r.account);
    a.paymentsIn += Number(r.total_in || 0); a.paymentsOut += Number(r.total_out || 0);
  }
  for (const r of expenses) accountOf(r.branch_id, r.branch_name, r.account).expenses += Number(r.total || 0);
  for (const r of partner) {
    const a = accountOf(r.branch_id, r.branch_name, r.account);
    a.partnerIn += Number(r.total_in || 0); a.partnerOut += Number(r.total_out || 0);
  }
  for (const r of salaryAdvances) accountOf(r.branch_id, r.branch_name, "cash").salaryAdvancesOut += Number(r.total || 0);
  for (const r of repairs) {
    accountOf(r.branch_id, r.branch_name, "cash").repairAdvancesNet +=
      Number(r.advances_received || 0) - Number(r.refunds_paid || 0);
  }
  if (!accounts.size) accountOf(params.branchId || null, null, "cash");

  return {
    columns: [
      col("branch", "Branch"), col("account", "Account"),
      col("opening", "Opening", "money"), col("paymentsIn", "Payments in", "money"),
      col("paymentsOut", "Payments out", "money"), col("expenses", "Expenses", "money"),
      col("partnerIn", "Partner in", "money"), col("partnerOut", "Partner out", "money"),
      col("salaryAdvancesOut", "Salary advances out", "money"),
      col("repairAdvancesNet", "Repair advances net", "money")
    ],
    rows: [...accounts.values()].map((a) => detailRow(
      `cash:${a.branchId || 0}:${a.account}`,
      ACCOUNT_LABELS[a.account] || a.account.replace(/_/g, " "),
      a.opening + a.paymentsIn - a.paymentsOut - a.expenses + a.partnerIn - a.partnerOut
        - a.salaryAdvancesOut + a.repairAdvancesNet,
      {
        branch: a.branch, account: ACCOUNT_LABELS[a.account] || a.account,
        opening: num(a.opening), paymentsIn: num(a.paymentsIn), paymentsOut: num(a.paymentsOut),
        expenses: num(a.expenses), partnerIn: num(a.partnerIn), partnerOut: num(a.partnerOut),
        salaryAdvancesOut: num(a.salaryAdvancesOut), repairAdvancesNet: num(a.repairAdvancesNet)
      }
    ))
  };
}

async function inventoryDetails({ params, bc }) {
  const [handsets, products] = await Promise.all([
    query(
      `SELECT mu.branch_id, b.name AS branch_name, mm.id AS model_id, mm.company,
              mm.model_name, mm.variant, mm.color, mm.storage,
              COUNT(*) AS quantity, COALESCE(AVG(mu.cost_price), 0) AS avg_cost,
              COALESCE(SUM(mu.cost_price), 0) AS value
       FROM mobile_units mu
       JOIN branches b ON b.id = mu.branch_id
       JOIN mobile_models mm ON mm.id = mu.model_id
       JOIN purchase_orders po ON po.id = mu.purchase_order_id
       WHERE mu.business_id = :businessId ${bc("mu")}
         AND mu.current_status = 'in_stock' AND po.purchase_date <= :asOf
       GROUP BY mu.branch_id, b.name, mm.id, mm.company, mm.model_name,
                mm.variant, mm.color, mm.storage`, params),
    query(
      `SELECT ps.branch_id, b.name AS branch_name, p.id AS product_id, p.name,
              p.sku, p.barcode, p.item_type, c.name AS category,
              ps.quantity, COALESCE(ps.avg_cost, p.cost_price, 0) AS avg_cost,
              ps.quantity * COALESCE(ps.avg_cost, p.cost_price, 0) AS value
       FROM product_stocks ps
       JOIN branches b ON b.id = ps.branch_id
       JOIN products p ON p.id = ps.product_id AND p.business_id = ps.business_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE ps.business_id = :businessId ${bc("ps")} AND p.is_active = 1
         AND p.item_type IN ('accessory', 'part') AND ps.quantity > 0`, params)
  ]);
  return {
    columns: [
      col("branch", "Branch"), col("kind", "Kind"), col("category", "Category / Company"),
      col("sku", "SKU"), col("barcode", "Barcode"), col("quantity", "Qty", "number"),
      col("avgCost", "Average cost", "money")
    ],
    note: "Current recorded stock at cost; product stock has no historical snapshot.",
    rows: [
      ...handsets.map((r) => {
        const name = [r.company, r.model_name, r.variant, r.color, r.storage].filter(Boolean).join(" ");
        return detailRow(`handset:${r.branch_id}:${r.model_id}`, name, r.value, {
          branch: r.branch_name, kind: "Handset", category: r.company, sku: null, barcode: null,
          quantity: Number(r.quantity || 0), avgCost: num(r.avg_cost)
        }, { itemHistory: { kind: "model", id: r.model_id, name, branchId: r.branch_id } });
      }),
      ...products.map((r) => detailRow(`product:${r.branch_id}:${r.product_id}`, r.name, r.value, {
        branch: r.branch_name, kind: r.item_type === "part" ? "Repair part" : "Accessory",
        category: r.category, sku: r.sku, barcode: r.barcode,
        quantity: Number(r.quantity || 0), avgCost: num(r.avg_cost)
      }, { itemHistory: { kind: "product", id: r.product_id, name: r.name, branchId: r.branch_id } }))
    ]
  };
}

async function receivablePayableDetails(kind, { params, bc, partyBranch }) {
  const receivable = kind === "receivables";
  const docs = await query(
    receivable
      ? `SELECT r.id, r.branch_id, b.name AS branch_name, r.party_id,
                COALESCE(p.name, 'Walk-in customer') AS party_name,
                so.invoice_number AS document, so.sale_date AS document_date,
                COALESCE(r.due_date, so.due_date) AS due_date,
                r.total_amount AS original, r.paid_amount AS paid,
                r.balance_amount AS balance, r.status
         FROM receivables r
         JOIN sale_orders so ON so.id = r.sale_order_id
         JOIN branches b ON b.id = r.branch_id
         LEFT JOIN parties p ON p.id = r.party_id
         WHERE b.business_id = :businessId ${bc("r")} AND r.balance_amount > 0
           AND so.sale_date <= :asOf AND COALESCE(so.is_deleted, 0) = 0`
      : `SELECT pbl.id, pbl.branch_id, b.name AS branch_name, pbl.party_id,
                COALESCE(p.name, 'Supplier') AS party_name,
                po.invoice_number AS document, po.purchase_date AS document_date,
                COALESCE(pbl.due_date, po.due_date) AS due_date,
                pbl.total_amount AS original, pbl.paid_amount AS paid,
                pbl.balance_amount AS balance, pbl.status
         FROM payables pbl
         JOIN purchase_orders po ON po.id = pbl.purchase_order_id
         JOIN branches b ON b.id = pbl.branch_id
         LEFT JOIN parties p ON p.id = pbl.party_id
         WHERE b.business_id = :businessId ${bc("pbl")} AND pbl.balance_amount > 0
           AND po.purchase_date <= :asOf AND COALESCE(po.is_deleted, 0) = 0`,
    params
  );
  const openings = await query(
    `SELECT p.id, p.branch_id, b.name AS branch_name, p.name AS party_name,
            p.opening_balance AS original,
            COALESCE(p.opening_balance_paid, 0) AS paid,
            GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) AS balance,
            p.opening_balance_date AS document_date
     FROM parties p LEFT JOIN branches b ON b.id = p.branch_id
     WHERE p.business_id = :businessId ${partyBranch} AND p.opening_balance > 0
       AND (p.opening_balance_type = '${receivable ? "receivable" : "payable"}'
            OR (p.opening_balance_type IS NULL
                AND p.party_type = '${receivable ? "customer" : "vendor"}'))
       AND (p.opening_balance_date IS NULL OR p.opening_balance_date <= :asOf)`,
    params
  );
  const columns = [
    col("party", "Party"), col("branch", "Branch"), col("document", "Document"),
    col("documentDate", "Date", "date"), col("dueDate", "Due date", "date"),
    col("original", "Original", "money"), col("paid", "Paid", "money"),
    col("status", "Status")
  ];
  return {
    columns,
    note: "Current recorded balance for documents dated up to the as-of date.",
    rows: [
      ...docs.map((r) => detailRow(`${kind}:${r.id}`, r.party_name, r.balance, {
        party: r.party_name, branch: r.branch_name, document: r.document,
        documentDate: dateOnly(r.document_date), dueDate: dateOnly(r.due_date),
        original: num(r.original), paid: num(r.paid), status: r.status
      })),
      ...openings.filter((r) => Number(r.balance) > 0).map((r) => detailRow(
        `${kind}-opening:${r.id}`, `${r.party_name} (opening)`, r.balance, {
          party: r.party_name, branch: r.branch_name, document: "Opening balance",
          documentDate: dateOnly(r.document_date), dueDate: null,
          original: num(r.original), paid: num(r.paid), status: "opening"
        }))
    ]
  };
}

async function partyAdvanceDetails(direction, { params, bc }) {
  const rows = await query(
    `SELECT p.branch_id, b.name AS branch_name, p.party_id,
            COALESCE(pt.name, 'Party') AS party_name,
            COALESCE(SUM(CASE WHEN COALESCE(p.voucher_kind, 'payment') != 'advance_application'
                              THEN COALESCE(p.advance_amount, 0) ELSE 0 END), 0) AS taken,
            COALESCE(SUM(CASE WHEN COALESCE(p.voucher_kind, 'payment') = 'advance_application'
                              THEN p.amount ELSE 0 END), 0) AS applied
     FROM payments p
     JOIN branches b ON b.id = p.branch_id
     LEFT JOIN parties pt ON pt.id = p.party_id
     WHERE b.business_id = :businessId ${bc("p")} AND p.direction = '${direction}'
       AND p.payment_date <= :asOf AND COALESCE(p.status, 'posted') != 'reversed'
       AND (COALESCE(p.advance_amount, 0) > 0
            OR COALESCE(p.voucher_kind, 'payment') = 'advance_application')
     GROUP BY p.branch_id, b.name, p.party_id, pt.name`,
    params
  );
  const events = await query(
    `SELECT p.branch_id, p.party_id, p.payment_number, p.payment_date, p.amount,
            p.advance_amount, p.voucher_kind
     FROM payments p JOIN branches b ON b.id = p.branch_id
     WHERE b.business_id = :businessId ${bc("p")} AND p.direction = '${direction}'
       AND p.payment_date <= :asOf AND COALESCE(p.status, 'posted') != 'reversed'
       AND (COALESCE(p.advance_amount, 0) > 0
            OR COALESCE(p.voucher_kind, 'payment') = 'advance_application')
     ORDER BY p.payment_date, p.id`,
    params
  );
  const eventsByKey = new Map();
  for (const e of events) {
    const key = `${e.branch_id}:${e.party_id || 0}`;
    const applied = e.voucher_kind === "advance_application";
    const text = `${applied ? "Applied" : "Taken"} ${e.payment_number || ""} ${dateOnly(e.payment_date) || ""} Rs. ${num(applied ? e.amount : e.advance_amount).toLocaleString()}`.trim();
    eventsByKey.set(key, [...(eventsByKey.get(key) || []), text]);
  }
  return {
    columns: [
      col("party", "Party"), col("branch", "Branch"), col("taken", "Advance taken", "money"),
      col("applied", "Applied", "money"), col("status", "Status"), col("events", "Vouchers")
    ],
    rows: rows
      .map((r) => ({ ...r, balance: num(Number(r.taken || 0) - Number(r.applied || 0)) }))
      .filter((r) => Math.abs(r.balance) > 0.004 || Number(r.taken) || Number(r.applied))
      .map((r) => detailRow(
        `advance-${direction}:${r.branch_id}:${r.party_id || 0}`, r.party_name, r.balance, {
          party: r.party_name, branch: r.branch_name, taken: num(r.taken),
          applied: num(r.applied),
          status: r.balance < -0.004 ? "Anomaly: applied exceeds taken" : "Advance remaining",
          events: eventText(eventsByKey.get(`${r.branch_id}:${r.party_id || 0}`) || [])
        }))
  };
}

async function salaryAdvanceDetails({ params, bc, oneBranch }) {
  const rows = await query(
    `SELECT e.id, e.branch_id, b.name AS branch_name, e.full_name AS employee_name,
            COALESCE((SELECT SUM(ea.amount) FROM employee_advances ea
                      WHERE ea.employee_id = e.id AND ea.business_id = :businessId
                        ${oneBranch ? "AND ea.branch_id = :branchId" : ""}
                        AND ea.advance_date <= :asOf
                        AND ea.status IN ('pending', 'deducted')), 0) AS granted,
            COALESCE((SELECT SUM(es.advance_deduction) FROM employee_salaries es
                      WHERE es.employee_id = e.id AND es.business_id = :businessId
                        ${oneBranch ? "AND es.branch_id = :branchId" : ""}
                        AND es.payment_date <= :asOf), 0) AS deducted
     FROM employees e JOIN branches b ON b.id = e.branch_id
     WHERE e.business_id = :businessId ${oneBranch ? "AND e.branch_id = :branchId" : ""}`,
    params
  );
  const [advances, deductions] = await Promise.all([
    query(
      `SELECT ea.employee_id, ea.amount, ea.advance_date, ea.status, ea.deducted_in_month
       FROM employee_advances ea
       WHERE ea.business_id = :businessId ${bc("ea")} AND ea.advance_date <= :asOf
         AND ea.status IN ('pending', 'deducted') ORDER BY ea.advance_date, ea.id`, params),
    query(
      `SELECT es.employee_id, es.advance_deduction AS amount, es.salary_month, es.payment_date
       FROM employee_salaries es
       WHERE es.business_id = :businessId ${bc("es")} AND es.payment_date <= :asOf
         AND COALESCE(es.advance_deduction, 0) != 0 ORDER BY es.payment_date, es.id`, params)
  ]);
  const eventsByEmployee = new Map();
  for (const e of advances) {
    eventsByEmployee.set(e.employee_id, [...(eventsByEmployee.get(e.employee_id) || []),
      `Advance ${dateOnly(e.advance_date)} Rs. ${num(e.amount).toLocaleString()} (${e.status}${e.deducted_in_month ? ` ${e.deducted_in_month}` : ""})`]);
  }
  for (const e of deductions) {
    eventsByEmployee.set(e.employee_id, [...(eventsByEmployee.get(e.employee_id) || []),
      `Deducted ${e.salary_month} Rs. ${num(e.amount).toLocaleString()}`]);
  }
  return {
    columns: [
      col("employee", "Employee"), col("branch", "Branch"), col("granted", "Granted", "money"),
      col("deducted", "Deducted", "money"), col("excessDeducted", "Excess deducted", "money"),
      col("status", "Status"), col("events", "Advances / deductions")
    ],
    rows: rows
      .filter((r) => Number(r.granted) || Number(r.deducted))
      .map((r) => {
        const granted = Number(r.granted || 0);
        const deducted = Number(r.deducted || 0);
        return detailRow(`salary-advance:${r.id}`, r.employee_name, Math.max(0, granted - deducted), {
          employee: r.employee_name, branch: r.branch_name, granted: num(granted),
          deducted: num(deducted), excessDeducted: num(Math.max(0, deducted - granted)),
          status: deducted > granted ? "Anomaly: deducted exceeds granted" : "Advance remaining",
          events: eventText(eventsByEmployee.get(r.id) || [])
        });
      })
  };
}

async function repairDetails(kind, { params, bc }) {
  const due = kind === "repair_balance_due";
  const rows = await query(
    `SELECT rt.id, rt.branch_id, b.name AS branch_name, rt.ticket_number,
            rt.customer_name, rt.model_name, rt.status, rt.received_date,
            rt.delivered_date, rt.actual_cost, rt.advance_paid, rt.refund_amount
     FROM repair_tickets rt JOIN branches b ON b.id = rt.branch_id
     WHERE rt.business_id = :businessId ${bc("rt")} AND rt.received_date <= :asOf
       AND ${due
         ? "rt.status = 'delivered' AND (rt.delivered_date IS NULL OR rt.delivered_date <= :asOf)"
         : "rt.status NOT IN ('cancelled', 'delivered') AND COALESCE(rt.advance_paid, 0) > 0"}
     ORDER BY rt.received_date, rt.id`,
    params
  );
  return {
    columns: [
      col("ticket", "Ticket"), col("customer", "Customer"), col("branch", "Branch"),
      col("model", "Model"), col("status", "Status"), col("receivedDate", "Received", "date"),
      col("deliveredDate", "Delivered", "date"), col("actualCost", "Actual cost", "money"),
      col("advance", "Advance", "money"), col("refund", "Refund", "money")
    ],
    rows: rows.map((r) => {
      const rawBalance = Number(r.actual_cost || 0) - Number(r.advance_paid || 0) - Number(r.refund_amount || 0);
      return detailRow(`repair:${r.id}`, `${r.ticket_number} — ${r.customer_name}`,
        due ? Math.max(0, rawBalance) : r.advance_paid, {
          ticket: r.ticket_number, customer: r.customer_name, branch: r.branch_name,
          model: r.model_name,
          status: due && rawBalance < -0.004 ? `${r.status} (advance/refund exceeds cost)` : r.status,
          receivedDate: dateOnly(r.received_date), deliveredDate: dateOnly(r.delivered_date),
          actualCost: num(r.actual_cost), advance: num(r.advance_paid), refund: num(r.refund_amount)
        });
    }).filter((r) => due ? true : r.amount > 0)
  };
}

async function salesTaxDetails({ params, bc }) {
  const rows = await query(
    `SELECT so.id, so.branch_id, b.name AS branch_name, so.invoice_number,
            so.sale_date, COALESCE(p.name, 'Walk-in customer') AS customer,
            so.total_amount, so.tax_amount
     FROM sale_orders so
     JOIN branches b ON b.id = so.branch_id
     LEFT JOIN parties p ON p.id = so.customer_id
     WHERE b.business_id = :businessId ${bc("so")} AND so.sale_date <= :asOf
       AND COALESCE(so.is_deleted, 0) = 0 AND COALESCE(so.tax_amount, 0) != 0
     ORDER BY so.sale_date, so.id`,
    params
  );
  return {
    columns: [
      col("invoice", "Invoice"), col("date", "Date", "date"), col("customer", "Customer"),
      col("branch", "Branch"), col("saleTotal", "Sale total", "money")
    ],
    note: "Tax collected on sales. Tax remittances/payments are not tracked in the system.",
    rows: rows.map((r) => detailRow(`sales-tax:${r.id}`, r.invoice_number, r.tax_amount, {
      invoice: r.invoice_number, date: dateOnly(r.sale_date), customer: r.customer,
      branch: r.branch_name, saleTotal: num(r.total_amount)
    }))
  };
}

async function partnerSummaries({ params, bc, oneBranch }) {
  const [partners, openings, transactions, declarations, payouts] = await Promise.all([
    query("SELECT p.id, p.name FROM partners p WHERE p.business_id = :businessId ORDER BY p.name", params),
    query(
      `SELECT pob.id, pob.partner_id, pob.branch_id, b.name AS branch_name, pob.component,
              pob.amount, pob.balance_date
       FROM partner_opening_balances pob JOIN branches b ON b.id = pob.branch_id
       WHERE pob.business_id = :businessId ${bc("pob")} AND pob.balance_date <= :asOf
       ORDER BY pob.balance_date, pob.id`, params),
    query(
      `SELECT pt.id, pt.partner_id, pt.branch_id, b.name AS branch_name,
              pt.transaction_type, pt.amount, pt.transaction_date, pt.voucher_number,
              COALESCE(pt.account, pt.payment_method) AS account
       FROM partner_transactions pt JOIN branches b ON b.id = pt.branch_id
       WHERE pt.business_id = :businessId ${bc("pt")} AND pt.transaction_date <= :asOf
         AND COALESCE(pt.is_reversed, 0) = 0
       ORDER BY pt.transaction_date, pt.id`, params),
    query(
      `SELECT ddl.id, ddl.partner_id, ddl.branch_id, b.name AS branch_name,
              dd.declaration_number, dd.period_start, dd.period_end, dd.status AS declaration_status,
              ddl.share_percentage, ddl.allocated_amount, ddl.declared_amount,
              ddl.paid_amount, ddl.remaining_payable, ddl.status, DATE(dd.created_at) AS declared_date
       FROM dividend_declaration_lines ddl
       JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
       JOIN branches b ON b.id = ddl.branch_id
       WHERE ddl.business_id = :businessId ${bc("ddl")}
         AND COALESCE(dd.is_reversed, 0) = 0 AND DATE(dd.created_at) <= :asOf
       ORDER BY dd.created_at, ddl.id`, params),
    query(
      `SELECT dpa.id, dpa.partner_id, pt.branch_id, b.name AS branch_name,
              dpa.allocated_amount, pt.transaction_date, pt.voucher_number,
              dd.declaration_number
       FROM dividend_payout_allocations dpa
       JOIN partner_transactions pt ON pt.id = dpa.partner_transaction_id
       JOIN dividend_declarations dd ON dd.id = dpa.declaration_id
       JOIN branches b ON b.id = pt.branch_id
       WHERE dpa.business_id = :businessId ${oneBranch ? "AND pt.branch_id = :branchId" : ""}
         AND COALESCE(dpa.is_reversed, 0) = 0 AND COALESCE(pt.is_reversed, 0) = 0
         AND pt.transaction_date <= :asOf
       ORDER BY pt.transaction_date, dpa.id`, params)
  ]);
  return partners.map((partner) => {
    const ownOpenings = openings.filter((r) => r.partner_id === partner.id);
    const ownTx = transactions.filter((r) => r.partner_id === partner.id);
    const ownDecl = declarations.filter((r) => r.partner_id === partner.id);
    const ownPayouts = payouts.filter((r) => r.partner_id === partner.id);
    const sum = (rows, field = "amount") => rows.reduce((s, r) => s + Number(r[field] || 0), 0);
    const openingCapital = sum(ownOpenings.filter((r) => r.component === "capital"));
    const openingProfit = sum(ownOpenings.filter((r) => r.component === "current_profit"));
    const injections = sum(ownTx.filter((r) => r.transaction_type === "capital_injection"));
    const withdrawals = sum(ownTx.filter((r) => r.transaction_type === "capital_withdrawal"));
    const drawings = sum(ownTx.filter((r) => r.transaction_type === "drawing"));
    const allocated = sum(ownDecl, "allocated_amount");
    const declared = sum(ownDecl, "declared_amount");
    const paid = sum(ownPayouts, "allocated_amount");
    return {
      ...partner, openings: ownOpenings, transactions: ownTx,
      declarations: ownDecl, payouts: ownPayouts,
      openingCapital, openingProfit, injections, withdrawals, drawings,
      allocated, declared, paid,
      capital: num(openingCapital + injections - withdrawals),
      currentProfit: num(openingProfit + allocated - drawings - declared),
      dividendPayable: num(Math.max(0, declared - paid)),
      overpaid: num(Math.max(0, paid - declared))
    };
  });
}

async function dividendPayableDetails(scope) {
  const partners = await partnerSummaries(scope);
  return {
    columns: [
      col("partner", "Partner"), col("declared", "Declared", "money"),
      col("paid", "Paid", "money"), col("overpaid", "Overpaid", "money"),
      col("status", "Status"), col("events", "Declarations / payouts")
    ],
    rows: partners.filter((p) => p.declared || p.paid).map((p) => detailRow(
      `dividend-payable:${p.id}`, p.name, p.dividendPayable, {
        partner: p.name, declared: num(p.declared), paid: num(p.paid), overpaid: p.overpaid,
        status: p.overpaid > 0 ? "Anomaly: overpaid" : p.dividendPayable === 0 ? "Paid" : p.paid > 0 ? "Partially paid" : "Unpaid",
        events: eventText([
          ...p.declarations.map((d) => `${d.declaration_number} ${dateOnly(d.period_start) || ""} to ${dateOnly(d.period_end) || ""} share ${Number(d.share_percentage || 0)}% declared Rs. ${num(d.declared_amount).toLocaleString()} (${d.status})`),
          ...p.payouts.map((d) => `Paid ${d.voucher_number} ${dateOnly(d.transaction_date)} Rs. ${num(d.allocated_amount).toLocaleString()} against ${d.declaration_number}`)
        ])
      }))
  };
}

async function unpaidSalaryDetails({ params, bc }) {
  const rows = await query(
    `SELECT es.id, es.branch_id, b.name AS branch_name, e.full_name AS employee_name,
            es.salary_month, es.base_salary, es.bonus, es.advance_deduction,
            es.deductions, es.net_salary, es.payment_date, es.status
     FROM employee_salaries es
     JOIN employees e ON e.id = es.employee_id
     JOIN branches b ON b.id = es.branch_id
     WHERE es.business_id = :businessId ${bc("es")} AND es.status = 'pending'
       AND es.payment_date <= :asOf
     ORDER BY es.salary_month, e.full_name`,
    params
  );
  return {
    columns: [
      col("employee", "Employee"), col("branch", "Branch"), col("month", "Month"),
      col("base", "Base", "money"), col("bonus", "Bonus", "money"),
      col("advanceDeduction", "Advance deduction", "money"),
      col("deductions", "Deductions", "money"), col("paymentDate", "Payment date", "date"),
      col("status", "Status")
    ],
    rows: rows.map((r) => detailRow(`unpaid-salary:${r.id}`,
      `${r.employee_name} (${r.salary_month})`, r.net_salary, {
        employee: r.employee_name, branch: r.branch_name, month: r.salary_month,
        base: num(r.base_salary), bonus: num(r.bonus),
        advanceDeduction: num(r.advance_deduction), deductions: num(r.deductions),
        paymentDate: dateOnly(r.payment_date), status: r.status
      }))
  };
}

async function partnerCapitalDetails(scope) {
  const partners = await partnerSummaries(scope);
  return {
    columns: [
      col("partner", "Partner"), col("opening", "Opening capital", "money"),
      col("injections", "Injections", "money"), col("withdrawals", "Withdrawals", "money"),
      col("events", "Vouchers")
    ],
    rows: partners
      .filter((p) => p.openingCapital || p.injections || p.withdrawals || p.capital)
      .map((p) => detailRow(`partner-capital:${p.id}`, p.name, p.capital, {
        partner: p.name, opening: num(p.openingCapital), injections: num(p.injections),
        withdrawals: num(p.withdrawals),
        events: eventText([
          ...p.openings.filter((r) => r.component === "capital")
            .map((r) => `Opening ${dateOnly(r.balance_date)} ${r.branch_name} Rs. ${num(r.amount).toLocaleString()}`),
          ...p.transactions.filter((r) => ["capital_injection", "capital_withdrawal"].includes(r.transaction_type))
            .map((r) => `${r.voucher_number} ${dateOnly(r.transaction_date)} ${r.branch_name} ${r.transaction_type.replace(/_/g, " ")} Rs. ${num(r.amount).toLocaleString()} (${r.account || "cash"})`)
        ])
      }))
  };
}

async function partnerCurrentProfitDetails(scope) {
  const partners = await partnerSummaries(scope);
  return {
    columns: [
      col("partner", "Partner"), col("opening", "Opening current profit", "money"),
      col("allocated", "Allocated profit / (loss)", "money"),
      col("drawings", "Drawings", "money"), col("declared", "Declared dividend", "money"),
      col("events", "Declarations / drawings")
    ],
    rows: partners
      .filter((p) => p.openingProfit || p.allocated || p.drawings || p.declared || p.currentProfit)
      .map((p) => detailRow(`partner-current:${p.id}`, p.name, p.currentProfit, {
        partner: p.name, opening: num(p.openingProfit), allocated: num(p.allocated),
        drawings: num(p.drawings), declared: num(p.declared),
        events: eventText([
          ...p.openings.filter((r) => r.component === "current_profit")
            .map((r) => `Opening ${dateOnly(r.balance_date)} ${r.branch_name} Rs. ${num(r.amount).toLocaleString()}`),
          ...p.declarations.map((d) => `${d.declaration_number} allocated Rs. ${num(d.allocated_amount).toLocaleString()}, declared Rs. ${num(d.declared_amount).toLocaleString()}`),
          ...p.transactions.filter((r) => r.transaction_type === "drawing")
            .map((r) => `Drawing ${r.voucher_number} ${dateOnly(r.transaction_date)} Rs. ${num(r.amount).toLocaleString()}`)
        ])
      }))
  };
}

async function unallocatedDetails(businessId, branchId, scope) {
  const { params, bc, oneBranch } = scope;
  const breakdown = await computeBranchProfitBreakdown(
    businessId, oneBranch ? Number(branchId) : null, "1970-01-01", params.asOf
  );
  const [[salaryCost], [salaryExpense], declarations] = await Promise.all([
    query(
      `SELECT COALESCE(SUM(es.base_salary + es.bonus - es.deductions), 0) AS gross_cost
       FROM employee_salaries es
       WHERE es.business_id = :businessId ${bc("es")} AND es.payment_date <= :asOf`, params),
    query(
      `SELECT COALESCE(SUM(e.amount), 0) AS salary_expenses
       FROM expenses e JOIN branches b ON b.id = e.branch_id
       WHERE b.business_id = :businessId ${bc("e")} AND e.expense_date <= :asOf
         AND COALESCE(e.is_deleted, 0) = 0 AND LOWER(COALESCE(e.category, '')) = 'salary'`, params),
    query(
      `SELECT dd.id, dd.declaration_number, dd.branch_id, b.name AS branch_name,
              dd.period_start, dd.period_end,
              COALESCE(SUM(ddl.allocated_amount), 0) AS allocated
       FROM dividend_declarations dd
       JOIN dividend_declaration_lines ddl ON ddl.declaration_id = dd.id
       JOIN branches b ON b.id = dd.branch_id
       WHERE dd.business_id = :businessId ${oneBranch ? "AND dd.branch_id = :branchId" : ""}
         AND COALESCE(dd.is_reversed, 0) = 0 AND DATE(dd.created_at) <= :asOf
       GROUP BY dd.id, dd.declaration_number, dd.branch_id, b.name,
                dd.period_start, dd.period_end
       ORDER BY dd.created_at, dd.id`, params)
  ]);
  const salaryAdjustment = num(Number(salaryExpense?.salary_expenses || 0) - Number(salaryCost?.gross_cost || 0));
  const rows = [
    detailRow("profit:gross-sales", "Gross sales", breakdown.grossSales, { component: "Sales" }),
    detailRow("profit:discounts", "Less: discounts", -breakdown.totalDiscounts, { component: "Sales" }),
    detailRow("profit:sale-refunds", "Less: sale refunds", -breakdown.saleRefunds, { component: "Sales" }),
    detailRow("profit:repair-revenue", "Repair revenue", breakdown.repairRevenue, { component: "Repairs" }),
    detailRow("profit:repair-refunds", "Less: repair refunds", -breakdown.repairRefunds, { component: "Repairs" }),
    detailRow("profit:sales-cogs", "Less: cost of goods sold", -breakdown.salesCogs, { component: "Cost" }),
    detailRow("profit:returns-cogs", "Add: returned stock cost", breakdown.returnsCogs, { component: "Cost" }),
    detailRow("profit:repair-parts", "Less: repair parts cost", -breakdown.repairPartsCost, { component: "Cost" }),
    ...(breakdown.expenseBreakdown || []).map((e) => detailRow(
      `profit:expense:${String(e.category || "other").toLowerCase()}`,
      `Less: ${String(e.category || "other").replace(/_/g, " ")} expense`,
      -Number(e.amount || 0),
      { component: "Expenses", count: Number(e.count || 0) }
    )),
    detailRow("profit:salary-adjustment",
      "Salary advance adjustment (advance is not a cost)", salaryAdjustment,
      { component: "Salary" }),
    ...declarations.map((d) => detailRow(
      `profit:allocated:${d.id}`,
      `Less: allocated by ${d.declaration_number}`, -Number(d.allocated || 0), {
        component: "Allocated", branch: d.branch_name,
        period: `${dateOnly(d.period_start) || ""} to ${dateOnly(d.period_end) || ""}`.trim()
      }))
  ];
  return {
    columns: [col("component", "Component"), col("branch", "Branch"),
      col("period", "Period"), col("count", "Records", "number")],
    rows
  };
}

async function openingNetDetails({ params, bc, partyBranch }) {
  const [accounts, stock, receivables, payables] = await Promise.all([
    query(
      `SELECT aob.id, aob.branch_id, b.name AS branch_name, aob.account,
              aob.opening_amount, aob.balance_date
       FROM account_opening_balances aob JOIN branches b ON b.id = aob.branch_id
       WHERE aob.business_id = :businessId ${bc("aob")} AND aob.balance_date <= :asOf`, params),
    query(
      `SELECT p.id, p.branch_id, b.name AS branch_name, p.name,
              p.opening_stock_quantity AS quantity, p.opening_cost_price AS cost,
              p.opening_stock_quantity * p.opening_cost_price AS value
       FROM products p JOIN branches b ON b.id = p.branch_id
       WHERE p.business_id = :businessId ${bc("p")}
         AND COALESCE(p.opening_stock_quantity, 0) != 0
         AND COALESCE(p.opening_cost_price, 0) != 0`, params),
    query(
      `SELECT p.id, p.branch_id, b.name AS branch_name, p.name AS party_name,
              p.opening_balance AS original, COALESCE(p.opening_balance_paid, 0) AS paid,
              GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) AS remaining,
              p.opening_balance_date
       FROM parties p LEFT JOIN branches b ON b.id = p.branch_id
       WHERE p.business_id = :businessId ${partyBranch} AND p.opening_balance > 0
         AND (p.opening_balance_type = 'receivable'
              OR (p.opening_balance_type IS NULL AND p.party_type = 'customer'))
         AND (p.opening_balance_date IS NULL OR p.opening_balance_date <= :asOf)`, params),
    query(
      `SELECT p.id, p.branch_id, b.name AS branch_name, p.name AS party_name,
              p.opening_balance AS original, COALESCE(p.opening_balance_paid, 0) AS paid,
              GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) AS remaining,
              p.opening_balance_date
       FROM parties p LEFT JOIN branches b ON b.id = p.branch_id
       WHERE p.business_id = :businessId ${partyBranch} AND p.opening_balance > 0
         AND (p.opening_balance_type = 'payable'
              OR (p.opening_balance_type IS NULL AND p.party_type = 'vendor'))
         AND (p.opening_balance_date IS NULL OR p.opening_balance_date <= :asOf)`, params)
  ]);
  const partyFields = (r, component) => ({
    component, branch: r.branch_name, party: r.party_name,
    date: dateOnly(r.opening_balance_date), original: num(r.original),
    paid: num(r.paid), remaining: num(r.remaining), quantity: null, cost: null
  });
  return {
    columns: [
      col("component", "Component"), col("branch", "Branch"), col("party", "Party / account / product"),
      col("date", "Date", "date"), col("original", "Original opening", "money"),
      col("paid", "Paid since", "money"), col("remaining", "Remaining now", "money"),
      col("quantity", "Qty", "number"), col("cost", "Opening cost", "money")
    ],
    note: "Opening receivables/payables enter this head at their original opening amount; the Receivables/Payables heads show what remains now.",
    rows: [
      ...accounts.map((r) => detailRow(`opening-account:${r.id}`,
        `Opening ${ACCOUNT_LABELS[normalizeAccount(r.account)] || r.account}`,
        r.opening_amount, {
          component: "Opening cash and bank", branch: r.branch_name,
          party: ACCOUNT_LABELS[normalizeAccount(r.account)] || r.account,
          date: dateOnly(r.balance_date), original: num(r.opening_amount),
          paid: null, remaining: null, quantity: null, cost: null
        })),
      ...stock.map((r) => detailRow(`opening-stock:${r.id}`, `Opening stock — ${r.name}`, r.value, {
        component: "Opening stock", branch: r.branch_name, party: r.name, date: null,
        original: num(r.value), paid: null, remaining: null,
        quantity: Number(r.quantity || 0), cost: num(r.cost)
      })),
      ...receivables.map((r) => detailRow(`opening-receivable:${r.id}`,
        `Opening receivable — ${r.party_name}`, r.original,
        partyFields(r, "Opening receivables"))),
      ...payables.map((r) => detailRow(`opening-payable:${r.id}`,
        `Less: opening payable — ${r.party_name}`, -Number(r.original || 0),
        partyFields(r, "Less: opening payables")))
    ]
  };
}

async function collectDetails(businessId, branchId, lineKey, asOf) {
  const scope = scopeFor(businessId, branchId, asOf);
  switch (lineKey) {
    case "cash_and_bank": return cashDetails(scope);
    case "inventory": return inventoryDetails(scope);
    case "receivables":
    case "payables": return receivablePayableDetails(lineKey, scope);
    case "supplier_advances": return partyAdvanceDetails("out", scope);
    case "customer_advances": return partyAdvanceDetails("in", scope);
    case "salary_advances": return salaryAdvanceDetails(scope);
    case "repair_balance_due":
    case "repair_advances_held": return repairDetails(lineKey, scope);
    case "sales_tax_payable": return salesTaxDetails(scope);
    case "dividend_payable": return dividendPayableDetails(scope);
    case "unpaid_salary": return unpaidSalaryDetails(scope);
    case "partner_capital": return partnerCapitalDetails(scope);
    case "partner_current_profit": return partnerCurrentProfitDetails(scope);
    case "unallocated_retained_profit": return unallocatedDetails(businessId, branchId, scope);
    case "opening_balances_net": return openingNetDetails(scope);
    default: {
      const error = new Error("Unknown balance sheet line");
      error.status = 400;
      throw error;
    }
  }
}

function headAmount(sheet, lineKey) {
  for (const section of Object.values(sheet.sections)) {
    const found = section.lines.find((line) => line.key === lineKey);
    if (found) return { amount: found.amount, label: found.label };
  }
  return { amount: 0, label: lineKey };
}

export async function getBalanceSheetDetails(businessId, branchId, lineKey, {
  asOf, comparisonDate = null, search = "", sort = "amount",
  direction = "desc", page = 1, pageSize = 25
} = {}) {
  const [current, comparison, sheet, comparisonSheet] = await Promise.all([
    collectDetails(businessId, branchId, lineKey, asOf),
    comparisonDate ? collectDetails(businessId, branchId, lineKey, comparisonDate) : null,
    computeBalanceSheet(businessId, branchId, asOf),
    comparisonDate ? computeBalanceSheet(businessId, branchId, comparisonDate) : null
  ]);

  const comparisonById = new Map((comparison?.rows || []).map((row) => [row.id, row]));
  const currentIds = new Set(current.rows.map((row) => row.id));
  const merged = [
    ...current.rows.map((row) => ({
      ...row,
      comparisonAmount: num(comparisonById.get(row.id)?.amount || 0),
      change: num(row.amount - Number(comparisonById.get(row.id)?.amount || 0))
    })),
    ...(comparison?.rows || [])
      .filter((row) => !currentIds.has(row.id))
      .map((row) => ({
        ...row, amount: 0, comparisonAmount: num(row.amount),
        change: num(-Number(row.amount || 0))
      }))
  ];

  const head = headAmount(sheet, lineKey);
  const comparisonHead = comparisonSheet
    ? headAmount(comparisonSheet, lineKey) : { amount: 0 };
  const detailTotal = num(merged.reduce((s, r) => s + r.amount, 0));
  const comparisonDetailTotal = num(merged.reduce((s, r) => s + r.comparisonAmount, 0));

  const needle = String(search || "").trim().toLowerCase();
  const filtered = needle
    ? merged.filter((row) => [row.label, ...Object.values(row.fields || {})]
        .some((value) => String(value ?? "").toLowerCase().includes(needle)))
    : merged;

  const sortDirection = direction === "asc" ? 1 : -1;
  const valueOf = (row) => {
    if (sort === "label") return row.label;
    if (["amount", "comparisonAmount", "change"].includes(sort)) return row[sort];
    return row.fields?.[sort];
  };
  const sorted = [...filtered].sort((a, b) => {
    const av = valueOf(a);
    const bv = valueOf(b);
    if (av === null || av === undefined || av === "") return 1;
    if (bv === null || bv === undefined || bv === "") return -1;
    const compared = typeof av === "number" && typeof bv === "number"
      ? av - bv
      : String(av).localeCompare(String(bv), undefined, { numeric: true });
    return compared !== 0 ? compared * sortDirection : a.id.localeCompare(b.id);
  });

  const safePageSize = Math.min(500, Math.max(1, Number(pageSize) || 25));
  const totalPages = Math.max(1, Math.ceil(sorted.length / safePageSize));
  const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
  const rows = sorted.slice((safePage - 1) * safePageSize, safePage * safePageSize);

  return {
    line: lineKey,
    label: head.label,
    asOf,
    comparisonDate,
    columns: current.columns,
    rows,
    note: current.note || null,
    count: sorted.length,
    totalCount: merged.length,
    page: safePage,
    pageSize: safePageSize,
    totalPages,
    filteredTotal: num(filtered.reduce((s, r) => s + r.amount, 0)),
    filteredComparisonTotal: num(filtered.reduce((s, r) => s + r.comparisonAmount, 0)),
    detailTotal,
    comparisonDetailTotal,
    headAmount: num(head.amount),
    comparisonHeadAmount: num(comparisonHead.amount),
    reconciliationDifference: num(head.amount - detailTotal),
    comparisonReconciliationDifference: num(comparisonHead.amount - comparisonDetailTotal)
  };
}

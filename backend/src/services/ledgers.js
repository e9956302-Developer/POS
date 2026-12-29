import { query } from "../db/pool.js";
import { dateValue } from "../middleware/auth.js";
import { badRequest } from "../utils/http.js";
import { computePartnerEquity, round2 } from "./partnerEquity.js";
import { ACCOUNT_KEYS, ACCOUNT_LABELS, getAccountFlowRows } from "./accountFlows.js";

// Ledgers under Reports, Batch 1 (28 Dec 2026): Party / Partner / Employee
// real rows behind the Batch 0 shell and per-ledger gate. Batch 2 adds
// Cash / Bank from the shared account-flow definition (accountFlows.js),
// Batch 3 adds aggregate Accounts Receivable / Payable (advances gross,
// never netted) and the Dividend ledger (Company Admin only).
// so closing balances reconcile to the Balance Sheet cash/bank heads.
//
// Sign convention for every section: Debit increases the section balance,
// Credit decreases it, running balance = Previous + Debit - Credit.
// Sections are never netted against each other: a both-type party keeps
// Receivable and Payable apart, a partner keeps Capital / Current Profit /
// Dividend Payable apart, an employee keeps Salary Payable and Advance
// Receivable apart. Previous Balance is the section balance before `from`;
// rows are the movements inside [from, to].

export const LEDGER_BATCH1_IDS = ["party", "partner", "employee"];
export const LEDGER_BATCH2_IDS = ["cash", "bank"];
export const LEDGER_BATCH3_IDS = ["receivables", "payables", "dividend"];
export const LEDGER_DATA_IDS = [...LEDGER_BATCH1_IDS, ...LEDGER_BATCH2_IDS, ...LEDGER_BATCH3_IDS];

function isoDate(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const text = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
    throw badRequest(`${label} must be a valid YYYY-MM-DD date`);
  }
  return text;
}

function amount(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? round2(number) : 0;
}

function signedRow(base, signedAmount) {
  const value = amount(signedAmount);
  return {
    ...base,
    debit: value > 0 ? value : 0,
    credit: value < 0 ? Math.abs(value) : 0
  };
}

function finishSections(sectionDefs, allRows, { from, to }) {
  return sectionDefs.map((section) => {
    const rows = allRows
      .filter((row) => row.section === section.id)
      .sort((a, b) =>
        a.date.localeCompare(b.date) ||
        (a.sortRank || 0) - (b.sortRank || 0) ||
        String(a.id).localeCompare(String(b.id), undefined, { numeric: true })
      );
    const previousBalance = round2(
      rows
        .filter((row) => from && row.date < from)
        .reduce((sum, row) => sum + row.debit - row.credit, 0)
    );
    const periodRows = rows.filter(
      (row) => (!from || row.date >= from) && (!to || row.date <= to)
    );
    const closingBalance = round2(
      previousBalance + periodRows.reduce((sum, row) => sum + row.debit - row.credit, 0)
    );
    return {
      id: section.id,
      label: section.label,
      previousBalance,
      closingBalance,
      rows: periodRows.map(({ section: _section, sortRank: _rank, ...row }) => row)
    };
  });
}

function branchCondition(alias, branchId, params, key = "branchId") {
  if (!branchId) return "";
  params[key] = Number(branchId);
  return ` AND ${alias}.branch_id = :${key}`;
}

// ---------------------------------------------------------------- Party ---

async function partyEntities(businessId, branchId) {
  const params = { businessId };
  let condition = "";
  if (branchId) {
    params.branchId = Number(branchId);
    condition = " AND (p.branch_id = :branchId OR p.branch_id IS NULL)";
  }
  const rows = await query(
    `SELECT p.id, p.name, p.party_type, p.phone, p.branch_id, b.name AS branch_name
     FROM parties p
     LEFT JOIN branches b ON b.id = p.branch_id
     WHERE p.business_id = :businessId ${condition}
     ORDER BY p.name ASC, p.id ASC`,
    params
  );
  return rows.map((row) => ({
    id: row.id,
    label: row.name,
    sublabel: [row.party_type, row.phone, row.branch_name].filter(Boolean).join(" · "),
    partyType: row.party_type,
    branchId: row.branch_id,
    branchName: row.branch_name || null
  }));
}

async function partyLedger(businessId, branchId, entityId, range) {
  const entities = await partyEntities(businessId, branchId);
  if (!entityId) return { entities, selectedEntity: null, sections: [], summary: null };
  const selectedEntity = entities.find((entity) => Number(entity.id) === Number(entityId));
  if (!selectedEntity) throw badRequest("Party not found in the selected branch scope");

  const [party] = await query(
    "SELECT * FROM parties WHERE id = :id AND business_id = :businessId",
    { id: entityId, businessId }
  );
  const params = { businessId, partyId: Number(entityId) };
  const saleBranch = branchCondition("so", branchId, params, "saleBranchId");
  const purchaseBranch = branchCondition("po", branchId, params, "purchaseBranchId");
  const returnBranch = branchCondition("r", branchId, params, "returnBranchId");
  const paymentBranch = branchCondition("p", branchId, params, "paymentBranchId");

  const [sales, purchases, returns, payments] = await Promise.all([
    query(
      `SELECT so.id, so.invoice_number, so.sale_date, so.total_amount, so.paid_amount,
              so.balance_amount, so.branch_id, b.name AS branch_name
       FROM sale_orders so
       JOIN branches b ON b.id = so.branch_id AND b.business_id = :businessId
       WHERE so.customer_id = :partyId AND COALESCE(so.is_deleted, 0) = 0 ${saleBranch}
       ORDER BY so.sale_date ASC, so.id ASC`,
      params
    ),
    query(
      `SELECT po.id, po.invoice_number, po.purchase_date, po.total_amount, po.paid_amount,
              po.balance_amount, po.branch_id, b.name AS branch_name
       FROM purchase_orders po
       JOIN branches b ON b.id = po.branch_id AND b.business_id = :businessId
       WHERE po.vendor_id = :partyId AND COALESCE(po.is_deleted, 0) = 0 ${purchaseBranch}
       ORDER BY po.purchase_date ASC, po.id ASC`,
      params
    ),
    query(
      `SELECT r.id, r.return_number, r.return_type, r.reference_type, r.reference_id,
              r.return_date, r.total_refund_amount, r.reason, r.branch_id,
              b.name AS branch_name,
              so.invoice_number AS sale_invoice_number,
              po.invoice_number AS purchase_invoice_number
       FROM order_returns r
       JOIN branches b ON b.id = r.branch_id AND b.business_id = :businessId
       LEFT JOIN sale_orders so ON r.reference_type = 'sale_order' AND so.id = r.reference_id
       LEFT JOIN purchase_orders po ON r.reference_type = 'purchase_order' AND po.id = r.reference_id
       WHERE r.business_id = :businessId
         AND (r.party_id = :partyId OR so.customer_id = :partyId OR po.vendor_id = :partyId)
         AND (r.reference_type != 'sale_order' OR COALESCE(so.is_deleted, 0) = 0)
         AND (r.reference_type != 'purchase_order' OR COALESCE(po.is_deleted, 0) = 0)
         ${returnBranch}
       ORDER BY r.return_date ASC, r.id ASC`,
      params
    ),
    query(
      `SELECT p.id, p.payment_number, p.reference_type, p.reference_id, p.direction,
              p.amount, p.applied_amount, p.advance_amount, p.status, p.voucher_kind,
              p.reversed_at, p.reversal_reason, p.payment_date, p.account,
              p.payment_method, p.notes, p.branch_id, b.name AS branch_name
       FROM payments p
       JOIN branches b ON b.id = p.branch_id AND b.business_id = :businessId
       LEFT JOIN sale_orders so_ref ON p.reference_type = 'sale' AND p.reference_id = so_ref.id
       LEFT JOIN purchase_orders po_ref ON p.reference_type = 'purchase' AND p.reference_id = po_ref.id
       WHERE p.party_id = :partyId
         AND (p.reference_type != 'sale' OR COALESCE(so_ref.is_deleted, 0) = 0)
         AND (p.reference_type != 'purchase' OR COALESCE(po_ref.is_deleted, 0) = 0)
         ${paymentBranch}
       ORDER BY p.payment_date ASC, p.id ASC`,
      params
    )
  ]);

  const paymentIds = payments.map((payment) => Number(payment.id));
  const allocations = paymentIds.length
    ? await query(
        `SELECT id, payment_id, reference_type, reference_id, reference_number, applied_amount
         FROM payment_allocations
         WHERE payment_id IN (${paymentIds.map(() => "?").join(",")})
         ORDER BY id ASC`,
        paymentIds
      )
    : [];
  const allocationsByPayment = new Map();
  for (const allocation of allocations) {
    const list = allocationsByPayment.get(Number(allocation.payment_id)) || [];
    list.push(allocation);
    allocationsByPayment.set(Number(allocation.payment_id), list);
  }

  const openingType = party.opening_balance_type || (party.party_type === "vendor" ? "payable" : "receivable");
  const openingSection = openingType === "payable" ? "payable" : "receivable";
  const rows = [];

  if (amount(party.opening_balance) > 0) {
    rows.push(signedRow({
      id: `party-opening-${party.id}`,
      section: openingSection,
      sortRank: 0,
      date: dateValue(party.opening_balance_date || party.created_at) || "",
      document: "Opening Balance",
      description: `Opening Balance (${openingType === "payable" ? "Payable" : "Receivable"})`,
      branchId: party.branch_id || null,
      branchName: selectedEntity.branchName
    }, amount(party.opening_balance)));

    // opening_balance_paid is maintained by payment allocation; if part of
    // it has no payment row (legacy/manual), show the recorded paid part
    // plainly so the section still reconciles to the opening due.
    const allocatedOpening = allocations
      .filter((allocation) => allocation.reference_type === "opening_balance")
      .reduce((sum, allocation) => sum + amount(allocation.applied_amount), 0);
    const unrecordedPaid = round2(amount(party.opening_balance_paid) - allocatedOpening);
    if (unrecordedPaid > 0) {
      rows.push(signedRow({
        id: `party-opening-paid-${party.id}`,
        section: openingSection,
        sortRank: 0.5,
        date: dateValue(party.opening_balance_date || party.created_at) || "",
        document: "Opening Balance",
        description: "Opening Balance Paid (recorded)",
        branchId: party.branch_id || null,
        branchName: selectedEntity.branchName
      }, -unrecordedPaid));
    }
  }

  for (const sale of sales) {
    rows.push(signedRow({
      id: `sale-${sale.id}`,
      section: "receivable",
      sortRank: 1,
      date: dateValue(sale.sale_date) || "",
      document: sale.invoice_number || `Sale #${sale.id}`,
      description: `Sale Invoice ${sale.invoice_number || `#${sale.id}`}`,
      branchId: sale.branch_id,
      branchName: sale.branch_name
    }, amount(sale.total_amount)));
  }
  for (const purchase of purchases) {
    rows.push(signedRow({
      id: `purchase-${purchase.id}`,
      section: "payable",
      sortRank: 1,
      date: dateValue(purchase.purchase_date) || "",
      document: purchase.invoice_number || `Purchase #${purchase.id}`,
      description: `Purchase Bill ${purchase.invoice_number || `#${purchase.id}`}`,
      branchId: purchase.branch_id,
      branchName: purchase.branch_name
    }, amount(purchase.total_amount)));
  }
  for (const entry of returns) {
    const customerReturn = entry.return_type === "customer_return";
    const against = customerReturn
      ? entry.sale_invoice_number || `#${entry.reference_id}`
      : entry.purchase_invoice_number || `#${entry.reference_id}`;
    rows.push(signedRow({
      id: `return-${entry.id}`,
      section: customerReturn ? "receivable" : "payable",
      sortRank: 1.5,
      date: dateValue(entry.return_date) || "",
      document: entry.return_number || `RET-${entry.id}`,
      description: `${customerReturn ? "Sale Return" : "Purchase Return"} against ${against}${entry.reason ? ` — ${entry.reason}` : ""}`,
      branchId: entry.branch_id,
      branchName: entry.branch_name
    }, -amount(entry.total_refund_amount)));
  }

  for (const payment of payments) {
    const paymentAllocations = allocationsByPayment.get(Number(payment.id)) || [];
    const allocationText = paymentAllocations
      .map((allocation) => `${allocation.reference_number || (allocation.reference_type === "opening_balance" ? "Opening Balance" : `#${allocation.reference_id}`)} Rs. ${amount(allocation.applied_amount).toLocaleString("en-PK")}`)
      .join(", ");
    let section;
    if (payment.reference_type === "purchase") section = "payable";
    else if (payment.reference_type === "opening_balance") section = openingSection;
    else if (payment.reference_type === "sale") section = "receivable";
    else section = payment.direction === "in" ? "receivable" : "payable";
    // Receivable: money in reduces, money out (refund) increases.
    // Payable: money out reduces, money in (vendor refund) increases.
    const signed = section === "receivable"
      ? (payment.direction === "in" ? -amount(payment.amount) : amount(payment.amount))
      : (payment.direction === "out" ? -amount(payment.amount) : amount(payment.amount));
    const advanceApplication = payment.voucher_kind === "advance_application";
    rows.push(signedRow({
      id: `payment-${payment.id}`,
      section,
      sortRank: 2,
      date: dateValue(payment.payment_date) || "",
      document: payment.payment_number || `PAY-${payment.id}`,
      description: [
        advanceApplication ? "Advance Applied" : payment.direction === "in" ? "Payment Received" : "Payment Made",
        allocationText ? `against ${allocationText}` : "",
        amount(payment.advance_amount) > 0 ? `advance Rs. ${amount(payment.advance_amount).toLocaleString("en-PK")}` : "",
        payment.notes || ""
      ].filter(Boolean).join(" — "),
      account: payment.account || payment.payment_method || "cash",
      branchId: payment.branch_id,
      branchName: payment.branch_name
    }, advanceApplication ? 0 : signed));

    if ((payment.status || "posted") === "reversed" && !advanceApplication) {
      rows.push(signedRow({
        id: `payment-reversal-${payment.id}`,
        section,
        sortRank: 3,
        date: dateValue(payment.reversed_at) || dateValue(payment.payment_date) || "",
        document: payment.payment_number || `PAY-${payment.id}`,
        description: `Payment Reversed${payment.reversal_reason ? ` — ${payment.reversal_reason}` : ""}`,
        account: payment.account || payment.payment_method || "cash",
        branchId: payment.branch_id,
        branchName: payment.branch_name
      }, -signed));
    }
  }

  const sectionDefs = [];
  if (party.party_type !== "vendor" || rows.some((row) => row.section === "receivable")) {
    sectionDefs.push({ id: "receivable", label: "Receivable" });
  }
  if (party.party_type !== "customer" || rows.some((row) => row.section === "payable")) {
    sectionDefs.push({ id: "payable", label: "Payable" });
  }
  const sections = finishSections(sectionDefs, rows, range);
  const closing = Object.fromEntries(sections.map((section) => [section.id, section.closingBalance]));
  return {
    entities,
    selectedEntity,
    sections,
    summary: {
      receivableBalance: closing.receivable ?? 0,
      payableBalance: closing.payable ?? 0,
      advanceBalance: amount(party.advance_balance)
    }
  };
}

// -------------------------------------------------------------- Partner ---

async function partnerEntities(businessId) {
  const rows = await query(
    `SELECT id, name, phone, is_active FROM partners
     WHERE business_id = :businessId ORDER BY is_active DESC, name ASC, id ASC`,
    { businessId }
  );
  return rows.map((row) => ({
    id: row.id,
    label: row.name,
    sublabel: [row.phone, Number(row.is_active) ? "" : "Inactive"].filter(Boolean).join(" · ")
  }));
}

const PARTNER_TX_LABELS = {
  capital_injection: "Capital In",
  capital_withdrawal: "Capital Withdrawn",
  drawing: "Drawing",
  dividend_payout: "Dividend Paid"
};

async function partnerLedger(businessId, branchId, entityId, range) {
  const entities = await partnerEntities(businessId);
  if (!entityId) return { entities, selectedEntity: null, sections: [], summary: null };
  const selectedEntity = entities.find((entity) => Number(entity.id) === Number(entityId));
  if (!selectedEntity) throw badRequest("Partner not found");

  const params = { businessId, partnerId: Number(entityId) };
  const openingBranch = branchCondition("pob", branchId, params, "openingBranchId");
  const txBranch = branchCondition("pt", branchId, params, "txBranchId");
  const declarationBranch = branchCondition("ddl", branchId, params, "declarationBranchId");

  const [openings, transactions, declarations] = await Promise.all([
    query(
      `SELECT pob.id, pob.component, pob.amount, pob.balance_date, pob.reason,
              pob.branch_id, b.name AS branch_name
       FROM partner_opening_balances pob
       JOIN branches b ON b.id = pob.branch_id AND b.business_id = :businessId
       WHERE pob.business_id = :businessId AND pob.partner_id = :partnerId ${openingBranch}
       ORDER BY pob.balance_date ASC, pob.id ASC`,
      params
    ),
    query(
      `SELECT pt.id, pt.transaction_type, pt.direction, pt.amount, pt.transaction_date,
              pt.voucher_number, pt.account, pt.payment_method, pt.notes,
              pt.is_reversed, pt.reversed_at, pt.reversal_reason, pt.is_legacy_review,
              pt.branch_id, b.name AS branch_name
       FROM partner_transactions pt
       JOIN branches b ON b.id = pt.branch_id AND b.business_id = :businessId
       WHERE pt.business_id = :businessId AND pt.partner_id = :partnerId ${txBranch}
       ORDER BY pt.transaction_date ASC, pt.id ASC`,
      params
    ),
    query(
      `SELECT ddl.id, ddl.allocated_amount, ddl.declared_amount, ddl.paid_amount,
              ddl.remaining_payable, ddl.share_percentage, ddl.branch_id,
              dd.declaration_number, dd.declaration_type, dd.period_start, dd.period_end,
              dd.period_label, dd.is_reversed, dd.reversed_at, dd.reversal_reason,
              dd.created_at, b.name AS branch_name
       FROM dividend_declaration_lines ddl
       JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
       JOIN branches b ON b.id = ddl.branch_id AND b.business_id = :businessId
       WHERE ddl.business_id = :businessId AND ddl.partner_id = :partnerId ${declarationBranch}
       ORDER BY dd.created_at ASC, ddl.id ASC`,
      params
    )
  ]);

  const rows = [];
  for (const opening of openings) {
    rows.push(signedRow({
      id: `partner-opening-${opening.id}`,
      section: opening.component === "capital" ? "capital" : "current_profit",
      sortRank: 0,
      date: dateValue(opening.balance_date) || "",
      document: "Opening Balance",
      description: `Opening ${opening.component === "capital" ? "Capital" : "Current Profit"}${opening.reason ? ` — ${opening.reason}` : ""}`,
      branchId: opening.branch_id,
      branchName: opening.branch_name
    }, amount(opening.amount)));
  }

  for (const declaration of declarations) {
    const date = dateValue(declaration.created_at) || dateValue(declaration.period_end) || "";
    const period = declaration.period_label ||
      (declaration.period_start && declaration.period_end
        ? `${dateValue(declaration.period_start)} to ${dateValue(declaration.period_end)}`
        : "");
    const allocated = amount(declaration.allocated_amount);
    const declared = amount(declaration.declared_amount);
    if (allocated !== 0) {
      rows.push(signedRow({
        id: `declaration-allocated-${declaration.id}`,
        section: "current_profit",
        sortRank: 1,
        date,
        document: declaration.declaration_number,
        description: `${allocated < 0 ? "Loss Allocated" : "Profit Allocated"}${period ? ` — ${period}` : ""} (${amount(declaration.share_percentage)}%)`,
        branchId: declaration.branch_id,
        branchName: declaration.branch_name
      }, allocated));
    }
    if (declared !== 0) {
      rows.push(signedRow({
        id: `declaration-current-${declaration.id}`,
        section: "current_profit",
        sortRank: 1.1,
        date,
        document: declaration.declaration_number,
        description: `Dividend Declared${period ? ` — ${period}` : ""}`,
        branchId: declaration.branch_id,
        branchName: declaration.branch_name
      }, -declared));
      rows.push(signedRow({
        id: `declaration-payable-${declaration.id}`,
        section: "dividend_payable",
        sortRank: 1.1,
        date,
        document: declaration.declaration_number,
        description: `Dividend Declared${period ? ` — ${period}` : ""}`,
        branchId: declaration.branch_id,
        branchName: declaration.branch_name
      }, declared));
    }
    if (Number(declaration.is_reversed)) {
      const reversalDate = dateValue(declaration.reversed_at) || date;
      const reversal = (section, signed, suffix) => signedRow({
        id: `declaration-reversal-${suffix}-${declaration.id}`,
        section,
        sortRank: 3,
        date: reversalDate,
        document: declaration.declaration_number,
        description: `Declaration Reversed${declaration.reversal_reason ? ` — ${declaration.reversal_reason}` : ""}`,
        branchId: declaration.branch_id,
        branchName: declaration.branch_name
      }, signed);
      if (allocated !== 0) rows.push(reversal("current_profit", -allocated, "allocated"));
      if (declared !== 0) {
        rows.push(reversal("current_profit", declared, "current"));
        rows.push(reversal("dividend_payable", -declared, "payable"));
      }
    }
  }

  for (const transaction of transactions) {
    const section = transaction.transaction_type === "dividend_payout"
      ? "dividend_payable"
      : transaction.transaction_type === "drawing"
        ? "current_profit"
        : "capital";
    const signed = transaction.direction === "in"
      ? amount(transaction.amount)
      : -amount(transaction.amount);
    const label = PARTNER_TX_LABELS[transaction.transaction_type] || transaction.transaction_type;
    rows.push(signedRow({
      id: `partner-tx-${transaction.id}`,
      section,
      sortRank: 2,
      date: dateValue(transaction.transaction_date) || "",
      document: transaction.voucher_number || `VCH-${transaction.id}`,
      description: [
        label,
        Number(transaction.is_legacy_review) ? "Legacy payout — period not assigned" : "",
        transaction.notes || ""
      ].filter(Boolean).join(" — "),
      account: transaction.account || transaction.payment_method || "cash",
      branchId: transaction.branch_id,
      branchName: transaction.branch_name
    }, signed));
    if (Number(transaction.is_reversed)) {
      rows.push(signedRow({
        id: `partner-tx-reversal-${transaction.id}`,
        section,
        sortRank: 3,
        date: dateValue(transaction.reversed_at) || dateValue(transaction.transaction_date) || "",
        document: transaction.voucher_number || `VCH-${transaction.id}`,
        description: `${label} Reversed${transaction.reversal_reason ? ` — ${transaction.reversal_reason}` : ""}`,
        account: transaction.account || transaction.payment_method || "cash",
        branchId: transaction.branch_id,
        branchName: transaction.branch_name
      }, -signed));
    }
  }

  const sections = finishSections([
    { id: "capital", label: "Capital" },
    { id: "current_profit", label: "Current Profit" },
    { id: "dividend_payable", label: "Dividend Payable" }
  ], rows, range);
  const closing = Object.fromEntries(sections.map((section) => [section.id, section.closingBalance]));

  // Cross-check against the equity service for the same branch scope when
  // the range is open-ended; a legacy payout with no declaration makes the
  // Dividend Payable section negative, which is shown plainly, not capped.
  let equity = null;
  if (!range.to) {
    const [row] = await computePartnerEquity(businessId, {
      branchId: branchId ? Number(branchId) : null,
      partnerId: Number(entityId)
    });
    equity = row ? {
      capitalAccount: amount(row.capitalAccount),
      currentProfitAccount: amount(row.currentProfitAccount),
      dividendPayable: amount(row.dividendPayable),
      netPartnerEquity: amount(row.netPartnerEquity)
    } : null;
  }

  return {
    entities,
    selectedEntity,
    sections,
    summary: {
      capitalBalance: closing.capital ?? 0,
      currentProfitBalance: closing.current_profit ?? 0,
      dividendPayableBalance: closing.dividend_payable ?? 0,
      netPartnerEquity: round2((closing.capital ?? 0) + (closing.current_profit ?? 0)),
      equity
    }
  };
}

// ------------------------------------------------------------- Employee ---

async function employeeEntities(businessId, branchId) {
  const params = { businessId };
  const condition = branchCondition("e", branchId, params);
  const rows = await query(
    `SELECT e.id, e.full_name, e.designation, e.status, e.branch_id, b.name AS branch_name
     FROM employees e
     LEFT JOIN branches b ON b.id = e.branch_id AND b.business_id = :businessId
     WHERE e.business_id = :businessId ${condition}
     ORDER BY e.status ASC, e.full_name ASC, e.id ASC`,
    params
  );
  return rows.map((row) => ({
    id: row.id,
    label: row.full_name,
    sublabel: [row.designation, row.branch_name, row.status !== "active" ? row.status : ""]
      .filter(Boolean).join(" · "),
    branchId: row.branch_id,
    branchName: row.branch_name || null
  }));
}

async function employeeLedger(businessId, branchId, entityId, range) {
  const entities = await employeeEntities(businessId, branchId);
  if (!entityId) return { entities, selectedEntity: null, sections: [], summary: null };
  const selectedEntity = entities.find((entity) => Number(entity.id) === Number(entityId));
  if (!selectedEntity) throw badRequest("Employee not found in the selected branch scope");

  const params = { businessId, employeeId: Number(entityId) };
  const salaryBranch = branchCondition("es", branchId, params, "salaryBranchId");
  const advanceBranch = branchCondition("ea", branchId, params, "advanceBranchId");
  const [salaries, advances] = await Promise.all([
    query(
      `SELECT es.id, es.salary_month, es.base_salary, es.bonus, es.advance_deduction,
              es.computed_salary, es.deductions, es.net_salary, es.payment_method,
              es.payment_date, es.status, es.notes, es.branch_id, b.name AS branch_name
       FROM employee_salaries es
       JOIN branches b ON b.id = es.branch_id AND b.business_id = :businessId
       WHERE es.business_id = :businessId AND es.employee_id = :employeeId ${salaryBranch}
       ORDER BY es.payment_date ASC, es.id ASC`,
      params
    ),
    query(
      `SELECT ea.id, ea.amount, ea.advance_date, ea.status, ea.deducted_in_month,
              ea.notes, ea.branch_id, b.name AS branch_name
       FROM employee_advances ea
       JOIN branches b ON b.id = ea.branch_id AND b.business_id = :businessId
       WHERE ea.business_id = :businessId AND ea.employee_id = :employeeId ${advanceBranch}
       ORDER BY ea.advance_date ASC, ea.id ASC`,
      params
    )
  ]);

  const salaryByMonth = new Map(salaries.map((salary) => [salary.salary_month, salary]));
  const rows = [];
  for (const salary of salaries) {
    const date = dateValue(salary.payment_date) || `${salary.salary_month}-01`;
    const breakdown = [
      `Base Rs. ${amount(salary.base_salary).toLocaleString("en-PK")}`,
      amount(salary.bonus) ? `Bonus Rs. ${amount(salary.bonus).toLocaleString("en-PK")}` : "",
      amount(salary.advance_deduction) ? `Advance deduction Rs. ${amount(salary.advance_deduction).toLocaleString("en-PK")}` : "",
      amount(salary.deductions) ? `Deductions Rs. ${amount(salary.deductions).toLocaleString("en-PK")}` : ""
    ].filter(Boolean).join(", ");
    rows.push(signedRow({
      id: `salary-due-${salary.id}`,
      section: "salary_payable",
      sortRank: 1,
      date,
      document: `Salary ${salary.salary_month}`,
      description: `Salary Due ${salary.salary_month} — ${breakdown}${salary.notes ? ` — ${salary.notes}` : ""}`,
      branchId: salary.branch_id,
      branchName: salary.branch_name
    }, amount(salary.net_salary)));
    if (salary.status === "paid") {
      rows.push(signedRow({
        id: `salary-paid-${salary.id}`,
        section: "salary_payable",
        sortRank: 2,
        date,
        document: `Salary ${salary.salary_month}`,
        description: `Salary Paid ${salary.salary_month}`,
        account: salary.payment_method || "cash",
        branchId: salary.branch_id,
        branchName: salary.branch_name
      }, -amount(salary.net_salary)));
    }
  }

  for (const advance of advances) {
    const date = dateValue(advance.advance_date) || "";
    rows.push(signedRow({
      id: `advance-${advance.id}`,
      section: "advance_receivable",
      sortRank: 1,
      date,
      document: `Advance #${advance.id}`,
      description: `Advance Granted${advance.notes ? ` — ${advance.notes}` : ""}`,
      branchId: advance.branch_id,
      branchName: advance.branch_name
    }, amount(advance.amount)));
    if (advance.status === "deducted") {
      const salary = advance.deducted_in_month ? salaryByMonth.get(advance.deducted_in_month) : null;
      rows.push(signedRow({
        id: `advance-deducted-${advance.id}`,
        section: "advance_receivable",
        sortRank: 2,
        date: salary ? dateValue(salary.payment_date) || date : (advance.deducted_in_month ? `${advance.deducted_in_month}-01` : date),
        document: `Advance #${advance.id}`,
        description: `Advance Deducted${advance.deducted_in_month ? ` in ${advance.deducted_in_month}` : ""}`,
        branchId: advance.branch_id,
        branchName: advance.branch_name
      }, -amount(advance.amount)));
    } else if (advance.status === "cancelled") {
      rows.push(signedRow({
        id: `advance-cancelled-${advance.id}`,
        section: "advance_receivable",
        sortRank: 2,
        date,
        document: `Advance #${advance.id}`,
        description: "Advance Cancelled",
        branchId: advance.branch_id,
        branchName: advance.branch_name
      }, -amount(advance.amount)));
    }
  }

  const sections = finishSections([
    { id: "salary_payable", label: "Salary Payable" },
    { id: "advance_receivable", label: "Advance Receivable" }
  ], rows, range);
  const closing = Object.fromEntries(sections.map((section) => [section.id, section.closingBalance]));
  return {
    entities,
    selectedEntity,
    sections,
    summary: {
      unpaidSalary: closing.salary_payable ?? 0,
      pendingAdvance: closing.advance_receivable ?? 0
    }
  };
}


// ------------------------------------------------------------ Cash/Bank ---

// Cash Ledger is the cash account only. Bank Ledger keeps every non-cash
// account (Bank, Mobile Wallet, Cheque, Card, Other) as its own section,
// never netted; Bank section always shows even when empty. Debit = money
// in, Credit = money out, Previous Balance before `from`.
async function accountLedger(ledgerId, businessId, branchId, range) {
  const flows = await getAccountFlowRows(businessId, branchId);
  const wanted = ledgerId === "cash"
    ? ["cash"]
    : ACCOUNT_KEYS.filter((key) => key !== "cash" &&
        (key === "bank_transfer" || flows.some((row) => row.account === key)));
  const rows = flows
    .filter((row) => wanted.includes(row.account))
    .map((row) => signedRow({
      id: row.id,
      section: row.account,
      sortRank: row.sortRank,
      date: row.date,
      document: row.document,
      description: row.description,
      account: ACCOUNT_LABELS[row.account] || row.account,
      branchId: row.branchId,
      branchName: row.branchName
    }, row.signedAmount));
  const sections = finishSections(
    wanted.map((key) => ({ id: key, label: ACCOUNT_LABELS[key] || key })),
    rows, range
  );
  const closingBalance = round2(sections.reduce((sum, section) => sum + section.closingBalance, 0));
  const periodRows = sections.flatMap((section) => section.rows);
  return {
    entities: [],
    selectedEntity: null,
    sections,
    summary: {
      closingBalance,
      totalIn: round2(periodRows.reduce((sum, row) => sum + row.debit, 0)),
      totalOut: round2(periodRows.reduce((sum, row) => sum + row.credit, 0))
    }
  };
}

// ------------------------------------------- Receivable / Payable (agg) ---

// Aggregate movement ledger across all parties. Debit increases the due,
// Credit decreases it. Payments credit/debit only their applied part;
// the advance part lives in its own section (Customer/Supplier Advances),
// never netted, mirroring the Balance Sheet gross presentation. Advance
// applications reduce both the due and the advance section.
async function receivablePayableLedger(kind, businessId, branchId, range) {
  const receivable = kind === "receivables";
  const params = { businessId };
  const partyBranch = branchId ? " AND (p.branch_id = :partyBranchId OR p.branch_id IS NULL)" : "";
  if (branchId) params.partyBranchId = Number(branchId);
  const docBranch = branchCondition("d", branchId, params, "docBranchId");
  const returnBranch = branchCondition("r", branchId, params, "returnBranchId");
  const paymentBranch = branchCondition("pay", branchId, params, "paymentBranchId");
  const docTable = receivable ? "sale_orders" : "purchase_orders";
  const partyCol = receivable ? "customer_id" : "vendor_id";
  const dateCol = receivable ? "sale_date" : "purchase_date";
  const openingType = receivable ? "receivable" : "payable";
  const fallbackType = receivable ? "customer" : "vendor";

  const [openings, documents, returns, payments] = await Promise.all([
    query(
      `SELECT p.id, p.name, p.opening_balance, p.opening_balance_paid,
              p.opening_balance_date, p.created_at, p.branch_id, b.name AS branch_name
       FROM parties p LEFT JOIN branches b ON b.id = p.branch_id
       WHERE p.business_id = :businessId AND p.opening_balance > 0
         AND (p.opening_balance_type = '${openingType}'
              OR (p.opening_balance_type IS NULL AND p.party_type = '${fallbackType}'))
         ${partyBranch}
       ORDER BY p.name ASC`,
      params
    ),
    query(
      `SELECT d.id, d.invoice_number, d.${dateCol} AS doc_date, d.total_amount,
              d.branch_id, b.name AS branch_name, COALESCE(p.name, '${receivable ? "Walk-in customer" : "Supplier"}') AS party_name
       FROM ${docTable} d
       JOIN branches b ON b.id = d.branch_id AND b.business_id = :businessId
       LEFT JOIN parties p ON p.id = d.${partyCol}
       WHERE COALESCE(d.is_deleted, 0) = 0 ${docBranch}
       ORDER BY d.${dateCol} ASC, d.id ASC`,
      params
    ),
    query(
      `SELECT r.id, r.return_number, r.return_date, r.total_refund_amount, r.reason,
              r.branch_id, b.name AS branch_name,
              COALESCE(p.name, d.invoice_number, '') AS party_name, d.invoice_number
       FROM order_returns r
       JOIN branches b ON b.id = r.branch_id AND b.business_id = :businessId
       JOIN ${docTable} d ON d.id = r.reference_id
       LEFT JOIN parties p ON p.id = d.${partyCol}
       WHERE r.business_id = :businessId
         AND r.reference_type = '${receivable ? "sale_order" : "purchase_order"}'
         AND COALESCE(d.is_deleted, 0) = 0 ${returnBranch}
       ORDER BY r.return_date ASC, r.id ASC`,
      params
    ),
    query(
      `SELECT pay.id, pay.payment_number, pay.reference_type, pay.direction,
              pay.amount, pay.applied_amount, pay.advance_amount, pay.status,
              pay.voucher_kind, pay.reversed_at, pay.reversal_reason,
              pay.payment_date, pay.account, pay.payment_method, pay.notes,
              pay.branch_id, pay.party_id, b.name AS branch_name,
              COALESCE(p.name, 'Party') AS party_name
       FROM payments pay
       JOIN branches b ON b.id = pay.branch_id AND b.business_id = :businessId
       LEFT JOIN parties p ON p.id = pay.party_id
       LEFT JOIN sale_orders so_ref ON pay.reference_type = 'sale' AND pay.reference_id = so_ref.id
       LEFT JOIN purchase_orders po_ref ON pay.reference_type = 'purchase' AND pay.reference_id = po_ref.id
       WHERE pay.direction = '${receivable ? "in" : "out"}'
         AND (pay.reference_type != 'sale' OR COALESCE(so_ref.is_deleted, 0) = 0)
         AND (pay.reference_type != 'purchase' OR COALESCE(po_ref.is_deleted, 0) = 0)
         ${paymentBranch}
       ORDER BY pay.payment_date ASC, pay.id ASC`,
      params
    )
  ]);

  const dueSection = receivable ? "accounts_receivable" : "accounts_payable";
  const advanceSection = receivable ? "customer_advances" : "supplier_advances";
  const rows = [];
  // Opening payments appear as payment rows below; only the recorded paid
  // part with no payment row needs its own line (no double count).
  const openingPaidByParty = new Map();
  for (const payment of payments) {
    if (payment.reference_type !== "opening_balance") continue;
    if ((payment.status || "posted") === "reversed") continue;
    const key = Number(payment.party_id);
    openingPaidByParty.set(key, round2((openingPaidByParty.get(key) || 0) + amount(payment.applied_amount)));
  }
  for (const opening of openings) {
    const date = dateValue(opening.opening_balance_date || opening.created_at) || "";
    rows.push(signedRow({
      id: `opening-${opening.id}`, section: dueSection, sortRank: 0, date,
      document: "Opening Balance",
      description: `Opening ${receivable ? "Receivable" : "Payable"} — ${opening.name}`,
      branchId: opening.branch_id, branchName: opening.branch_name
    }, amount(opening.opening_balance)));
    const unrecordedOpeningPaid = round2(amount(opening.opening_balance_paid) - (openingPaidByParty.get(Number(opening.id)) || 0));
    if (unrecordedOpeningPaid > 0) {
      rows.push(signedRow({
        id: `opening-paid-${opening.id}`, section: dueSection, sortRank: 0.5, date,
        document: "Opening Balance",
        description: `Opening Balance Paid (recorded) — ${opening.name}`,
        branchId: opening.branch_id, branchName: opening.branch_name
      }, -unrecordedOpeningPaid));
    }
  }
  for (const doc of documents) {
    rows.push(signedRow({
      id: `doc-${doc.id}`, section: dueSection, sortRank: 1,
      date: dateValue(doc.doc_date) || "",
      document: doc.invoice_number || `#${doc.id}`,
      description: `${receivable ? "Sale Invoice" : "Purchase Bill"} ${doc.invoice_number || `#${doc.id}`} — ${doc.party_name}`,
      branchId: doc.branch_id, branchName: doc.branch_name
    }, amount(doc.total_amount)));
  }
  for (const entry of returns) {
    rows.push(signedRow({
      id: `return-${entry.id}`, section: dueSection, sortRank: 1.5,
      date: dateValue(entry.return_date) || "",
      document: entry.return_number || `RET-${entry.id}`,
      description: `${receivable ? "Sale Return" : "Purchase Return"} against ${entry.invoice_number || ""} — ${entry.party_name}${entry.reason ? ` — ${entry.reason}` : ""}`,
      branchId: entry.branch_id, branchName: entry.branch_name
    }, -amount(entry.total_refund_amount)));
  }
  for (const payment of payments) {
    const application = payment.voucher_kind === "advance_application";
    const applied = application ? amount(payment.amount) : amount(payment.applied_amount);
    const advance = application ? 0 : amount(payment.advance_amount);
    const base = {
      sortRank: 2, date: dateValue(payment.payment_date) || "",
      document: payment.payment_number || `PAY-${payment.id}`,
      account: payment.account || payment.payment_method || "cash",
      branchId: payment.branch_id, branchName: payment.branch_name
    };
    if (applied > 0) {
      rows.push(signedRow({
        ...base, id: `payment-applied-${payment.id}`, section: dueSection,
        description: `${application ? "Advance Applied" : receivable ? "Payment Received" : "Payment Made"} — ${payment.party_name}${payment.notes ? ` — ${payment.notes}` : ""}`
      }, -applied));
    }
    if (advance > 0) {
      rows.push(signedRow({
        ...base, id: `payment-advance-${payment.id}`, section: advanceSection,
        description: `Advance ${receivable ? "Received" : "Paid"} — ${payment.party_name}`
      }, advance));
    }
    if (application && applied > 0) {
      rows.push(signedRow({
        ...base, id: `advance-applied-${payment.id}`, section: advanceSection,
        description: `Advance Applied — ${payment.party_name}`
      }, -applied));
    }
    if ((payment.status || "posted") === "reversed") {
      const reversalBase = {
        ...base, sortRank: 3,
        date: dateValue(payment.reversed_at) || base.date
      };
      if (applied > 0) {
        rows.push(signedRow({
          ...reversalBase, id: `payment-reversal-${payment.id}`, section: dueSection,
          description: `Payment Reversed — ${payment.party_name}${payment.reversal_reason ? ` — ${payment.reversal_reason}` : ""}`
        }, applied));
      }
      if (advance > 0) {
        rows.push(signedRow({
          ...reversalBase, id: `advance-reversal-${payment.id}`, section: advanceSection,
          description: `Advance Reversed — ${payment.party_name}`
        }, -advance));
      }
      if (application && applied > 0) {
        rows.push(signedRow({
          ...reversalBase, id: `advance-application-reversal-${payment.id}`, section: advanceSection,
          description: `Advance Application Reversed — ${payment.party_name}`
        }, applied));
      }
    }
  }

  const sections = finishSections([
    { id: dueSection, label: receivable ? "Accounts Receivable" : "Accounts Payable" },
    { id: advanceSection, label: receivable ? "Customer Advances" : "Supplier Advances" }
  ], rows, range);
  const closing = Object.fromEntries(sections.map((section) => [section.id, section.closingBalance]));
  return {
    entities: [], selectedEntity: null, sections,
    summary: receivable
      ? { receivableBalance: closing[dueSection] ?? 0, customerAdvanceBalance: closing[advanceSection] ?? 0 }
      : { payableBalance: closing[dueSection] ?? 0, supplierAdvanceBalance: closing[advanceSection] ?? 0 }
  };
}

// ------------------------------------------------------------- Dividend ---

// Aggregate Dividend Payable across all partners: declared +, payable
// adjustments signed, payouts -, reversals opposite. Declared base is the
// current declared amount less recorded adjustments (adjustments mutate
// declared_amount), so each adjustment shows once. A legacy payout with
// no declaration drives the balance negative, shown plainly.
async function dividendLedger(businessId, branchId, range) {
  const params = { businessId };
  const declarationBranch = branchCondition("ddl", branchId, params, "declarationBranchId");
  const txBranch = branchCondition("pt", branchId, params, "txBranchId");
  const eventBranch = branchCondition("dhe", branchId, params, "eventBranchId");
  const [declarations, transactions, adjustments] = await Promise.all([
    query(
      `SELECT ddl.id, ddl.declaration_id, ddl.partner_id, ddl.declared_amount,
              ddl.branch_id, dd.declaration_number, dd.period_start, dd.period_end,
              dd.period_label, dd.is_reversed, dd.reversed_at, dd.reversal_reason,
              dd.created_at, p.name AS partner_name, b.name AS branch_name
       FROM dividend_declaration_lines ddl
       JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
       JOIN partners p ON p.id = ddl.partner_id
       JOIN branches b ON b.id = ddl.branch_id AND b.business_id = :businessId
       WHERE ddl.business_id = :businessId ${declarationBranch}
       ORDER BY dd.created_at ASC, ddl.id ASC`,
      params
    ),
    query(
      `SELECT pt.id, pt.direction, pt.amount, pt.transaction_date, pt.voucher_number,
              pt.account, pt.payment_method, pt.notes, pt.is_reversed, pt.reversed_at,
              pt.reversal_reason, pt.is_legacy_review, pt.branch_id,
              p.name AS partner_name, b.name AS branch_name
       FROM partner_transactions pt
       JOIN partners p ON p.id = pt.partner_id
       JOIN branches b ON b.id = pt.branch_id AND b.business_id = :businessId
       WHERE pt.business_id = :businessId AND pt.transaction_type = 'dividend_payout' ${txBranch}
       ORDER BY pt.transaction_date ASC, pt.id ASC`,
      params
    ),
    query(
      `SELECT dhe.id, dhe.declaration_id, dhe.partner_id, dhe.amount, dhe.notes,
              dhe.created_at, dhe.branch_id, p.name AS partner_name, b.name AS branch_name,
              dd.declaration_number
       FROM dividend_history_events dhe
       LEFT JOIN partners p ON p.id = dhe.partner_id
       LEFT JOIN dividend_declarations dd ON dd.id = dhe.declaration_id
       JOIN branches b ON b.id = dhe.branch_id AND b.business_id = :businessId
       WHERE dhe.business_id = :businessId AND dhe.event_type = 'payable_adjustment' ${eventBranch}
       ORDER BY dhe.created_at ASC, dhe.id ASC`,
      params
    )
  ]);

  const adjustmentByLine = new Map();
  for (const adjustment of adjustments) {
    const key = `${adjustment.declaration_id}:${adjustment.partner_id}`;
    adjustmentByLine.set(key, round2((adjustmentByLine.get(key) || 0) + amount(adjustment.amount)));
  }

  const rows = [];
  let totalDeclared = 0;
  for (const declaration of declarations) {
    const date = dateValue(declaration.created_at) || dateValue(declaration.period_end) || "";
    const period = declaration.period_label ||
      (declaration.period_start && declaration.period_end
        ? `${dateValue(declaration.period_start)} to ${dateValue(declaration.period_end)}` : "");
    const adjusted = adjustmentByLine.get(`${declaration.declaration_id}:${declaration.partner_id}`) || 0;
    const baseDeclared = round2(amount(declaration.declared_amount) - adjusted);
    if (baseDeclared !== 0) {
      totalDeclared = round2(totalDeclared + baseDeclared);
      rows.push(signedRow({
        id: `dividend-declared-${declaration.id}`, section: "dividend_payable", sortRank: 1, date,
        document: declaration.declaration_number,
        description: `Dividend Declared — ${declaration.partner_name}${period ? ` — ${period}` : ""}`,
        branchId: declaration.branch_id, branchName: declaration.branch_name
      }, baseDeclared));
    }
    if (Number(declaration.is_reversed) && amount(declaration.declared_amount) !== 0) {
      rows.push(signedRow({
        id: `dividend-declaration-reversal-${declaration.id}`, section: "dividend_payable", sortRank: 3,
        date: dateValue(declaration.reversed_at) || date,
        document: declaration.declaration_number,
        description: `Declaration Reversed — ${declaration.partner_name}${declaration.reversal_reason ? ` — ${declaration.reversal_reason}` : ""}`,
        branchId: declaration.branch_id, branchName: declaration.branch_name
      }, -amount(declaration.declared_amount)));
    }
  }
  for (const adjustment of adjustments) {
    rows.push(signedRow({
      id: `dividend-adjustment-${adjustment.id}`, section: "dividend_payable", sortRank: 1.5,
      date: dateValue(adjustment.created_at) || "",
      document: adjustment.declaration_number || "Adjustment",
      description: `Payable Adjustment — ${adjustment.partner_name || "Partner"}${adjustment.notes ? ` — ${adjustment.notes}` : ""}`,
      branchId: adjustment.branch_id, branchName: adjustment.branch_name
    }, amount(adjustment.amount)));
  }
  let totalPaid = 0;
  for (const transaction of transactions) {
    const signed = transaction.direction === "in" ? amount(transaction.amount) : -amount(transaction.amount);
    if (!Number(transaction.is_reversed)) totalPaid = round2(totalPaid - signed);
    rows.push(signedRow({
      id: `dividend-payout-${transaction.id}`, section: "dividend_payable", sortRank: 2,
      date: dateValue(transaction.transaction_date) || "",
      document: transaction.voucher_number || `DIV-${transaction.id}`,
      description: [
        "Dividend Paid", transaction.partner_name,
        Number(transaction.is_legacy_review) ? "Legacy payout — period not assigned" : "",
        transaction.notes || ""
      ].filter(Boolean).join(" — "),
      account: transaction.account || transaction.payment_method || "cash",
      branchId: transaction.branch_id, branchName: transaction.branch_name
    }, signed));
    if (Number(transaction.is_reversed)) {
      rows.push(signedRow({
        id: `dividend-payout-reversal-${transaction.id}`, section: "dividend_payable", sortRank: 3,
        date: dateValue(transaction.reversed_at) || dateValue(transaction.transaction_date) || "",
        document: transaction.voucher_number || `DIV-${transaction.id}`,
        description: `Dividend Payout Reversed — ${transaction.partner_name}${transaction.reversal_reason ? ` — ${transaction.reversal_reason}` : ""}`,
        account: transaction.account || transaction.payment_method || "cash",
        branchId: transaction.branch_id, branchName: transaction.branch_name
      }, -signed));
    }
  }

  const sections = finishSections(
    [{ id: "dividend_payable", label: "Dividend Payable" }], rows, range
  );
  return {
    entities: [], selectedEntity: null, sections,
    summary: {
      totalDeclared,
      totalDividendPaid: totalPaid,
      dividendPayableBalance: sections[0]?.closingBalance ?? 0
    }
  };
}

export async function getLedgerData(ledgerId, { businessId, branchId = null, entityId = null, from = null, to = null }) {
  if (!LEDGER_DATA_IDS.includes(ledgerId)) throw badRequest("Unknown ledger");
  const range = { from: isoDate(from, "From date"), to: isoDate(to, "To date") };
  if (range.from && range.to && range.from > range.to) {
    throw badRequest("From date cannot be after To date");
  }
  const selectedId = entityId === null || entityId === "" || entityId === "all" ? null : Number(entityId);
  if (selectedId !== null && (!Number.isInteger(selectedId) || selectedId <= 0)) {
    throw badRequest("Invalid selection");
  }
  const data = ledgerId === "party"
    ? await partyLedger(businessId, branchId, selectedId, range)
    : ledgerId === "partner"
      ? await partnerLedger(businessId, branchId, selectedId, range)
      : ledgerId === "employee"
        ? await employeeLedger(businessId, branchId, selectedId, range)
        : ledgerId === "cash" || ledgerId === "bank"
          ? await accountLedger(ledgerId, businessId, branchId, range)
          : ledgerId === "dividend"
            ? await dividendLedger(businessId, branchId, range)
            : await receivablePayableLedger(ledgerId, businessId, branchId, range);
  return {
    ledger: ledgerId,
    branchId: branchId ? Number(branchId) : null,
    from: range.from,
    to: range.to,
    ...data
  };
}

// Batch 1 name kept for existing callers/tests.
export const getLedgerBatch1Data = getLedgerData;

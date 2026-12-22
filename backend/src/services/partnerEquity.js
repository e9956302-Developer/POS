import { query } from "../db/pool.js";
import { dateValue } from "../middleware/auth.js";

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function largestRemainderAllocate(totalRupees, items) {
  const target = Math.round(Number(totalRupees) || 0);
  if (target <= 0 || !items.length) {
    return items.map((it) => ({ ...it, allocated: 0 }));
  }

  const totalShare = items.reduce((s, it) => s + Number(it.sharePercentage || 0), 0);
  if (totalShare <= 0) {
    return items.map((it) => ({ ...it, allocated: 0 }));
  }

  const withExact = items.map((it) => {
    const exact = (target * Number(it.sharePercentage || 0)) / totalShare;
    const floored = Math.floor(exact);
    return {
      ...it,
      allocated: floored,
      remainder: exact - floored
    };
  });

  let remaining = target - withExact.reduce((s, it) => s + it.allocated, 0);

  // Sort indices by largest remainder desc, then larger share desc, then partnerName asc
  const order = withExact
    .map((it, idx) => ({ idx, remainder: it.remainder, share: Number(it.sharePercentage || 0), name: String(it.partnerName || "") }))
    .sort((a, b) => {
      if (Math.abs(b.remainder - a.remainder) > 1e-9) return b.remainder - a.remainder;
      if (Math.abs(b.share - a.share) > 1e-9) return b.share - a.share;
      return a.name.localeCompare(b.name);
    });

  for (let i = 0; i < order.length && remaining > 0; i++) {
    withExact[order[i].idx].allocated += 1;
    remaining -= 1;
  }

  return withExact;
}

export function allocateWithCaps(totalRupees, items, capField) {
  const allocations = new Map(items.map((item) => [item.partnerId, 0]));
  let remaining = Math.round(Number(totalRupees) || 0);
  let eligible = items.filter((item) => Number(item[capField] || 0) > 0);

  while (remaining > 0 && eligible.length > 0) {
    const weighted = largestRemainderAllocate(remaining, eligible);
    const capped = weighted.filter((item) => item.allocated > Number(item[capField] || 0));
    if (capped.length === 0) {
      for (const item of weighted) {
        allocations.set(item.partnerId, (allocations.get(item.partnerId) || 0) + item.allocated);
      }
      remaining = 0;
      break;
    }

    for (const item of capped) {
      const cap = Number(item[capField] || 0);
      allocations.set(item.partnerId, (allocations.get(item.partnerId) || 0) + cap);
      remaining -= cap;
    }
    const cappedIds = new Set(capped.map((item) => item.partnerId));
    eligible = eligible.filter((item) => !cappedIds.has(item.partnerId));
  }

  return items.map((item) => ({
    ...item,
    allocated: allocations.get(item.partnerId) || 0
  }));
}

export async function getAccountBalance(businessId, branchId, account = "cash", conn = null) {
  const exec = conn
    ? async (sql, params) => {
        const [rows] = await conn.execute(sql, params);
        return rows;
      }
    : async (sql, params) => query(sql, params);

  const acc = String(account || "cash");
  const branchFilter = branchId ? "AND b.id = ?" : "";
  const branchFilterPt = branchId ? "AND pt.branch_id = ?" : "";

  const pmtParams = branchId ? [businessId, acc, Number(branchId)] : [businessId, acc];
  const [pmtRow] = await exec(
    `SELECT
       COALESCE(SUM(CASE WHEN p.direction = 'in' THEN p.amount ELSE 0 END), 0) AS totalIn,
       COALESCE(SUM(CASE WHEN p.direction = 'out' THEN p.amount ELSE 0 END), 0) AS totalOut
     FROM payments p
     JOIN branches b ON b.id = p.branch_id
     WHERE b.business_id = ?
       AND COALESCE(p.status, 'posted') != 'reversed'
       AND COALESCE(p.voucher_kind, 'payment') != 'advance_application'
       AND COALESCE(p.account, p.payment_method, 'cash') = ?
       ${branchFilter}`,
    pmtParams
  );

  let expOut = 0;
  if (acc === "cash") {
    const expParams = branchId ? [businessId, Number(branchId)] : [businessId];
    const [expRow] = await exec(
      `SELECT COALESCE(SUM(e.amount), 0) AS totalExp
       FROM expenses e
       JOIN branches b ON b.id = e.branch_id
       WHERE b.business_id = ?
         AND COALESCE(e.is_deleted, 0) = 0
         ${branchFilter}`,
      expParams
    );
    expOut = Number(expRow?.totalExp || 0);
  }

  const ptParams = branchId ? [businessId, acc, Number(branchId)] : [businessId, acc];
  const [ptRow] = await exec(
    `SELECT
       COALESCE(SUM(CASE WHEN pt.direction = 'in' THEN pt.amount ELSE 0 END), 0) AS ptIn,
       COALESCE(SUM(CASE WHEN pt.direction = 'out' THEN pt.amount ELSE 0 END), 0) AS ptOut
     FROM partner_transactions pt
     WHERE pt.business_id = ?
       AND COALESCE(pt.is_reversed, 0) = 0
       AND COALESCE(pt.account, pt.payment_method, 'cash') = ?
       ${branchFilterPt}`,
    ptParams
  );

  const balance =
    Number(pmtRow?.totalIn || 0) -
    Number(pmtRow?.totalOut || 0) -
    expOut +
    Number(ptRow?.ptIn || 0) -
    Number(ptRow?.ptOut || 0);

  return round2(balance);
}

export async function computePartnerEquity(businessId, { branchId = null, partnerId = null } = {}) {
  const params = { businessId };
  const branchCondPt = branchId ? "AND pt.branch_id = :branchId" : "";
  const branchCondOb = branchId ? "AND pob.branch_id = :branchId" : "";
  const branchCondDd = branchId ? "AND ddl.branch_id = :branchId" : "";
  const partnerCondP = partnerId ? "AND p.id = :partnerId" : "";
  if (branchId) params.branchId = Number(branchId);
  if (partnerId) params.partnerId = Number(partnerId);

  const partners = await query(
    `SELECT p.* FROM partners p WHERE p.business_id = :businessId ${partnerCondP} ORDER BY p.name ASC`,
    params
  );

  const openingRows = await query(
    `SELECT pob.partner_id, pob.branch_id, pob.component, COALESCE(SUM(pob.amount), 0) AS total
     FROM partner_opening_balances pob
     WHERE pob.business_id = :businessId ${branchCondOb}
     GROUP BY pob.partner_id, pob.branch_id, pob.component`,
    params
  );

  const txRows = await query(
    `SELECT pt.partner_id, pt.branch_id, pt.transaction_type, COALESCE(SUM(pt.amount), 0) AS total
     FROM partner_transactions pt
     WHERE pt.business_id = :businessId
       AND COALESCE(pt.is_reversed, 0) = 0
       ${branchCondPt}
     GROUP BY pt.partner_id, pt.branch_id, pt.transaction_type`,
    params
  );

  const declRows = await query(
    `SELECT ddl.partner_id, ddl.branch_id,
            COALESCE(SUM(ddl.allocated_amount), 0) AS allocated_total,
            COALESCE(SUM(ddl.declared_amount), 0) AS declared_total,
            COALESCE(SUM(ddl.paid_amount), 0) AS paid_total,
            COALESCE(SUM(ddl.remaining_payable), 0) AS remaining_payable
     FROM dividend_declaration_lines ddl
     JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
     WHERE ddl.business_id = :businessId
       AND COALESCE(dd.is_reversed, 0) = 0
       ${branchCondDd}
     GROUP BY ddl.partner_id, ddl.branch_id`,
    params
  );

  return partners.map((p) => {
    const pid = p.id;
    const pOpen = openingRows.filter((r) => r.partner_id === pid);
    const pTx = txRows.filter((r) => r.partner_id === pid);
    const pDecl = declRows.filter((r) => r.partner_id === pid);

    const openCap = pOpen.filter((r) => r.component === "capital").reduce((s, r) => s + Number(r.total || 0), 0);
    const openProfit = pOpen.filter((r) => r.component === "current_profit").reduce((s, r) => s + Number(r.total || 0), 0);

    const capInj = pTx.filter((r) => r.transaction_type === "capital_injection").reduce((s, r) => s + Number(r.total || 0), 0);
    const capWith = pTx.filter((r) => r.transaction_type === "capital_withdrawal").reduce((s, r) => s + Number(r.total || 0), 0);
    const drawings = pTx.filter((r) => r.transaction_type === "drawing").reduce((s, r) => s + Number(r.total || 0), 0);
    const divPaidTx = pTx.filter((r) => r.transaction_type === "dividend_payout").reduce((s, r) => s + Number(r.total || 0), 0);

    const allocatedProfitOrLoss = pDecl.reduce((s, r) => s + Number(r.allocated_total || 0), 0);
    const declaredDividends = pDecl.reduce((s, r) => s + Number(r.declared_total || 0), 0);
    const dividendPayable = pDecl.reduce((s, r) => s + Number(r.remaining_payable || 0), 0);

    const capitalAccount = round2(openCap + capInj - capWith);
    const currentProfitAccount = round2(openProfit + allocatedProfitOrLoss - drawings - declaredDividends);
    const netPartnerEquity = round2(capitalAccount + currentProfitAccount);

    return {
      ...p,
      capitalAccount,
      currentProfitAccount,
      dividendPayable: round2(dividendPayable),
      netPartnerEquity,
      totalCapitalInjected: round2(capInj),
      totalCapitalWithdrawn: round2(capWith),
      totalDrawings: round2(drawings),
      totalDividendsDeclared: round2(declaredDividends),
      totalDividendsPaid: round2(divPaidTx)
    };
  });
}

export async function getDayWeightedShares(businessId, branchId, startDate, endDate) {
  const activePartners = await query(
    `SELECT id, name, phone, cnic FROM partners WHERE business_id = ? AND is_active = 1 ORDER BY name ASC`,
    [businessId]
  );

  const history = await query(
    `SELECT h.partner_id, h.share_percentage, h.effective_from, h.effective_to
     FROM partner_branch_share_history h
     JOIN partners p ON p.id = h.partner_id
     WHERE h.business_id = ? AND h.branch_id = ? AND p.is_active = 1
       AND h.effective_from <= ?
       AND (h.effective_to IS NULL OR h.effective_to >= ?)
     ORDER BY h.effective_from ASC, h.id ASC`,
    [businessId, branchId, endDate, startDate]
  );

  if (!history.length) {
    // Fallback to current partner_branch_shares
    const current = await query(
      `SELECT p.id AS partner_id, p.name AS partner_name, p.phone, p.cnic,
              COALESCE(pbs.share_percentage, 0) AS share_percentage
       FROM partners p
       LEFT JOIN partner_branch_shares pbs ON pbs.partner_id = p.id AND pbs.branch_id = ?
       WHERE p.business_id = ? AND p.is_active = 1
       ORDER BY pbs.share_percentage DESC, p.name ASC`,
      [branchId, businessId]
    );
    return current.map((c) => ({
      partnerId: c.partner_id,
      partnerName: c.partner_name,
      phone: c.phone,
      cnic: c.cnic,
      sharePercentage: Number(c.share_percentage || 0)
    }));
  }

  const startMs = new Date(`${startDate}T00:00:00Z`).getTime();
  const endMs = new Date(`${endDate}T00:00:00Z`).getTime();
  const totalDays = Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);

  const partnerDayWeights = new Map();
  for (const p of activePartners) {
    partnerDayWeights.set(p.id, 0);
  }

  // Identify earliest recorded effective_from date in history (baseline for days before initial seed)
  const earliestEffFrom = history.reduce((min, h) => {
    const ef = dateValue(h.effective_from);
    return !min || (ef && ef < min) ? ef : min;
  }, null);
  const baselineShares = new Map();
  if (earliestEffFrom) {
    for (const h of history) {
      if (dateValue(h.effective_from) === earliestEffFrom) {
        baselineShares.set(h.partner_id, Number(h.share_percentage || 0));
      }
    }
  }

  for (let d = 0; d < totalDays; d++) {
    const dayStr = new Date(startMs + d * 86400000).toISOString().slice(0, 10);
    // Find latest effective share per partner on dayStr
    const dayShares = new Map();
    for (const h of history) {
      const effFrom = dateValue(h.effective_from);
      const effTo = h.effective_to ? dateValue(h.effective_to) : null;
      if (effFrom <= dayStr && (!effTo || effTo >= dayStr)) {
        dayShares.set(h.partner_id, Number(h.share_percentage || 0));
      }
    }
    const activeDayShares = dayShares.size > 0 ? dayShares : (dayStr < earliestEffFrom ? baselineShares : dayShares);
    for (const [pid, pct] of activeDayShares.entries()) {
      partnerDayWeights.set(pid, (partnerDayWeights.get(pid) || 0) + pct);
    }
  }

  const rawList = activePartners.map((p) => ({
    partnerId: p.id,
    partnerName: p.name,
    phone: p.phone,
    cnic: p.cnic,
    sharePercentage: Number(((partnerDayWeights.get(p.id) || 0) / totalDays).toFixed(4))
  }));

  return rawList.sort((a, b) => b.sharePercentage - a.sharePercentage || a.partnerName.localeCompare(b.partnerName));
}

export async function computeBranchProfitBreakdown(businessId, branchId, startDate, endDate) {
  const [salesRow] = await query(
    `SELECT
       COALESCE(SUM(so.subtotal + COALESCE(so.discount_amount, 0)), 0) AS gross_sales,
       COALESCE(SUM(so.discount_amount), 0) AS total_discounts,
       COALESCE(SUM(so.subtotal), 0) AS net_sales_before_returns,
       COALESCE(SUM(so.tax_amount), 0) AS total_tax,
       COUNT(DISTINCT so.id) AS total_orders
     FROM sale_orders so
     WHERE so.branch_id = :branchId
       AND so.sale_date >= :startDate
       AND so.sale_date <= :endDate
       AND COALESCE(so.is_deleted, 0) = 0`,
    { branchId, startDate, endDate }
  );

  const [cogsRow] = await query(
    `SELECT
       COALESCE(SUM(CASE
         WHEN soi.mobile_unit_id IS NOT NULL THEN COALESCE(mu.cost_price, 0)
         WHEN soi.product_id IS NOT NULL THEN COALESCE(p.cost_price, 0) * COALESCE(soi.quantity, 1)
         ELSE 0
       END), 0) AS total_cogs
     FROM sale_order_items soi
     JOIN sale_orders so ON so.id = soi.sale_order_id
     LEFT JOIN mobile_units mu ON mu.id = soi.mobile_unit_id
     LEFT JOIN products p ON p.id = soi.product_id
     WHERE so.branch_id = :branchId
       AND so.sale_date >= :startDate
       AND so.sale_date <= :endDate
       AND COALESCE(so.is_deleted, 0) = 0`,
    { branchId, startDate, endDate }
  );

  const [returnsRow] = await query(
    `SELECT
       COALESCE(SUM(r.total_refund_amount), 0) AS total_refunds,
       COUNT(r.id) AS return_count
     FROM order_returns r
     WHERE r.business_id = :businessId
       AND r.branch_id = :branchId
       AND r.return_type = 'customer_return'
       AND r.return_date >= :startDate
       AND r.return_date <= :endDate`,
    { businessId, branchId, startDate, endDate }
  );

  const [expensesRow] = await query(
    `SELECT
       COALESCE(SUM(e.amount), 0) AS total_expenses,
       COUNT(e.id) AS expense_count
     FROM expenses e
     WHERE e.branch_id = :branchId
       AND e.expense_date >= :startDate
       AND e.expense_date <= :endDate
       AND COALESCE(e.is_deleted, 0) = 0`,
    { branchId, startDate, endDate }
  );

  const expenseBreakdown = await query(
    `SELECT COALESCE(e.category, 'other') AS category,
            COALESCE(SUM(e.amount), 0) AS amount,
            COUNT(e.id) AS count
     FROM expenses e
     WHERE e.branch_id = :branchId
       AND e.expense_date >= :startDate
       AND e.expense_date <= :endDate
       AND COALESCE(e.is_deleted, 0) = 0
     GROUP BY COALESCE(e.category, 'other')
     ORDER BY amount DESC`,
    { branchId, startDate, endDate }
  );

  // Check for unassigned expenses (expenses on branches with null or outside branch) - here expenses.branch_id is NOT NULL in schema,
  // but we still check if any expenses exist without a valid branch in this business
  const [unassignedRow] = await query(
    `SELECT COALESCE(SUM(e.amount), 0) AS total_unassigned
     FROM expenses e
     LEFT JOIN branches b ON b.id = e.branch_id
     WHERE e.branch_id IS NULL
       AND e.expense_date >= :startDate
       AND e.expense_date <= :endDate
       AND COALESCE(e.is_deleted, 0) = 0`,
    { startDate, endDate }
  );

  const [repairsRow] = await query(
    `SELECT
       COALESCE(SUM(rt.actual_cost), 0) AS repair_revenue,
       COUNT(rt.id) AS repair_count
     FROM repair_tickets rt
     WHERE rt.branch_id = :branchId
       AND rt.status = 'delivered'
       AND (
         (rt.delivered_date IS NOT NULL AND rt.delivered_date >= :startDate AND rt.delivered_date <= :endDate)
         OR (rt.delivered_date IS NULL AND rt.received_date >= :startDate AND rt.received_date <= :endDate)
       )`,
    { branchId, startDate, endDate }
  );

  const grossSales = round2(salesRow?.gross_sales || 0);
  const totalDiscounts = round2(salesRow?.total_discounts || 0);
  const saleRefunds = round2(returnsRow?.total_refunds || 0);
  const netSales = round2(Math.max(0, round2(salesRow?.net_sales_before_returns || 0) - saleRefunds));
  const repairRevenue = round2(repairsRow?.repair_revenue || 0);
  const totalCogs = round2(cogsRow?.total_cogs || 0);
  const grossProfit = round2(netSales + repairRevenue - totalCogs);
  const totalExpenses = round2(expensesRow?.total_expenses || 0);
  const netProfit = round2(grossProfit - totalExpenses);
  const unassignedExpenses = round2(unassignedRow?.total_unassigned || 0);

  return {
    grossSales,
    totalDiscounts,
    saleRefunds,
    netSales,
    repairRevenue,
    totalCogs,
    grossProfit,
    totalExpenses,
    netProfit,
    totalTax: round2(salesRow?.total_tax || 0),
    totalOrders: Number(salesRow?.total_orders || 0),
    returnCount: Number(returnsRow?.return_count || 0),
    repairCount: Number(repairsRow?.repair_count || 0),
    expenseCount: Number(expensesRow?.expense_count || 0),
    expenseBreakdown,
    unassignedExpenses
  };
}

export async function recordDividendHistoryEvent(
  connection,
  {
    businessId,
    branchId,
    declarationId = null,
    partnerId = null,
    partnerTransactionId = null,
    eventType,
    eventTitle,
    periodStart = null,
    periodEnd = null,
    amount = 0,
    voucherNumber = null,
    account = null,
    paymentMethod = null,
    referenceDetails = null,
    notes = null,
    linkedEventId = null,
    createdBy,
    snapshots = []
  }
) {
  const [evRes] = await connection.execute(
    `INSERT INTO dividend_history_events
     (business_id, branch_id, declaration_id, partner_id, partner_transaction_id,
      event_type, event_title, period_start, period_end, amount, voucher_number,
      account, payment_method, reference_details, notes, linked_event_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      businessId,
      branchId,
      declarationId,
      partnerId,
      partnerTransactionId,
      eventType,
      eventTitle,
      periodStart,
      periodEnd,
      round2(amount),
      voucherNumber,
      account,
      paymentMethod,
      referenceDetails,
      notes,
      linkedEventId,
      createdBy
    ]
  );

  const eventId = evRes.insertId;
  for (const snap of snapshots) {
    await connection.execute(
      `INSERT INTO dividend_history_snapshots
       (history_event_id, partner_id, share_percentage, declared_amount,
        paid_before, paid_in_event, paid_after,
        remaining_before, remaining_after, status_after,
        consolidated_payable_before, consolidated_payable_after)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        eventId,
        snap.partnerId,
        Number(snap.sharePercentage || 0),
        round2(snap.declaredAmount || 0),
        round2(snap.paidBefore || 0),
        round2(snap.paidInEvent || 0),
        round2(snap.paidAfter || 0),
        round2(snap.remainingBefore || 0),
        round2(snap.remainingAfter || 0),
        snap.statusAfter || "unpaid",
        round2(snap.consolidatedPayableBefore || 0),
        round2(snap.consolidatedPayableAfter || 0)
      ]
    );
  }

  return eventId;
}

import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { query } from "../../db/pool.js";
import { assertBranchAccess, businessScopeCondition, businessScopeParams, dateValue, isBusinessAdmin } from "../../middleware/auth.js";
import { badRequest } from "../../utils/http.js";
import { countedCondition } from "../../services/voidEffects.js";
import {
  round2,
  largestRemainderAllocate,
  computePartnerEquity,
  getDayWeightedShares,
  computeBranchProfitBreakdown,
  NON_OPERATING_EXPENSE_CATEGORIES
} from "../../services/partnerEquity.js";
import { formatLocalDate, resolvePeriod } from "../../utils/period.js";

export const reportsRouter = Router();

// F4: a specific branchId in the query scopes report rows to that branch.
// businessScopeCondition still applies on top, so a branch user asking for
// another branch gets nothing (own-branch scope intersect requested branch),
// and an admin can only ever see branches of their own business.
function requestedBranchId(req) {
  const raw = req.query.branchId ?? req.query.branch_id;
  if (raw === undefined || raw === null || raw === "" || raw === "all") return null;
  return raw;
}

// Opening balances live on the party, whose branch may be NULL (company-level
// party). They count in the all-branches view and in any single-branch view
// (existing branch-user behaviour, now the same for an admin selecting a
// branch and for the dashboard), but never for a different specific branch.
function openingBranchScope(req) {
  const branchId = requestedBranchId(req);
  const effective = branchId ?? (!isBusinessAdmin(req.user) ? req.user.branch_id : null);
  if (!effective) return { condition: "", params: {} };
  return {
    condition: "AND (p.branch_id = :openingBranchId OR p.branch_id IS NULL)",
    params: { openingBranchId: effective }
  };
}

// F1: rows carry balance_amount; balance_due is the same value under the
// name older frontend code reads, so screen and CSV cannot disagree.
function withBalanceDue(rows) {
  return rows.map((row) => ({ ...row, balance_due: row.balance_amount }));
}

reportsRouter.get(
  "/inventory",
  asyncHandler(async (req, res) => {
    const branchId = requestedBranchId(req);
    const branchCondition = branchId ? "AND b.id = :branchId" : "";
    const rows = await query(
      `SELECT b.name AS branch_name, mm.company, mm.model_name, 'handset' AS item_type,
              COUNT(*) AS quantity, COALESCE(SUM(mu.cost_price), 0) AS stock_value,
              COALESCE(AVG(mu.cost_price), 0) AS avg_cost, NULL AS avg_price,
              NULL AS retail_value
       FROM mobile_units mu
       JOIN branches b ON b.id = mu.branch_id AND b.business_id = mu.business_id
       JOIN mobile_models mm ON mm.id = mu.model_id
       WHERE mu.current_status = 'in_stock'
         AND ${businessScopeCondition(req.user, "b")}
         ${branchCondition}
       GROUP BY b.id, b.name, mm.company, mm.model_name
       UNION ALL
       SELECT b.name AS branch_name,
              CONCAT(
                CASE WHEN p.item_type = 'part' THEN 'Repair Part' ELSE 'Accessory' END,
                COALESCE(CONCAT(' / ', c.name), '')
              ) AS company,
              p.name AS model_name, p.item_type,
              SUM(ps.quantity) AS quantity,
              COALESCE(SUM(ps.quantity * p.cost_price), 0) AS stock_value,
              COALESCE(p.cost_price, 0) AS avg_cost,
              COALESCE(p.sale_price, 0) AS avg_price,
              COALESCE(SUM(ps.quantity * p.sale_price), 0) AS retail_value
       FROM product_stocks ps
       JOIN products p ON p.id = ps.product_id AND p.business_id = ps.business_id
       JOIN branches b ON b.id = ps.branch_id AND b.business_id = ps.business_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = 1
         AND p.item_type IN ('accessory', 'part')
         AND ps.quantity > 0
         AND ${businessScopeCondition(req.user, "b")}
         ${branchCondition}
       GROUP BY b.id, b.name, c.name, p.item_type, p.name, p.cost_price, p.sale_price
       ORDER BY branch_name, company, model_name`,
      { ...businessScopeParams(req.user), ...(branchId ? { branchId } : {}) }
    );
    res.json(rows);
  })
);

reportsRouter.get(
  "/receivables",
  asyncHandler(async (req, res) => {
    const branchId = requestedBranchId(req);
    const openingScope = openingBranchScope(req);
    const scopeParams = {
      ...businessScopeParams(req.user),
      ...(branchId ? { branchId } : {}),
      ...openingScope.params
    };
    const invoiceRows = await query(
      `SELECT r.*, so.invoice_number, p.name AS party_name, 'sale_invoice' AS record_type
       FROM receivables r
       JOIN branches b ON b.id = r.branch_id
       JOIN sale_orders so ON so.id = r.sale_order_id
       LEFT JOIN parties p ON p.id = r.party_id
       WHERE r.balance_amount > 0
         AND ${countedCondition("so")}
         AND ${businessScopeCondition(req.user, "b")}
         ${branchId ? "AND r.branch_id = :branchId" : ""}
       ORDER BY r.due_date IS NULL, r.due_date, r.created_at DESC`,
      scopeParams
    );

    const openingRows = await query(
      `SELECT
         p.id AS id,
         NULL AS sale_order_id,
         p.id AS party_id,
         p.branch_id,
         p.opening_balance AS total_amount,
         COALESCE(p.opening_balance_paid, 0) AS paid_amount,
         GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) AS balance_amount,
         p.opening_balance_date AS due_date,
         CASE WHEN COALESCE(p.opening_balance_paid, 0) > 0 THEN 'partial' ELSE 'pending' END AS status,
         p.created_at,
         'OPENING-BAL' AS invoice_number,
         p.name AS party_name,
         'opening_balance' AS record_type
       FROM parties p
       WHERE p.business_id = :businessId
         AND p.opening_balance > 0
         AND GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) > 0
         AND (p.opening_balance_type = 'receivable' OR (p.opening_balance_type IS NULL AND p.party_type = 'customer'))
         ${openingScope.condition}`,
      scopeParams
    );

    res.json(withBalanceDue([...invoiceRows, ...openingRows]));
  })
);

reportsRouter.get(
  "/payables",
  asyncHandler(async (req, res) => {
    const branchId = requestedBranchId(req);
    const openingScope = openingBranchScope(req);
    const scopeParams = {
      ...businessScopeParams(req.user),
      ...(branchId ? { branchId } : {}),
      ...openingScope.params
    };
    const orderRows = await query(
      `SELECT pbl.*, po.invoice_number, p.name AS party_name, 'purchase_invoice' AS record_type
       FROM payables pbl
       JOIN branches b ON b.id = pbl.branch_id
       JOIN purchase_orders po ON po.id = pbl.purchase_order_id
       LEFT JOIN parties p ON p.id = pbl.party_id
       WHERE pbl.balance_amount > 0
         AND ${countedCondition("po")}
         AND ${businessScopeCondition(req.user, "b")}
         ${branchId ? "AND pbl.branch_id = :branchId" : ""}
       ORDER BY pbl.due_date IS NULL, pbl.due_date, pbl.created_at DESC`,
      scopeParams
    );

    const openingRows = await query(
      `SELECT
         p.id AS id,
         NULL AS purchase_order_id,
         p.id AS party_id,
         p.branch_id,
         p.opening_balance AS total_amount,
         COALESCE(p.opening_balance_paid, 0) AS paid_amount,
         GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) AS balance_amount,
         p.opening_balance_date AS due_date,
         CASE WHEN COALESCE(p.opening_balance_paid, 0) > 0 THEN 'partial' ELSE 'pending' END AS status,
         p.created_at,
         'OPENING-BAL' AS invoice_number,
         p.name AS party_name,
         'opening_balance' AS record_type
       FROM parties p
       WHERE p.business_id = :businessId
         AND p.opening_balance > 0
         AND GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) > 0
         AND (p.opening_balance_type = 'payable' OR (p.opening_balance_type IS NULL AND p.party_type = 'vendor'))
         ${openingScope.condition}`,
      scopeParams
    );

    res.json(withBalanceDue([...orderRows, ...openingRows]));
  })
);

// =========================================================================
// 4. BRANCH DIVIDEND PAYOUT & PROFIT DISTRIBUTION REPORT
// =========================================================================
reportsRouter.get(
  "/dividends",
  asyncHandler(async (req, res) => {
    if (!isBusinessAdmin(req.user)) {
      const error = new Error("Only business admins can access partner dividend reports");
      error.status = 403;
      throw error;
    }

    let branchId = req.query.branchId;
    if (!branchId) {
      branchId = req.user.branch_id;
    }
    if (!branchId) {
      const [firstBranch] = await query(
        "SELECT id, name FROM branches WHERE business_id = ? ORDER BY id ASC LIMIT 1",
        [req.user.business_id]
      );
      if (!firstBranch) {
        throw badRequest("No active branches found for this company");
      }
      branchId = firstBranch.id;
    }

    await assertBranchAccess(req.user, branchId);

    const [branch] = await query(
      "SELECT id, name, code, address FROM branches WHERE id = ? AND business_id = ?",
      [branchId, req.user.business_id]
    );
    if (!branch) {
      throw badRequest("Branch not found");
    }

    const { period = "this_month", startDate, endDate } = req.query;
    const resolvedPeriod = resolvePeriod(period, startDate, endDate);

    // 8. Fetch Partner Equity, Day-Weighted Shares, & Overlap/Legacy Status
    const weightedShares = await getDayWeightedShares(
      req.user.business_id,
      Number(branchId),
      resolvedPeriod.startDate,
      resolvedPeriod.endDate
    );
    const equityList = await computePartnerEquity(req.user.business_id, { branchId: Number(branchId) });
    const profitBreakdown = await computeBranchProfitBreakdown(
      req.user.business_id,
      Number(branchId),
      resolvedPeriod.startDate,
      resolvedPeriod.endDate
    );

    const [overlapDecl] = await query(
      `SELECT id, declaration_number, period_start, period_end, status
       FROM dividend_declarations
       WHERE business_id = ? AND branch_id = ? AND COALESCE(is_reversed, 0) = 0
         AND period_start IS NOT NULL AND period_end IS NOT NULL
         AND period_start <= ? AND period_end >= ?
       LIMIT 1`,
      [req.user.business_id, branchId, resolvedPeriod.endDate, resolvedPeriod.startDate]
    );

    const [legacyPending] = await query(
      `SELECT id, voucher_number FROM partner_transactions
       WHERE business_id = ? AND branch_id = ? AND COALESCE(is_legacy_review, 0) = 1 AND COALESCE(is_reversed, 0) = 0
       LIMIT 1`,
      [req.user.business_id, branchId]
    );

    const isProfitable = profitBreakdown.netProfit > 0;
    const absNetProfit = Math.abs(Math.round(profitBreakdown.netProfit));
    const activeShareHolders = weightedShares.filter((s) => Number(s.sharePercentage) > 0);
    const totalConfiguredShare = activeShareHolders.reduce((s, p) => s + Number(p.sharePercentage || 0), 0);
    const allocSplits = largestRemainderAllocate(absNetProfit, activeShareHolders);

    let totalDistributable = 0;
    const partnerDistributions = weightedShares.map((p) => {
      const sharePct = Number(p.sharePercentage || 0);
      const eq = equityList.find((e) => e.id === p.partnerId);
      const split = allocSplits.find((a) => a.partnerId === p.partnerId);
      const periodShare = split ? (isProfitable ? split.allocated : -split.allocated) : 0;
      const profitBefore = round2(eq?.currentProfitAccount || 0);
      const profitAfter = round2(profitBefore + periodShare);
      const availableForDividend = isProfitable ? Math.max(0, Math.floor(profitAfter)) : 0;
      totalDistributable += availableForDividend;

      return {
        partnerId: p.partnerId,
        partnerName: p.partnerName,
        phone: p.phone,
        cnic: p.cnic,
        sharePercentage: Number(sharePct.toFixed(2)),
        rawSharePercentage: sharePct,
        periodProfitOrLoss: periodShare,
        dividendAmount: availableForDividend,
        lossShareAmount: !isProfitable ? Math.abs(periodShare) : 0,
        currentProfitAccountBefore: profitBefore,
        currentProfitAccountAfter: profitAfter,
        availableForDividend,
        existingDividendPayable: round2(eq?.dividendPayable || 0),
        status: !isProfitable
          ? "Loss Period"
          : sharePct <= 0
          ? "No Equity"
          : availableForDividend > 0
          ? "Distributable"
          : "Absorbed by Prior Loss/Drawing"
      };
    });

    res.json({
      branch,
      period: resolvedPeriod,
      overlapConflict: overlapDecl
        ? {
            id: overlapDecl.id,
            declarationNumber: overlapDecl.declaration_number,
            periodStart: dateValue(overlapDecl.period_start),
            periodEnd: dateValue(overlapDecl.period_end),
            status: overlapDecl.status
          }
        : null,
      legacyReviewBlocking: legacyPending ? legacyPending.voucher_number : null,
      financials: {
        ...profitBreakdown,
        adjustedRevenue: round2(profitBreakdown.netSales + profitBreakdown.netRepairRevenue),
        grossMarginPct: (profitBreakdown.netSales + profitBreakdown.netRepairRevenue) > 0
          ? ((profitBreakdown.grossProfit / (profitBreakdown.netSales + profitBreakdown.netRepairRevenue)) * 100).toFixed(2) : "0.00",
        netMarginPct: (profitBreakdown.netSales + profitBreakdown.netRepairRevenue) > 0
          ? ((profitBreakdown.netProfit / (profitBreakdown.netSales + profitBreakdown.netRepairRevenue)) * 100).toFixed(2) : "0.00",
        isProfitable
      },
      dividends: {
        partnerDistributions,
        totalConfiguredShare: Number(totalConfiguredShare.toFixed(2)),
        totalDistributable: Math.round(totalDistributable),
        totalDividendPayable: Math.round(totalDistributable),
        totalDividendDisbursed: 0,
        retainedEarnings: 0
      }
    });
  })
);

// =========================================================================
// 5. PROFIT & LOSS (INCOME STATEMENT) REPORT
// =========================================================================
reportsRouter.get(
  "/pnl",
  asyncHandler(async (req, res) => {
    let branchId = req.query.branchId;
    let branch = null;
    let branchCondition = "";
    const params = { businessId: req.user.business_id };

    if (branchId && branchId !== "all") {
      await assertBranchAccess(req.user, branchId);
      const [foundBranch] = await query(
        "SELECT id, name, code, address FROM branches WHERE id = ? AND business_id = ?",
        [branchId, req.user.business_id]
      );
      if (foundBranch) {
        branch = foundBranch;
        branchCondition = "AND so.branch_id = :branchId";
        params.branchId = branchId;
      }
    } else if (req.user.branch_id) {
      branchId = req.user.branch_id;
      const [foundBranch] = await query(
        "SELECT id, name, code, address FROM branches WHERE id = ? AND business_id = ?",
        [branchId, req.user.business_id]
      );
      branch = foundBranch;
      branchCondition = "AND so.branch_id = :branchId";
      params.branchId = branchId;
    } else {
      branch = { id: "all", name: "All Store Outlets", code: "ALL" };
    }

    const { period = "this_month", startDate, endDate } = req.query;
    const resolvedPeriod = resolvePeriod(period, startDate, endDate);
    params.startDate = resolvedPeriod.startDate;
    params.endDate = resolvedPeriod.endDate;

    const breakdown = await computeBranchProfitBreakdown(
      req.user.business_id,
      branchId && branchId !== "all" ? Number(branchId) : null,
      resolvedPeriod.startDate,
      resolvedPeriod.endDate
    );
    const adjustedRevenue = round2(breakdown.netSales + breakdown.netRepairRevenue);
    const grossMarginPct = adjustedRevenue > 0 ? ((breakdown.grossProfit / adjustedRevenue) * 100).toFixed(2) : "0.00";
    const netMarginPct = adjustedRevenue > 0 ? ((breakdown.netProfit / adjustedRevenue) * 100).toFixed(2) : "0.00";

    res.json({
      branch,
      period: resolvedPeriod,
      financials: {
        ...breakdown,
        // F8: named explicitly so the statement can foot line by line:
        // grossSales - totalDiscounts - saleRefunds + repairRevenue
        //   - repairRefunds = adjustedRevenue.
        totalDiscounts: breakdown.totalDiscounts,
        repairRefunds: breakdown.repairRefunds,
        adjustedRevenue,
        grossMarginPct,
        netMarginPct,
        isProfitable: breakdown.netProfit > 0
      }
    });
  })
);

// =========================================================================
// 6. DETAILED PROFITABILITY & MARGINS REPORT (COMPANY ADMIN)
// =========================================================================
reportsRouter.get(
  "/profit",
  asyncHandler(async (req, res) => {
    let branchId = req.query.branchId;
    let branch = null;
    let branchCondition = "";
    const params = { businessId: req.user.business_id };

    if (branchId && branchId !== "all") {
      await assertBranchAccess(req.user, branchId);
      const [foundBranch] = await query(
        "SELECT id, name, code, address FROM branches WHERE id = ? AND business_id = ?",
        [branchId, req.user.business_id]
      );
      if (foundBranch) {
        branch = foundBranch;
        branchCondition = "AND so.branch_id = :branchId";
        params.branchId = branchId;
      }
    } else if (req.user.branch_id && !isBusinessAdmin(req.user)) {
      branchId = req.user.branch_id;
      const [foundBranch] = await query(
        "SELECT id, name, code, address FROM branches WHERE id = ? AND business_id = ?",
        [branchId, req.user.business_id]
      );
      branch = foundBranch;
      branchCondition = "AND so.branch_id = :branchId";
      params.branchId = branchId;
    } else {
      branch = { id: "all", name: "All Store Outlets", code: "ALL" };
    }

    const { period = "this_month", startDate, endDate } = req.query;
    const resolvedPeriod = resolvePeriod(period, startDate, endDate);
    params.startDate = resolvedPeriod.startDate;
    params.endDate = resolvedPeriod.endDate;

    // F2: headline figures come from the one shared profit calculation
    // (same as P&L and partner dividends). The old duplicate formula here
    // floored revenue at zero, ignored repair refunds/parts and returned
    // COGS, counted non-operating expenses and used tax-inclusive totals.
    const effectiveBranchId = branch && branch.id !== "all" ? Number(branch.id) : null;
    const breakdown = await computeBranchProfitBreakdown(
      req.user.business_id,
      effectiveBranchId,
      resolvedPeriod.startDate,
      resolvedPeriod.endDate
    );
    const adjustedRevenue = round2(breakdown.netSales + breakdown.netRepairRevenue);
    const grossMarginPct = adjustedRevenue > 0 ? ((breakdown.grossProfit / adjustedRevenue) * 100).toFixed(2) : "0.00";
    const netMarginPct = adjustedRevenue > 0 ? ((breakdown.netProfit / adjustedRevenue) * 100).toFixed(2) : "0.00";

    // Itemized invoices with profit & margin. Revenue basis is subtotal
    // (after discount, before tax) so invoice profit agrees with P&L;
    // total_amount (tax-inclusive) is still present on each row.
    const rawInvoices = await query(
      `SELECT
         so.id,
         so.invoice_number,
         so.sale_date,
         b.name AS branch_name,
         b.code AS branch_code,
         COALESCE(p.name, 'Walk-in Customer') AS customer_name,
         p.phone AS customer_phone,
         so.payment_method,
         so.subtotal,
         so.discount_amount,
         so.tax_amount,
         so.total_amount,
         so.paid_amount,
         so.balance_amount,
         COUNT(soi.id) AS items_count,
         COALESCE(SUM(CASE
           WHEN soi.mobile_unit_id IS NOT NULL THEN COALESCE(mu.cost_price, 0)
           WHEN soi.product_id IS NOT NULL THEN COALESCE(prd.cost_price, 0) * COALESCE(soi.quantity, 1)
           ELSE 0
         END), 0) AS total_cogs
       FROM sale_orders so
       JOIN branches b ON b.id = so.branch_id
       LEFT JOIN parties p ON p.id = so.customer_id
       LEFT JOIN sale_order_items soi ON soi.sale_order_id = so.id
       LEFT JOIN mobile_units mu ON mu.id = soi.mobile_unit_id
       LEFT JOIN products prd ON prd.id = soi.product_id
       WHERE b.business_id = :businessId
         ${branchCondition}
         AND so.sale_date >= :startDate
         AND so.sale_date <= :endDate
         AND COALESCE(so.is_deleted, 0) = 0
       GROUP BY so.id, so.invoice_number, so.sale_date, b.name, b.code, p.name, p.phone, so.payment_method, so.subtotal, so.discount_amount, so.tax_amount, so.total_amount, so.paid_amount, so.balance_amount
       ORDER BY so.sale_date DESC, so.id DESC`,
      params
    );

    const invoices = rawInvoices.map((inv) => {
      const saleAmount = Number(inv.subtotal || 0);
      const cogs = Number(inv.total_cogs || 0);
      const grossProfit = Number((saleAmount - cogs).toFixed(2));
      const marginPct = saleAmount > 0 ? ((grossProfit / saleAmount) * 100).toFixed(2) : "0.00";
      return {
        ...inv,
        sale_amount: saleAmount,
        total_cogs: cogs,
        gross_profit: grossProfit,
        margin_pct: marginPct,
        is_profitable: grossProfit >= 0
      };
    });

    // Product & handset model profitability (gross item revenue before
    // order-level discount/returns; headline profit above is the true one).
    const handsetItems = await query(
      `SELECT
         CONCAT(mm.company, ' ', mm.model_name, COALESCE(CONCAT(' (', mm.storage, ', ', mm.color, ')'), '')) AS item_name,
         'Handset (IMEI)' AS category,
         COUNT(soi.id) AS units_sold,
         COALESCE(SUM(soi.unit_price * soi.quantity), 0) AS total_revenue,
         COALESCE(SUM(mu.cost_price), 0) AS total_cost
       FROM sale_order_items soi
       JOIN sale_orders so ON so.id = soi.sale_order_id
       JOIN branches b ON b.id = so.branch_id
       JOIN mobile_units mu ON mu.id = soi.mobile_unit_id
       JOIN mobile_models mm ON mm.id = mu.model_id
       WHERE b.business_id = :businessId
         ${branchCondition}
         AND so.sale_date >= :startDate
         AND so.sale_date <= :endDate
         AND COALESCE(so.is_deleted, 0) = 0
       GROUP BY mm.company, mm.model_name, mm.storage, mm.color`,
      params
    );

    const accessoryItems = await query(
      `SELECT
         prd.name AS item_name,
         COALESCE(cat.name, prd.item_type, 'Accessory') AS category,
         COALESCE(SUM(soi.quantity), 0) AS units_sold,
         COALESCE(SUM(soi.unit_price * soi.quantity), 0) AS total_revenue,
         COALESCE(SUM(prd.cost_price * soi.quantity), 0) AS total_cost
       FROM sale_order_items soi
       JOIN sale_orders so ON so.id = soi.sale_order_id
       JOIN branches b ON b.id = so.branch_id
       JOIN products prd ON prd.id = soi.product_id
       LEFT JOIN categories cat ON cat.id = prd.category_id
       WHERE b.business_id = :businessId
         ${branchCondition}
         AND so.sale_date >= :startDate
         AND so.sale_date <= :endDate
         AND COALESCE(so.is_deleted, 0) = 0
       GROUP BY prd.id, prd.name, cat.name, prd.item_type`,
      params
    );

    const productProfitability = [...handsetItems, ...accessoryItems]
      .map((item) => {
        const revenue = Number(item.total_revenue || 0);
        const cost = Number(item.total_cost || 0);
        const grossProfit = Number((revenue - cost).toFixed(2));
        const marginPct = revenue > 0 ? ((grossProfit / revenue) * 100).toFixed(2) : "0.00";
        return {
          ...item,
          total_revenue: revenue,
          total_cost: cost,
          gross_profit: grossProfit,
          margin_pct: marginPct,
          is_profitable: grossProfit >= 0
        };
      })
      .sort((a, b) => b.total_revenue - a.total_revenue);

    // Daily profit trend from the same components as the shared breakdown,
    // so the daily net profits sum to financials.netProfit. `sales` is the
    // day's adjusted revenue (net sales after refunds + net repair revenue).
    const branchCond = (alias) => (effectiveBranchId ? `AND ${alias}.branch_id = :branchId` : "");
    const nonOpList = NON_OPERATING_EXPENSE_CATEGORIES.map((c) => `'${c}'`).join(", ");

    const [dailySalesRows, dailyCogsRows, dailyReturnRows, dailyReturnCogsRows, dailyRepairRows, dailyExpRows] =
      await Promise.all([
        query(
          `SELECT so.sale_date AS day, COUNT(DISTINCT so.id) AS order_count,
                  COALESCE(SUM(so.subtotal), 0) AS net_sales_before_returns
           FROM sale_orders so
           JOIN branches b ON b.id = so.branch_id
           WHERE b.business_id = :businessId ${branchCond("so")}
             AND so.sale_date >= :startDate AND so.sale_date <= :endDate
             AND COALESCE(so.is_deleted, 0) = 0
           GROUP BY so.sale_date`,
          params
        ),
        query(
          `SELECT so.sale_date AS day,
                  COALESCE(SUM(CASE
                    WHEN soi.mobile_unit_id IS NOT NULL THEN COALESCE(mu.cost_price, 0)
                    WHEN soi.product_id IS NOT NULL THEN COALESCE(prd.cost_price, 0) * COALESCE(soi.quantity, 1)
                    ELSE 0 END), 0) AS sales_cogs
           FROM sale_order_items soi
           JOIN sale_orders so ON so.id = soi.sale_order_id
           JOIN branches b ON b.id = so.branch_id
           LEFT JOIN mobile_units mu ON mu.id = soi.mobile_unit_id
           LEFT JOIN products prd ON prd.id = soi.product_id
           WHERE b.business_id = :businessId ${branchCond("so")}
             AND so.sale_date >= :startDate AND so.sale_date <= :endDate
             AND COALESCE(so.is_deleted, 0) = 0
           GROUP BY so.sale_date`,
          params
        ),
        query(
          `SELECT r.return_date AS day, COALESCE(SUM(r.total_refund_amount), 0) AS refunds
           FROM order_returns r
           WHERE r.business_id = :businessId ${branchCond("r")}
             AND r.return_type = 'customer_return'
             AND r.return_date >= :startDate AND r.return_date <= :endDate
           GROUP BY r.return_date`,
          params
        ),
        query(
          `SELECT r.return_date AS day,
                  COALESCE(SUM(CASE
                    WHEN ori.mobile_unit_id IS NOT NULL THEN COALESCE(mu.cost_price, 0)
                    WHEN ori.product_id IS NOT NULL THEN COALESCE(prd.cost_price, 0) * COALESCE(ori.quantity, 1)
                    ELSE 0 END), 0) AS returns_cogs
           FROM order_return_items ori
           JOIN order_returns r ON r.id = ori.return_id
           LEFT JOIN mobile_units mu ON mu.id = ori.mobile_unit_id
           LEFT JOIN products prd ON prd.id = ori.product_id
           WHERE r.business_id = :businessId ${branchCond("r")}
             AND r.return_type = 'customer_return'
             AND r.return_date >= :startDate AND r.return_date <= :endDate
           GROUP BY r.return_date`,
          params
        ),
        query(
          `SELECT COALESCE(rt.delivered_date, rt.received_date) AS day,
                  COALESCE(SUM(rt.actual_cost), 0) AS repair_revenue,
                  COALESCE(SUM(COALESCE(rt.refund_amount, 0)), 0) AS repair_refunds,
                  COALESCE(SUM(COALESCE(rt.parts_cost, 0)), 0) AS repair_parts_cost
           FROM repair_tickets rt
           WHERE rt.business_id = :businessId ${branchCond("rt")}
             AND rt.status = 'delivered'
             AND (
               (rt.delivered_date IS NOT NULL AND rt.delivered_date >= :startDate AND rt.delivered_date <= :endDate)
               OR (rt.delivered_date IS NULL AND rt.received_date >= :startDate AND rt.received_date <= :endDate)
             )
           GROUP BY COALESCE(rt.delivered_date, rt.received_date)`,
          params
        ),
        query(
          `SELECT e.expense_date AS day, COALESCE(SUM(e.amount), 0) AS daily_expenses
           FROM expenses e
           JOIN branches b ON b.id = e.branch_id
           WHERE b.business_id = :businessId ${branchCond("e")}
             AND e.expense_date >= :startDate AND e.expense_date <= :endDate
             AND COALESCE(e.is_deleted, 0) = 0
             AND LOWER(COALESCE(e.category, 'other')) NOT IN (${nonOpList})
           GROUP BY e.expense_date`,
          params
        )
      ]);

    const dayKey = (value) =>
      typeof value === "string" ? value.slice(0, 10) : formatLocalDate(new Date(value));
    const days = new Map();
    const dayEntry = (value) => {
      const key = dayKey(value);
      if (!days.has(key)) {
        days.set(key, {
          date: key, orderCount: 0, netSalesBeforeReturns: 0, refunds: 0,
          repairRevenue: 0, repairRefunds: 0, salesCogs: 0, returnsCogs: 0,
          repairPartsCost: 0, expenses: 0
        });
      }
      return days.get(key);
    };
    for (const r of dailySalesRows) {
      const d = dayEntry(r.day);
      d.orderCount = Number(r.order_count || 0);
      d.netSalesBeforeReturns = Number(r.net_sales_before_returns || 0);
    }
    for (const r of dailyCogsRows) dayEntry(r.day).salesCogs = Number(r.sales_cogs || 0);
    for (const r of dailyReturnRows) dayEntry(r.day).refunds = Number(r.refunds || 0);
    for (const r of dailyReturnCogsRows) dayEntry(r.day).returnsCogs = Number(r.returns_cogs || 0);
    for (const r of dailyRepairRows) {
      const d = dayEntry(r.day);
      d.repairRevenue = Number(r.repair_revenue || 0);
      d.repairRefunds = Number(r.repair_refunds || 0);
      d.repairPartsCost = Number(r.repair_parts_cost || 0);
    }
    for (const r of dailyExpRows) dayEntry(r.day).expenses = Number(r.daily_expenses || 0);

    const dailyTrend = [...days.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => {
        const salesVal = round2(d.netSalesBeforeReturns - d.refunds + d.repairRevenue - d.repairRefunds);
        const cogsVal = round2(d.salesCogs - d.returnsCogs + d.repairPartsCost);
        const grossProf = round2(salesVal - cogsVal);
        const expVal = round2(d.expenses);
        const netProf = round2(grossProf - expVal);
        const netMarg = salesVal > 0 ? ((netProf / salesVal) * 100).toFixed(2) : "0.00";
        return {
          date: d.date,
          order_count: d.orderCount,
          sales: salesVal,
          cogs: cogsVal,
          gross_profit: grossProf,
          expenses: expVal,
          net_profit: netProf,
          net_margin_pct: netMarg,
          is_profitable: netProf >= 0
        };
      });

    res.json({
      branch,
      period: resolvedPeriod,
      financials: {
        // Every field the old formula returned, now from the shared
        // breakdown, plus its extra detail (repairRefunds, returnsCogs...).
        ...breakdown,
        adjustedRevenue,
        grossMarginPct,
        netMarginPct,
        isProfitable: breakdown.netProfit > 0
      },
      invoices,
      productProfitability,
      dailyTrend
    });
  })
);

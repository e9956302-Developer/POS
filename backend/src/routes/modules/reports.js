import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { query } from "../../db/pool.js";
import { assertBranchAccess, businessScopeCondition, businessScopeParams, dateValue, isBusinessAdmin, isSingleBranchStaff } from "../../middleware/auth.js";
import { badRequest } from "../../utils/http.js";
import { countedCondition } from "../../services/voidEffects.js";
import {
  round2,
  largestRemainderAllocate,
  computePartnerEquity,
  getDayWeightedShares,
  computeBranchProfitBreakdown
} from "../../services/partnerEquity.js";
import { resolvePeriod } from "../../utils/period.js";

export const reportsRouter = Router();

// F4: a specific branchId in the query scopes report rows to that branch.
// businessScopeCondition still applies on top, so a branch user asking for
// another branch gets nothing (own-branch scope intersect requested branch),
// and an admin can only ever see branches of their own business.
function requestedBranchId(req) {
  if (isSingleBranchStaff(req.user)) return req.user.branch_id;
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
              COALESCE(AVG(mu.cost_price), 0) AS avg_cost, NULL AS last_purchase_rate, NULL AS avg_price,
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
              COALESCE(SUM(ps.quantity * COALESCE(ps.avg_cost, p.cost_price, 0)), 0) AS stock_value,
              CASE WHEN SUM(ps.quantity) > 0
                   THEN SUM(ps.quantity * COALESCE(ps.avg_cost, p.cost_price, 0)) / SUM(ps.quantity)
                   ELSE 0 END AS avg_cost,
              MAX(ps.last_purchase_rate) AS last_purchase_rate,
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
        // F12: preview distributable is not payable until declared.
        totalDistributable: Math.round(totalDistributable),
        totalDistributablePreview: Math.round(totalDistributable),
        totalExistingDividendPayable: round2(partnerDistributions.reduce((s, r) => s + Number(r.existingDividendPayable || 0), 0)),
        totalDividendPayable: round2(partnerDistributions.reduce((s, r) => s + Number(r.existingDividendPayable || 0), 0)),
        totalDividendDisbursed: round2(equityList.reduce((s, r) => s + Number(r.totalDividendsPaid || 0), 0)),
        retainedAfterFullDeclaration: round2(partnerDistributions.reduce((s, r) => s + Number(r.currentProfitAccountAfter || 0), 0) - totalDistributable),
        retainedEarnings: round2(partnerDistributions.reduce((s, r) => s + Number(r.currentProfitAccountAfter || 0), 0) - totalDistributable)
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
    let branchId = isSingleBranchStaff(req.user) ? req.user.branch_id : req.query.branchId;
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

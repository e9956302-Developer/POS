import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { pool, query } from "../../db/pool.js";
import { assertBranchAccess, businessScopeCondition, businessScopeParams, dateValue, hasPermission, isBusinessAdmin, isSingleBranchStaff, LEDGER_PERMISSION_MAP, requirePermission } from "../../middleware/auth.js";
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
import {
  computeBalanceSheet,
  listAccountOpeningBalances,
  normalizeAccount,
  BALANCE_SHEET_ACCOUNTS
} from "../../services/balanceSheet.js";
import { createAuditLog } from "../../services/audit.js";
import {
  BALANCE_SHEET_LINE_KEYS,
  getBalanceSheetDetails
} from "../../services/balanceSheetDetails.js";
import { getLedgerData, LEDGER_DATA_IDS } from "../../services/ledgers.js";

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


// Ledgers under Reports (Batch 0 shell, Batch 1 Party/Partner/Employee
// data): each ledger is gated on the existing permission that already
// governs its data (see LEDGER_PERMISSION_MAP); staff are forced to their
// own branch, Company Admin may select a branch or all.
async function assertLedgerAccess(req) {
  const routeKey = `reports_ledgers_${req.params.ledger}`;
  if (!LEDGER_PERMISSION_MAP[routeKey]) {
    const error = new Error("Unknown ledger");
    error.status = 404;
    throw error;
  }
  if (!hasPermission(req.user, routeKey, "view")) {
    const error = new Error("You do not have permission for this action");
    error.status = 403;
    throw error;
  }
  const branchId = requestedBranchId(req);
  if (branchId && isBusinessAdmin(req.user)) {
    await assertBranchAccess(req.user, branchId, null, { allowExpiredForAdmin: true });
  }
  return { routeKey, branchId: branchId ? Number(branchId) : null };
}

reportsRouter.get(
  "/ledgers/:ledger/access",
  asyncHandler(async (req, res) => {
    const { routeKey, branchId } = await assertLedgerAccess(req);
    res.json({
      ledger: req.params.ledger,
      routeKey,
      branchId,
      rows: [],
      previousBalance: 0
    });
  })
);

// Batch 1: Party / Partner / Employee. Batch 2: Cash / Bank. Batch 3:
// Receivable / Payable / Dividend — all eight ledgers serve real data;
// an unknown ledger is a plain 404, never invented figures.
reportsRouter.get(
  "/ledgers/:ledger/data",
  asyncHandler(async (req, res) => {
    const { branchId } = await assertLedgerAccess(req);
    if (!LEDGER_DATA_IDS.includes(req.params.ledger)) {
      const error = new Error("Ledger data is not available yet");
      error.status = 404;
      throw error;
    }
    const data = await getLedgerData(req.params.ledger, {
      businessId: req.user.business_id,
      branchId,
      entityId: req.query.entityId ?? req.query.entity_id ?? null,
      from: req.query.from || null,
      to: req.query.to || null
    });
    // Staff never see a branch label/selector: strip branch names from
    // rows and entity sublabels already carry none for their own branch
    // scope beyond the entity's home branch, which is their own.
    if (isSingleBranchStaff(req.user)) {
      for (const section of data.sections) {
        for (const row of section.rows) {
          delete row.branchId;
          delete row.branchName;
        }
      }
      data.branchId = null;
    }
    res.json(data);
  })
);

reportsRouter.get(
  "/inventory",
  asyncHandler(async (req, res) => {
    const branchId = requestedBranchId(req);
    const branchCondition = branchId ? "AND b.id = :branchId" : "";
    const rows = await query(
      `SELECT b.id AS branch_id, b.name AS branch_name, mm.id AS model_id, NULL AS product_id, mm.company, mm.model_name, 'handset' AS item_type,
              COUNT(*) AS quantity, COALESCE(SUM(mu.cost_price), 0) AS stock_value,
              COALESCE(AVG(mu.cost_price), 0) AS avg_cost, NULL AS last_purchase_rate, NULL AS avg_price,
              NULL AS retail_value
       FROM mobile_units mu
       JOIN branches b ON b.id = mu.branch_id AND b.business_id = mu.business_id
       JOIN mobile_models mm ON mm.id = mu.model_id
       WHERE mu.current_status = 'in_stock'
         AND ${businessScopeCondition(req.user, "b")}
         ${branchCondition}
       GROUP BY b.id, b.name, mm.id, mm.company, mm.model_name
       UNION ALL
       SELECT b.id AS branch_id, b.name AS branch_name, NULL AS model_id, p.id AS product_id,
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
       GROUP BY b.id, b.name, c.name, p.id, p.item_type, p.name, p.cost_price, p.sale_price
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

// =========================================================================
// 6. BALANCE SHEET (owner-approved 27 Dec 2026)
// Company Admin: one branch or all branches. Manager/employee: own branch
// only, no branch selection and no branch label in the response.
// Own permission: reports_balance_sheet (view; edit for opening balances).
// =========================================================================

function validDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

async function resolveBalanceSheetScope(req, requested) {
  if (req.user.role_name === "top_admin") {
    const error = new Error("Top admin cannot access tenant branch data");
    error.status = 403;
    throw error;
  }
  if (isBusinessAdmin(req.user)) {
    if (!requested || requested === "all") {
      return { branchId: null, branch: null, scope: "all", showBranchLabel: true };
    }
    await assertBranchAccess(req.user, requested, null, { allowExpiredForAdmin: true });
    const [branch] = await query(
      "SELECT id, name, code, address FROM branches WHERE id = ? AND business_id = ?",
      [requested, req.user.business_id]
    );
    if (!branch) throw badRequest("Branch not found");
    return { branchId: Number(requested), branch, scope: "branch", showBranchLabel: true };
  }
  // Staff are linked to one branch only: another branch is refused, and
  // "all" simply means their own branch, with no branch label shown.
  if (requested && requested !== "all" && Number(requested) !== Number(req.user.branch_id)) {
    const error = new Error("You do not have access to this branch");
    error.status = 403;
    throw error;
  }
  if (!req.user.branch_id) throw badRequest("No branch is linked to your account");
  return { branchId: Number(req.user.branch_id), branch: null, scope: "branch", showBranchLabel: false };
}

reportsRouter.get(
  "/balance-sheet",
  requirePermission("reports_balance_sheet", "view"),
  asyncHandler(async (req, res) => {
    const asOf = req.query.asOf || req.query.as_of || new Date().toISOString().slice(0, 10);
    const comparisonDate = req.query.comparisonDate || req.query.comparison_date || null;
    if (!validDate(asOf)) throw badRequest("asOf must be a valid date (YYYY-MM-DD)");
    if (comparisonDate && !validDate(comparisonDate)) {
      throw badRequest("comparisonDate must be a valid date (YYYY-MM-DD)");
    }
    const scope = await resolveBalanceSheetScope(req, requestedBranchId(req) ?? req.query.branchId);
    const sheet = await computeBalanceSheet(req.user.business_id, scope.branchId, asOf);
    let comparison = null;
    if (comparisonDate) {
      comparison = await computeBalanceSheet(req.user.business_id, scope.branchId, comparisonDate);
      for (const section of ["assets", "liabilities", "equity"]) {
        for (const lineItem of sheet.sections[section].lines) {
          const other = comparison.sections[section].lines.find((l) => l.key === lineItem.key);
          lineItem.comparisonAmount = other ? other.amount : 0;
          lineItem.change = Math.round((lineItem.amount - lineItem.comparisonAmount) * 100) / 100;
        }
      }
    }
    res.json({
      asOf,
      comparisonDate,
      scope: scope.scope,
      showBranchLabel: scope.showBranchLabel,
      branch: scope.showBranchLabel ? scope.branch : null,
      sections: sheet.sections,
      totals: sheet.totals,
      accounts: sheet.accounts,
      notes: sheet.notes,
      comparison: comparison
        ? { asOf: comparisonDate, sections: comparison.sections, totals: comparison.totals }
        : null
    });
  })
);

reportsRouter.get(
  "/balance-sheet/details",
  requirePermission("reports_balance_sheet", "view"),
  asyncHandler(async (req, res) => {
    const line = String(req.query.line || "");
    if (!BALANCE_SHEET_LINE_KEYS.includes(line)) {
      throw badRequest(`line must be one of: ${BALANCE_SHEET_LINE_KEYS.join(", ")}`);
    }
    const asOf = req.query.asOf || req.query.as_of || new Date().toISOString().slice(0, 10);
    const comparisonDate = req.query.comparisonDate || req.query.comparison_date || null;
    if (!validDate(asOf)) throw badRequest("asOf must be a valid date (YYYY-MM-DD)");
    if (comparisonDate && !validDate(comparisonDate)) {
      throw badRequest("comparisonDate must be a valid date (YYYY-MM-DD)");
    }
    const scope = await resolveBalanceSheetScope(req, requestedBranchId(req) ?? req.query.branchId);
    const details = await getBalanceSheetDetails(req.user.business_id, scope.branchId, line, {
      asOf,
      comparisonDate,
      search: req.query.search || "",
      sort: req.query.sort || "amount",
      direction: req.query.direction === "asc" ? "asc" : "desc",
      page: req.query.page,
      pageSize: req.query.pageSize || req.query.page_size
    });
    if (!scope.showBranchLabel) {
      // Single-branch staff: own branch only, and no branch label anywhere.
      details.columns = details.columns.filter((column) => column.key !== "branch");
      details.rows = details.rows.map((row) => {
        const { branch, ...fields } = row.fields || {};
        const itemHistory = row.itemHistory
          ? { ...row.itemHistory, branchId: undefined }
          : row.itemHistory;
        return { ...row, fields, itemHistory };
      });
    }
    res.json({
      ...details,
      scope: scope.scope,
      showBranchLabel: scope.showBranchLabel,
      branch: scope.showBranchLabel ? scope.branch : null
    });
  })
);

reportsRouter.get(
  "/balance-sheet/opening-balances",
  requirePermission("reports_balance_sheet", "view"),
  asyncHandler(async (req, res) => {
    const scope = await resolveBalanceSheetScope(req, requestedBranchId(req) ?? req.query.branchId);
    const rows = await listAccountOpeningBalances(req.user.business_id, scope.branchId);
    res.json({
      scope: scope.scope,
      showBranchLabel: scope.showBranchLabel,
      accounts: BALANCE_SHEET_ACCOUNTS,
      openingBalances: scope.showBranchLabel
        ? rows
        : rows.map(({ branch_name, ...row }) => row)
    });
  })
);

reportsRouter.put(
  "/balance-sheet/opening-balances",
  requirePermission("reports_balance_sheet", "edit"),
  asyncHandler(async (req, res) => {
    const { account, openingAmount, balanceDate, notes } = req.body || {};
    const normalizedAccount = normalizeAccount(account);
    if (!BALANCE_SHEET_ACCOUNTS.includes(normalizedAccount)) {
      throw badRequest(`account must be one of: ${BALANCE_SHEET_ACCOUNTS.join(", ")}`);
    }
    const amount = Number(openingAmount);
    if (!Number.isFinite(amount)) throw badRequest("openingAmount must be a number");
    if (!validDate(balanceDate)) throw badRequest("balanceDate must be a valid date (YYYY-MM-DD)");

    let branchId;
    if (isBusinessAdmin(req.user)) {
      branchId = req.body.branchId ?? req.body.branch_id;
      if (!branchId || branchId === "all") {
        throw badRequest("Select a branch for the opening balance");
      }
      await assertBranchAccess(req.user, branchId, null, { allowExpiredForAdmin: true });
      branchId = Number(branchId);
    } else {
      const requested = req.body.branchId ?? req.body.branch_id;
      if (requested && requested !== "all" && Number(requested) !== Number(req.user.branch_id)) {
        const error = new Error("You do not have access to this branch");
        error.status = 403;
        throw error;
      }
      branchId = Number(req.user.branch_id);
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT INTO account_opening_balances
           (business_id, branch_id, account, opening_amount, balance_date, notes, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           opening_amount = VALUES(opening_amount),
           balance_date = VALUES(balance_date),
           notes = VALUES(notes),
           updated_by = VALUES(updated_by)`,
        [req.user.business_id, branchId, normalizedAccount, amount, balanceDate,
         notes ? String(notes).slice(0, 255) : null, req.user.id, req.user.id]
      );
      const [rows] = await connection.execute(
        `SELECT id FROM account_opening_balances
         WHERE business_id = ? AND branch_id = ? AND account = ?`,
        [req.user.business_id, branchId, normalizedAccount]
      );
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "set_account_opening_balance",
        entityType: "account_opening_balance",
        entityId: rows[0]?.id || null,
        details: { branchId, account: normalizedAccount, openingAmount: amount, balanceDate }
      });
      await connection.commit();
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }

    const rows = await listAccountOpeningBalances(req.user.business_id, branchId);
    res.json({ openingBalances: rows });
  })
);

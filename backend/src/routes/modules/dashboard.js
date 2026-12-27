import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { query } from "../../db/pool.js";
import { todayString, badRequest } from "../../utils/http.js";
import { assertBranchAccess, businessScopeCondition, businessScopeParams, isBusinessAdmin, resolveBranchForUser } from "../../middleware/auth.js";
import { countedCondition, visibleNotificationCondition } from "../../services/voidEffects.js";
import { computeBranchProfitBreakdown, round2 } from "../../services/partnerEquity.js";

export const dashboardRouter = Router();

dashboardRouter.get(
  "/summary",
  asyncHandler(async (req, res) => {
    const today = todayString();
    const dateParam = req.query.date;
    const dateFrom = req.query.dateFrom || dateParam || today;
    let dateTo = req.query.dateTo || dateParam || dateFrom || today;

    if (dateTo > today) {
      dateTo = today;
    }

    if (dateFrom > dateTo) {
      throw badRequest("Date From cannot be after Date To");
    }

    const branchId = resolveBranchForUser(req.user, req.query.branchId);
    if (branchId) {
      await assertBranchAccess(req.user, branchId, null, { allowExpiredForAdmin: true });
    }
    const branchFilter = branchId ? " AND b.id = :branchId" : "";
    const params = {
      ...businessScopeParams(req.user),
      ...(branchId ? { branchId } : {}),
      date: dateTo,
      dateFrom,
      dateTo
    };

    const [[sales]] = await Promise.all([
      query(
        `SELECT COALESCE(SUM(total_amount), 0) AS totalSales,
                COALESCE(SUM(paid_amount), 0) AS collected,
                COALESCE(SUM(subtotal), 0) AS subtotal,
                COALESCE(SUM(COALESCE(so.discount_amount,0) + COALESCE((SELECT SUM(COALESCE(si.discount_amount,0)*COALESCE(si.quantity,1)) FROM sale_order_items si WHERE si.sale_order_id=so.id),0)), 0) AS totalDiscounts,
                COALESCE(SUM(tax_amount), 0) AS totalTax,
                COUNT(DISTINCT so.id) AS orderCount
         FROM sale_orders so
         JOIN branches b ON b.id = so.branch_id
         WHERE so.sale_date >= :dateFrom AND so.sale_date <= :dateTo
           AND ${countedCondition("so")}
           AND ${businessScopeCondition(req.user, "b")}${branchFilter}`,
        params
      )
    ]);

    const canViewProfit = isBusinessAdmin(req.user) || req.user.role_name === "top_admin";
    const monthStart = `${dateTo.slice(0, 7)}-01`;

    // Branch the opening-balance dues are scoped to: the selected branch,
    // else a branch user's own branch, else all branches.
    const openingBranchId = branchId ?? (!isBusinessAdmin(req.user) ? req.user.branch_id : null);
    const openingBranchCondition = openingBranchId
      ? "AND (p.branch_id = :openingBranchId OR p.branch_id IS NULL)"
      : "";
    if (openingBranchId) params.openingBranchId = openingBranchId;

    const [
      [purchases],
      [expenses],
      [stock],
      [receivables],
      [payables],
      notifications,
      [openingReceivables],
      [openingPayables]
    ] = await Promise.all([
      query(
        `SELECT COALESCE(SUM(total_amount), 0) AS totalPurchases,
                COALESCE(SUM(paid_amount), 0) AS paidOut
         FROM purchase_orders po
         JOIN branches b ON b.id = po.branch_id
         WHERE po.purchase_date >= :dateFrom AND po.purchase_date <= :dateTo
           AND COALESCE(po.is_deleted, 0) = 0
           AND ${businessScopeCondition(req.user, "b")}${branchFilter}`,
        params
      ),
      query(
        `SELECT COALESCE(SUM(amount), 0) AS totalExpenses
         FROM expenses e
         JOIN branches b ON b.id = e.branch_id
         WHERE e.expense_date >= :dateFrom AND e.expense_date <= :dateTo
           AND COALESCE(e.is_deleted, 0) = 0
           AND ${businessScopeCondition(req.user, "b")}${branchFilter}`,
        params
      ),
      query(
        `SELECT COUNT(*) AS inHandCount,
                COALESCE(SUM(mu.cost_price), 0) AS handsetStockValue,
                COALESCE((SELECT SUM(ps.quantity) FROM product_stocks ps
                            JOIN branches sb ON sb.id = ps.branch_id
                            WHERE ps.quantity > 0
                              AND ${businessScopeCondition(req.user, "sb")}${branchId ? " AND sb.id = :branchId" : ""}), 0) AS accessoryUnits,
                COALESCE((SELECT SUM(ps.quantity * COALESCE(ps.avg_cost, p.cost_price, 0))
                            FROM product_stocks ps
                            JOIN products p ON p.id = ps.product_id
                            JOIN branches sb ON sb.id = ps.branch_id
                            WHERE ps.quantity > 0
                              AND ${businessScopeCondition(req.user, "sb")}${branchId ? " AND sb.id = :branchId" : ""}), 0) AS accessoryStockValue,
                COALESCE((SELECT SUM(ti.quantity) FROM stock_transfer_items ti
                            JOIN stock_transfers t ON t.id = ti.transfer_id AND t.status = 'in_transit'
                            JOIN branches tb ON tb.id = t.to_branch_id
                            WHERE ${businessScopeCondition(req.user, "tb")}${branchId ? " AND tb.id = :branchId" : ""}), 0) AS inTransitUnits,
                COALESCE((SELECT SUM(ti.quantity * COALESCE(ti.unit_cost, 0))
                            FROM stock_transfer_items ti
                            JOIN stock_transfers t ON t.id = ti.transfer_id AND t.status = 'in_transit'
                            JOIN branches tb ON tb.id = t.to_branch_id
                            WHERE ti.product_id IS NOT NULL
                              AND ${businessScopeCondition(req.user, "tb")}${branchId ? " AND tb.id = :branchId" : ""}), 0) AS inTransitStockValue
         FROM mobile_units mu
         JOIN branches b ON b.id = mu.branch_id
         WHERE mu.current_status = 'in_stock'
           AND ${businessScopeCondition(req.user, "b")}${branchFilter}`,
        params
      ),
      query(
        `SELECT COALESCE(SUM(r.balance_amount), 0) AS pendingReceivables,
                COALESCE(SUM(CASE WHEN r.due_date >= :dateFrom AND r.due_date <= :dateTo THEN r.balance_amount ELSE 0 END), 0) AS dueToday,
                COALESCE(SUM(CASE WHEN r.due_date < :dateFrom THEN r.balance_amount ELSE 0 END), 0) AS overdue
         FROM receivables r
         JOIN sale_orders so ON so.id = r.sale_order_id
         JOIN branches b ON b.id = r.branch_id
         WHERE r.balance_amount > 0
           AND ${countedCondition("so")}
           AND ${businessScopeCondition(req.user, "b")}${branchFilter}`,
        params
      ),
      query(
        `SELECT COALESCE(SUM(p.balance_amount), 0) AS pendingPayables
         FROM payables p
         JOIN purchase_orders po ON po.id = p.purchase_order_id
         JOIN branches b ON b.id = p.branch_id
         WHERE p.balance_amount > 0
           AND ${countedCondition("po")}
           AND ${businessScopeCondition(req.user, "b")}${branchFilter}`,
        params
      ),
      query(
        `SELECT n.*, b.name AS branch_name, b.code AS branch_code
         FROM notifications n
         JOIN branches b ON b.id = n.branch_id
         WHERE n.is_read = 0
           AND ${visibleNotificationCondition("n")}
           AND ${businessScopeCondition(req.user, "b")}${branchFilter}
         ORDER BY n.created_at DESC LIMIT 10`,
        params
      ),
      // F5: opening balances are part of pending dues, exactly as in the
      // receivables/payables reports. A NULL-branch party is company-level
      // and counts in every branch view (same rule as the reports).
      query(
        `SELECT COALESCE(SUM(GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0))), 0) AS pendingReceivables,
                COALESCE(SUM(CASE WHEN p.opening_balance_date >= :dateFrom AND p.opening_balance_date <= :dateTo
                                  THEN GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) ELSE 0 END), 0) AS dueToday,
                COALESCE(SUM(CASE WHEN p.opening_balance_date < :dateFrom
                                  THEN GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) ELSE 0 END), 0) AS overdue
         FROM parties p
         WHERE p.business_id = :businessId
           AND p.opening_balance > 0
           AND GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) > 0
           AND (p.opening_balance_type = 'receivable' OR (p.opening_balance_type IS NULL AND p.party_type = 'customer'))
           ${openingBranchCondition}`,
        params
      ),
      query(
        `SELECT COALESCE(SUM(GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0))), 0) AS pendingPayables
         FROM parties p
         WHERE p.business_id = :businessId
           AND p.opening_balance > 0
           AND GREATEST(0, p.opening_balance - COALESCE(p.opening_balance_paid, 0)) > 0
           AND (p.opening_balance_type = 'payable' OR (p.opening_balance_type IS NULL AND p.party_type = 'vendor'))
           ${openingBranchCondition}`,
        params
      )
    ]);

    // F5: dashboard dues = invoice dues + opening-balance dues (reports agree).
    receivables.pendingReceivables = round2(
      Number(receivables.pendingReceivables || 0) + Number(openingReceivables?.pendingReceivables || 0)
    );
    receivables.dueToday = round2(
      Number(receivables.dueToday || 0) + Number(openingReceivables?.dueToday || 0)
    );
    receivables.overdue = round2(
      Number(receivables.overdue || 0) + Number(openingReceivables?.overdue || 0)
    );
    payables.pendingPayables = round2(
      Number(payables.pendingPayables || 0) + Number(openingPayables?.pendingPayables || 0)
    );
    // F10 exact names; dueToday/overdue kept as compatibility aliases.
    receivables.dueInSelectedPeriod = receivables.dueToday;
    receivables.overdueBeforeSelectedPeriod = receivables.overdue;
    stock.stockValue = round2(Number(stock.handsetStockValue || 0) + Number(stock.accessoryStockValue || 0) + Number(stock.inTransitStockValue || 0));

    // F2: profit from the one shared calculation (same as P&L, Profit
    // Report and partner dividends); the old duplicate formula overstated it.
    let profit = null;
    if (canViewProfit) {
      const profitBranchId = branchId ? Number(branchId) : null;
      const [breakdown, mtdBreakdown] = await Promise.all([
        computeBranchProfitBreakdown(req.user.business_id, profitBranchId, dateFrom, dateTo),
        computeBranchProfitBreakdown(req.user.business_id, profitBranchId, monthStart, dateTo)
      ]);
      const shape = (b) => {
        const netTurnover = round2(b.netSales + b.netRepairRevenue);
        return {
          netTurnover,
          grossMarginPct: netTurnover > 0 ? ((b.grossProfit / netTurnover) * 100).toFixed(2) : "0.00",
          netMarginPct: netTurnover > 0 ? ((b.netProfit / netTurnover) * 100).toFixed(2) : "0.00"
        };
      };
      const daily = shape(breakdown);
      const mtd = shape(mtdBreakdown);

      profit = {
        grossSales: breakdown.grossSales,
        totalDiscounts: breakdown.totalDiscounts,
        netSales: breakdown.netSales,
        saleRefunds: breakdown.saleRefunds,
        repairRevenue: breakdown.repairRevenue,
        repairRefunds: breakdown.repairRefunds,
        netRepairRevenue: breakdown.netRepairRevenue,
        netTurnover: daily.netTurnover,
        totalCogs: breakdown.totalCogs,
        grossProfit: breakdown.grossProfit,
        grossMarginPct: daily.grossMarginPct,
        totalExpenses: breakdown.totalExpenses,
        netProfit: breakdown.netProfit,
        netMarginPct: daily.netMarginPct,
        isProfitable: breakdown.netProfit > 0,
        mtd: {
          monthStart,
          monthToDate: dateTo,
          label: `Month to ${dateTo}`,
          sales: mtdBreakdown.grossSales,
          totalDiscounts: mtdBreakdown.totalDiscounts,
          netSales: mtdBreakdown.netSales,
          refunds: mtdBreakdown.saleRefunds,
          repairs: mtdBreakdown.repairRevenue,
          repairRefunds: mtdBreakdown.repairRefunds,
          netRepairRevenue: mtdBreakdown.netRepairRevenue,
          netTurnover: mtd.netTurnover,
          totalCogs: mtdBreakdown.totalCogs,
          grossProfit: mtdBreakdown.grossProfit,
          grossMarginPct: mtd.grossMarginPct,
          expenses: mtdBreakdown.totalExpenses,
          netProfit: mtdBreakdown.netProfit,
          netMarginPct: mtd.netMarginPct,
          isProfitable: mtdBreakdown.netProfit > 0
        }
      };
    }

    res.json({
      date: dateTo,
      dateFrom,
      dateTo,
      sales,
      purchases,
      expenses,
      stock,
      receivables,
      payables,
      notifications,
      profit
    });
  })
);


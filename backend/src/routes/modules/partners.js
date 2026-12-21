import { Router } from "express";
import { query, withTransaction } from "../../db/pool.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { badRequest, todayString } from "../../utils/http.js";
import { assertBranchAccess, dateValue, isBusinessAdmin, requirePermission } from "../../middleware/auth.js";
import { createAuditLog } from "../../services/audit.js";
import {
  round2,
  largestRemainderAllocate,
  getAccountBalance,
  computePartnerEquity,
  getDayWeightedShares,
  computeBranchProfitBreakdown,
  recordDividendHistoryEvent
} from "../../services/partnerEquity.js";

export const partnersRouter = Router();

function assertAdminRole(req) {
  if (!isBusinessAdmin(req.user)) {
    const error = new Error("Only business admins can access partner equity and dividends");
    error.status = 403;
    throw error;
  }
}

partnersRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const branchId = req.query.branchId && req.query.branchId !== "all" ? Number(req.query.branchId) : null;

    const equityPartners = await computePartnerEquity(req.user.business_id, { branchId });

    const shares = await query(
      `SELECT pbs.*, b.name AS branch_name
       FROM partner_branch_shares pbs
       JOIN branches b ON b.id = pbs.branch_id
       WHERE pbs.business_id = ?`,
      [req.user.business_id]
    );

    const result = equityPartners.map((p) => ({
      ...p,
      branchShares: shares.filter((s) => s.partner_id === p.id)
    }));

    res.json(result);
  })
);

partnersRouter.post(
  "/",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    if (!isBusinessAdmin(req.user)) {
      const error = new Error("Only business admins can manage partners");
      error.status = 403;
      throw error;
    }

    const { name, phone, cnic } = req.body;
    if (!name || !name.trim()) {
      throw badRequest("Partner name is required");
    }

    const result = await query(
      "INSERT INTO partners (business_id, name, phone, cnic, is_active) VALUES (?, ?, ?, ?, 1)",
      [req.user.business_id, name.trim(), phone || null, cnic || null]
    );

    const [partner] = await query("SELECT * FROM partners WHERE id = ?", [result.insertId]);
    res.status(201).json(partner);
  })
);

partnersRouter.put(
  "/:id",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    if (!isBusinessAdmin(req.user)) {
      const error = new Error("Only business admins can manage partners");
      error.status = 403;
      throw error;
    }

    const [partner] = await query(
      "SELECT id FROM partners WHERE id = ? AND business_id = ?",
      [req.params.id, req.user.business_id]
    );
    if (!partner) {
      const error = new Error("Partner not found");
      error.status = 404;
      throw error;
    }

    const { name, phone, cnic, isActive } = req.body;
    const updates = [];
    const params = { id: req.params.id, businessId: req.user.business_id };

    if (name !== undefined) {
      updates.push("name = :name");
      params.name = name.trim();
    }
    if (phone !== undefined) {
      updates.push("phone = :phone");
      params.phone = phone || null;
    }
    if (cnic !== undefined) {
      updates.push("cnic = :cnic");
      params.cnic = cnic || null;
    }
    if (isActive !== undefined) {
      const nextActive = isActive ? 1 : 0;
      if (nextActive === 0) {
        // Deactivation guard: check shares > 0% or non-zero equity/payable in any branch
        const branches = await query("SELECT id, name FROM branches WHERE business_id = ?", [req.user.business_id]);
        const branchShares = await query(
          `SELECT pbs.branch_id, pbs.share_percentage, b.name AS branch_name
           FROM partner_branch_shares pbs
           JOIN branches b ON b.id = pbs.branch_id
           WHERE pbs.business_id = ? AND pbs.partner_id = ? AND pbs.share_percentage > 0`,
          [req.user.business_id, req.params.id]
        );
        if (branchShares.length > 0) {
          const s = branchShares[0];
          throw badRequest(
            `Cannot deactivate partner: holds ${Number(s.share_percentage).toFixed(2)}% share in branch "${s.branch_name}".`
          );
        }
        for (const b of branches) {
          const [eq] = await computePartnerEquity(req.user.business_id, {
            branchId: b.id,
            partnerId: Number(req.params.id)
          });
          if (eq) {
            if (eq.dividendPayable > 0) {
              throw badRequest(
                `Cannot deactivate partner: has Dividend Payable of PKR ${eq.dividendPayable.toLocaleString()} in branch "${b.name}".`
              );
            }
            if (eq.capitalAccount !== 0) {
              throw badRequest(
                `Cannot deactivate partner: has Capital Account balance of PKR ${eq.capitalAccount.toLocaleString()} in branch "${b.name}".`
              );
            }
            if (eq.currentProfitAccount !== 0) {
              throw badRequest(
                `Cannot deactivate partner: has Current / Profit Account balance of PKR ${eq.currentProfitAccount.toLocaleString()} in branch "${b.name}".`
              );
            }
            if (eq.netPartnerEquity !== 0) {
              throw badRequest(
                `Cannot deactivate partner: has Net Partner Equity of PKR ${eq.netPartnerEquity.toLocaleString()} in branch "${b.name}".`
              );
            }
          }
        }
      }
      updates.push("is_active = :isActive");
      params.isActive = nextActive;
    }

    if (updates.length) {
      await query(`UPDATE partners SET ${updates.join(", ")} WHERE id = :id AND business_id = :businessId`, params);
    }

    const [updated] = await query("SELECT * FROM partners WHERE id = ?", [req.params.id]);
    res.json(updated);
  })
);

// --- Branch Shares Management ---
partnersRouter.get(
  "/branches/:branchId/shares",
  asyncHandler(async (req, res) => {
    const { branchId } = req.params;
    await assertBranchAccess(req.user, branchId);

    const shares = await query(
      `SELECT p.id AS partner_id, p.name AS partner_name,
              COALESCE(pbs.share_percentage, 0) AS share_percentage
       FROM partners p
       LEFT JOIN partner_branch_shares pbs
         ON pbs.partner_id = p.id AND pbs.branch_id = :branchId
       WHERE p.business_id = :businessId AND p.is_active = 1
       ORDER BY p.name ASC`,
      { branchId, businessId: req.user.business_id }
    );

    const totalPercentage = shares.reduce((sum, item) => sum + Number(item.share_percentage || 0), 0);
    res.json({ branchId: Number(branchId), shares, totalPercentage });
  })
);

partnersRouter.put(
  "/branches/:branchId/shares",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    if (!isBusinessAdmin(req.user)) {
      const error = new Error("Only business admins can set partner shares");
      error.status = 403;
      throw error;
    }

    const { branchId } = req.params;
    const { shares = [], effectiveFrom } = req.body;
    await assertBranchAccess(req.user, branchId);
    const effDate = effectiveFrom ? String(effectiveFrom).slice(0, 10) : todayString();

    // Validate that the total sum of share percentages equals exactly 100% (or 0 if resetting)
    const total = shares.reduce((sum, s) => sum + Number(s.sharePercentage || 0), 0);
    if (shares.length > 0 && Math.abs(total - 100.0) > 0.01 && total !== 0) {
      throw badRequest(`Total branch dividend share percentage must equal 100% (currently ${total.toFixed(2)}%)`);
    }

    await withTransaction(async (connection) => {
      await connection.execute(
        "DELETE FROM partner_branch_shares WHERE business_id = ? AND branch_id = ?",
        [req.user.business_id, branchId]
      );

      // Close open effective_to dates on previous history rows for this branch
      const prevDay = new Date(new Date(`${effDate}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10);
      await connection.execute(
        `UPDATE partner_branch_share_history
         SET effective_to = CASE WHEN effective_from < ? THEN ? ELSE effective_from END
         WHERE business_id = ? AND branch_id = ? AND effective_to IS NULL`,
        [effDate, prevDay, req.user.business_id, branchId]
      );

      for (const share of shares) {
        const pct = Number(share.sharePercentage || 0);
        if (pct > 0) {
          await connection.execute(
            `INSERT INTO partner_branch_shares
             (business_id, branch_id, partner_id, share_percentage)
             VALUES (?, ?, ?, ?)`,
            [req.user.business_id, branchId, share.partnerId, pct]
          );
          await connection.execute(
            `INSERT INTO partner_branch_share_history
             (business_id, branch_id, partner_id, share_percentage, effective_from, effective_to, changed_by)
             VALUES (?, ?, ?, ?, ?, NULL, ?)`,
            [req.user.business_id, branchId, share.partnerId, pct, effDate, req.user.id]
          );
        }
      }

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "update_branch_shares",
        entityType: "branch",
        entityId: Number(branchId),
        details: { branchId: Number(branchId), effectiveFrom: effDate, totalPercentage: total, shares }
      });
    });

    const updatedShares = await query(
      `SELECT pbs.*, p.name AS partner_name
       FROM partner_branch_shares pbs
       JOIN partners p ON p.id = pbs.partner_id
       WHERE pbs.branch_id = ? AND pbs.business_id = ?`,
      [branchId, req.user.business_id]
    );

    res.json({ branchId: Number(branchId), shares: updatedShares, totalPercentage: total });
  })
);

partnersRouter.get(
  "/branch-equity-overview",
  asyncHandler(async (req, res) => {
    const branches = await query(
      "SELECT id, name, code, address FROM branches WHERE business_id = ? ORDER BY name ASC",
      [req.user.business_id]
    );

    const allShares = await query(
      `SELECT pbs.*, p.name AS partner_name, p.phone, p.cnic
       FROM partner_branch_shares pbs
       JOIN partners p ON p.id = pbs.partner_id
       WHERE pbs.business_id = ? AND p.is_active = 1
       ORDER BY pbs.share_percentage DESC`,
      [req.user.business_id]
    );

    const result = branches.map((b) => {
      const branchShares = allShares.filter((s) => s.branch_id === b.id);
      const totalPct = branchShares.reduce((sum, s) => sum + Number(s.share_percentage || 0), 0);
      return {
        ...b,
        shares: branchShares,
        totalPercentage: Number(totalPct.toFixed(2)),
        isConfigured: Math.abs(totalPct - 100) < 0.01
      };
    });

    res.json(result);
  })
);

// --- Voucher Number Generator Helper ---
async function generateVoucherNumber(connection, businessId, type) {
  const prefixMap = {
    capital_injection: "CAP",
    dividend_payout: "DIV",
    drawing: "DRW",
    capital_withdrawal: "RET"
  };
  const prefix = prefixMap[type] || "VCH";
  const year = new Date().getFullYear();
  const searchPattern = `${prefix}-${year}-%`;

  const [rows] = await connection.execute(
    `SELECT voucher_number 
     FROM partner_transactions 
     WHERE business_id = ? AND voucher_number LIKE ? 
     ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [businessId, searchPattern]
  );

  let seq = 1;
  if (rows && rows.length > 0 && rows[0].voucher_number) {
    const parts = rows[0].voucher_number.split("-");
    const lastNum = parseInt(parts[2], 10);
    if (!isNaN(lastNum)) {
      seq = lastNum + 1;
    }
  }

  return `${prefix}-${year}-${String(seq).padStart(4, "0")}`;
}

// --- Partner Capital Ledger / Transactions ---
partnersRouter.get(
  "/:id/transactions",
  asyncHandler(async (req, res) => {
    const partnerId = req.params.id;
    const [partner] = await query(
      "SELECT * FROM partners WHERE id = ? AND business_id = ?",
      [partnerId, req.user.business_id]
    );
    if (!partner) {
      const error = new Error("Partner not found");
      error.status = 404;
      throw error;
    }

    const { branchId, from, to, type } = req.query;
    let sql = `
      SELECT pt.*, b.name AS branch_name, b.code AS branch_code, u.full_name AS created_by_name
      FROM partner_transactions pt
      JOIN branches b ON b.id = pt.branch_id
      LEFT JOIN users u ON u.id = pt.created_by
      WHERE pt.partner_id = :partnerId AND pt.business_id = :businessId
    `;
    const params = { partnerId, businessId: req.user.business_id };

    if (branchId && branchId !== "all") {
      sql += " AND pt.branch_id = :branchId";
      params.branchId = branchId;
    }
    if (type && type !== "all") {
      sql += " AND pt.transaction_type = :type";
      params.type = type;
    }
    if (from) {
      sql += " AND pt.transaction_date >= :from";
      params.from = from;
    }
    if (to) {
      sql += " AND pt.transaction_date <= :to";
      params.to = to;
    }

    sql += " ORDER BY pt.transaction_date ASC, pt.id ASC";

    const rows = await query(sql, params);

    // Compute running balance
    let runningBalance = 0;
    let totalInjected = 0;
    let totalDividends = 0;
    let totalDrawings = 0;
    let totalWithdrawn = 0;

    const transactions = rows.map((r) => {
      const amt = Number(r.amount || 0);
      if (r.direction === "in") {
        runningBalance += amt;
      } else {
        runningBalance -= amt;
      }

      if (r.transaction_type === "capital_injection") totalInjected += amt;
      else if (r.transaction_type === "dividend_payout") totalDividends += amt;
      else if (r.transaction_type === "drawing") totalDrawings += amt;
      else if (r.transaction_type === "capital_withdrawal") totalWithdrawn += amt;

      return {
        ...r,
        amount: amt,
        running_balance: runningBalance
      };
    });

    res.json({
      partner,
      transactions: transactions.reverse(), // most recent first for display
      summary: {
        totalInjected,
        totalDividends,
        totalDrawings,
        totalWithdrawn,
        currentBalance: runningBalance
      }
    });
  })
);

// --- Record Partner Transaction (Deposit / Drawing / Payout) ---
partnersRouter.post(
  "/:id/transactions",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    if (!isBusinessAdmin(req.user)) {
      const error = new Error("Only business admins can record partner transactions");
      error.status = 403;
      throw error;
    }

    const partnerId = req.params.id;
    const [partner] = await query(
      "SELECT * FROM partners WHERE id = ? AND business_id = ?",
      [partnerId, req.user.business_id]
    );
    if (!partner) {
      const error = new Error("Partner not found");
      error.status = 404;
      throw error;
    }

    const {
      branchId,
      transactionType,
      amount,
      account = "cash",
      paymentMethod = "cash",
      transactionDate,
      periodLabel,
      referenceDetails,
      notes,
      confirmNegative = false,
      reason
    } = req.body;

    const validTypes = ["capital_injection", "drawing", "capital_withdrawal"];
    if (!transactionType || !validTypes.includes(transactionType)) {
      throw badRequest(`Invalid transaction type. Use /dividend-payout for dividends, or one of: ${validTypes.join(", ")}`);
    }

    const numAmount = round2(amount);
    if (!numAmount || numAmount <= 0) {
      throw badRequest("Transaction amount must be greater than zero");
    }

    if (!branchId) {
      throw badRequest("Branch ID is required");
    }
    if (!account) {
      throw badRequest("Cash/Bank account is required");
    }
    await assertBranchAccess(req.user, branchId);

    const direction = transactionType === "capital_injection" ? "in" : "out";
    const date = transactionDate || todayString();
    if (String(date).slice(0, 10) > todayString()) {
      throw badRequest("Transaction date cannot be in the future");
    }

    const affectedComponent = transactionType === "drawing" ? "current_profit" : "capital";
    const [eqBefore] = await computePartnerEquity(req.user.business_id, {
      branchId: Number(branchId),
      partnerId: Number(partnerId)
    });

    if (transactionType === "capital_withdrawal" && numAmount > Number(eqBefore?.capitalAccount || 0)) {
      throw badRequest(
        `Capital withdrawal (PKR ${numAmount.toLocaleString()}) cannot exceed partner's Capital Account balance (PKR ${Number(eqBefore?.capitalAccount || 0).toLocaleString()}) for this branch.`
      );
    }

    if (transactionType === "drawing") {
      const nextProfitAcc = round2(Number(eqBefore?.currentProfitAccount || 0) - numAmount);
      const nextNetEq = round2(Number(eqBefore?.netPartnerEquity || 0) - numAmount);
      if ((nextProfitAcc < 0 || nextNetEq < 0) && (!confirmNegative || !String(reason || notes || "").trim())) {
        throw badRequest(
          "This drawing will make the partner's Current / Profit Account or Net Partner Equity negative. Explicit admin confirmation (confirmNegative) and a mandatory reason are required."
        );
      }
    }

    let voucherNumber;
    let insertId;

    await withTransaction(async (connection) => {
      if (direction === "out") {
        const availBal = await getAccountBalance(req.user.business_id, Number(branchId), account, connection);
        if (availBal < numAmount) {
          throw badRequest(
            `Insufficient balance in account "${account}": available PKR ${availBal.toLocaleString()}, required PKR ${numAmount.toLocaleString()}.`
          );
        }
      }

      voucherNumber = await generateVoucherNumber(connection, req.user.business_id, transactionType);

      const [result] = await connection.execute(
        `INSERT INTO partner_transactions (
           business_id, branch_id, partner_id, transaction_type, direction,
           amount, payment_method, account, affected_component, transaction_date, voucher_number,
           period_label, reference_details, notes, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          req.user.business_id,
          branchId,
          partnerId,
          transactionType,
          direction,
          numAmount,
          paymentMethod,
          account,
          affectedComponent,
          date,
          voucherNumber,
          periodLabel || null,
          referenceDetails || null,
          (reason || notes || "").trim() || null,
          req.user.id
        ]
      );
      insertId = result.insertId;

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: `partner_${transactionType}`,
        entityType: "partner_transaction",
        entityId: insertId,
        details: {
          partnerId: Number(partnerId),
          branchId: Number(branchId),
          amount: numAmount,
          account,
          voucherNumber
        }
      });
    });

    const [created] = await query(
      `SELECT pt.*, b.name AS branch_name, b.code AS branch_code, p.name AS partner_name, p.phone AS partner_phone, p.cnic AS partner_cnic
       FROM partner_transactions pt
       JOIN branches b ON b.id = pt.branch_id
       JOIN partners p ON p.id = pt.partner_id
       WHERE pt.id = ?`,
      [insertId]
    );

    res.status(201).json(created);
  })
);

// --- Partner Capital Summary (4 Equity Components + Per-Branch Breakdown) ---
partnersRouter.get(
  "/:id/capital-summary",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const partnerId = req.params.id;
    const [partner] = await query(
      "SELECT * FROM partners WHERE id = ? AND business_id = ?",
      [partnerId, req.user.business_id]
    );
    if (!partner) {
      const error = new Error("Partner not found");
      error.status = 404;
      throw error;
    }

    const [consolidated] = await computePartnerEquity(req.user.business_id, { partnerId: Number(partnerId) });
    const branches = await query("SELECT id, name, code FROM branches WHERE business_id = ? ORDER BY name ASC", [
      req.user.business_id
    ]);

    const branchBreakdown = [];
    for (const b of branches) {
      const [bEq] = await computePartnerEquity(req.user.business_id, {
        branchId: b.id,
        partnerId: Number(partnerId)
      });
      branchBreakdown.push({
        branch_id: b.id,
        branch_name: b.name,
        branch_code: b.code,
        capitalAccount: bEq?.capitalAccount || 0,
        currentProfitAccount: bEq?.currentProfitAccount || 0,
        dividendPayable: bEq?.dividendPayable || 0,
        netPartnerEquity: bEq?.netPartnerEquity || 0
      });
    }

    res.json({
      partner,
      totals: {
        capitalAccount: consolidated?.capitalAccount || 0,
        currentProfitAccount: consolidated?.currentProfitAccount || 0,
        dividendPayable: consolidated?.dividendPayable || 0,
        netPartnerEquity: consolidated?.netPartnerEquity || 0,
        totalInjected: consolidated?.totalCapitalInjected || 0,
        totalWithdrawn: consolidated?.totalCapitalWithdrawn || 0,
        totalDrawings: consolidated?.totalDrawings || 0,
        totalDividendsDeclared: consolidated?.totalDividendsDeclared || 0,
        totalDividendsPaid: consolidated?.totalDividendsPaid || 0
      },
      branchBreakdown
    });
  })
);

// --- 1-Click Dividend Disbursement for a Certified Period ---
partnersRouter.post(
  "/branches/:branchId/disburse-dividends",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    if (!isBusinessAdmin(req.user)) {
      const error = new Error("Only business admins can disburse dividends");
      error.status = 403;
      throw error;
    }

    const { branchId } = req.params;
    await assertBranchAccess(req.user, branchId);

    const { periodLabel, distributions = [], transactionDate } = req.body;
    if (!periodLabel || !periodLabel.trim()) {
      throw badRequest("Period label is required (e.g. 'October 2026')");
    }

    if (!Array.isArray(distributions) || distributions.length === 0) {
      throw badRequest("At least one dividend distribution must be provided");
    }

    const date = transactionDate || new Date().toISOString().slice(0, 10);
    const createdVouchers = [];

    await withTransaction(async (connection) => {
      for (const dist of distributions) {
        const amt = Number(dist.amount || 0);
        if (amt <= 0) continue;

        // Check if already paid for this partner, branch, and period
        const [existing] = await connection.execute(
          `SELECT id, voucher_number 
           FROM partner_transactions 
           WHERE business_id = ? AND branch_id = ? AND partner_id = ? 
             AND transaction_type = 'dividend_payout' AND period_label = ?`,
          [req.user.business_id, branchId, dist.partnerId, periodLabel.trim()]
        );

        if (existing && existing.length > 0) {
          throw badRequest(
            `Dividend for partner ID ${dist.partnerId} for period '${periodLabel}' has already been disbursed (Voucher #${existing[0].voucher_number})`
          );
        }

        const voucherNumber = await generateVoucherNumber(connection, req.user.business_id, "dividend_payout");

        const [insertResult] = await connection.execute(
          `INSERT INTO partner_transactions (
             business_id, branch_id, partner_id, transaction_type, direction,
             amount, payment_method, transaction_date, voucher_number,
             period_label, reference_details, notes, created_by
           ) VALUES (?, ?, ?, 'dividend_payout', 'out', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            req.user.business_id,
            branchId,
            dist.partnerId,
            amt,
            dist.paymentMethod || "cash",
            date,
            voucherNumber,
            periodLabel.trim(),
            dist.referenceDetails || `Period ${periodLabel} Profit Payout`,
            dist.notes || `Dividend disbursement for ${periodLabel}`,
            req.user.id
          ]
        );

        createdVouchers.push({
          id: insertResult.insertId,
          partnerId: dist.partnerId,
          amount: amt,
          voucherNumber,
          periodLabel: periodLabel.trim(),
          paymentMethod: dist.paymentMethod || "cash"
        });
      }
    });

    res.status(201).json({
      message: `Successfully disbursed ${createdVouchers.length} dividend payment voucher(s)`,
      vouchers: createdVouchers
    });
  })
);

// ============================================================================
// DIVIDEND DECLARATIONS, LOSS ALLOCATIONS, PAYOUTS, HISTORY & REVERSALS
// ============================================================================

async function generateDeclarationNumber(connection, businessId, type = "dividend") {
  const prefix = type === "loss_allocation" ? "LOSS" : "DEC";
  const year = new Date().getFullYear();
  const [rows] = await connection.execute(
    `SELECT declaration_number
     FROM dividend_declarations
     WHERE business_id = ? AND declaration_number LIKE ?
     ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [businessId, `${prefix}-${year}-%`]
  );
  let seq = 1;
  if (rows.length && rows[0].declaration_number) {
    const parts = rows[0].declaration_number.split("-");
    const last = parseInt(parts[2], 10);
    if (!isNaN(last)) seq = last + 1;
  }
  return `${prefix}-${year}-${String(seq).padStart(4, "0")}`;
}

// POST: Declare Dividend or Allocate Loss for a Branch & Explicit Period
partnersRouter.post(
  "/declarations",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { branchId, startDate, endDate, periodLabel, declaredTotal } = req.body;
    if (!branchId || !startDate || !endDate) {
      throw badRequest("branchId, startDate, and endDate are required");
    }
    if (startDate > endDate) {
      throw badRequest("startDate cannot be after endDate");
    }
    await assertBranchAccess(req.user, branchId);

    // Block if legacy review transactions exist for this branch
    const [legacyPending] = await query(
      `SELECT id, voucher_number FROM partner_transactions
       WHERE business_id = ? AND branch_id = ? AND COALESCE(is_legacy_review, 0) = 1 AND COALESCE(is_reversed, 0) = 0
       LIMIT 1`,
      [req.user.business_id, branchId]
    );
    if (legacyPending) {
      throw badRequest(
        `Cannot declare new dividends for this branch until legacy payout ${legacyPending.voucher_number} (Legacy — Needs Review) is assigned period dates.`
      );
    }

    // Overlap protection against any non-reversed declaration/allocation for this branch
    const [overlap] = await query(
      `SELECT id, declaration_number, period_start, period_end
       FROM dividend_declarations
       WHERE business_id = ? AND branch_id = ? AND COALESCE(is_reversed, 0) = 0
         AND period_start IS NOT NULL AND period_end IS NOT NULL
         AND period_start <= ? AND period_end >= ?
       LIMIT 1`,
      [req.user.business_id, branchId, endDate, startDate]
    );
    if (overlap) {
      throw badRequest(
        `Period ${startDate} to ${endDate} overlaps with existing ${overlap.declaration_number} (${dateValue(overlap.period_start)} to ${dateValue(overlap.period_end)}).`
      );
    }

    // Verify branch shares total 100%
    const weightedShares = await getDayWeightedShares(req.user.business_id, Number(branchId), startDate, endDate);
    const activeShareHolders = weightedShares.filter((s) => Number(s.sharePercentage) > 0);
    const totalSharePct = activeShareHolders.reduce((s, it) => s + Number(it.sharePercentage || 0), 0);
    if (activeShareHolders.length === 0 || Math.abs(totalSharePct - 100) > 0.05) {
      throw badRequest(
        `Branch shares are not configured to 100% for this period (currently ${totalSharePct.toFixed(2)}%). Configure branch shares first.`
      );
    }

    const breakdown = await computeBranchProfitBreakdown(req.user.business_id, Number(branchId), startDate, endDate);
    const netProfit = Math.round(breakdown.netProfit);
    const isLoss = netProfit <= 0;

    // Fetch each partner's Current / Profit Account BEFORE this allocation
    const equityList = await computePartnerEquity(req.user.business_id, { branchId: Number(branchId) });

    // Allocate period profit or loss in whole rupees using largest-remainder
    const absProfit = Math.abs(netProfit);
    const allocatedItems = largestRemainderAllocate(absProfit, activeShareHolders);

    let resultDeclarationId;
    let declarationNumber;

    await withTransaction(async (connection) => {
      const declType = isLoss ? "loss_allocation" : "dividend";
      declarationNumber = await generateDeclarationNumber(connection, req.user.business_id, declType);

      // Compute each partner's positive distributable balance after profit allocation
      const partnerCalcs = allocatedItems.map((item) => {
        const eq = equityList.find((e) => e.id === item.partnerId);
        const profitBefore = round2(eq?.currentProfitAccount || 0);
        const allocatedSigned = isLoss ? -item.allocated : item.allocated;
        const profitAfterAlloc = round2(profitBefore + allocatedSigned);
        const maxDistributable = isLoss ? 0 : Math.max(0, Math.floor(profitAfterAlloc));
        return {
          ...item,
          profitBefore,
          allocatedSigned,
          profitAfterAlloc,
          maxDistributable,
          consolidatedPayableBefore: round2(eq?.dividendPayable || 0)
        };
      });

      const totalDistributable = partnerCalcs.reduce((s, p) => s + p.maxDistributable, 0);
      let targetDeclared = 0;

      if (!isLoss) {
        targetDeclared = declaredTotal !== undefined && declaredTotal !== null ? Math.round(Number(declaredTotal)) : totalDistributable;
        if (targetDeclared < 0) {
          throw badRequest("Declared dividend total cannot be negative");
        }
        if (targetDeclared > totalDistributable) {
          throw badRequest(
            `Declared dividend (PKR ${targetDeclared.toLocaleString()}) cannot exceed total distributable profit after loss/drawing carryforward (PKR ${totalDistributable.toLocaleString()}).`
          );
        }
      }

      // Split declared total across partners with positive distributable balance
      const eligibleForDiv = partnerCalcs.filter((p) => p.maxDistributable > 0);
      const divSplits = largestRemainderAllocate(targetDeclared, eligibleForDiv);

      const finalLines = partnerCalcs.map((p) => {
        const split = divSplits.find((d) => d.partnerId === p.partnerId);
        let declaredAmt = split ? split.allocated : 0;
        if (declaredAmt > p.maxDistributable) {
          declaredAmt = p.maxDistributable;
        }
        return {
          ...p,
          declaredAmt
        };
      });

      const actualDeclaredTotal = finalLines.reduce((s, l) => s + l.declaredAmt, 0);
      const retainedAmount = isLoss ? 0 : Math.max(0, netProfit - actualDeclaredTotal);
      const declStatus = isLoss ? "loss_allocated" : "open";

      const [ddRes] = await connection.execute(
        `INSERT INTO dividend_declarations
         (business_id, branch_id, declaration_number, declaration_type, period_start, period_end, period_label,
          profit_breakdown_json, net_profit, total_declared, retained_amount, status, declared_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          req.user.business_id,
          branchId,
          declarationNumber,
          declType,
          startDate,
          endDate,
          periodLabel || `${startDate} to ${endDate}`,
          JSON.stringify(breakdown),
          netProfit,
          actualDeclaredTotal,
          retainedAmount,
          declStatus,
          req.user.id
        ]
      );
      resultDeclarationId = ddRes.insertId;

      const historySnapshots = [];
      for (const line of finalLines) {
        const lineStatus = isLoss ? "loss_allocated" : line.declaredAmt > 0 ? "unpaid" : "paid";
        await connection.execute(
          `INSERT INTO dividend_declaration_lines
           (declaration_id, business_id, branch_id, partner_id, share_percentage,
            allocated_amount, declared_amount, paid_amount, remaining_payable, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [
            resultDeclarationId,
            req.user.business_id,
            branchId,
            line.partnerId,
            line.sharePercentage,
            line.allocatedSigned,
            line.declaredAmt,
            line.declaredAmt,
            lineStatus
          ]
        );

        historySnapshots.push({
          partnerId: line.partnerId,
          sharePercentage: line.sharePercentage,
          declaredAmount: line.declaredAmt,
          paidBefore: 0,
          paidInEvent: 0,
          paidAfter: 0,
          remainingBefore: 0,
          remainingAfter: line.declaredAmt,
          statusAfter: lineStatus,
          consolidatedPayableBefore: line.consolidatedPayableBefore,
          consolidatedPayableAfter: round2(line.consolidatedPayableBefore + line.declaredAmt)
        });
      }

      await recordDividendHistoryEvent(connection, {
        businessId: req.user.business_id,
        branchId: Number(branchId),
        declarationId: resultDeclarationId,
        eventType: isLoss ? "loss_allocated" : "dividend_declared",
        eventTitle: isLoss ? "Loss Allocated" : "Dividend Declared",
        periodStart: startDate,
        periodEnd: endDate,
        amount: isLoss ? Math.abs(netProfit) : actualDeclaredTotal,
        notes: isLoss
          ? `Allocated branch loss of PKR ${Math.abs(netProfit).toLocaleString()}`
          : `Declared PKR ${actualDeclaredTotal.toLocaleString()} (Retained: PKR ${retainedAmount.toLocaleString()})`,
        createdBy: req.user.id,
        snapshots: historySnapshots
      });

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: isLoss ? "allocate_loss" : "declare_dividend",
        entityType: "dividend_declaration",
        entityId: resultDeclarationId,
        details: { declarationNumber, branchId: Number(branchId), startDate, endDate, netProfit, totalDeclared: actualDeclaredTotal }
      });
    });

    res.status(201).json({
      id: resultDeclarationId,
      declarationNumber,
      message: isLoss ? "Loss allocated successfully" : "Dividend declared successfully"
    });
  })
);

// GET: List declarations for business/branch
partnersRouter.get(
  "/declarations",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { branchId } = req.query;
    let sql = `
      SELECT dd.*, b.name AS branch_name, u.full_name AS declared_by_name
      FROM dividend_declarations dd
      JOIN branches b ON b.id = dd.branch_id
      LEFT JOIN users u ON u.id = dd.declared_by
      WHERE dd.business_id = :businessId
    `;
    const params = { businessId: req.user.business_id };
    if (branchId && branchId !== "all") {
      sql += " AND dd.branch_id = :branchId";
      params.branchId = Number(branchId);
    }
    sql += " ORDER BY dd.created_at DESC, dd.id DESC";
    res.json(await query(sql, params));
  })
);

// GET: Single declaration detail with lines, timeline, and live variance check
partnersRouter.get(
  "/declarations/:id",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const [decl] = await query(
      `SELECT dd.*, b.name AS branch_name, u.full_name AS declared_by_name
       FROM dividend_declarations dd
       JOIN branches b ON b.id = dd.branch_id
       LEFT JOIN users u ON u.id = dd.declared_by
       WHERE dd.id = ? AND dd.business_id = ?`,
      [req.params.id, req.user.business_id]
    );
    if (!decl) {
      throw badRequest("Declaration not found");
    }

    const lines = await query(
      `SELECT ddl.*, p.name AS partner_name, p.phone AS partner_phone
       FROM dividend_declaration_lines ddl
       JOIN partners p ON p.id = ddl.partner_id
       WHERE ddl.declaration_id = ?
       ORDER BY ddl.share_percentage DESC, p.name ASC`,
      [decl.id]
    );

    const timeline = await query(
      `SELECT dhe.*, pt.name AS partner_name, u.full_name AS created_by_name
       FROM dividend_history_events dhe
       LEFT JOIN partners pt ON pt.id = dhe.partner_id
       LEFT JOIN users u ON u.id = dhe.created_by
       WHERE dhe.declaration_id = ?
       ORDER BY dhe.created_at ASC, dhe.id ASC`,
      [decl.id]
    );

    let varianceWarning = null;
    if (decl.period_start && decl.period_end && !decl.is_reversed) {
      const recalc = await computeBranchProfitBreakdown(
        req.user.business_id,
        decl.branch_id,
        dateValue(decl.period_start),
        dateValue(decl.period_end)
      );
      const diff = round2(recalc.netProfit - Number(decl.net_profit || 0));
      if (Math.abs(diff) >= 1) {
        varianceWarning = {
          snapshotProfit: Number(decl.net_profit || 0),
          recalculatedProfit: recalc.netProfit,
          difference: diff
        };
      }
    }

    res.json({
      declaration: {
        ...decl,
        period_start: dateValue(decl.period_start),
        period_end: dateValue(decl.period_end)
      },
      lines,
      timeline,
      varianceWarning
    });
  })
);

// POST: Reverse a declaration (only if no non-reversed payouts exist against it)
partnersRouter.post(
  "/declarations/:id/reverse",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { reason } = req.body;
    if (!reason || !String(reason).trim()) {
      throw badRequest("A mandatory reason is required to reverse a declaration");
    }

    await withTransaction(async (connection) => {
      const [declRows] = await connection.execute(
        `SELECT * FROM dividend_declarations WHERE id = ? AND business_id = ? FOR UPDATE`,
        [req.params.id, req.user.business_id]
      );
      if (!declRows.length) throw badRequest("Declaration not found");
      const decl = declRows[0];
      if (decl.is_reversed) throw badRequest("Declaration is already reversed");

      const [activePayouts] = await connection.execute(
        `SELECT id FROM dividend_payout_allocations WHERE declaration_id = ? AND COALESCE(is_reversed, 0) = 0 LIMIT 1`,
        [decl.id]
      );
      if (activePayouts.length > 0) {
        throw badRequest(
          "Cannot reverse this declaration because dividend payments have already been recorded against it. Reverse those dividend payments first."
        );
      }

      const [lines] = await connection.execute(
        `SELECT * FROM dividend_declaration_lines WHERE declaration_id = ? FOR UPDATE`,
        [decl.id]
      );

      await connection.execute(
        `UPDATE dividend_declarations
         SET is_reversed = 1, status = 'reversed', reversed_at = NOW(), reversed_by = ?, reversal_reason = ?
         WHERE id = ?`,
        [req.user.id, String(reason).trim(), decl.id]
      );

      const snapshots = [];
      for (const l of lines) {
        await connection.execute(
          `UPDATE dividend_declaration_lines SET status = 'reversed', remaining_payable = 0 WHERE id = ?`,
          [l.id]
        );
        snapshots.push({
          partnerId: l.partner_id,
          sharePercentage: l.share_percentage,
          declaredAmount: l.declared_amount,
          paidBefore: 0,
          paidInEvent: 0,
          paidAfter: 0,
          remainingBefore: l.remaining_payable,
          remainingAfter: 0,
          statusAfter: "reversed",
          consolidatedPayableBefore: l.remaining_payable,
          consolidatedPayableAfter: 0
        });
      }

      await recordDividendHistoryEvent(connection, {
        businessId: req.user.business_id,
        branchId: decl.branch_id,
        declarationId: decl.id,
        eventType: "declaration_reversed",
        eventTitle: "Declaration Reversed",
        periodStart: dateValue(decl.period_start),
        periodEnd: dateValue(decl.period_end),
        amount: decl.total_declared,
        notes: String(reason).trim(),
        createdBy: req.user.id,
        snapshots
      });

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "reverse_declaration",
        entityType: "dividend_declaration",
        entityId: decl.id,
        details: { declarationNumber: decl.declaration_number, reason: String(reason).trim() }
      });
    });

    res.json({ success: true, message: "Declaration reversed successfully" });
  })
);

// POST: Pay Dividend (individual, partial, or FIFO across multiple declarations)
partnersRouter.post(
  "/:id/dividend-payout",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const partnerId = Number(req.params.id);
    const {
      branchId,
      payoutDate,
      amount,
      account = "cash",
      paymentMethod = "cash",
      referenceDetails,
      notes,
      allocations
    } = req.body;

    const numAmount = round2(amount);
    if (!numAmount || numAmount <= 0) {
      throw badRequest("Payout amount must be greater than zero");
    }
    const pDate = payoutDate || todayString();
    if (String(pDate).slice(0, 10) > todayString()) {
      throw badRequest("Payout date cannot be in the future");
    }

    const [partner] = await query(
      "SELECT * FROM partners WHERE id = ? AND business_id = ?",
      [partnerId, req.user.business_id]
    );
    if (!partner) throw badRequest("Partner not found");

    let createdTxId;
    let voucherNumber;

    await withTransaction(async (connection) => {
      // Fetch partner's open declaration lines oldest first
      const branchCond = branchId && branchId !== "all" ? "AND ddl.branch_id = ?" : "";
      const lineParams = branchId && branchId !== "all"
        ? [req.user.business_id, partnerId, Number(branchId)]
        : [req.user.business_id, partnerId];

      const [openLines] = await connection.execute(
        `SELECT ddl.*, dd.declaration_number, dd.period_start, dd.period_end, dd.branch_id AS decl_branch_id
         FROM dividend_declaration_lines ddl
         JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
         WHERE ddl.business_id = ? AND ddl.partner_id = ?
           AND COALESCE(dd.is_reversed, 0) = 0
           AND ddl.remaining_payable > 0
           ${branchCond}
         ORDER BY dd.period_start ASC, dd.id ASC, ddl.id ASC
         FOR UPDATE`,
        lineParams
      );

      const totalRemaining = round2(openLines.reduce((s, l) => s + Number(l.remaining_payable || 0), 0));
      if (numAmount > totalRemaining) {
        throw badRequest(
          `Payout amount (PKR ${numAmount.toLocaleString()}) exceeds ${partner.name}'s remaining Dividend Payable (PKR ${totalRemaining.toLocaleString()}).`
        );
      }

      // Build allocations (either explicit or FIFO)
      let allocList = [];
      if (Array.isArray(allocations) && allocations.length > 0) {
        let sumAlloc = 0;
        for (const a of allocations) {
          const val = round2(a.allocatedAmount ?? a.amount ?? 0);
          if (val < 0) throw badRequest("Negative allocation amounts are not allowed");
          if (val === 0) continue;
          const line = openLines.find((l) => l.id === Number(a.declarationLineId));
          if (!line) throw badRequest(`Declaration line #${a.declarationLineId} is not open for this partner`);
          if (val > Number(line.remaining_payable)) {
            throw badRequest(
              `Allocation (PKR ${val.toLocaleString()}) exceeds remaining payable (PKR ${Number(line.remaining_payable).toLocaleString()}) on ${line.declaration_number}`
            );
          }
          sumAlloc = round2(sumAlloc + val);
          allocList.push({ line, amount: val });
        }
        if (Math.abs(sumAlloc - numAmount) > 0.01) {
          throw badRequest(`Total allocated (PKR ${sumAlloc.toLocaleString()}) must equal payout amount (PKR ${numAmount.toLocaleString()})`);
        }
      } else {
        let rem = numAmount;
        for (const line of openLines) {
          if (rem <= 0) break;
          const take = round2(Math.min(Number(line.remaining_payable), rem));
          if (take > 0) {
            allocList.push({ line, amount: take });
            rem = round2(rem - take);
          }
        }
      }

      const effectiveBranchId = branchId && branchId !== "all" ? Number(branchId) : allocList[0].line.decl_branch_id;
      const availBal = await getAccountBalance(req.user.business_id, effectiveBranchId, account, connection);
      if (availBal < numAmount) {
        throw badRequest(
          `Insufficient balance in account "${account}": available PKR ${availBal.toLocaleString()}, required PKR ${numAmount.toLocaleString()}.`
        );
      }

      voucherNumber = await generateVoucherNumber(connection, req.user.business_id, "dividend_payout");
      const [txRes] = await connection.execute(
        `INSERT INTO partner_transactions
         (business_id, branch_id, partner_id, transaction_type, direction, amount,
          payment_method, account, affected_component, transaction_date, voucher_number,
          period_label, reference_details, notes, created_by)
         VALUES (?, ?, ?, 'dividend_payout', 'out', ?, ?, ?, 'dividend_payable', ?, ?, ?, ?, ?, ?)`,
        [
          req.user.business_id,
          effectiveBranchId,
          partnerId,
          numAmount,
          paymentMethod,
          account,
          pDate,
          voucherNumber,
          allocList.map((a) => a.line.declaration_number).join(", "),
          referenceDetails || null,
          notes || null,
          req.user.id
        ]
      );
      createdTxId = txRes.insertId;

      for (const item of allocList) {
        const l = item.line;
        const paidBefore = round2(l.paid_amount);
        const remBefore = round2(l.remaining_payable);
        const nextPaid = round2(paidBefore + item.amount);
        const nextRem = round2(Math.max(0, remBefore - item.amount));
        const nextLineStatus = nextRem <= 0 ? "paid" : "partially_paid";

        await connection.execute(
          `INSERT INTO dividend_payout_allocations
           (business_id, partner_transaction_id, declaration_id, declaration_line_id, partner_id, allocated_amount)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [req.user.business_id, createdTxId, l.declaration_id, l.id, partnerId, item.amount]
        );

        await connection.execute(
          `UPDATE dividend_declaration_lines
           SET paid_amount = ?, remaining_payable = ?, status = ?
           WHERE id = ?`,
          [nextPaid, nextRem, nextLineStatus, l.id]
        );

        // Recompute parent declaration status
        const [allDeclLines] = await connection.execute(
          `SELECT * FROM dividend_declaration_lines WHERE declaration_id = ? FOR UPDATE`,
          [l.declaration_id]
        );
        const anyPaid = allDeclLines.some((dl) => Number(dl.paid_amount) > 0);
        const allZeroRem = allDeclLines.every((dl) => Number(dl.remaining_payable) <= 0);
        const declStatus = allZeroRem ? "fully_disbursed" : anyPaid ? "partially_disbursed" : "open";
        await connection.execute(`UPDATE dividend_declarations SET status = ? WHERE id = ?`, [declStatus, l.declaration_id]);

        // Record immutable history event with ALL-partner snapshot for this declaration
        const snapshots = allDeclLines.map((dl) => {
          const isTarget = dl.partner_id === partnerId;
          const dlPaidBefore = isTarget ? paidBefore : round2(dl.paid_amount);
          const dlRemBefore = isTarget ? remBefore : round2(dl.remaining_payable);
          const dlPaidInEv = isTarget ? item.amount : 0;
          const dlPaidAfter = round2(dl.paid_amount);
          const dlRemAfter = round2(dl.remaining_payable);
          return {
            partnerId: dl.partner_id,
            sharePercentage: dl.share_percentage,
            declaredAmount: dl.declared_amount,
            paidBefore: dlPaidBefore,
            paidInEvent: dlPaidInEv,
            paidAfter: dlPaidAfter,
            remainingBefore: dlRemBefore,
            remainingAfter: dlRemAfter,
            statusAfter: dl.status,
            consolidatedPayableBefore: dlRemBefore,
            consolidatedPayableAfter: dlRemAfter
          };
        });

        await recordDividendHistoryEvent(connection, {
          businessId: req.user.business_id,
          branchId: l.decl_branch_id,
          declarationId: l.declaration_id,
          partnerId,
          partnerTransactionId: createdTxId,
          eventType: nextRem <= 0 ? "dividend_paid_full" : "dividend_paid_partial",
          eventTitle: nextRem <= 0 ? "Dividend Paid (Full)" : "Dividend Paid (Partial)",
          periodStart: dateValue(l.period_start),
          periodEnd: dateValue(l.period_end),
          amount: item.amount,
          voucherNumber,
          account,
          paymentMethod,
          referenceDetails: referenceDetails || null,
          notes: notes || null,
          createdBy: req.user.id,
          snapshots
        });
      }

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "partner_dividend_payout",
        entityType: "partner_transaction",
        entityId: createdTxId,
        details: { partnerId, amount: numAmount, account, voucherNumber, allocationsCount: allocList.length }
      });
    });

    res.status(201).json({
      id: createdTxId,
      voucherNumber,
      amount: numAmount,
      message: "Dividend payout recorded successfully"
    });
  })
);

// POST: Reverse any posted partner transaction (capital_injection, capital_withdrawal, drawing, dividend_payout)
partnersRouter.post(
  "/transactions/:txId/reverse",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { reason } = req.body;
    if (!reason || !String(reason).trim()) {
      throw badRequest("A mandatory reason is required to reverse a partner transaction");
    }

    await withTransaction(async (connection) => {
      const [txRows] = await connection.execute(
        `SELECT * FROM partner_transactions WHERE id = ? AND business_id = ? FOR UPDATE`,
        [req.params.txId, req.user.business_id]
      );
      if (!txRows.length) throw badRequest("Transaction not found");
      const tx = txRows[0];
      if (tx.is_reversed) throw badRequest("Transaction is already reversed");

      await connection.execute(
        `UPDATE partner_transactions
         SET is_reversed = 1, reversed_at = NOW(), reversed_by = ?, reversal_reason = ?
         WHERE id = ?`,
        [req.user.id, String(reason).trim(), tx.id]
      );

      if (tx.transaction_type === "dividend_payout") {
        const [allocs] = await connection.execute(
          `SELECT * FROM dividend_payout_allocations WHERE partner_transaction_id = ? AND COALESCE(is_reversed, 0) = 0 FOR UPDATE`,
          [tx.id]
        );
        for (const a of allocs) {
          await connection.execute(`UPDATE dividend_payout_allocations SET is_reversed = 1 WHERE id = ?`, [a.id]);
          const [lineRows] = await connection.execute(
            `SELECT * FROM dividend_declaration_lines WHERE id = ? FOR UPDATE`,
            [a.declaration_line_id]
          );
          if (lineRows.length) {
            const l = lineRows[0];
            const paidBefore = round2(l.paid_amount);
            const remBefore = round2(l.remaining_payable);
            const nextPaid = round2(Math.max(0, paidBefore - Number(a.allocated_amount)));
            const nextRem = round2(remBefore + Number(a.allocated_amount));
            const nextStatus = nextPaid <= 0 ? "unpaid" : "partially_paid";

            await connection.execute(
              `UPDATE dividend_declaration_lines SET paid_amount = ?, remaining_payable = ?, status = ? WHERE id = ?`,
              [nextPaid, nextRem, nextStatus, l.id]
            );

            const [allDeclLines] = await connection.execute(
              `SELECT * FROM dividend_declaration_lines WHERE declaration_id = ? FOR UPDATE`,
              [l.declaration_id]
            );
            const anyPaid = allDeclLines.some((dl) => Number(dl.paid_amount) > 0);
            const allZeroRem = allDeclLines.every((dl) => Number(dl.remaining_payable) <= 0);
            const declStatus = allZeroRem ? "fully_disbursed" : anyPaid ? "partially_disbursed" : "open";
            await connection.execute(`UPDATE dividend_declarations SET status = ? WHERE id = ?`, [declStatus, l.declaration_id]);

            const snapshots = allDeclLines.map((dl) => {
              const isTarget = dl.partner_id === tx.partner_id;
              return {
                partnerId: dl.partner_id,
                sharePercentage: dl.share_percentage,
                declaredAmount: dl.declared_amount,
                paidBefore: isTarget ? paidBefore : round2(dl.paid_amount),
                paidInEvent: isTarget ? -Number(a.allocated_amount) : 0,
                paidAfter: round2(dl.paid_amount),
                remainingBefore: isTarget ? remBefore : round2(dl.remaining_payable),
                remainingAfter: round2(dl.remaining_payable),
                statusAfter: dl.status,
                consolidatedPayableBefore: isTarget ? remBefore : round2(dl.remaining_payable),
                consolidatedPayableAfter: round2(dl.remaining_payable)
              };
            });

            await recordDividendHistoryEvent(connection, {
              businessId: req.user.business_id,
              branchId: tx.branch_id,
              declarationId: l.declaration_id,
              partnerId: tx.partner_id,
              partnerTransactionId: tx.id,
              eventType: "payout_reversed",
              eventTitle: "Dividend Payout Reversed",
              amount: a.allocated_amount,
              voucherNumber: tx.voucher_number,
              account: tx.account || tx.payment_method,
              paymentMethod: tx.payment_method,
              notes: String(reason).trim(),
              createdBy: req.user.id,
              snapshots
            });
          }
        }
      }

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "reverse_partner_transaction",
        entityType: "partner_transaction",
        entityId: tx.id,
        details: { voucherNumber: tx.voucher_number, type: tx.transaction_type, amount: tx.amount, reason: String(reason).trim() }
      });
    });

    res.json({ success: true, message: "Transaction reversed successfully" });
  })
);

// GET: Filterable Dividend History
partnersRouter.get(
  "/dividend-history",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { branchId, partnerId, declarationId, eventType, from, to } = req.query;
    let sql = `
      SELECT dhe.*, b.name AS branch_name, dd.declaration_number, pt.name AS partner_name, u.full_name AS created_by_name
      FROM dividend_history_events dhe
      JOIN branches b ON b.id = dhe.branch_id
      LEFT JOIN dividend_declarations dd ON dd.id = dhe.declaration_id
      LEFT JOIN partners pt ON pt.id = dhe.partner_id
      LEFT JOIN users u ON u.id = dhe.created_by
      WHERE dhe.business_id = :businessId
    `;
    const params = { businessId: req.user.business_id };
    if (branchId && branchId !== "all") {
      sql += " AND dhe.branch_id = :branchId";
      params.branchId = Number(branchId);
    }
    if (partnerId && partnerId !== "all") {
      sql += " AND (dhe.partner_id = :partnerId OR EXISTS (SELECT 1 FROM dividend_history_snapshots s WHERE s.history_event_id = dhe.id AND s.partner_id = :partnerId))";
      params.partnerId = Number(partnerId);
    }
    if (declarationId && declarationId !== "all") {
      sql += " AND dhe.declaration_id = :declarationId";
      params.declarationId = Number(declarationId);
    }
    if (eventType && eventType !== "all") {
      sql += " AND dhe.event_type = :eventType";
      params.eventType = eventType;
    }
    if (from) {
      sql += " AND DATE(dhe.created_at) >= :from";
      params.from = from;
    }
    if (to) {
      sql += " AND DATE(dhe.created_at) <= :to";
      params.to = to;
    }
    sql += " ORDER BY dhe.created_at DESC, dhe.id DESC";
    res.json(await query(sql, params));
  })
);

// GET: Single Dividend History Event with all-partner saved balance snapshot
partnersRouter.get(
  "/dividend-history/:eventId",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const [event] = await query(
      `SELECT dhe.*, b.name AS branch_name, dd.declaration_number, pt.name AS partner_name, u.full_name AS created_by_name
       FROM dividend_history_events dhe
       JOIN branches b ON b.id = dhe.branch_id
       LEFT JOIN dividend_declarations dd ON dd.id = dhe.declaration_id
       LEFT JOIN partners pt ON pt.id = dhe.partner_id
       LEFT JOIN users u ON u.id = dhe.created_by
       WHERE dhe.id = ? AND dhe.business_id = ?`,
      [req.params.eventId, req.user.business_id]
    );
    if (!event) throw badRequest("History event not found");

    const snapshots = await query(
      `SELECT dhs.*, p.name AS partner_name
       FROM dividend_history_snapshots dhs
       JOIN partners p ON p.id = dhs.partner_id
       WHERE dhs.history_event_id = ?
       ORDER BY dhs.share_percentage DESC, p.name ASC`,
      [event.id]
    );

    res.json({ event, snapshots });
  })
);

// GET: Partner-specific chronological dividend history + declaration-wise payable breakup
partnersRouter.get(
  "/:id/dividend-history",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const partnerId = Number(req.params.id);

    const openLines = await query(
      `SELECT ddl.*, dd.declaration_number, dd.period_start, dd.period_end, b.name AS branch_name
       FROM dividend_declaration_lines ddl
       JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
       JOIN branches b ON b.id = ddl.branch_id
       WHERE ddl.business_id = ? AND ddl.partner_id = ? AND COALESCE(dd.is_reversed, 0) = 0
       ORDER BY dd.period_start ASC, dd.id ASC`,
      [req.user.business_id, partnerId]
    );

    const events = await query(
      `SELECT dhe.*, dhs.declared_amount, dhs.paid_in_event, dhs.remaining_before, dhs.remaining_after,
              dhs.consolidated_payable_before, dhs.consolidated_payable_after, dhs.status_after,
              dd.declaration_number, b.name AS branch_name, u.full_name AS created_by_name
       FROM dividend_history_snapshots dhs
       JOIN dividend_history_events dhe ON dhe.id = dhs.history_event_id
       JOIN branches b ON b.id = dhe.branch_id
       LEFT JOIN dividend_declarations dd ON dd.id = dhe.declaration_id
       LEFT JOIN users u ON u.id = dhe.created_by
       WHERE dhe.business_id = ? AND dhs.partner_id = ?
       ORDER BY dhe.created_at ASC, dhe.id ASC`,
      [req.user.business_id, partnerId]
    );

    res.json({
      openBreakup: openLines.filter((l) => Number(l.remaining_payable) > 0),
      allLines: openLines,
      events
    });
  })
);

// GET: Migration Reconciliation (old in-minus-out vs 4 new equity components)
partnersRouter.get(
  "/migration-reconciliation",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const partners = await query("SELECT id, name FROM partners WHERE business_id = ? ORDER BY name ASC", [
      req.user.business_id
    ]);
    const branches = await query("SELECT id, name FROM branches WHERE business_id = ? ORDER BY name ASC", [
      req.user.business_id
    ]);

    const rows = [];
    for (const p of partners) {
      for (const b of branches) {
        const [legacy] = await query(
          `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS old_balance
           FROM partner_transactions
           WHERE business_id = ? AND partner_id = ? AND branch_id = ? AND COALESCE(is_reversed, 0) = 0`,
          [req.user.business_id, p.id, b.id]
        );
        const [eq] = await computePartnerEquity(req.user.business_id, { branchId: b.id, partnerId: p.id });
        const oldBal = round2(legacy?.old_balance || 0);
        if (oldBal !== 0 || eq.capitalAccount !== 0 || eq.currentProfitAccount !== 0 || eq.dividendPayable !== 0) {
          rows.push({
            partnerId: p.id,
            partnerName: p.name,
            branchId: b.id,
            branchName: b.name,
            oldInMinusOut: oldBal,
            capitalAccount: eq.capitalAccount,
            currentProfitAccount: eq.currentProfitAccount,
            dividendPayable: eq.dividendPayable,
            netPartnerEquity: eq.netPartnerEquity,
            difference: round2(eq.netPartnerEquity - oldBal),
            explanation: "Dividends & drawings no longer reduce Capital Account; declared dividends move to Dividend Payable."
          });
        }
      }
    }
    res.json(rows);
  })
);

// POST: Explicit dated opening balance per branch & component
partnersRouter.post(
  "/:id/opening-balance",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { branchId, component, amount, balanceDate, reason } = req.body;
    if (!branchId || !["capital", "current_profit"].includes(component) || amount === undefined || !reason) {
      throw badRequest("branchId, component ('capital' or 'current_profit'), amount, and reason are required");
    }
    await assertBranchAccess(req.user, branchId);

    const [ins] = await query(
      `INSERT INTO partner_opening_balances (business_id, branch_id, partner_id, component, amount, balance_date, reason, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.business_id,
        branchId,
        req.params.id,
        component,
        round2(amount),
        balanceDate || todayString(),
        String(reason).trim(),
        req.user.id
      ]
    ).then((r) => [r]);

    res.status(201).json({ id: ins.insertId, message: "Opening balance recorded" });
  })
);


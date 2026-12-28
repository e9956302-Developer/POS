import { Router } from "express";
import { query, withTransaction } from "../../db/pool.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { badRequest, todayString } from "../../utils/http.js";
import { assertBranchAccess, dateValue, isBusinessAdmin, requirePermission } from "../../middleware/auth.js";
import { createAuditLog } from "../../services/audit.js";
import { resolveAccountMethod } from "../../utils/accountMethod.js";
import {
  round2,
  largestRemainderAllocate,
  allocateWithCaps,
  getAccountBalance,
  computePartnerEquity,
  getDayWeightedShares,
  computeBranchProfitBreakdown,
  recordDividendHistoryEvent,
  retainedAfterDeclaration
} from "../../services/partnerEquity.js";

export const partnersRouter = Router();

function assertAdminRole(req) {
  if (!isBusinessAdmin(req.user)) {
    const error = new Error("Only business admins can access partner equity and dividends");
    error.status = 403;
    throw error;
  }
}

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

async function auditStandalone(req, actionType, entityType, entityId, details) {
  await withTransaction(async (connection) => {
    await createAuditLog(connection, { userId: req.user.id, actionType, entityType, entityId, details });
  });
}

async function getConsolidatedPayableByPartner(connection, businessId) {
  const [rows] = await connection.execute(
    `SELECT ddl.partner_id, COALESCE(SUM(ddl.remaining_payable), 0) AS payable
     FROM dividend_declaration_lines ddl
     JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
     WHERE ddl.business_id = ? AND COALESCE(dd.is_reversed, 0) = 0
     GROUP BY ddl.partner_id`,
    [businessId]
  );
  return new Map(rows.map((row) => [Number(row.partner_id), round2(row.payable)]));
}

// Reverse one partner transaction inside an open DB transaction. Shared
// by the transaction-reverse endpoint and declaration reversal (which
// reverses every payment recorded against the declaration first, then
// the declaration itself, atomically). A dividend payout is reversed
// whole: every active allocation of that payment is undone, including
// allocations to other declarations, so cash/bank and payable figures
// stay exact. History events and an audit entry are recorded; nothing
// is deleted. Caller must have locked the transaction row FOR UPDATE.
async function reversePartnerTransactionInTx(connection, { businessId, userId, tx, reason, viaDeclarationNumber = null }) {
  const trimmedReason = String(reason).trim();
  const alreadyReversed = Boolean(Number(tx.is_reversed || 0));
  if (!alreadyReversed) {
    await connection.execute(
      `UPDATE partner_transactions
       SET is_reversed = 1, reversed_at = NOW(), reversed_by = ?, reversal_reason = ?
       WHERE id = ?`,
      [userId, trimmedReason, tx.id]
    );
  }

  const reversedAllocations = [];
  if (tx.transaction_type === "dividend_payout") {
    const [allocs] = await connection.execute(
      `SELECT * FROM dividend_payout_allocations
       WHERE partner_transaction_id = ? AND COALESCE(is_reversed, 0) = 0
       ORDER BY id ASC FOR UPDATE`,
      [tx.id]
    );
    for (const a of allocs) {
      const consolidatedBefore = await getConsolidatedPayableByPartner(connection, businessId);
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
        const [declRows] = await connection.execute(
          `SELECT is_reversed FROM dividend_declarations WHERE id = ? FOR UPDATE`,
          [l.declaration_id]
        );
        // Never resurrect a declaration that is already reversed.
        if (!Number(declRows[0]?.is_reversed || 0)) {
          const anyPaid = allDeclLines.some((dl) => Number(dl.paid_amount) > 0);
          const allZeroRem = allDeclLines.every((dl) => Number(dl.remaining_payable) <= 0);
          const declStatus = allZeroRem ? "fully_disbursed" : anyPaid ? "partially_disbursed" : "open";
          await connection.execute(`UPDATE dividend_declarations SET status = ? WHERE id = ?`, [declStatus, l.declaration_id]);
        }
        const consolidatedAfter = await getConsolidatedPayableByPartner(connection, businessId);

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
            consolidatedPayableBefore: consolidatedBefore.get(Number(dl.partner_id)) || 0,
            consolidatedPayableAfter: consolidatedAfter.get(Number(dl.partner_id)) || 0
          };
        });

        await recordDividendHistoryEvent(connection, {
          businessId,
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
          notes: trimmedReason,
          createdBy: userId,
          snapshots
        });
      }
      reversedAllocations.push({
        allocationId: a.id,
        declarationId: a.declaration_id,
        declarationLineId: a.declaration_line_id,
        partnerId: a.partner_id,
        allocatedAmount: round2(a.allocated_amount)
      });
    }
  }

  await createAuditLog(connection, {
    userId,
    actionType: "reverse_partner_transaction",
    entityType: "partner_transaction",
    entityId: tx.id,
    details: {
      voucherNumber: tx.voucher_number,
      type: tx.transaction_type,
      amount: tx.amount,
      reason: trimmedReason,
      ...(viaDeclarationNumber ? { viaDeclarationReversal: viaDeclarationNumber } : {}),
      ...(alreadyReversed ? { transactionAlreadyReversed: true } : {})
    }
  });

  return { alreadyReversed, reversedAllocations };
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

    const [partner] = await query("SELECT * FROM partners WHERE id = ? AND business_id = ?", [result.insertId, req.user.business_id]);
    await auditStandalone(req, "create_partner", "partner", partner.id, {
      partnerId: partner.id, name: partner.name, phone: partner.phone, cnic: partner.cnic, isActive: 1
    });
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
      "SELECT * FROM partners WHERE id = ? AND business_id = ?",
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

    const [updated] = await query("SELECT * FROM partners WHERE id = ? AND business_id = ?", [req.params.id, req.user.business_id]);
    if (updates.length) {
      const deactivated = Number(partner.is_active) === 1 && Number(updated.is_active) === 0;
      const reactivated = Number(partner.is_active) === 0 && Number(updated.is_active) === 1;
      await auditStandalone(
        req,
        deactivated ? "deactivate_partner" : reactivated ? "reactivate_partner" : "edit_partner",
        "partner",
        updated.id,
        {
          partnerId: updated.id,
          before: { name: partner.name, phone: partner.phone, cnic: partner.cnic, isActive: Number(partner.is_active) },
          after: { name: updated.name, phone: updated.phone, cnic: updated.cnic, isActive: Number(updated.is_active) }
        }
      );
    }
    res.json(updated);
  })
);

// --- Branch Shares Management ---
partnersRouter.get(
  "/branches/:branchId/shares",
  asyncHandler(async (req, res) => {
    const { branchId } = req.params;
    assertAdminRole(req);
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
    const { shares, effectiveFrom } = req.body;
    if (!Array.isArray(shares)) {
      throw badRequest("Shares must be provided as an array");
    }
    await assertBranchAccess(req.user, branchId);
    const effDate = effectiveFrom ? String(effectiveFrom).slice(0, 10) : todayString();

    if (!isIsoDate(effDate)) {
      throw badRequest("effectiveFrom must be a valid YYYY-MM-DD date");
    }

    const partnerIds = shares.map((share) => Number(share.partnerId));
    if (partnerIds.some((id) => !Number.isInteger(id) || id <= 0) || new Set(partnerIds).size !== partnerIds.length) {
      throw badRequest("Each share must reference a unique valid partner");
    }
    if (shares.some((share) => {
      const percentage = Number(share.sharePercentage);
      return !Number.isFinite(percentage) || percentage < 0 || percentage > 100;
    })) {
      throw badRequest("Partner share percentages must be between 0 and 100");
    }

    const total = shares.reduce((sum, s) => sum + Number(s.sharePercentage), 0);
    if (shares.length > 0 && Math.abs(total - 100.0) > 0.0001 && Math.abs(total) > 0.0001) {
      throw badRequest(`Total branch dividend share percentage must equal 100% (currently ${total.toFixed(2)}%)`);
    }

    await withTransaction(async (connection) => {
      await connection.execute(
        "SELECT id FROM branches WHERE id = ? AND business_id = ? FOR UPDATE",
        [branchId, req.user.business_id]
      );
      if (partnerIds.length) {
        const placeholders = partnerIds.map(() => "?").join(",");
        const [validPartners] = await connection.execute(
          `SELECT id FROM partners
           WHERE business_id = ? AND is_active = 1 AND id IN (${placeholders})
           FOR UPDATE`,
          [req.user.business_id, ...partnerIds]
        );
        if (validPartners.length !== partnerIds.length) {
          throw badRequest("One or more selected partners are inactive or do not belong to this business");
        }
      }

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
    assertAdminRole(req);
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

partnersRouter.get(
  "/account-balance",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const account = String(req.query.account || "cash");
    const validAccounts = ["cash", "bank_transfer", "mobile_wallet", "cheque"];
    if (!validAccounts.includes(account)) {
      throw badRequest(`Unsupported account. Use one of: ${validAccounts.join(", ")}`);
    }

    const branchId = req.query.branchId && req.query.branchId !== "all" ? Number(req.query.branchId) : null;
    if (branchId !== null) {
      if (!Number.isInteger(branchId) || branchId <= 0) throw badRequest("Invalid branchId");
      await assertBranchAccess(req.user, branchId);
      const [branch] = await query(
        "SELECT id FROM branches WHERE id = ? AND business_id = ?",
        [branchId, req.user.business_id]
      );
      if (!branch) throw badRequest("Branch not found");
    }

    res.json({
      account,
      branchId,
      balance: await getAccountBalance(req.user.business_id, branchId, account)
    });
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

  await connection.execute("SELECT id FROM businesses WHERE id = ? FOR UPDATE", [businessId]);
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
      if (!r.is_reversed) {
        if (r.direction === "in") runningBalance += amt;
        else runningBalance -= amt;

        if (r.transaction_type === "capital_injection") totalInjected += amt;
        else if (r.transaction_type === "dividend_payout") totalDividends += amt;
        else if (r.transaction_type === "drawing") totalDrawings += amt;
        else if (r.transaction_type === "capital_withdrawal") totalWithdrawn += amt;
      }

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

partnersRouter.get(
  "/transactions/:txId",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const [transaction] = await query(
      `SELECT pt.*, COALESCE(pt.account, pt.payment_method, 'cash') AS account,
              b.name AS branch_name, b.code AS branch_code, p.name AS partner_name,
              p.phone AS partner_phone, p.cnic AS partner_cnic, u.full_name AS created_by_name
       FROM partner_transactions pt
       JOIN branches b ON b.id = pt.branch_id
       JOIN partners p ON p.id = pt.partner_id
       LEFT JOIN users u ON u.id = pt.created_by
       WHERE pt.id = ? AND pt.business_id = ?`,
      [req.params.txId, req.user.business_id]
    );
    if (!transaction) throw badRequest("Partner transaction not found");

    const allocations = await query(
      `SELECT dpa.declaration_id, dpa.declaration_line_id, dpa.allocated_amount, dpa.is_reversed, dd.declaration_number, dd.period_start, dd.period_end,
              ddl.share_percentage, ddl.declared_amount, ddl.paid_amount, ddl.remaining_payable
       FROM dividend_payout_allocations dpa
       JOIN dividend_declarations dd ON dd.id = dpa.declaration_id
       JOIN dividend_declaration_lines ddl ON ddl.id = dpa.declaration_line_id
       WHERE dpa.business_id = ? AND dpa.partner_transaction_id = ?
       ORDER BY dd.period_start ASC, dd.id ASC`,
      [req.user.business_id, transaction.id]
    );
    const events = await query(
      `SELECT dhe.declaration_id, dhe.event_type, dhe.event_title, dhe.created_at,
              dhe.amount AS event_amount, dhe.voucher_number,
              dhs.paid_before, dhs.paid_after, dhs.remaining_before, dhs.remaining_after
       FROM dividend_history_events dhe
       LEFT JOIN dividend_history_snapshots dhs
         ON dhs.history_event_id = dhe.id AND dhs.partner_id = ?
       WHERE dhe.business_id = ? AND dhe.partner_transaction_id = ?
         AND dhe.event_type IN ('dividend_paid_full', 'dividend_paid_partial')
       ORDER BY dhe.id ASC`,
      [transaction.partner_id, req.user.business_id, transaction.id]
    );
    const eventByDeclaration = new Map(events.map((event) => [event.declaration_id, event]));

    res.json({
      transaction,
      allocations: allocations.map((allocation) => ({
        ...allocation,
        payoutEvent: eventByDeclaration.get(allocation.declaration_id) || null
      }))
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
    // One account only: a bank payment method with no account lands in
    // Bank (never silently Cash); account/method mismatch is rejected.
    const { account, paymentMethod } = resolveAccountMethod(req.body);
    await assertBranchAccess(req.user, branchId);

    const direction = transactionType === "capital_injection" ? "in" : "out";
    const date = transactionDate || todayString();
    if (!isIsoDate(String(date).slice(0, 10))) {
      throw badRequest("Transaction date must be a valid YYYY-MM-DD date");
    }
    if (String(date).slice(0, 10) > todayString()) {
      throw badRequest("Transaction date cannot be in the future");
    }

    const affectedComponent = transactionType === "drawing" ? "current_profit" : "capital";
    const [eqBefore] = await computePartnerEquity(req.user.business_id, {
      branchId: Number(branchId),
      partnerId: Number(partnerId)
    });
    const componentBalanceBefore = round2(
      affectedComponent === "capital" ? eqBefore?.capitalAccount || 0 : eqBefore?.currentProfitAccount || 0
    );
    const componentBalanceAfter = round2(componentBalanceBefore + (direction === "in" ? numAmount : -numAmount));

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
        await connection.execute(
          "SELECT id FROM branches WHERE id = ? AND business_id = ? FOR UPDATE",
          [branchId, req.user.business_id]
        );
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
           amount, payment_method, account, affected_component, component_balance_before, component_balance_after,
           transaction_date, voucher_number,
           period_label, reference_details, notes, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          componentBalanceBefore,
          componentBalanceAfter,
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
  asyncHandler(async (_req, res) => {
    res.status(410).json({
      message: "This payout endpoint is retired. Declare a dividend for an explicit period, then pay the partner from the declared balance."
    });
  })
);

// ============================================================================
// DIVIDEND DECLARATIONS, LOSS ALLOCATIONS, PAYOUTS, HISTORY & REVERSALS
// ============================================================================

async function generateDeclarationNumber(connection, businessId, type = "dividend") {
  const prefix = type === "loss_allocation" ? "LOSS" : "DEC";
  const year = new Date().getFullYear();
  await connection.execute("SELECT id FROM businesses WHERE id = ? FOR UPDATE", [businessId]);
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
    if (!isIsoDate(String(startDate)) || !isIsoDate(String(endDate))) {
      throw badRequest("startDate and endDate must be valid YYYY-MM-DD dates");
    }
    if (startDate > endDate) {
      throw badRequest("startDate cannot be after endDate");
    }
    await assertBranchAccess(req.user, branchId);

    let resultDeclarationId;
    let declarationNumber;
    let isLoss = false;
    let netProfit = 0;

    await withTransaction(async (connection) => {
      await connection.execute(
        "SELECT id FROM branches WHERE id = ? AND business_id = ? FOR UPDATE",
        [branchId, req.user.business_id]
      );
      const [lockedLegacy] = await connection.execute(
        `SELECT id, voucher_number FROM partner_transactions
         WHERE business_id = ? AND branch_id = ? AND COALESCE(is_legacy_review, 0) = 1 AND COALESCE(is_reversed, 0) = 0
         LIMIT 1 FOR UPDATE`,
        [req.user.business_id, branchId]
      );
      if (lockedLegacy.length) {
        throw badRequest(
          `Cannot declare new dividends for this branch until legacy payout ${lockedLegacy[0].voucher_number} (Legacy — Needs Review) is assigned period dates.`
        );
      }
      const [lockedOverlap] = await connection.execute(
        `SELECT id, declaration_number, period_start, period_end
         FROM dividend_declarations
         WHERE business_id = ? AND branch_id = ? AND COALESCE(is_reversed, 0) = 0
           AND period_start IS NOT NULL AND period_end IS NOT NULL
           AND period_start <= ? AND period_end >= ?
         LIMIT 1 FOR UPDATE`,
        [req.user.business_id, branchId, endDate, startDate]
      );
      if (lockedOverlap.length) {
        throw badRequest(
          `Period ${startDate} to ${endDate} overlaps with existing ${lockedOverlap[0].declaration_number} (${dateValue(lockedOverlap[0].period_start)} to ${dateValue(lockedOverlap[0].period_end)}).`
        );
      }
      // Shares, profit, and equity are computed INSIDE the locked transaction
      // (branch row locked above) so concurrent declarations cannot both pass
      // the distributable cap against stale balances.
      const weightedShares = await getDayWeightedShares(req.user.business_id, Number(branchId), startDate, endDate, connection);
      const activeShareHolders = weightedShares.filter((sh) => Number(sh.sharePercentage) > 0);
      const totalSharePct = activeShareHolders.reduce((sum, it) => sum + Number(it.sharePercentage || 0), 0);
      if (activeShareHolders.length === 0 || Math.abs(totalSharePct - 100) > 0.0001) {
        throw badRequest(
          `Branch shares are not configured to 100% for this period (currently ${totalSharePct.toFixed(2)}%). Configure branch shares first.`
        );
      }
      const breakdown = await computeBranchProfitBreakdown(req.user.business_id, Number(branchId), startDate, endDate, connection);
      netProfit = Math.round(breakdown.netProfit);
      isLoss = netProfit <= 0;
      const equityList = await computePartnerEquity(req.user.business_id, { branchId: Number(branchId), conn: connection });
      const consolidatedPayable = await getConsolidatedPayableByPartner(connection, req.user.business_id);
      const allocatedItems = largestRemainderAllocate(Math.abs(netProfit), activeShareHolders);
      const allocationsByPartner = new Map(allocatedItems.map((item) => [item.partnerId, item.allocated]));

      const declType = isLoss ? "loss_allocation" : "dividend";
      declarationNumber = await generateDeclarationNumber(connection, req.user.business_id, declType);

      // Compute each partner's positive distributable balance after profit allocation
      const partnerCalcs = weightedShares.map((item) => {
        const eq = equityList.find((e) => e.id === item.partnerId);
        const profitBefore = round2(eq?.currentProfitAccount || 0);
        const allocatedAmount = allocationsByPartner.get(item.partnerId) || 0;
        const allocatedSigned = isLoss ? -allocatedAmount : allocatedAmount;
        const profitAfterAlloc = round2(profitBefore + allocatedSigned);
        const maxDistributable = isLoss ? 0 : Math.max(0, Math.floor(profitAfterAlloc));
        return {
          ...item,
          profitBefore,
          allocatedSigned,
          profitAfterAlloc,
          maxDistributable,
          consolidatedPayableBefore: round2(consolidatedPayable.get(Number(item.partnerId)) || 0)
        };
      });

      const totalDistributable = partnerCalcs.reduce((s, p) => s + p.maxDistributable, 0);
      let targetDeclared = 0;

      if (!isLoss) {
        const declaredNumber = declaredTotal !== undefined && declaredTotal !== null ? Number(declaredTotal) : totalDistributable;
        if (!Number.isFinite(declaredNumber)) {
          throw badRequest("Declared dividend total must be a valid number");
        }
        targetDeclared = Math.round(declaredNumber);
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
      const divSplits = allocateWithCaps(targetDeclared, eligibleForDiv, "maxDistributable");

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
      const retainedAmount = isLoss ? 0 : retainedAfterDeclaration(totalDistributable, actualDeclaredTotal);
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

    // Previous remaining balance per partner: unpaid remainder on older
    // (earlier-period) non-reversed declarations in the same branch, so
    // the detail can show Previous Remaining and Total Remaining Payable
    // beside this declaration's own figures without mixing them in.
    const periodStart = dateValue(decl.period_start);
    const rawLines = await query(
      `SELECT ddl.*, p.name AS partner_name, p.phone AS partner_phone,
              (SELECT COALESCE(SUM(prev.remaining_payable), 0)
                 FROM dividend_declaration_lines prev
                 JOIN dividend_declarations pdd ON pdd.id = prev.declaration_id
                WHERE prev.partner_id = ddl.partner_id
                  AND prev.branch_id = ddl.branch_id
                  AND prev.business_id = ddl.business_id
                  AND COALESCE(pdd.is_reversed, 0) = 0
                  AND prev.status <> 'reversed'
                  AND (pdd.period_start < ? OR (pdd.period_start = ? AND pdd.id < ?))
              ) AS previous_remaining
       FROM dividend_declaration_lines ddl
       JOIN partners p ON p.id = ddl.partner_id
       WHERE ddl.declaration_id = ?
       ORDER BY ddl.share_percentage DESC, p.name ASC`,
      [periodStart, periodStart, decl.id, decl.id]
    );
    const lines = rawLines.map((line) => {
      const previousRemaining = round2(line.previous_remaining);
      return {
        ...line,
        previous_remaining: previousRemaining,
        total_remaining_payable: round2(previousRemaining + Number(line.remaining_payable || 0))
      };
    });

    const timeline = await query(
      `SELECT dhe.*, pt.name AS partner_name, u.full_name AS created_by_name
       FROM dividend_history_events dhe
       LEFT JOIN partners pt ON pt.id = dhe.partner_id
       LEFT JOIN users u ON u.id = dhe.created_by
       WHERE dhe.declaration_id = ?
       ORDER BY dhe.created_at ASC, dhe.id ASC`,
      [decl.id]
    );

    // Active payments recorded against this declaration, so the Reverse
    // popup can name every voucher/partner/amount/account that will be
    // reversed first. other_* counts allocations of the same payment to
    // other declarations: reversing that payment reverses it whole.
    const rawPayments = await query(
      `SELECT dpa.id AS allocation_id, dpa.partner_transaction_id,
              dpa.declaration_line_id, dpa.partner_id, p.name AS partner_name,
              dpa.allocated_amount,
              pt.voucher_number, pt.amount AS transaction_amount,
              pt.account, pt.payment_method, pt.transaction_date, pt.branch_id,
              (SELECT COUNT(*) FROM dividend_payout_allocations other_alloc
                WHERE other_alloc.partner_transaction_id = dpa.partner_transaction_id
                  AND other_alloc.declaration_id <> dpa.declaration_id
                  AND COALESCE(other_alloc.is_reversed, 0) = 0) AS other_declaration_allocations,
              (SELECT COALESCE(SUM(other_alloc.allocated_amount), 0)
                 FROM dividend_payout_allocations other_alloc
                WHERE other_alloc.partner_transaction_id = dpa.partner_transaction_id
                  AND other_alloc.declaration_id <> dpa.declaration_id
                  AND COALESCE(other_alloc.is_reversed, 0) = 0) AS other_declaration_amount
       FROM dividend_payout_allocations dpa
       JOIN partner_transactions pt ON pt.id = dpa.partner_transaction_id
       JOIN partners p ON p.id = dpa.partner_id
       WHERE dpa.declaration_id = ? AND COALESCE(dpa.is_reversed, 0) = 0
       ORDER BY pt.transaction_date ASC, pt.id ASC, dpa.id ASC`,
      [decl.id]
    );
    const payments = rawPayments.map((payment) => ({
      ...payment,
      allocated_amount: round2(payment.allocated_amount),
      transaction_amount: round2(payment.transaction_amount),
      other_declaration_allocations: Number(payment.other_declaration_allocations || 0),
      other_declaration_amount: round2(payment.other_declaration_amount),
      transaction_date: dateValue(payment.transaction_date)
    }));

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
      payments,
      varianceWarning
    });
  })
);

// POST: Reverse a declaration. Payments recorded against it are
// reversed first (whole payment, cash/bank restored, allocations
// undone), then the declaration itself — all in one DB transaction,
// so a failure anywhere rolls everything back. History/audit are
// retained and the period is freed for recalculation and a fresh
// declaration (overlap checks already ignore reversed declarations).
partnersRouter.post(
  "/declarations/:id/reverse",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { reason } = req.body;
    if (!reason || !String(reason).trim()) {
      throw badRequest("A mandatory reason is required to reverse a declaration");
    }
    const trimmedReason = String(reason).trim();
    let result;

    await withTransaction(async (connection) => {
      const [declRows] = await connection.execute(
        `SELECT * FROM dividend_declarations WHERE id = ? AND business_id = ? FOR UPDATE`,
        [req.params.id, req.user.business_id]
      );
      if (!declRows.length) throw badRequest("Declaration not found");
      const decl = declRows[0];
      if (decl.is_reversed) throw badRequest("Declaration is already reversed");

      // Every payment with an active allocation to this declaration,
      // oldest first. Each payment is reversed whole (see helper).
      const [activeAllocations] = await connection.execute(
        `SELECT dpa.partner_transaction_id, dpa.allocated_amount
         FROM dividend_payout_allocations dpa
         JOIN partner_transactions pt ON pt.id = dpa.partner_transaction_id
         WHERE dpa.declaration_id = ? AND COALESCE(dpa.is_reversed, 0) = 0
         ORDER BY pt.transaction_date ASC, pt.id ASC, dpa.id ASC
         FOR UPDATE`,
        [decl.id]
      );
      const paymentTxIds = [...new Set(activeAllocations.map((a) => Number(a.partner_transaction_id)))];
      const allocatedHereByTx = new Map();
      for (const a of activeAllocations) {
        const txId = Number(a.partner_transaction_id);
        allocatedHereByTx.set(txId, round2((allocatedHereByTx.get(txId) || 0) + Number(a.allocated_amount || 0)));
      }

      const reversedPayments = [];
      for (const txId of paymentTxIds) {
        const [txRows] = await connection.execute(
          `SELECT * FROM partner_transactions WHERE id = ? AND business_id = ? FOR UPDATE`,
          [txId, req.user.business_id]
        );
        if (!txRows.length) throw badRequest("A dividend payment recorded against this declaration was not found");
        const tx = txRows[0];
        if (tx.transaction_type !== "dividend_payout") {
          throw badRequest(`Payment ${tx.voucher_number || tx.id} recorded against this declaration is not a dividend payout`);
        }
        const { reversedAllocations } = await reversePartnerTransactionInTx(connection, {
          businessId: req.user.business_id,
          userId: req.user.id,
          tx,
          reason: trimmedReason,
          viaDeclarationNumber: decl.declaration_number
        });
        const [partnerRows] = await connection.execute(
          `SELECT name FROM partners WHERE id = ?`,
          [tx.partner_id]
        );
        reversedPayments.push({
          transactionId: tx.id,
          voucherNumber: tx.voucher_number,
          partnerId: tx.partner_id,
          partnerName: partnerRows[0]?.name || null,
          amount: round2(tx.amount),
          allocatedToDeclaration: allocatedHereByTx.get(txId) || 0,
          account: tx.account || tx.payment_method,
          paymentMethod: tx.payment_method,
          reversedAllocations
        });
      }

      // Lines after payment reversals: paid_amount is back to what is
      // still genuinely paid (normally 0), remaining_payable restored.
      const [lines] = await connection.execute(
        `SELECT * FROM dividend_declaration_lines WHERE declaration_id = ? FOR UPDATE`,
        [decl.id]
      );
      const consolidatedBefore = await getConsolidatedPayableByPartner(connection, req.user.business_id);

      await connection.execute(
        `UPDATE dividend_declarations
         SET is_reversed = 1, status = 'reversed', reversed_at = NOW(), reversed_by = ?, reversal_reason = ?
         WHERE id = ?`,
        [req.user.id, trimmedReason, decl.id]
      );

      for (const l of lines) {
        await connection.execute(
          `UPDATE dividend_declaration_lines SET status = 'reversed', remaining_payable = 0 WHERE id = ?`,
          [l.id]
        );
      }
      const consolidatedAfter = await getConsolidatedPayableByPartner(connection, req.user.business_id);
      const snapshots = lines.map((l) => ({
        partnerId: l.partner_id,
        sharePercentage: l.share_percentage,
        declaredAmount: l.declared_amount,
        paidBefore: round2(l.paid_amount),
        paidInEvent: 0,
        paidAfter: round2(l.paid_amount),
        remainingBefore: round2(l.remaining_payable),
        remainingAfter: 0,
        statusAfter: "reversed",
        consolidatedPayableBefore: consolidatedBefore.get(Number(l.partner_id)) || 0,
        consolidatedPayableAfter: consolidatedAfter.get(Number(l.partner_id)) || 0
      }));

      await recordDividendHistoryEvent(connection, {
        businessId: req.user.business_id,
        branchId: decl.branch_id,
        declarationId: decl.id,
        eventType: "declaration_reversed",
        eventTitle: "Declaration Reversed",
        periodStart: dateValue(decl.period_start),
        periodEnd: dateValue(decl.period_end),
        amount: decl.total_declared,
        notes: trimmedReason,
        createdBy: req.user.id,
        snapshots
      });

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "reverse_declaration",
        entityType: "dividend_declaration",
        entityId: decl.id,
        details: {
          declarationNumber: decl.declaration_number,
          reason: trimmedReason,
          reversedPayments: reversedPayments.map((payment) => ({
            transactionId: payment.transactionId,
            voucherNumber: payment.voucherNumber,
            partnerId: payment.partnerId,
            amount: payment.amount,
            allocatedToDeclaration: payment.allocatedToDeclaration,
            account: payment.account
          }))
        }
      });

      result = {
        declarationId: decl.id,
        declarationNumber: decl.declaration_number,
        branchId: decl.branch_id,
        periodStart: dateValue(decl.period_start),
        periodEnd: dateValue(decl.period_end),
        reversedPayments
      };
    });

    res.json({
      success: true,
      message: result.reversedPayments.length
        ? `Declaration reversed successfully; ${result.reversedPayments.length} dividend payment(s) reversed first`
        : "Declaration reversed successfully",
      ...result
    });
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
      referenceDetails,
      notes,
      allocations
    } = req.body;

    const numAmount = round2(amount);
    if (!numAmount || numAmount <= 0) {
      throw badRequest("Payout amount must be greater than zero");
    }
    const pDate = payoutDate || todayString();
    if (!isIsoDate(String(pDate).slice(0, 10))) {
      throw badRequest("Payout date must be a valid YYYY-MM-DD date");
    }
    if (String(pDate).slice(0, 10) > todayString()) {
      throw badRequest("Payout date cannot be in the future");
    }
    const { account, paymentMethod } = resolveAccountMethod(req.body);

    const requestedBranchId = branchId && branchId !== "all" ? Number(branchId) : null;
    if (branchId && branchId !== "all" && (!Number.isInteger(requestedBranchId) || requestedBranchId <= 0)) {
      throw badRequest("Invalid branchId");
    }
    if (requestedBranchId) {
      await assertBranchAccess(req.user, requestedBranchId);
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
      const branchCond = requestedBranchId ? "AND ddl.branch_id = ?" : "";
      const lineParams = requestedBranchId
        ? [req.user.business_id, partnerId, requestedBranchId]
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
        const allocationAmounts = new Map();
        for (const a of allocations) {
          const val = round2(a.allocatedAmount ?? a.amount ?? 0);
          if (val < 0) throw badRequest("Negative allocation amounts are not allowed");
          if (val === 0) continue;
          const line = openLines.find((l) => l.id === Number(a.declarationLineId));
          if (!line) throw badRequest(`Declaration line #${a.declarationLineId} is not open for this partner`);
          const combined = round2((allocationAmounts.get(line.id) || 0) + val);
          if (combined > Number(line.remaining_payable)) {
            throw badRequest(
              `Allocation (PKR ${combined.toLocaleString()}) exceeds remaining payable (PKR ${Number(line.remaining_payable).toLocaleString()}) on ${line.declaration_number}`
            );
          }
          allocationAmounts.set(line.id, combined);
        }
        const sumAlloc = round2([...allocationAmounts.values()].reduce((sum, val) => sum + val, 0));
        if (Math.abs(sumAlloc - numAmount) > 0.01) {
          throw badRequest(`Total allocated (PKR ${sumAlloc.toLocaleString()}) must equal payout amount (PKR ${numAmount.toLocaleString()})`);
        }
        for (const [lineId, val] of allocationAmounts) {
          allocList.push({ line: openLines.find((line) => line.id === lineId), amount: val });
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

      const allocationBranches = [...new Set(allocList.map((item) => Number(item.line.decl_branch_id)))];
      if (requestedBranchId && allocationBranches.some((id) => id !== requestedBranchId)) {
        throw badRequest("A payout can only allocate declarations from the selected branch");
      }
      if (!requestedBranchId && allocationBranches.length > 1) {
        throw badRequest("Select a branch before paying declarations from multiple branches");
      }
      const effectiveBranchId = requestedBranchId || allocationBranches[0];
      if (!effectiveBranchId) {
        throw badRequest("Select a branch with an outstanding declared dividend");
      }
      const [branchRows] = await connection.execute(
        "SELECT id FROM branches WHERE id = ? AND business_id = ? FOR UPDATE",
        [effectiveBranchId, req.user.business_id]
      );
      if (!branchRows.length) throw badRequest("Branch not found");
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
          payment_method, account, affected_component, component_balance_before, component_balance_after,
          transaction_date, voucher_number,
          period_label, reference_details, notes, created_by)
         VALUES (?, ?, ?, 'dividend_payout', 'out', ?, ?, ?, 'dividend_payable', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          req.user.business_id,
          effectiveBranchId,
          partnerId,
          numAmount,
          paymentMethod,
          account,
          totalRemaining,
          round2(totalRemaining - numAmount),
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
        const consolidatedBefore = await getConsolidatedPayableByPartner(connection, req.user.business_id);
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
        const consolidatedAfter = await getConsolidatedPayableByPartner(connection, req.user.business_id);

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
            consolidatedPayableBefore: consolidatedBefore.get(Number(dl.partner_id)) || 0,
            consolidatedPayableAfter: consolidatedAfter.get(Number(dl.partner_id)) || 0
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

      await reversePartnerTransactionInTx(connection, {
        businessId: req.user.business_id,
        userId: req.user.id,
        tx,
        reason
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
    const { branchId, partnerId, declarationId, eventType, status, from, to } = req.query;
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
    if (status && status !== "all") {
      sql += ` AND EXISTS (
        SELECT 1 FROM dividend_history_snapshots status_snapshot
        WHERE status_snapshot.history_event_id = dhe.id
          AND status_snapshot.status_after = :status
      )`;
      params.status = status;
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
    const [partner] = await query(
      "SELECT id FROM partners WHERE id = ? AND business_id = ?",
      [partnerId, req.user.business_id]
    );
    if (!partner) throw badRequest("Partner not found");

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

    const [consolidatedEquity] = await computePartnerEquity(req.user.business_id, { partnerId });
    const branchEquity = [];
    for (const branchRow of await query("SELECT id, name FROM branches WHERE business_id = ? ORDER BY name ASC", [req.user.business_id])) {
      const [eq] = await computePartnerEquity(req.user.business_id, { branchId: branchRow.id, partnerId });
      if (eq && (eq.currentProfitAccount !== 0 || eq.dividendPayable !== 0)) {
        branchEquity.push({ branchId: branchRow.id, branchName: branchRow.name, retainedProfit: eq.currentProfitAccount, dividendPayable: eq.dividendPayable });
      }
    }
    const totalDeclaredSoFar = round2(openLines.reduce((sum, l) => sum + Number(l.declared_amount || 0), 0));
    const totalTakenOutSoFar = round2(openLines.reduce((sum, l) => sum + Number(l.paid_amount || 0), 0));
    res.json({
      openBreakup: openLines.filter((l) => Number(l.remaining_payable) > 0),
      allLines: openLines,
      events,
      summary: {
        totalDeclaredSoFar,
        totalTakenOutSoFar,
        currentBalancePayable: round2(openLines.reduce((sum, l) => sum + Number(l.remaining_payable || 0), 0)),
        retainedProfit: round2(consolidatedEquity?.currentProfitAccount || 0),
        branchEquity
      }
    });
  })
);


// GET: Legacy dividend payouts awaiting period dates
partnersRouter.get(
  "/legacy-payouts",
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const rows = await query(
      `SELECT pt.id, pt.voucher_number, pt.partner_id, p.name AS partner_name,
              pt.branch_id, b.name AS branch_name, pt.transaction_date, pt.amount,
              pt.account, pt.payment_method, pt.reference_details, pt.notes
       FROM partner_transactions pt
       JOIN partners p ON p.id = pt.partner_id
       JOIN branches b ON b.id = pt.branch_id
       WHERE pt.business_id = ? AND pt.transaction_type = 'dividend_payout'
         AND COALESCE(pt.is_legacy_review, 0) = 1 AND COALESCE(pt.is_reversed, 0) = 0
       ORDER BY pt.transaction_date ASC, pt.id ASC`,
      [req.user.business_id]
    );
    res.json(rows);
  })
);

// POST: Resolve a legacy payout by assigning its true period dates.
// Creates (or attaches to) a legacy declaration for that branch+period with a
// fully-paid line for this partner, so equity reconciles and the branch unblocks.
partnersRouter.post(
  "/legacy-payouts/:id/resolve",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const { periodStart, periodEnd, reason } = req.body;
    if (!isIsoDate(String(periodStart || "")) || !isIsoDate(String(periodEnd || ""))) {
      throw badRequest("periodStart and periodEnd must be valid YYYY-MM-DD dates");
    }
    if (periodStart > periodEnd) throw badRequest("periodStart cannot be after periodEnd");
    if (!reason || !String(reason).trim()) throw badRequest("A reason is required to resolve a legacy payout");

    let declarationId;
    let declarationNumber;
    await withTransaction(async (connection) => {
      const [txRows] = await connection.execute(
        `SELECT * FROM partner_transactions
         WHERE id = ? AND business_id = ? AND transaction_type = 'dividend_payout'
           AND COALESCE(is_legacy_review, 0) = 1 AND COALESCE(is_reversed, 0) = 0
         FOR UPDATE`,
        [req.params.id, req.user.business_id]
      );
      const tx = txRows[0];
      if (!tx) throw badRequest("Legacy payout not found or already resolved");
      await assertBranchAccess(req.user, tx.branch_id);
      await connection.execute("SELECT id FROM branches WHERE id = ? AND business_id = ? FOR UPDATE", [tx.branch_id, req.user.business_id]);

      const [overlap] = await connection.execute(
        `SELECT id, declaration_number, declaration_type, period_start, period_end
         FROM dividend_declarations
         WHERE business_id = ? AND branch_id = ? AND COALESCE(is_reversed, 0) = 0
           AND period_start IS NOT NULL AND period_end IS NOT NULL
           AND period_start <= ? AND period_end >= ?
         FOR UPDATE`,
        [req.user.business_id, tx.branch_id, periodEnd, periodStart]
      );
      const amount = round2(tx.amount);
      let lineId;
      const attachable = overlap.find((d) => d.declaration_type === "legacy_review"
        && dateValue(d.period_start) === periodStart && dateValue(d.period_end) === periodEnd);
      if (overlap.length && !attachable) {
        const d = overlap[0];
        throw badRequest(`Period ${periodStart} to ${periodEnd} overlaps with existing ${d.declaration_number} (${dateValue(d.period_start)} to ${dateValue(d.period_end)}).`);
      }
      if (attachable) {
        declarationId = attachable.id;
        declarationNumber = attachable.declaration_number;
        const [lines] = await connection.execute(
          "SELECT * FROM dividend_declaration_lines WHERE declaration_id = ? AND partner_id = ? FOR UPDATE",
          [declarationId, tx.partner_id]
        );
        if (lines.length) {
          lineId = lines[0].id;
          await connection.execute(
            `UPDATE dividend_declaration_lines
             SET allocated_amount = allocated_amount + ?, declared_amount = declared_amount + ?,
                 paid_amount = paid_amount + ?, remaining_payable = 0, status = 'paid'
             WHERE id = ?`,
            [amount, amount, amount, lineId]
          );
        } else {
          const [ins] = await connection.execute(
            `INSERT INTO dividend_declaration_lines
             (declaration_id, business_id, branch_id, partner_id, share_percentage,
              allocated_amount, declared_amount, paid_amount, remaining_payable, status)
             VALUES (?, ?, ?, ?, 0, ?, ?, ?, 0, 'paid')`,
            [declarationId, req.user.business_id, tx.branch_id, tx.partner_id, amount, amount, amount]
          );
          lineId = ins.insertId;
        }
        await connection.execute(
          "UPDATE dividend_declarations SET total_declared = total_declared + ?, net_profit = net_profit + ? WHERE id = ?",
          [amount, amount, declarationId]
        );
      } else {
        declarationNumber = await generateDeclarationNumber(connection, req.user.business_id, "dividend");
        const [dd] = await connection.execute(
          `INSERT INTO dividend_declarations
           (business_id, branch_id, declaration_number, declaration_type, period_start, period_end, period_label,
            profit_breakdown_json, net_profit, total_declared, retained_amount, status, declared_by)
           VALUES (?, ?, ?, 'legacy_review', ?, ?, ?, ?, ?, ?, 0, 'fully_disbursed', ?)`,
          [req.user.business_id, tx.branch_id, declarationNumber, periodStart, periodEnd,
           `${periodStart} to ${periodEnd}`,
           JSON.stringify({ legacy: true, profitBreakdown: "not recorded", resolvedFromVoucher: tx.voucher_number }),
           amount, amount, req.user.id]
        );
        declarationId = dd.insertId;
        const [ins] = await connection.execute(
          `INSERT INTO dividend_declaration_lines
           (declaration_id, business_id, branch_id, partner_id, share_percentage,
            allocated_amount, declared_amount, paid_amount, remaining_payable, status)
           VALUES (?, ?, ?, ?, 0, ?, ?, ?, 0, 'paid')`,
          [declarationId, req.user.business_id, tx.branch_id, tx.partner_id, amount, amount, amount]
        );
        lineId = ins.insertId;
      }

      await connection.execute(
        `INSERT INTO dividend_payout_allocations
         (business_id, partner_transaction_id, declaration_id, declaration_line_id, partner_id, allocated_amount)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [req.user.business_id, tx.id, declarationId, lineId, tx.partner_id, amount]
      );
      await connection.execute(
        "UPDATE partner_transactions SET is_legacy_review = 0 WHERE id = ?",
        [tx.id]
      );

      const consolidated = await getConsolidatedPayableByPartner(connection, req.user.business_id);
      await recordDividendHistoryEvent(connection, {
        businessId: req.user.business_id,
        branchId: Number(tx.branch_id),
        declarationId,
        partnerId: Number(tx.partner_id),
        partnerTransactionId: Number(tx.id),
        eventType: "legacy_resolved",
        eventTitle: "Legacy Payout Resolved",
        periodStart,
        periodEnd,
        amount,
        voucherNumber: tx.voucher_number,
        account: tx.account || tx.payment_method || null,
        paymentMethod: tx.payment_method || null,
        referenceDetails: tx.reference_details || null,
        notes: String(reason).trim(),
        createdBy: req.user.id,
        snapshots: [{
          partnerId: Number(tx.partner_id),
          sharePercentage: 0,
          declaredAmount: amount,
          paidBefore: 0,
          paidInEvent: amount,
          paidAfter: amount,
          remainingBefore: 0,
          remainingAfter: 0,
          statusAfter: "paid",
          consolidatedPayableBefore: round2(consolidated.get(Number(tx.partner_id)) || 0),
          consolidatedPayableAfter: round2(consolidated.get(Number(tx.partner_id)) || 0)
        }]
      });
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "resolve_legacy_dividend_payout",
        entityType: "partner_transaction",
        entityId: Number(tx.id),
        details: { voucherNumber: tx.voucher_number, declarationId, declarationNumber, periodStart, periodEnd, amount, reason: String(reason).trim() }
      });
    });

    res.json({ declarationId, declarationNumber, message: "Legacy payout resolved; branch unblocked for new declarations" });
  })
);

// POST: Authorised adjustment of one partner's payable line (reason mandatory).
// Positive amount increases declared+remaining (Current/Profit falls); negative
// moves payable back to retained profit. History + audit recorded.
partnersRouter.post(
  "/declaration-lines/:lineId/adjust",
  requirePermission("admin"),
  asyncHandler(async (req, res) => {
    assertAdminRole(req);
    const amount = round2(req.body.amount);
    const reason = String(req.body.reason || "").trim();
    if (!Number.isFinite(amount) || amount === 0) throw badRequest("Adjustment amount must be a non-zero number");
    if (!reason) throw badRequest("A reason is required for a payable adjustment");

    let result;
    await withTransaction(async (connection) => {
      const [lines] = await connection.execute(
        `SELECT ddl.*, dd.declaration_number, dd.period_start, dd.period_end, dd.is_reversed AS declaration_reversed
         FROM dividend_declaration_lines ddl
         JOIN dividend_declarations dd ON dd.id = ddl.declaration_id
         WHERE ddl.id = ? AND ddl.business_id = ?
         FOR UPDATE`,
        [req.params.lineId, req.user.business_id]
      );
      const line = lines[0];
      if (!line) throw badRequest("Declaration line not found");
      if (Number(line.declaration_reversed || 0) === 1) throw badRequest("Cannot adjust a line on a reversed declaration");
      await assertBranchAccess(req.user, line.branch_id);

      const newDeclared = round2(Number(line.declared_amount) + amount);
      const newRemaining = round2(Number(line.remaining_payable) + amount);
      if (newRemaining < 0) {
        throw badRequest(`Adjustment exceeds remaining payable of PKR ${Number(line.remaining_payable).toLocaleString()} on this line.`);
      }
      if (newDeclared < Number(line.paid_amount)) {
        throw badRequest("Declared amount cannot fall below the amount already paid on this line.");
      }
      if (amount > 0) {
        const [eq] = await computePartnerEquity(req.user.business_id, { branchId: Number(line.branch_id), partnerId: Number(line.partner_id), conn: connection });
        if (amount > Math.max(0, Math.floor(eq?.currentProfitAccount || 0))) {
          throw badRequest(`Adjustment exceeds partner's retained Current / Profit balance of PKR ${round2(eq?.currentProfitAccount || 0).toLocaleString()} in this branch.`);
        }
      }
      const newStatus = newRemaining === 0 ? "paid" : Number(line.paid_amount) > 0 ? "partially_paid" : "unpaid";
      await connection.execute(
        "UPDATE dividend_declaration_lines SET declared_amount = ?, remaining_payable = ?, status = ? WHERE id = ?",
        [newDeclared, newRemaining, newStatus, line.id]
      );
      await connection.execute(
        "UPDATE dividend_declarations SET total_declared = total_declared + ? WHERE id = ?",
        [amount, line.declaration_id]
      );
      const consolidated = await getConsolidatedPayableByPartner(connection, req.user.business_id);
      const consolidatedAfter = round2(consolidated.get(Number(line.partner_id)) || 0);
      await recordDividendHistoryEvent(connection, {
        businessId: req.user.business_id,
        branchId: Number(line.branch_id),
        declarationId: Number(line.declaration_id),
        partnerId: Number(line.partner_id),
        eventType: "payable_adjustment",
        eventTitle: "Dividend Payable Adjustment",
        periodStart: dateValue(line.period_start),
        periodEnd: dateValue(line.period_end),
        amount,
        notes: reason,
        createdBy: req.user.id,
        snapshots: [{
          partnerId: Number(line.partner_id),
          sharePercentage: Number(line.share_percentage || 0),
          declaredAmount: newDeclared,
          paidBefore: round2(line.paid_amount),
          paidInEvent: 0,
          paidAfter: round2(line.paid_amount),
          remainingBefore: round2(line.remaining_payable),
          remainingAfter: newRemaining,
          statusAfter: newStatus,
          consolidatedPayableBefore: round2(consolidatedAfter - amount),
          consolidatedPayableAfter: consolidatedAfter
        }]
      });
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "adjust_dividend_payable",
        entityType: "dividend_declaration_line",
        entityId: Number(line.id),
        details: { declarationNumber: line.declaration_number, partnerId: Number(line.partner_id), amount, reason, newDeclared, newRemaining }
      });
      result = { lineId: Number(line.id), declaredAmount: newDeclared, remainingPayable: newRemaining, status: newStatus };
    });

    res.json({ ...result, message: "Payable adjustment recorded" });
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
    const [partner] = await query(
      "SELECT id FROM partners WHERE id = ? AND business_id = ?",
      [req.params.id, req.user.business_id]
    );
    if (!partner) throw badRequest("Partner not found");
    const openingAmount = Number(amount);
    if (!Number.isFinite(openingAmount)) throw badRequest("Opening balance amount must be a valid number");
    const effectiveDate = balanceDate || todayString();
    if (!isIsoDate(String(effectiveDate).slice(0, 10))) {
      throw badRequest("balanceDate must be a valid YYYY-MM-DD date");
    }

    const [ins] = await query(
      `INSERT INTO partner_opening_balances (business_id, branch_id, partner_id, component, amount, balance_date, reason, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.business_id,
        branchId,
        req.params.id,
        component,
        round2(openingAmount),
        effectiveDate,
        String(reason).trim(),
        req.user.id
      ]
    ).then((r) => [r]);

    await auditStandalone(req, "create_partner_opening_balance", "partner", Number(req.params.id), {
      partnerId: Number(req.params.id), branchId: Number(branchId), component,
      amount: round2(openingAmount), balanceDate: effectiveDate, reason: String(reason).trim()
    });
    res.status(201).json({ id: ins.insertId, message: "Opening balance recorded" });
  })
);


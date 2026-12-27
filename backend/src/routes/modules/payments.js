import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { badRequest, todayString } from "../../utils/http.js";
import { withTransaction, query } from "../../db/pool.js";
import { assertBranchAccess, dateValue, isBusinessAdmin, hasPermission, isSingleBranchStaff, resolveBranchForUser } from "../../middleware/auth.js";
import { createAuditLog } from "../../services/audit.js";
import { getPartyBalance } from "../../services/partyBalance.js";
import { validateVoucher, isWholeRupees } from "../../services/paymentAllocation.js";
import { resolveAccountMethod } from "../../utils/accountMethod.js";

export const paymentsRouter = Router();

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function forbidden(message) {
  const err = new Error(message);
  err.status = 403;
  return err;
}

async function generatePaymentNumber(connection, direction, paymentDate) {
  const prefix = direction === "in" ? "REC" : "PAY";
  const dateStr = String(paymentDate || todayString()).slice(0, 10);
  const yymm = /^\d{4}-\d{2}/.test(dateStr)
    ? `${dateStr.slice(2, 4)}${dateStr.slice(5, 7)}`
    : `${String(new Date().getFullYear()).slice(-2)}${String(new Date().getMonth() + 1).padStart(2, "0")}`;

  const [seqRow] = await connection.execute(
    `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(payment_number, '-', -1) AS UNSIGNED)), 0) AS maxSeq
     FROM payments
     WHERE payment_number LIKE ?
     FOR UPDATE`,
    [`${prefix}-${yymm}-%`]
  );
  const nextSeq = Number(seqRow[0]?.maxSeq || 0) + 1;
  return `${prefix}-${yymm}-${String(nextSeq).padStart(4, "0")}`;
}

// GET open transactions for a party (FIFO order: oldest first, with Opening Balance first)
paymentsRouter.get(
  "/party/:partyId/open-transactions",
  asyncHandler(async (req, res) => {
    const canView =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "parties", "view") ||
      hasPermission(req.user, "parties", "create") ||
      hasPermission(req.user, "invoices", "payment") ||
      hasPermission(req.user, "cash_register", "create") ||
      hasPermission(req.user, "sales", "create") ||
      hasPermission(req.user, "purchases", "create");

    if (!canView) {
      throw forbidden("You do not have permission to view party open transactions");
    }

    const { partyId } = req.params;
    const { direction } = req.query; // 'in' (customer receivable) or 'out' (vendor payable)
    const branchId = resolveBranchForUser(req.user, req.query.branchId);

    const [party] = await query(
      `SELECT * FROM parties WHERE id = :partyId AND business_id = :businessId`,
      { partyId, businessId: req.user.business_id }
    );
    if (!party) {
      throw badRequest("Party not found");
    }

    if (party.branch_id) {
      await assertBranchAccess(req.user, party.branch_id);
    }

    const dir = direction || (party.party_type === "vendor" ? "out" : "in");
    const openTransactions = [];

    // 1. Opening Balance due in this direction
    const obTotal = round2(party.opening_balance || 0);
    const obPaid = round2(party.opening_balance_paid || 0);
    const obDue = round2(Math.max(0, obTotal - obPaid));
    const obType = party.opening_balance_type || (party.party_type === "vendor" ? "payable" : "receivable");

    const obDirection = obType === "payable" ? "out" : "in";
    if (obTotal > 0 && obDue > 0 && obDirection === dir) {
      openTransactions.push({
        id: "opening_balance",
        type: "opening_balance",
        referenceType: "opening_balance",
        referenceId: null,
        transactionNumber: "Opening Balance",
        date: dateValue(party.opening_balance_date || party.created_at) || "",
        totalAmount: obTotal,
        alreadyPaid: obPaid,
        balanceDue: obDue
      });
    }

    // 2. Open Credit Transactions (oldest first: date ASC, invoice_number ASC, id ASC)
    if (dir === "in") {
      // Customer credit sales
      const sales = await query(
        `SELECT so.id, so.invoice_number, so.sale_date, so.due_date, so.total_amount, so.paid_amount, so.balance_amount, so.branch_id
         FROM sale_orders so
         WHERE so.customer_id = :partyId
           AND COALESCE(so.is_deleted, 0) = 0
           AND so.balance_amount > 0
           ${branchId ? "AND so.branch_id = :branchId" : ""}
         ORDER BY so.sale_date ASC, so.invoice_number ASC, so.id ASC`,
        { partyId, ...(branchId ? { branchId: Number(branchId) } : {}) }
      );

      for (const s of sales) {
        openTransactions.push({
          id: `sale-${s.id}`,
          type: "sale",
          referenceType: "sale",
          referenceId: s.id,
          transactionNumber: s.invoice_number || `Sale #${s.id}`,
          date: dateValue(s.sale_date) || "",
          dueDate: dateValue(s.due_date) || "",
          totalAmount: round2(s.total_amount || 0),
          alreadyPaid: round2(s.paid_amount || 0),
          balanceDue: round2(s.balance_amount || 0)
        });
      }
    } else {
      // Vendor credit purchases
      const purchases = await query(
        `SELECT po.id, po.invoice_number, po.purchase_date, po.due_date, po.total_amount, po.paid_amount, po.balance_amount, po.branch_id
         FROM purchase_orders po
         WHERE po.vendor_id = :partyId
           AND COALESCE(po.is_deleted, 0) = 0
           AND po.balance_amount > 0
           ${branchId ? "AND po.branch_id = :branchId" : ""}
         ORDER BY po.purchase_date ASC, po.invoice_number ASC, po.id ASC`,
        { partyId, ...(branchId ? { branchId: Number(branchId) } : {}) }
      );

      for (const p of purchases) {
        openTransactions.push({
          id: `purchase-${p.id}`,
          type: "purchase",
          referenceType: "purchase",
          referenceId: p.id,
          transactionNumber: p.invoice_number || `Purchase #${p.id}`,
          date: dateValue(p.purchase_date) || "",
          dueDate: dateValue(p.due_date) || "",
          totalAmount: round2(p.total_amount || 0),
          alreadyPaid: round2(p.paid_amount || 0),
          balanceDue: round2(p.balance_amount || 0)
        });
      }
    }

    const disputes = await query(
      `SELECT id, reference_type, reference_id, reason, created_at
       FROM bill_disputes
       WHERE business_id = :businessId AND party_id = :partyId AND status = 'active'`,
      { businessId: req.user.business_id, partyId }
    ).catch(() => []);
    for (const tx of openTransactions) {
      const d = disputes.find(
        (row) => row.reference_type === tx.referenceType &&
          (tx.referenceType === "opening_balance" || Number(row.reference_id) === Number(tx.referenceId))
      );
      tx.disputed = Boolean(d);
      tx.disputeId = d ? d.id : null;
      tx.disputeReason = d ? d.reason : "";
    }

    res.json({
      party: {
        id: party.id,
        name: party.name,
        partyType: party.party_type,
        phone: party.phone,
        cnic: party.cnic,
        branchId: party.branch_id,
        openingBalance: obTotal,
        openingBalancePaid: obPaid,
        openingBalanceDue: obDue,
        advanceBalance: round2(party.advance_balance || 0)
      },
      direction: dir,
      openTransactions
    });
  })
);

// POST: Record payment (supports party payments with allocations as well as single-order payments)
paymentsRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const {
      partyId,
      direction,
      amount,
      paymentDate,
      referenceNumber,
      notes,
      branchId: requestedBranchId,
      allocations,
      confirmAdvance,
      // Legacy single order fields:
      referenceType,
      referenceId
    } = req.body;
    const branchId = resolveBranchForUser(req.user, requestedBranchId);
    // One account only (party payment sweep): derive a missing side,
    // reject an account/payment-method mismatch instead of storing both.
    const { account, paymentMethod } = resolveAccountMethod(req.body);

    const idempotencyKey = (req.headers["idempotency-key"] || req.body.idempotencyKey || "").toString().trim() || null;

    // Check user permission (invoices:payment, parties, sales, purchases, or cash_register create)
    const canRecord =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "invoices", "payment") ||
      hasPermission(req.user, "parties", "create") ||
      hasPermission(req.user, "sales", "create") ||
      hasPermission(req.user, "purchases", "create") ||
      hasPermission(req.user, "cash_register", "create");

    if (!canRecord) {
      throw forbidden("Permission denied: You do not have permission to record payments");
    }

    // --- CASE A: Party Payment with Allocations ---
    if (partyId || Array.isArray(allocations)) {
      if (!partyId) {
        throw badRequest("Party is required for payment");
      }
      const paymentAmount = round2(amount);
      if (isNaN(paymentAmount) || paymentAmount <= 0) {
        throw badRequest("Payment amount must be greater than zero");
      }
      if (!paymentDate) {
        throw badRequest("Payment date is required");
      }
      if (String(paymentDate).slice(0, 10) > todayString()) {
        throw badRequest("Payment date cannot be in the future");
      }
      if (!direction || !["in", "out"].includes(direction)) {
        throw badRequest("Payment direction must be 'in' (customer receipt) or 'out' (vendor payment)");
      }

      const [party] = await query(
        `SELECT * FROM parties WHERE id = :partyId AND business_id = :businessId`,
        { partyId, businessId: req.user.business_id }
      );
      if (!party) {
        throw badRequest("Party not found");
      }

      let effectiveBranchId = isSingleBranchStaff(req.user) ? req.user.branch_id : (branchId || party.branch_id || req.user.branch_id);
      if (!effectiveBranchId) {
        const [firstBranch] = await query(
          `SELECT id FROM branches WHERE business_id = ? ORDER BY id ASC LIMIT 1`,
          [req.user.business_id]
        );
        effectiveBranchId = firstBranch?.id || 1;
      }
      await assertBranchAccess(req.user, effectiveBranchId);

      const allocList = Array.isArray(allocations) ? allocations : [];
      let totalApplied = 0;
      const seenTargets = new Set();

      // Pre-validation of allocations
      for (const item of allocList) {
        const rawApplied = Number(item.appliedAmount ?? item.amount ?? 0);
        if (isNaN(rawApplied) || rawApplied < 0) {
          throw badRequest("Negative applied amounts are not allowed");
        }
        const itemApplied = round2(rawApplied);
        if (itemApplied > 0) {
          const targetKey = `${item.referenceType}:${item.referenceType === "opening_balance" ? "ob" : Number(item.referenceId)}`;
          if (seenTargets.has(targetKey)) {
            throw badRequest(`Duplicate allocation line for ${item.referenceNumber || targetKey}`);
          }
          seenTargets.add(targetKey);
        }
        totalApplied = round2(totalApplied + itemApplied);
      }

      if (totalApplied > paymentAmount) {
        throw badRequest(
          `Total applied amount (${totalApplied.toLocaleString()}) cannot exceed the Payment Amount (${paymentAmount.toLocaleString()})`
        );
      }

      const advanceAmount = round2(Math.max(0, paymentAmount - totalApplied));

      // Spec validation, all errors together: whole rupees, reference for
      // bank/cheque, and advance only when explicitly confirmed.
      const voucherCheck = validateVoucher({
        amount: paymentAmount,
        allocations: allocList.map((item) => ({
          referenceNumber: item.referenceNumber || item.referenceType,
          appliedAmount: item.appliedAmount ?? item.amount ?? 0
        })),
        confirmAdvance: confirmAdvance === true,
        paymentMethod,
        referenceNumber
      });
      if (voucherCheck.errors.length) {
        throw badRequest(voucherCheck.errors.join(". "));
      }

      const result = await withTransaction(async (connection) => {
        // Idempotency check if key provided
        if (idempotencyKey) {
          const [existing] = await connection.execute(
            `SELECT id, payment_number FROM payments WHERE created_by = ? AND idempotency_key = ? LIMIT 1`,
            [req.user.id, idempotencyKey]
          );
          if (existing.length) {
            return {
              id: existing[0].id,
              paymentNumber: existing[0].payment_number,
              duplicate: true
            };
          }
        }

        // Generate sequential payment number: REC-YYMM-XXXX or PAY-YYMM-XXXX
        const paymentNumber = await generatePaymentNumber(connection, direction, paymentDate);

        // 1. Insert payment record (full payment amount recorded once)
        const [payResult] = await connection.execute(
          `INSERT INTO payments
           (payment_number, reference_type, reference_id, direction, branch_id, party_id,
            payment_method, account, reference_number, amount, applied_amount, advance_amount, payment_date,
            idempotency_key, notes, created_by)
           VALUES (?, 'party', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            paymentNumber,
            partyId,
            direction,
            effectiveBranchId,
            partyId,
            paymentMethod,
            account,
            referenceNumber ? String(referenceNumber).trim() : null,
            paymentAmount,
            totalApplied,
            advanceAmount,
            paymentDate,
            idempotencyKey,
            notes || null,
            req.user.id
          ]
        );

        const paymentId = payResult.insertId;
        const savedAllocations = [];

        // 2. Process each allocation line
        for (const item of allocList) {
          const appliedVal = round2(item.appliedAmount ?? item.amount ?? 0);
          if (appliedVal <= 0) continue;

          const refType = item.referenceType;
          const refId = item.referenceId ? Number(item.referenceId) : null;
          let refNumber = item.referenceNumber || "";
          let balanceBefore = null;
          let balanceAfter = null;

          const [disputeRows] = await connection.execute(
            `SELECT id, reason FROM bill_disputes
             WHERE business_id = ? AND party_id = ? AND reference_type = ?
               AND (reference_id <=> ?) AND status = 'active' LIMIT 1`,
            [req.user.business_id, partyId, refType, refId]
          ).catch(() => [[]]);
          if (disputeRows.length) {
            throw badRequest(`${refNumber || refType} — this bill is Disputed/Hold (${disputeRows[0].reason}) and cannot be allocated until the dispute is cleared`);
          }

          if (refType === "opening_balance") {
            const [pRow] = await connection.execute(
              `SELECT opening_balance, opening_balance_paid, opening_balance_type, party_type
               FROM parties WHERE id = ? AND business_id = ? FOR UPDATE`,
              [partyId, req.user.business_id]
            );
            if (!pRow.length) throw badRequest("Party not found for opening balance allocation");
            const obTotal = round2(pRow[0].opening_balance || 0);
            const obPaid = round2(pRow[0].opening_balance_paid || 0);
            const obDue = round2(Math.max(0, obTotal - obPaid));

            if (appliedVal > obDue) {
              throw badRequest(`Opening Balance — applied amount (${appliedVal}) cannot be more than its balance of ${obDue}`);
            }

            balanceBefore = obDue;
            balanceAfter = round2(obDue - appliedVal);
            const nextObPaid = round2(obPaid + appliedVal);
            await connection.execute(
              `UPDATE parties SET opening_balance_paid = ? WHERE id = ?`,
              [nextObPaid, partyId]
            );
            refNumber = "Opening Balance";
          } else if (refType === "sale") {
            if (direction !== "in") {
              throw badRequest("Sales can only be allocated in a customer receipt (direction 'in')");
            }
            const [soRow] = await connection.execute(
              `SELECT so.id, so.customer_id, so.invoice_number, so.total_amount, so.paid_amount, so.balance_amount
               FROM sale_orders so
               JOIN branches b ON b.id = so.branch_id
               WHERE so.id = ? AND b.business_id = ? AND COALESCE(so.is_deleted, 0) = 0
               FOR UPDATE`,
              [refId, req.user.business_id]
            );
            if (!soRow.length) throw badRequest(`Sale #${refId} not found or is voided`);
            const sale = soRow[0];
            if (Number(sale.customer_id) !== Number(partyId)) {
              throw badRequest(`Sale ${sale.invoice_number || `#${refId}`} does not belong to this customer`);
            }
            const curBal = round2(sale.balance_amount || 0);
            refNumber = sale.invoice_number || `Sale #${refId}`;

            if (appliedVal > curBal) {
              throw badRequest(`${refNumber} — applied amount (${appliedVal}) cannot be more than its balance of ${curBal}`);
            }

            const nextPaid = round2(Number(sale.paid_amount || 0) + appliedVal);
            const nextBal = round2(Math.max(0, Number(sale.total_amount || 0) - nextPaid));
            const newStatus = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";
            balanceBefore = curBal;
            balanceAfter = nextBal;

            await connection.execute(
              `UPDATE sale_orders SET paid_amount = ?, balance_amount = ? WHERE id = ?`,
              [nextPaid, nextBal, refId]
            );

            await connection.execute(
              `UPDATE receivables SET paid_amount = ?, balance_amount = ?, status = ? WHERE sale_order_id = ?`,
              [nextPaid, nextBal, newStatus, refId]
            );
          } else if (refType === "purchase") {
            if (direction !== "out") {
              throw badRequest("Purchases can only be allocated in a supplier payment (direction 'out')");
            }
            const [poRow] = await connection.execute(
              `SELECT po.id, po.vendor_id, po.invoice_number, po.total_amount, po.paid_amount, po.balance_amount
               FROM purchase_orders po
               JOIN branches b ON b.id = po.branch_id
               WHERE po.id = ? AND b.business_id = ? AND COALESCE(po.is_deleted, 0) = 0
               FOR UPDATE`,
              [refId, req.user.business_id]
            );
            if (!poRow.length) throw badRequest(`Purchase #${refId} not found or is voided`);
            const po = poRow[0];
            if (Number(po.vendor_id) !== Number(partyId)) {
              throw badRequest(`Purchase ${po.invoice_number || `#${refId}`} does not belong to this supplier`);
            }
            const curBal = round2(po.balance_amount || 0);
            refNumber = po.invoice_number || `Purchase #${refId}`;

            if (appliedVal > curBal) {
              throw badRequest(`${refNumber} — applied amount (${appliedVal}) cannot be more than its balance of ${curBal}`);
            }

            const nextPaid = round2(Number(po.paid_amount || 0) + appliedVal);
            const nextBal = round2(Math.max(0, Number(po.total_amount || 0) - nextPaid));
            const newStatus = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";
            balanceBefore = curBal;
            balanceAfter = nextBal;

            await connection.execute(
              `UPDATE purchase_orders SET paid_amount = ?, balance_amount = ? WHERE id = ?`,
              [nextPaid, nextBal, refId]
            );

            await connection.execute(
              `UPDATE payables SET paid_amount = ?, balance_amount = ?, status = ? WHERE purchase_order_id = ?`,
              [nextPaid, nextBal, newStatus, refId]
            );
          } else {
            throw badRequest(`Unknown allocation reference type: ${refType}`);
          }

          // Insert allocation line
          const [allocRes] = await connection.execute(
            `INSERT INTO payment_allocations
             (payment_id, reference_type, reference_id, reference_number, applied_amount, balance_before, balance_after)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [paymentId, refType, refId, refNumber, appliedVal, balanceBefore, balanceAfter]
          );

          savedAllocations.push({
            id: allocRes.insertId,
            referenceType: refType,
            referenceId: refId,
            referenceNumber: refNumber,
            appliedAmount: appliedVal,
            balanceBefore,
            balanceAfter
          });
        }

        // 3. Update party advance balance if unapplied amount exists
        if (advanceAmount > 0) {
          await connection.execute(
            `UPDATE parties SET advance_balance = COALESCE(advance_balance, 0) + ? WHERE id = ?`,
            [advanceAmount, partyId]
          );
        }

        // 4. Audit Log
        await createAuditLog(connection, {
          userId: req.user.id,
          actionType: "create_party_payment",
          entityType: "payment",
          entityId: paymentId,
          details: {
            paymentNumber,
            partyId,
            direction,
            amount: paymentAmount,
            totalApplied,
            advanceAmount,
            allocationsCount: savedAllocations.length
          }
        });

        return {
          id: paymentId,
          paymentNumber,
          partyId,
          direction,
          amount: paymentAmount,
          appliedAmount: totalApplied,
          advanceAmount,
          paymentDate,
          paymentMethod,
          account,
          allocations: savedAllocations
        };
      });

      return res.status(201).json(result);
    }

    // --- CASE B: Legacy Single Order Payment ---
    if (!referenceType || !referenceId || !branchId || !paymentMethod || !amount || !paymentDate) {
      throw badRequest("referenceType, referenceId, branchId, paymentMethod, amount and paymentDate are required");
    }
    if (!["sale", "purchase"].includes(referenceType)) {
      throw badRequest("referenceType must be sale or purchase");
    }
    if (Number(amount) <= 0) {
      throw badRequest("Payment amount must be greater than zero");
    }

    const legacyResult = await withTransaction(async (connection) => {
      const isSale = referenceType === "sale";
      const ledgerTable = isSale ? "receivables" : "payables";
      const orderTable = isSale ? "sale_orders" : "purchase_orders";
      const dir = isSale ? "in" : "out";

      const [entries] = await connection.execute(
        `SELECT * FROM ${ledgerTable}
         WHERE ${isSale ? "sale_order_id" : "purchase_order_id"} = ?
         FOR UPDATE`,
        [referenceId]
      );

      if (!entries.length) {
        throw badRequest(`No ${ledgerTable} entry found for this order`);
      }

      const ledger = entries[0];
      await assertBranchAccess(req.user, ledger.branch_id, connection);
      if (Number(branchId) !== Number(ledger.branch_id)) {
        throw badRequest("Payment branch does not match the referenced order");
      }

      if (idempotencyKey) {
        const [existingPayments] = await connection.execute(
          `SELECT id FROM payments WHERE created_by = ? AND idempotency_key = ? LIMIT 1`,
          [req.user.id, idempotencyKey]
        );
        if (existingPayments.length) {
          return {
            paidAmount: Number(ledger.paid_amount),
            balanceAmount: Number(ledger.balance_amount),
            status: ledger.status,
            duplicate: true
          };
        }
      }

      const nextPaid = Number(ledger.paid_amount) + Number(amount);
      const nextBalance = Number(ledger.total_amount) - nextPaid;
      if (nextBalance < 0) {
        throw badRequest("Payment is greater than pending balance");
      }
      const status = nextBalance <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";

      const paymentNumber = await generatePaymentNumber(connection, dir, paymentDate);

      const [pRes] = await connection.execute(
        `INSERT INTO payments
        (payment_number, reference_type, reference_id, direction, branch_id, party_id, payment_method, account, amount, applied_amount, advance_amount, payment_date, idempotency_key, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        [
          paymentNumber,
          referenceType,
          referenceId,
          dir,
          ledger.branch_id,
          ledger.party_id || null,
          paymentMethod,
          account,
          amount,
          amount,
          paymentDate,
          idempotencyKey,
          notes || null,
          req.user.id
        ]
      );

      // Create one allocation record
      const [orderRow] = await connection.execute(
        `SELECT invoice_number FROM ${orderTable} WHERE id = ?`,
        [referenceId]
      );
      const invoiceNum = orderRow[0]?.invoice_number || `${referenceType} #${referenceId}`;

      await connection.execute(
        `INSERT INTO payment_allocations
         (payment_id, reference_type, reference_id, reference_number, applied_amount)
         VALUES (?, ?, ?, ?, ?)`,
        [pRes.insertId, referenceType, referenceId, invoiceNum, amount]
      );

      await connection.execute(
        `UPDATE ${ledgerTable}
         SET paid_amount = ?, balance_amount = ?, status = ?
         WHERE id = ?`,
        [nextPaid, nextBalance, status, ledger.id]
      );

      await connection.execute(
        `UPDATE ${orderTable}
         SET paid_amount = ?, balance_amount = ?
         WHERE id = ?`,
        [nextPaid, nextBalance, referenceId]
      );

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "create_payment",
        entityType: referenceType,
        entityId: referenceId,
        details: { amount, paymentMethod }
      });

      return { paidAmount: nextPaid, balanceAmount: nextBalance, status, paymentNumber };
    });

    res.status(201).json(legacyResult);
  })
);


// GET: Voucher list with search, filters, paging and visible count
paymentsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const canView =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "invoices", "view") ||
      hasPermission(req.user, "invoices", "payment") ||
      hasPermission(req.user, "parties", "view");
    if (!canView) throw forbidden("You do not have permission to view payment vouchers");

    const { search = "", direction, partyId, paymentMethod, account, status, dateFrom, dateTo } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
    const where = ["b.business_id = :businessId"];
    const params = { businessId: req.user.business_id };
    if (search) {
      where.push("(p.payment_number LIKE :search OR pt.name LIKE :search OR pt.phone LIKE :search OR p.reference_number LIKE :search)");
      params.search = `%${search}%`;
    }
    if (direction) { where.push("p.direction = :direction"); params.direction = direction; }
    if (partyId) { where.push("p.party_id = :partyId"); params.partyId = Number(partyId); }
    if (paymentMethod) { where.push("p.payment_method = :paymentMethod"); params.paymentMethod = paymentMethod; }
    if (account) { where.push("COALESCE(p.account, p.payment_method) = :account"); params.account = account; }
    if (status) { where.push("COALESCE(p.status, 'posted') = :status"); params.status = status; }
    if (dateFrom) { where.push("p.payment_date >= :dateFrom"); params.dateFrom = dateFrom; }
    if (dateTo) { where.push("p.payment_date <= :dateTo"); params.dateTo = dateTo; }
    if (!isBusinessAdmin(req.user) && req.user.branch_id) {
      where.push("p.branch_id = :branchId");
      params.branchId = req.user.branch_id;
    }
    const whereSql = where.join(" AND ");
    const [countRow] = await query(
      `SELECT COUNT(*) AS total FROM payments p
       JOIN branches b ON b.id = p.branch_id
       LEFT JOIN parties pt ON pt.id = p.party_id
       WHERE ${whereSql}`,
      params
    );
    const rows = await query(
      `SELECT p.id, p.payment_number, p.direction, p.voucher_kind, p.status, p.party_id,
              pt.name AS party_name, pt.phone AS party_phone, p.branch_id, b.name AS branch_name,
              p.payment_date, p.amount, p.applied_amount, p.advance_amount,
              p.payment_method, p.account, p.reference_number
       FROM payments p
       JOIN branches b ON b.id = p.branch_id
       LEFT JOIN parties pt ON pt.id = p.party_id
       WHERE ${whereSql}
       ORDER BY p.payment_date DESC, p.id DESC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params
    );
    res.json({
      total: Number(countRow?.total || 0),
      page,
      pageSize,
      vouchers: rows.map((r) => ({
        id: r.id,
        paymentNumber: r.payment_number || `PAY-${r.id}`,
        direction: r.direction,
        voucherKind: r.voucher_kind || "payment",
        status: r.status || "posted",
        partyId: r.party_id,
        partyName: r.party_name || "",
        partyPhone: r.party_phone || "",
        branchId: r.branch_id,
        branchName: r.branch_name || "",
        paymentDate: dateValue(r.payment_date) || "",
        amount: round2(r.amount),
        appliedAmount: round2(r.applied_amount || 0),
        advanceAmount: round2(r.advance_amount || 0),
        paymentMethod: r.payment_method,
        account: r.account || r.payment_method,
        referenceNumber: r.reference_number || ""
      }))
    });
  })
);

// POST: Mark a bill Disputed/Hold with a mandatory reason
paymentsRouter.post(
  "/disputes",
  asyncHandler(async (req, res) => {
    const { partyId, referenceType, referenceId, referenceNumber, reason, branchId } = req.body;
    const canMark =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "invoices", "payment") ||
      hasPermission(req.user, "parties", "edit") ||
      hasPermission(req.user, "parties", "create");
    if (!canMark) throw forbidden("You do not have permission to mark bills disputed");
    if (!partyId || !referenceType) throw badRequest("partyId and referenceType are required");
    if (!reason || !String(reason).trim()) throw badRequest("Dispute reason is required");

    const [party] = await query(
      `SELECT * FROM parties WHERE id = :partyId AND business_id = :businessId`,
      { partyId, businessId: req.user.business_id }
    );
    if (!party) throw badRequest("Party not found");
    const effectiveBranchId = isSingleBranchStaff(req.user) ? req.user.branch_id : (branchId || party.branch_id || req.user.branch_id);
    if (effectiveBranchId) await assertBranchAccess(req.user, effectiveBranchId);

    const [existing] = await query(
      `SELECT id FROM bill_disputes
       WHERE business_id = ? AND party_id = ? AND reference_type = ?
         AND (reference_id <=> ?) AND status = 'active' LIMIT 1`,
      [req.user.business_id, partyId, referenceType, referenceId ? Number(referenceId) : null]
    );
    if (existing) throw badRequest("This bill is already Disputed/Hold");

    const result = await withTransaction(async (connection) => {
      const [ins] = await connection.execute(
        `INSERT INTO bill_disputes
         (business_id, branch_id, party_id, reference_type, reference_id, reference_number, reason, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [req.user.business_id, effectiveBranchId || null, partyId, referenceType,
         referenceId ? Number(referenceId) : null, referenceNumber || null, String(reason).trim(), req.user.id]
      );
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "mark_bill_disputed",
        entityType: referenceType,
        entityId: referenceId || partyId,
        details: { partyId, referenceNumber, reason: String(reason).trim() }
      });
      return { id: ins.insertId };
    });
    res.status(201).json({ id: result.id, disputed: true, reason: String(reason).trim() });
  })
);

// POST: Clear a dispute with a mandatory reason
paymentsRouter.post(
  "/disputes/:id/clear",
  asyncHandler(async (req, res) => {
    const reason = req.body?.reason ? String(req.body.reason).trim() : "";
    if (!reason) throw badRequest("Clearing a dispute requires a reason");
    const canClear =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "invoices", "payment") ||
      hasPermission(req.user, "parties", "edit");
    if (!canClear) throw forbidden("You do not have permission to clear disputes");

    const [dispute] = await query(
      `SELECT * FROM bill_disputes WHERE id = ? AND business_id = ?`,
      [req.params.id, req.user.business_id]
    );
    if (!dispute) throw badRequest("Dispute not found");
    if (dispute.status !== "active") throw badRequest("This dispute is already cleared");
    if (dispute.branch_id) await assertBranchAccess(req.user, dispute.branch_id);

    await withTransaction(async (connection) => {
      await connection.execute(
        `UPDATE bill_disputes
         SET status = 'cleared', cleared_by = ?, cleared_reason = ?, cleared_at = NOW()
         WHERE id = ?`,
        [req.user.id, reason, dispute.id]
      );
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "clear_bill_dispute",
        entityType: dispute.reference_type,
        entityId: dispute.reference_id || dispute.party_id,
        details: { disputeId: dispute.id, reason }
      });
    });
    res.json({ id: dispute.id, disputed: false });
  })
);

// POST: Apply an existing party advance to open bills (no cash/bank entry)
paymentsRouter.post(
  "/apply-advance",
  asyncHandler(async (req, res) => {
    const { partyId, direction, amount, paymentDate, branchId, allocations, notes } = req.body;
    const idempotencyKey = (req.headers["idempotency-key"] || req.body.idempotencyKey || "").toString().trim() || null;
    const canApply =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "invoices", "payment") ||
      hasPermission(req.user, "parties", "create");
    if (!canApply) throw forbidden("You do not have permission to apply advance");
    if (!partyId) throw badRequest("Party is required");
    if (!direction || !["in", "out"].includes(direction)) throw badRequest("Direction must be 'in' or 'out'");
    const applyAmount = round2(amount);
    if (!(applyAmount > 0)) throw badRequest("Amount must be greater than zero");
    if (!isWholeRupees(applyAmount)) throw badRequest("Amount must be in whole rupees");
    const date = paymentDate || todayString();
    if (String(date).slice(0, 10) > todayString()) throw badRequest("Payment date cannot be in the future");

    const allocList = (Array.isArray(allocations) ? allocations : []).filter(
      (a) => round2(a.appliedAmount ?? a.amount ?? 0) > 0
    );
    const totalApplied = round2(allocList.reduce((s, a) => s + round2(a.appliedAmount ?? a.amount ?? 0), 0));
    if (totalApplied !== applyAmount) {
      throw badRequest(`Allocations (${totalApplied}) must equal the advance amount being applied (${applyAmount})`);
    }

    const [party] = await query(
      `SELECT * FROM parties WHERE id = :partyId AND business_id = :businessId`,
      { partyId, businessId: req.user.business_id }
    );
    if (!party) throw badRequest("Party not found");
    const effectiveBranchId = isSingleBranchStaff(req.user) ? req.user.branch_id : (branchId || party.branch_id || req.user.branch_id);
    await assertBranchAccess(req.user, effectiveBranchId);

    const result = await withTransaction(async (connection) => {
      if (idempotencyKey) {
        const [existing] = await connection.execute(
          `SELECT id, payment_number FROM payments WHERE created_by = ? AND idempotency_key = ? LIMIT 1`,
          [req.user.id, idempotencyKey]
        );
        if (existing.length) {
          return { id: existing[0].id, paymentNumber: existing[0].payment_number, duplicate: true };
        }
      }
      const [pRow] = await connection.execute(
        `SELECT advance_balance FROM parties WHERE id = ? AND business_id = ? FOR UPDATE`,
        [partyId, req.user.business_id]
      );
      const advanceBalance = round2(pRow[0]?.advance_balance || 0);
      if (applyAmount > advanceBalance) {
        throw badRequest(`Advance balance is Rs ${advanceBalance}; cannot apply Rs ${applyAmount}`);
      }

      const paymentNumber = await generatePaymentNumber(connection, direction, date);
      const [payResult] = await connection.execute(
        `INSERT INTO payments
         (payment_number, reference_type, reference_id, direction, branch_id, party_id,
          payment_method, account, amount, applied_amount, advance_amount, voucher_kind,
          payment_date, idempotency_key, notes, created_by)
         VALUES (?, 'party', ?, ?, ?, ?, 'advance', 'advance', ?, ?, 0, 'advance_application', ?, ?, ?, ?)`,
        [paymentNumber, partyId, direction, effectiveBranchId, partyId,
         applyAmount, totalApplied, date, idempotencyKey, notes || null, req.user.id]
      );
      const paymentId = payResult.insertId;
      const savedAllocations = [];

      for (const item of allocList) {
        const appliedVal = round2(item.appliedAmount ?? item.amount ?? 0);
        const refType = item.referenceType;
        const refId = item.referenceId ? Number(item.referenceId) : null;
        let refNumber = item.referenceNumber || "";
        let balanceBefore = null;
        let balanceAfter = null;

        const [disputeRows] = await connection.execute(
          `SELECT id, reason FROM bill_disputes
           WHERE business_id = ? AND party_id = ? AND reference_type = ?
             AND (reference_id <=> ?) AND status = 'active' LIMIT 1`,
          [req.user.business_id, partyId, refType, refId]
        ).catch(() => [[]]);
        if (disputeRows.length) {
          throw badRequest(`${refNumber || refType} — this bill is Disputed/Hold and cannot be allocated until the dispute is cleared`);
        }

        if (refType === "opening_balance") {
          const [obRow] = await connection.execute(
            `SELECT opening_balance, opening_balance_paid FROM parties WHERE id = ? FOR UPDATE`,
            [partyId]
          );
          const obDue = round2(Math.max(0, Number(obRow[0].opening_balance || 0) - Number(obRow[0].opening_balance_paid || 0)));
          if (appliedVal > obDue) throw badRequest(`Opening Balance — applied amount (${appliedVal}) cannot be more than its balance of ${obDue}`);
          balanceBefore = obDue;
          balanceAfter = round2(obDue - appliedVal);
          await connection.execute(
            `UPDATE parties SET opening_balance_paid = COALESCE(opening_balance_paid, 0) + ? WHERE id = ?`,
            [appliedVal, partyId]
          );
          refNumber = "Opening Balance";
        } else if (refType === "sale" || refType === "purchase") {
          const isSale = refType === "sale";
          if (isSale && direction !== "in") throw badRequest("Sales can only be allocated in a customer receipt");
          if (!isSale && direction !== "out") throw badRequest("Purchases can only be allocated in a supplier payment");
          const orderTable = isSale ? "sale_orders" : "purchase_orders";
          const ledgerTable = isSale ? "receivables" : "payables";
          const partyCol = isSale ? "customer_id" : "vendor_id";
          const [rows] = await connection.execute(
            `SELECT o.id, o.${partyCol} AS party_id, o.invoice_number, o.total_amount, o.paid_amount, o.balance_amount
             FROM ${orderTable} o JOIN branches b ON b.id = o.branch_id
             WHERE o.id = ? AND b.business_id = ? AND COALESCE(o.is_deleted, 0) = 0 FOR UPDATE`,
            [refId, req.user.business_id]
          );
          if (!rows.length) throw badRequest(`${refType} #${refId} not found or is voided`);
          const order = rows[0];
          if (Number(order.party_id) !== Number(partyId)) throw badRequest(`${order.invoice_number} does not belong to this party`);
          const curBal = round2(order.balance_amount || 0);
          refNumber = order.invoice_number || `${refType} #${refId}`;
          if (appliedVal > curBal) throw badRequest(`${refNumber} — applied amount (${appliedVal}) cannot be more than its balance of ${curBal}`);
          const nextPaid = round2(Number(order.paid_amount || 0) + appliedVal);
          const nextBal = round2(Math.max(0, Number(order.total_amount || 0) - nextPaid));
          const newStatus = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";
          balanceBefore = curBal;
          balanceAfter = nextBal;
          await connection.execute(`UPDATE ${orderTable} SET paid_amount = ?, balance_amount = ? WHERE id = ?`, [nextPaid, nextBal, refId]);
          await connection.execute(
            `UPDATE ${ledgerTable} SET paid_amount = ?, balance_amount = ?, status = ? WHERE ${isSale ? "sale_order_id" : "purchase_order_id"} = ?`,
            [nextPaid, nextBal, newStatus, refId]
          );
        } else {
          throw badRequest(`Unknown allocation reference type: ${refType}`);
        }

        await connection.execute(
          `INSERT INTO payment_allocations
           (payment_id, reference_type, reference_id, reference_number, applied_amount, balance_before, balance_after)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [paymentId, refType, refId, refNumber, appliedVal, balanceBefore, balanceAfter]
        );
        savedAllocations.push({ referenceType: refType, referenceId: refId, referenceNumber: refNumber, appliedAmount: appliedVal, balanceBefore, balanceAfter });
      }

      // Reduce party advance and mark source vouchers' advance as applied (FIFO)
      await connection.execute(
        `UPDATE parties SET advance_balance = GREATEST(0, ROUND(COALESCE(advance_balance, 0) - ?, 2)) WHERE id = ?`,
        [applyAmount, partyId]
      );
      let remainingToMark = applyAmount;
      const [sources] = await connection.execute(
        `SELECT id, advance_amount, advance_applied_amount FROM payments
         WHERE party_id = ? AND advance_amount > COALESCE(advance_applied_amount, 0)
           AND COALESCE(status, 'posted') = 'posted' AND COALESCE(voucher_kind, 'payment') = 'payment'
         ORDER BY payment_date ASC, id ASC FOR UPDATE`,
        [partyId]
      );
      for (const src of sources) {
        if (remainingToMark <= 0) break;
        const available = round2(Number(src.advance_amount) - Number(src.advance_applied_amount || 0));
        const mark = round2(Math.min(available, remainingToMark));
        await connection.execute(
          `UPDATE payments SET advance_applied_amount = COALESCE(advance_applied_amount, 0) + ? WHERE id = ?`,
          [mark, src.id]
        );
        remainingToMark = round2(remainingToMark - mark);
      }

      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "apply_advance",
        entityType: "payment",
        entityId: paymentId,
        details: { paymentNumber, partyId, direction, amount: applyAmount, allocationsCount: savedAllocations.length }
      });
      return { id: paymentId, paymentNumber, partyId, direction, amount: applyAmount, appliedAmount: totalApplied, advanceAmount: 0, voucherKind: "advance_application", allocations: savedAllocations };
    });
    res.status(201).json(result);
  })
);

// Reverse a voucher: original stays visible as Reversed with allocations
// intact; every bill, advance and derived ledger/cash effect is restored.
async function reversePaymentVoucher(req, paymentId, reason) {
  return withTransaction(async (connection) => {
    const [payRows] = await connection.execute(
      `SELECT p.* FROM payments p
       LEFT JOIN branches b ON b.id = p.branch_id
       WHERE p.id = ? AND (p.branch_id IS NULL OR b.business_id = ?)
       FOR UPDATE`,
      [paymentId, req.user.business_id]
    );
    if (!payRows.length) throw badRequest("Payment record not found");
    const payment = payRows[0];
    if ((payment.status || "posted") === "reversed") {
      throw badRequest(`${payment.payment_number || paymentId} is already reversed`);
    }
    if (payment.branch_id) await assertBranchAccess(req.user, payment.branch_id, connection);

    const advanceVal = round2(payment.advance_amount || 0);
    const advanceApplied = round2(payment.advance_applied_amount || 0);
    if (advanceApplied > 0) {
      throw badRequest(
        `Rs ${advanceApplied} of this voucher's advance has already been applied to a bill. Reverse that advance application first, then reverse ${payment.payment_number || "this voucher"}`
      );
    }

    const [allocations] = await connection.execute(
      `SELECT * FROM payment_allocations WHERE payment_id = ? ORDER BY id ASC`,
      [paymentId]
    );
    for (const alloc of allocations) {
      const appliedVal = round2(alloc.applied_amount || 0);
      if (appliedVal <= 0) continue;
      if (alloc.reference_type === "opening_balance") {
        if (payment.party_id) {
          await connection.execute(
            `UPDATE parties SET opening_balance_paid = GREATEST(0, ROUND(COALESCE(opening_balance_paid, 0) - ?, 2)) WHERE id = ?`,
            [appliedVal, payment.party_id]
          );
        }
      } else if ((alloc.reference_type === "sale" || alloc.reference_type === "purchase") && alloc.reference_id) {
        const isSale = alloc.reference_type === "sale";
        const orderTable = isSale ? "sale_orders" : "purchase_orders";
        const ledgerTable = isSale ? "receivables" : "payables";
        const [rows] = await connection.execute(
          `SELECT id, total_amount, paid_amount, balance_amount FROM ${orderTable} WHERE id = ? FOR UPDATE`,
          [alloc.reference_id]
        );
        if (rows.length) {
          const order = rows[0];
          const nextPaid = round2(Math.max(0, Number(order.paid_amount || 0) - appliedVal));
          const nextBal = round2(Math.min(Number(order.total_amount || 0), Number(order.balance_amount || 0) + appliedVal));
          const status = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";
          await connection.execute(`UPDATE ${orderTable} SET paid_amount = ?, balance_amount = ? WHERE id = ?`, [nextPaid, nextBal, alloc.reference_id]);
          await connection.execute(
            `UPDATE ${ledgerTable} SET paid_amount = ?, balance_amount = ?, status = ? WHERE ${isSale ? "sale_order_id" : "purchase_order_id"} = ?`,
            [nextPaid, nextBal, status, alloc.reference_id]
          );
        }
      }
    }

    if (payment.voucher_kind === "advance_application") {
      // Restore the advance balance and un-mark source vouchers (newest first)
      const amount = round2(payment.amount || 0);
      if (payment.party_id) {
        await connection.execute(
          `UPDATE parties SET advance_balance = COALESCE(advance_balance, 0) + ? WHERE id = ?`,
          [amount, payment.party_id]
        );
        let remaining = amount;
        const [sources] = await connection.execute(
          `SELECT id, advance_applied_amount FROM payments
           WHERE party_id = ? AND COALESCE(advance_applied_amount, 0) > 0
           ORDER BY payment_date DESC, id DESC FOR UPDATE`,
          [payment.party_id]
        );
        for (const src of sources) {
          if (remaining <= 0) break;
          const unmark = round2(Math.min(Number(src.advance_applied_amount || 0), remaining));
          await connection.execute(
            `UPDATE payments SET advance_applied_amount = GREATEST(0, COALESCE(advance_applied_amount, 0) - ?) WHERE id = ?`,
            [unmark, src.id]
          );
          remaining = round2(remaining - unmark);
        }
      }
    } else if (advanceVal > 0 && payment.party_id) {
      await connection.execute(
        `UPDATE parties SET advance_balance = GREATEST(0, ROUND(COALESCE(advance_balance, 0) - ?, 2)) WHERE id = ?`,
        [advanceVal, payment.party_id]
      );
    }

    await connection.execute(
      `UPDATE payments
       SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversal_reason = ?
       WHERE id = ?`,
      [req.user.id, reason, paymentId]
    );
    await createAuditLog(connection, {
      userId: req.user.id,
      actionType: "reverse_payment",
      entityType: "payment",
      entityId: paymentId,
      details: {
        paymentNumber: payment.payment_number,
        amount: payment.amount,
        partyId: payment.party_id,
        direction: payment.direction,
        allocationsRestored: allocations.length,
        reason
      }
    });
    return {
      success: true,
      id: Number(paymentId),
      paymentNumber: payment.payment_number,
      status: "reversed",
      allocationsRestored: allocations.length,
      message: "Payment reversed; all allocations restored"
    };
  });
}

function canReversePayment(user) {
  return (
    isBusinessAdmin(user) ||
    hasPermission(user, "invoices", "delete") ||
    hasPermission(user, "parties", "delete") ||
    hasPermission(user, "sales", "delete") ||
    hasPermission(user, "purchases", "delete") ||
    hasPermission(user, "cash_register", "delete")
  );
}

// POST: Reverse a voucher with a mandatory reason
paymentsRouter.post(
  "/:id/reverse",
  asyncHandler(async (req, res) => {
    const reason = req.body?.reason ? String(req.body.reason).trim() : "";
    if (!reason) throw badRequest("Reversal reason is required");
    if (!canReversePayment(req.user)) {
      throw forbidden("Permission denied: You do not have permission to reverse payment records");
    }
    const result = await reversePaymentVoucher(req, req.params.id, reason);
    res.json(result);
  })
);

// GET: Single payment detail view with full header & allocation breakdown
paymentsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const paymentId = req.params.id;
    const [payment] = await query(
      `SELECT p.*,
              pt.name AS party_name, pt.party_type, pt.phone AS party_phone,
              b.name AS branch_name,
              u.full_name AS created_by_name
       FROM payments p
       LEFT JOIN parties pt ON pt.id = p.party_id
       LEFT JOIN branches b ON b.id = p.branch_id
       LEFT JOIN users u ON u.id = p.created_by
       WHERE p.id = :id AND (p.branch_id IS NULL OR b.business_id = :businessId)
       LIMIT 1`,
      { id: paymentId, businessId: req.user.business_id }
    );
    if (!payment) {
      throw badRequest("Payment record not found");
    }
    if (payment.branch_id) {
      await assertBranchAccess(req.user, payment.branch_id);
    }

    const rawAllocs = await query(
      `SELECT pa.*
       FROM payment_allocations pa
       WHERE pa.payment_id = :id
       ORDER BY pa.id ASC`,
      { id: paymentId }
    );

    const allocations = [];
    for (const a of rawAllocs) {
      let currentTotal = 0;
      let currentPaid = 0;
      let currentBalance = 0;
      let txDate = "";

      if (a.reference_type === "sale" && a.reference_id) {
        const [so] = await query(
          `SELECT total_amount, paid_amount, balance_amount, sale_date FROM sale_orders WHERE id = ?`,
          [a.reference_id]
        );
        if (so) {
          currentTotal = round2(so.total_amount);
          currentPaid = round2(so.paid_amount);
          currentBalance = round2(so.balance_amount);
          txDate = dateValue(so.sale_date) || "";
        }
      } else if (a.reference_type === "purchase" && a.reference_id) {
        const [po] = await query(
          `SELECT total_amount, paid_amount, balance_amount, purchase_date FROM purchase_orders WHERE id = ?`,
          [a.reference_id]
        );
        if (po) {
          currentTotal = round2(po.total_amount);
          currentPaid = round2(po.paid_amount);
          currentBalance = round2(po.balance_amount);
          txDate = dateValue(po.purchase_date) || "";
        }
      } else if (a.reference_type === "opening_balance" && payment.party_id) {
        const [pt] = await query(
          `SELECT opening_balance, opening_balance_paid, opening_balance_date FROM parties WHERE id = ?`,
          [payment.party_id]
        );
        if (pt) {
          currentTotal = round2(pt.opening_balance);
          currentPaid = round2(pt.opening_balance_paid);
          currentBalance = round2(Math.max(0, currentTotal - currentPaid));
          txDate = dateValue(pt.opening_balance_date) || "";
        }
      }

      const appliedAmt = round2(a.applied_amount);
      allocations.push({
        id: a.id,
        referenceType: a.reference_type,
        referenceId: a.reference_id,
        referenceNumber: a.reference_number || (a.reference_type === "opening_balance" ? "Opening Balance" : `#${a.reference_id}`),
        transactionDate: txDate,
        totalAmount: currentTotal,
        appliedAmount: appliedAmt,
        balanceBefore: a.balance_before != null ? round2(a.balance_before) : round2(currentBalance + appliedAmt),
        balanceAfter: a.balance_after != null ? round2(a.balance_after) : currentBalance,
        statusAfter: currentBalance <= 0 ? "Paid" : currentPaid > 0 ? "Partially Paid" : "Unpaid"
      });
    }

    const partyBalance = await getPartyBalance(payment.party_id, req.user.business_id);
    res.json({
      id: payment.id,
      paymentNumber: payment.payment_number || `PAY-${payment.id}`,
      direction: payment.direction,
      partyId: payment.party_id,
      partyName: payment.party_name || "N/A",
      partyType: payment.party_type || "customer",
      partyPhone: payment.party_phone || "",
      branchId: payment.branch_id,
      branchName: payment.branch_name || "Main Branch",
      paymentDate: dateValue(payment.payment_date) || "",
      amount: round2(payment.amount),
      appliedAmount: round2(payment.applied_amount || payment.amount),
      advanceAmount: round2(payment.advance_amount || 0),
      account: payment.account || payment.payment_method || "cash",
      paymentMethod: payment.payment_method || "cash",
      referenceNumber: payment.reference_number || "",
      status: payment.status || "posted",
      voucherKind: payment.voucher_kind || "payment",
      reversalReason: payment.reversal_reason || "",
      reversedAt: payment.reversed_at || null,
      notes: payment.notes || "",
      createdByName: payment.created_by_name || "System",
      createdAt: payment.created_at,
      allocations,
      partyBalance,
      party_balance: partyBalance
    });
  })
);

// DELETE: legacy route kept for existing screens; now reverses the voucher
// and retains it for audit instead of hard-deleting it.
paymentsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    if (!canReversePayment(req.user)) {
      throw forbidden("Permission denied: You do not have permission to reverse payment records");
    }
    const reason = req.body?.reason ? String(req.body.reason).trim() : "Reversed from payment detail";
    const result = await reversePaymentVoucher(req, req.params.id, reason);
    res.json(result);
  })
);

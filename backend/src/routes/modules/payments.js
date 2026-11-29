import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { badRequest } from "../../utils/http.js";
import { withTransaction, query } from "../../db/pool.js";
import { assertBranchAccess, isBusinessAdmin, hasPermission } from "../../middleware/auth.js";
import { createAuditLog } from "../../services/audit.js";

export const paymentsRouter = Router();

// GET open transactions for a party (FIFO order: oldest first, with Opening Balance first)
paymentsRouter.get(
  "/party/:partyId/open-transactions",
  asyncHandler(async (req, res) => {
    const { partyId } = req.params;
    const { direction } = req.query; // 'in' (customer receivable) or 'out' (vendor payable)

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
    const obTotal = Number(party.opening_balance || 0);
    const obPaid = Number(party.opening_balance_paid || 0);
    const obDue = Math.max(0, obTotal - obPaid);
    const obType = party.opening_balance_type || (party.party_type === "vendor" ? "payable" : "receivable");

    const obDirection = obType === "payable" ? "out" : "in";
    if (obTotal > 0 && obDue > 0 && obDirection === dir) {
      openTransactions.push({
        id: "opening_balance",
        type: "opening_balance",
        referenceType: "opening_balance",
        referenceId: null,
        transactionNumber: "Opening Balance",
        date: party.opening_balance_date ? String(party.opening_balance_date).slice(0, 10) : String(party.created_at).slice(0, 10),
        totalAmount: obTotal,
        alreadyPaid: obPaid,
        balanceDue: obDue
      });
    }

    // 2. Open Credit Transactions (oldest first: date ASC, invoice_number ASC, id ASC)
    if (dir === "in") {
      // Customer credit sales
      const sales = await query(
        `SELECT so.id, so.invoice_number, so.sale_date, so.total_amount, so.paid_amount, so.balance_amount, so.branch_id
         FROM sale_orders so
         WHERE so.customer_id = :partyId
           AND so.balance_amount > 0
         ORDER BY so.sale_date ASC, so.invoice_number ASC, so.id ASC`,
        { partyId }
      );

      for (const s of sales) {
        openTransactions.push({
          id: `sale-${s.id}`,
          type: "sale",
          referenceType: "sale",
          referenceId: s.id,
          transactionNumber: s.invoice_number || `Sale #${s.id}`,
          date: s.sale_date ? String(s.sale_date).slice(0, 10) : "",
          totalAmount: Number(s.total_amount || 0),
          alreadyPaid: Number(s.paid_amount || 0),
          balanceDue: Number(s.balance_amount || 0)
        });
      }
    } else {
      // Vendor credit purchases
      const purchases = await query(
        `SELECT po.id, po.invoice_number, po.purchase_date, po.total_amount, po.paid_amount, po.balance_amount, po.branch_id
         FROM purchase_orders po
         WHERE po.vendor_id = :partyId
           AND po.balance_amount > 0
         ORDER BY po.purchase_date ASC, po.invoice_number ASC, po.id ASC`,
        { partyId }
      );

      for (const p of purchases) {
        openTransactions.push({
          id: `purchase-${p.id}`,
          type: "purchase",
          referenceType: "purchase",
          referenceId: p.id,
          transactionNumber: p.invoice_number || `Purchase #${p.id}`,
          date: p.purchase_date ? String(p.purchase_date).slice(0, 10) : "",
          totalAmount: Number(p.total_amount || 0),
          alreadyPaid: Number(p.paid_amount || 0),
          balanceDue: Number(p.balance_amount || 0)
        });
      }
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
        advanceBalance: Number(party.advance_balance || 0)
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
      paymentMethod = "cash",
      account,
      notes,
      branchId,
      allocations,
      // Legacy single order fields:
      referenceType,
      referenceId
    } = req.body;

    const idempotencyKey = (req.headers["idempotency-key"] || req.body.idempotencyKey || "").toString().trim() || null;

    // Check user permission (parties, sales, purchases, or cash_register create)
    const canRecord =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "parties", "create") ||
      hasPermission(req.user, "sales", "create") ||
      hasPermission(req.user, "purchases", "create") ||
      hasPermission(req.user, "cash_register", "create");

    if (!canRecord) {
      throw badRequest("Permission denied: You do not have permission to record payments");
    }

    // --- CASE A: Party Payment with Allocations ---
    if (partyId || Array.isArray(allocations)) {
      if (!partyId) {
        throw badRequest("Party is required for payment");
      }
      const paymentAmount = Number(amount);
      if (isNaN(paymentAmount) || paymentAmount <= 0) {
        throw badRequest("Payment amount must be greater than zero");
      }
      if (!paymentDate) {
        throw badRequest("Payment date is required");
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

      const effectiveBranchId = branchId || party.branch_id || req.user.branch_id;
      if (effectiveBranchId) {
        await assertBranchAccess(req.user, effectiveBranchId);
      }

      const allocList = Array.isArray(allocations) ? allocations : [];
      let totalApplied = 0;

      // Pre-validation of allocations
      for (const item of allocList) {
        const itemApplied = Number(item.appliedAmount ?? item.amount ?? 0);
        if (itemApplied < 0) {
          throw badRequest("Negative applied amounts are not allowed");
        }
        totalApplied += itemApplied;
      }

      if (totalApplied > paymentAmount) {
        throw badRequest(
          `Total applied amount (${totalApplied.toLocaleString()}) cannot exceed the Payment Amount (${paymentAmount.toLocaleString()})`
        );
      }

      const advanceAmount = Math.max(0, paymentAmount - totalApplied);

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
        const prefix = direction === "in" ? "REC" : "PAY";
        const dateObj = new Date(paymentDate);
        const yymm = `${String(dateObj.getFullYear()).slice(-2)}${String(dateObj.getMonth() + 1).padStart(2, "0")}`;
        
        const [seqRow] = await connection.execute(
          `SELECT COUNT(*) AS count FROM payments WHERE payment_number LIKE ?`,
          [`${prefix}-${yymm}-%`]
        );
        const nextSeq = Number(seqRow[0]?.count || 0) + 1;
        const paymentNumber = `${prefix}-${yymm}-${String(nextSeq).padStart(4, "0")}`;

        // 1. Insert payment record (full payment amount recorded once)
        const [payResult] = await connection.execute(
          `INSERT INTO payments
           (payment_number, reference_type, reference_id, direction, branch_id, party_id,
            payment_method, account, amount, applied_amount, advance_amount, payment_date,
            idempotency_key, notes, created_by)
           VALUES (?, 'party', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            paymentNumber,
            partyId,
            direction,
            effectiveBranchId || req.user.branch_id || 1,
            partyId,
            paymentMethod,
            account || paymentMethod,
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
          const appliedVal = Number(item.appliedAmount ?? item.amount ?? 0);
          if (appliedVal <= 0) continue;

          const refType = item.referenceType;
          const refId = item.referenceId ? Number(item.referenceId) : null;
          let refNumber = item.referenceNumber || "";

          if (refType === "opening_balance") {
            const [pRow] = await connection.execute(
              `SELECT opening_balance, opening_balance_paid FROM parties WHERE id = ? FOR UPDATE`,
              [partyId]
            );
            if (!pRow.length) throw badRequest("Party not found for opening balance allocation");
            const obTotal = Number(pRow[0].opening_balance || 0);
            const obPaid = Number(pRow[0].opening_balance_paid || 0);
            const obDue = Math.max(0, obTotal - obPaid);

            if (appliedVal > obDue) {
              throw badRequest(`Opening Balance — applied amount (${appliedVal}) cannot be more than its balance of ${obDue}`);
            }

            const nextObPaid = obPaid + appliedVal;
            await connection.execute(
              `UPDATE parties SET opening_balance_paid = ? WHERE id = ?`,
              [nextObPaid, partyId]
            );
            refNumber = "Opening Balance";
          } else if (refType === "sale") {
            const [soRow] = await connection.execute(
              `SELECT id, invoice_number, total_amount, paid_amount, balance_amount
               FROM sale_orders
               WHERE id = ? FOR UPDATE`,
              [refId]
            );
            if (!soRow.length) throw badRequest(`Sale #${refId} not found`);
            const sale = soRow[0];
            const curBal = Number(sale.balance_amount || 0);
            refNumber = sale.invoice_number || `Sale #${refId}`;

            if (appliedVal > curBal) {
              throw badRequest(`${refNumber} — applied amount (${appliedVal}) cannot be more than its balance of ${curBal}`);
            }

            const nextPaid = Number(sale.paid_amount || 0) + appliedVal;
            const nextBal = Math.max(0, Number(sale.total_amount || 0) - nextPaid);
            const newStatus = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";

            await connection.execute(
              `UPDATE sale_orders SET paid_amount = ?, balance_amount = ? WHERE id = ?`,
              [nextPaid, nextBal, refId]
            );

            await connection.execute(
              `UPDATE receivables SET paid_amount = ?, balance_amount = ?, status = ? WHERE sale_order_id = ?`,
              [nextPaid, nextBal, newStatus, refId]
            );
          } else if (refType === "purchase") {
            const [poRow] = await connection.execute(
              `SELECT id, invoice_number, total_amount, paid_amount, balance_amount
               FROM purchase_orders
               WHERE id = ? FOR UPDATE`,
              [refId]
            );
            if (!poRow.length) throw badRequest(`Purchase #${refId} not found`);
            const po = poRow[0];
            const curBal = Number(po.balance_amount || 0);
            refNumber = po.invoice_number || `Purchase #${refId}`;

            if (appliedVal > curBal) {
              throw badRequest(`${refNumber} — applied amount (${appliedVal}) cannot be more than its balance of ${curBal}`);
            }

            const nextPaid = Number(po.paid_amount || 0) + appliedVal;
            const nextBal = Math.max(0, Number(po.total_amount || 0) - nextPaid);
            const newStatus = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";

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
             (payment_id, reference_type, reference_id, reference_number, applied_amount)
             VALUES (?, ?, ?, ?, ?)`,
            [paymentId, refType, refId, refNumber, appliedVal]
          );

          savedAllocations.push({
            id: allocRes.insertId,
            referenceType: refType,
            referenceId: refId,
            referenceNumber: refNumber,
            appliedAmount: appliedVal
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
          account: account || paymentMethod,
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

      const prefix = dir === "in" ? "REC" : "PAY";
      const dateObj = new Date(paymentDate);
      const yymm = `${String(dateObj.getFullYear()).slice(-2)}${String(dateObj.getMonth() + 1).padStart(2, "0")}`;
      const [seqRow] = await connection.execute(
        `SELECT COUNT(*) AS count FROM payments WHERE payment_number LIKE ?`,
        [`${prefix}-${yymm}-%`]
      );
      const nextSeq = Number(seqRow[0]?.count || 0) + 1;
      const paymentNumber = `${prefix}-${yymm}-${String(nextSeq).padStart(4, "0")}`;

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
          account || paymentMethod,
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

// DELETE: Delete a payment and reverse all allocations atomically
paymentsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const paymentId = req.params.id;

    // Check user permission
    const canDelete =
      isBusinessAdmin(req.user) ||
      hasPermission(req.user, "parties", "delete") ||
      hasPermission(req.user, "sales", "delete") ||
      hasPermission(req.user, "purchases", "delete") ||
      hasPermission(req.user, "cash_register", "delete");

    if (!canDelete) {
      throw badRequest("Permission denied: You do not have permission to delete payment records");
    }

    const result = await withTransaction(async (connection) => {
      const [payRows] = await connection.execute(
        `SELECT * FROM payments WHERE id = ? FOR UPDATE`,
        [paymentId]
      );
      if (!payRows.length) {
        throw badRequest("Payment record not found");
      }
      const payment = payRows[0];

      if (payment.branch_id) {
        await assertBranchAccess(req.user, payment.branch_id, connection);
      }

      // Fetch allocations for this payment
      const [allocations] = await connection.execute(
        `SELECT * FROM payment_allocations WHERE payment_id = ?`,
        [paymentId]
      );

      if (allocations.length > 0) {
        // Reverse each allocation
        for (const alloc of allocations) {
          const appliedVal = Number(alloc.applied_amount || 0);
          if (appliedVal <= 0) continue;

          if (alloc.reference_type === "opening_balance") {
            if (payment.party_id) {
              await connection.execute(
                `UPDATE parties
                 SET opening_balance_paid = GREATEST(0, COALESCE(opening_balance_paid, 0) - ?)
                 WHERE id = ?`,
                [appliedVal, payment.party_id]
              );
            }
          } else if (alloc.reference_type === "sale" && alloc.reference_id) {
            const [soRow] = await connection.execute(
              `SELECT id, total_amount, paid_amount, balance_amount
               FROM sale_orders WHERE id = ? FOR UPDATE`,
              [alloc.reference_id]
            );
            if (soRow.length) {
              const so = soRow[0];
              const nextPaid = Math.max(0, Number(so.paid_amount || 0) - appliedVal);
              const nextBal = Math.min(Number(so.total_amount || 0), Number(so.balance_amount || 0) + appliedVal);
              const status = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";

              await connection.execute(
                `UPDATE sale_orders SET paid_amount = ?, balance_amount = ? WHERE id = ?`,
                [nextPaid, nextBal, alloc.reference_id]
              );
              await connection.execute(
                `UPDATE receivables SET paid_amount = ?, balance_amount = ?, status = ? WHERE sale_order_id = ?`,
                [nextPaid, nextBal, status, alloc.reference_id]
              );
            }
          } else if (alloc.reference_type === "purchase" && alloc.reference_id) {
            const [poRow] = await connection.execute(
              `SELECT id, total_amount, paid_amount, balance_amount
               FROM purchase_orders WHERE id = ? FOR UPDATE`,
              [alloc.reference_id]
            );
            if (poRow.length) {
              const po = poRow[0];
              const nextPaid = Math.max(0, Number(po.paid_amount || 0) - appliedVal);
              const nextBal = Math.min(Number(po.total_amount || 0), Number(po.balance_amount || 0) + appliedVal);
              const status = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";

              await connection.execute(
                `UPDATE purchase_orders SET paid_amount = ?, balance_amount = ? WHERE id = ?`,
                [nextPaid, nextBal, alloc.reference_id]
              );
              await connection.execute(
                `UPDATE payables SET paid_amount = ?, balance_amount = ?, status = ? WHERE purchase_order_id = ?`,
                [nextPaid, nextBal, status, alloc.reference_id]
              );
            }
          }
        }

        // Reverse advance amount on party
        const advanceVal = Number(payment.advance_amount || 0);
        if (advanceVal > 0 && payment.party_id) {
          await connection.execute(
            `UPDATE parties
             SET advance_balance = GREATEST(0, COALESCE(advance_balance, 0) - ?)
             WHERE id = ?`,
            [advanceVal, payment.party_id]
          );
        }

        // Delete allocations
        await connection.execute(
          `DELETE FROM payment_allocations WHERE payment_id = ?`,
          [paymentId]
        );
      } else {
        // Legacy single payment reversal
        const refType = payment.reference_type;
        const refId = payment.reference_id;
        const pAmount = Number(payment.amount || 0);

        if (refType === "sale" && refId) {
          const [soRow] = await connection.execute(
            `SELECT id, total_amount, paid_amount, balance_amount FROM sale_orders WHERE id = ? FOR UPDATE`,
            [refId]
          );
          if (soRow.length) {
            const so = soRow[0];
            const nextPaid = Math.max(0, Number(so.paid_amount || 0) - pAmount);
            const nextBal = Math.min(Number(so.total_amount || 0), Number(so.balance_amount || 0) + pAmount);
            const status = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";

            await connection.execute(`UPDATE sale_orders SET paid_amount = ?, balance_amount = ? WHERE id = ?`, [nextPaid, nextBal, refId]);
            await connection.execute(`UPDATE receivables SET paid_amount = ?, balance_amount = ?, status = ? WHERE sale_order_id = ?`, [nextPaid, nextBal, status, refId]);
          }
        } else if (refType === "purchase" && refId) {
          const [poRow] = await connection.execute(
            `SELECT id, total_amount, paid_amount, balance_amount FROM purchase_orders WHERE id = ? FOR UPDATE`,
            [refId]
          );
          if (poRow.length) {
            const po = poRow[0];
            const nextPaid = Math.max(0, Number(po.paid_amount || 0) - pAmount);
            const nextBal = Math.min(Number(po.total_amount || 0), Number(po.balance_amount || 0) + pAmount);
            const status = nextBal <= 0 ? "paid" : nextPaid > 0 ? "partial" : "pending";

            await connection.execute(`UPDATE purchase_orders SET paid_amount = ?, balance_amount = ? WHERE id = ?`, [nextPaid, nextBal, refId]);
            await connection.execute(`UPDATE payables SET paid_amount = ?, balance_amount = ?, status = ? WHERE purchase_order_id = ?`, [nextPaid, nextBal, status, refId]);
          }
        }
      }

      // Delete payment record
      await connection.execute(`DELETE FROM payments WHERE id = ?`, [paymentId]);

      // Audit Log
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "delete_payment",
        entityType: "payment",
        entityId: paymentId,
        details: {
          paymentNumber: payment.payment_number,
          amount: payment.amount,
          partyId: payment.party_id,
          direction: payment.direction
        }
      });

      return { success: true, message: "Payment deleted and reversed successfully" };
    });

    res.json(result);
  })
);

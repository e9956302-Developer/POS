import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { badRequest } from "../../utils/http.js";
import { query } from "../../db/pool.js";
import {
  assertBranchAccess,
  businessScopeCondition,
  businessScopeParams,
  dateValue,
  isSingleBranchStaff,
  requirePermission
} from "../../middleware/auth.js";

export const partiesRouter = Router();

partiesRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { type, search = "" } = req.query;
    let sql = `
      SELECT p.*,
        (
          CASE
            WHEN COALESCE(p.opening_balance, 0) > COALESCE(p.opening_balance_paid, 0)
             AND (p.opening_balance_type = 'receivable' OR (p.opening_balance_type IS NULL AND p.party_type IN ('customer', 'both')))
            THEN GREATEST(0, COALESCE(p.opening_balance, 0) - COALESCE(p.opening_balance_paid, 0))
            ELSE 0
          END
          + COALESCE((
            SELECT SUM(so.balance_amount)
            FROM sale_orders so
            WHERE so.customer_id = p.id
              AND COALESCE(so.is_deleted, 0) = 0
              AND so.balance_amount > 0
          ), 0)
        ) AS receivable_due,
        (
          CASE
            WHEN COALESCE(p.opening_balance, 0) > COALESCE(p.opening_balance_paid, 0)
             AND (p.opening_balance_type = 'payable' OR (p.opening_balance_type IS NULL AND p.party_type = 'vendor'))
            THEN GREATEST(0, COALESCE(p.opening_balance, 0) - COALESCE(p.opening_balance_paid, 0))
            ELSE 0
          END
          + COALESCE((
            SELECT SUM(po.balance_amount)
            FROM purchase_orders po
            WHERE po.vendor_id = p.id
              AND COALESCE(po.is_deleted, 0) = 0
              AND po.balance_amount > 0
          ), 0)
        ) AS payable_due
      FROM parties p
      LEFT JOIN branches b ON b.id = p.branch_id
      WHERE p.business_id = :businessId
        AND (p.branch_id IS NULL OR ${businessScopeCondition(req.user, "b")})`;
    const params = businessScopeParams(req.user);

    if (type) {
      sql += ` AND party_type IN (:type, 'both')`;
      params.type = type;
    }

    if (search) {
      sql += ` AND (p.name LIKE :search1 OR p.phone LIKE :search2 OR p.cnic LIKE :search3)`;
      params.search1 = `%${search}%`;
      params.search2 = `%${search}%`;
      params.search3 = `%${search}%`;
    }

    sql += ` ORDER BY created_at DESC`;
    res.json(await query(sql, params));
  })
);

partiesRouter.post(
  "/",
  requirePermission("parties", "create"),
  asyncHandler(async (req, res) => {
    const {
      branchId,
      partyType,
      name,
      contactPerson,
      contact_person,
      phone,
      cnic,
      address,
      notes,
      openingBalance = 0,
      openingBalanceType = "receivable",
      openingBalanceDate = new Date().toISOString().slice(0, 10)
    } = req.body;

    if (!name || !partyType) {
      throw badRequest("Name and partyType are required");
    }
    const effectiveBranchId = isSingleBranchStaff(req.user) ? req.user.branch_id : (branchId || null);
    if (effectiveBranchId) {
      await assertBranchAccess(req.user, effectiveBranchId);
    }

    let result;
    const insertPayload = {
      businessId: req.user.business_id,
      branchId: effectiveBranchId,
      partyType,
      name: name.trim(),
      contactPerson: contactPerson || contact_person || null,
      phone: phone || null,
      cnic: cnic || null,
      address: address || null,
      notes: notes || null,
      openingBalance: Number(openingBalance || 0),
      openingBalanceType: openingBalanceType || (partyType === "vendor" ? "payable" : "receivable"),
      openingBalanceDate: openingBalanceDate || null
    };

    try {
      result = await query(
        `INSERT INTO parties (
           business_id, branch_id, party_type, name, contact_person, phone, cnic, address, notes,
           opening_balance, opening_balance_type, opening_balance_date
         )
         VALUES (
           :businessId, :branchId, :partyType, :name, :contactPerson, :phone, :cnic, :address, :notes,
           :openingBalance, :openingBalanceType, :openingBalanceDate
         )`,
        insertPayload
      );
    } catch (insertErr) {
      if (insertErr.code === "ER_BAD_FIELD_ERROR" || insertErr.message?.includes("opening_balance")) {
        const { migrateOpeningBalances } = await import("../../db/migrateOpeningBalances.js");
        await migrateOpeningBalances();
        result = await query(
          `INSERT INTO parties (
             business_id, branch_id, party_type, name, contact_person, phone, cnic, address, notes,
             opening_balance, opening_balance_type, opening_balance_date
           )
           VALUES (
             :businessId, :branchId, :partyType, :name, :contactPerson, :phone, :cnic, :address, :notes,
             :openingBalance, :openingBalanceType, :openingBalanceDate
           )`,
          insertPayload
        );
      } else {
        throw insertErr;
      }
    }

    const rows = await query(
      `SELECT * FROM parties WHERE id = :id AND business_id = :businessId`,
      { id: result.insertId, businessId: req.user.business_id }
    );
    res.status(201).json(rows[0]);
  })
);

partiesRouter.put(
  "/:id",
  requirePermission("parties", "edit"),
  asyncHandler(async (req, res) => {
    const [existing] = await query(
      "SELECT id, branch_id FROM parties WHERE id = :id AND business_id = :businessId",
      { id: req.params.id, businessId: req.user.business_id }
    );
    if (existing && isSingleBranchStaff(req.user) && existing.branch_id && Number(existing.branch_id) !== Number(req.user.branch_id)) {
      throw badRequest("Party not found");
    }
    if (!existing) {
      throw badRequest("Party not found");
    }

    const {
      branchId,
      partyType,
      name,
      contactPerson,
      contact_person,
      phone,
      cnic,
      address,
      notes,
      openingBalance,
      openingBalanceType,
      openingBalanceDate
    } = req.body;

    const updates = [];
    const params = { id: req.params.id, businessId: req.user.business_id };

    if (name !== undefined) {
      updates.push("name = :name");
      params.name = name.trim();
    }
    if (contactPerson !== undefined || contact_person !== undefined) {
      updates.push("contact_person = :contactPerson");
      params.contactPerson = (contactPerson !== undefined ? contactPerson : contact_person) || null;
    }
    if (partyType !== undefined) {
      updates.push("party_type = :partyType");
      params.partyType = partyType;
    }
    if (isSingleBranchStaff(req.user)) {
      updates.push("branch_id = :branchId");
      params.branchId = req.user.branch_id;
    } else if (branchId !== undefined) {
      updates.push("branch_id = :branchId");
      params.branchId = branchId || null;
    }
    if (phone !== undefined) {
      updates.push("phone = :phone");
      params.phone = phone || null;
    }
    if (cnic !== undefined) {
      updates.push("cnic = :cnic");
      params.cnic = cnic || null;
    }
    if (address !== undefined) {
      updates.push("address = :address");
      params.address = address || null;
    }
    if (notes !== undefined) {
      updates.push("notes = :notes");
      params.notes = notes || null;
    }
    if (openingBalance !== undefined) {
      updates.push("opening_balance = :openingBalance");
      params.openingBalance = Number(openingBalance || 0);
    }
    if (openingBalanceType !== undefined) {
      updates.push("opening_balance_type = :openingBalanceType");
      params.openingBalanceType = openingBalanceType;
    }
    if (openingBalanceDate !== undefined) {
      updates.push("opening_balance_date = :openingBalanceDate");
      params.openingBalanceDate = openingBalanceDate || null;
    }

    if (updates.length > 0) {
      try {
        await query(
          `UPDATE parties SET ${updates.join(", ")} WHERE id = :id AND business_id = :businessId`,
          params
        );
      } catch (updateErr) {
        if (updateErr.code === "ER_BAD_FIELD_ERROR" || updateErr.message?.includes("opening_balance")) {
          const { migrateOpeningBalances } = await import("../../db/migrateOpeningBalances.js");
          await migrateOpeningBalances();
          await query(
            `UPDATE parties SET ${updates.join(", ")} WHERE id = :id AND business_id = :businessId`,
            params
          );
        } else {
          throw updateErr;
        }
      }
    }

    const rows = await query(
      `SELECT * FROM parties WHERE id = :id AND business_id = :businessId`,
      { id: req.params.id, businessId: req.user.business_id }
    );
    res.json(rows[0]);
  })
);

// GET Party Ledger: Chronological entries with single-entry payments and allocation breakdown
partiesRouter.get(
  "/:id/ledger",
  asyncHandler(async (req, res) => {
    const partyId = req.params.id;
    const businessId = req.user.business_id;

    const [party] = await query(
      `SELECT * FROM parties WHERE id = :id AND business_id = :businessId`,
      { id: partyId, businessId }
    );
    if (!party) {
      throw badRequest("Party not found");
    }

    if (party.branch_id) {
      await assertBranchAccess(req.user, party.branch_id);
    }

    const entries = [];

    // 1. Opening Balance
    const obTotal = Number(party.opening_balance || 0);
    const obPaid = Number(party.opening_balance_paid || 0);
    const obDue = Math.max(0, obTotal - obPaid);
    const obType = party.opening_balance_type || (party.party_type === "vendor" ? "payable" : "receivable");

    if (obTotal > 0) {
      const obDateStr = dateValue(party.opening_balance_date || party.created_at) || "";
      entries.push({
        id: `ob-${party.id}`,
        sortRank: 0,
        numId: party.id,
        date: obDateStr,
        rawDate: new Date(obDateStr || party.created_at).getTime(),
        type: "opening_balance",
        referenceNumber: "Opening Balance",
        description: `Opening Balance (${obType === "payable" ? "Payable" : "Receivable"})`,
        debit: obType === "receivable" ? obTotal : 0,
        credit: obType === "payable" ? obTotal : 0,
        totalAmount: obTotal,
        paidAmount: obPaid,
        balanceAmount: obDue
      });
    }

    // 2. Sales Orders
    const sales = await query(
      `SELECT so.id, so.invoice_number, so.sale_date, so.total_amount, so.paid_amount, so.balance_amount, so.payment_method, so.created_at
       FROM sale_orders so
       WHERE so.customer_id = :id
         AND COALESCE(so.is_deleted, 0) = 0
       ORDER BY so.sale_date ASC, so.id ASC`,
      { id: partyId }
    );
    for (const s of sales) {
      const sDateStr = dateValue(s.sale_date || s.created_at) || "";
      entries.push({
        id: `sale-${s.id}`,
        sortRank: 1,
        numId: s.id,
        saleId: s.id,
        date: sDateStr,
        rawDate: new Date(sDateStr || s.created_at).getTime(),
        type: "sale",
        referenceNumber: s.invoice_number || `Sale #${s.id}`,
        description: `Sale Invoice #${s.invoice_number || s.id}`,
        debit: Number(s.total_amount || 0),
        credit: 0,
        totalAmount: Number(s.total_amount || 0),
        paidAmount: Number(s.paid_amount || 0),
        balanceAmount: Number(s.balance_amount || 0),
        initialPayment: Number(s.paid_amount || 0) > 0 ? {
          amount: Number(s.paid_amount || 0),
          paymentMethod: s.payment_method || "cash"
        } : null
      });
    }

    // 3. Purchase Orders
    const purchases = await query(
      `SELECT po.id, po.invoice_number, po.purchase_date, po.total_amount, po.paid_amount, po.balance_amount, po.created_at
       FROM purchase_orders po
       WHERE po.vendor_id = :id
         AND COALESCE(po.is_deleted, 0) = 0
       ORDER BY po.purchase_date ASC, po.id ASC`,
      { id: partyId }
    );
    for (const p of purchases) {
      const pDateStr = dateValue(p.purchase_date || p.created_at) || "";
      entries.push({
        id: `purchase-${p.id}`,
        sortRank: 1,
        numId: p.id,
        purchaseId: p.id,
        date: pDateStr,
        rawDate: new Date(pDateStr || p.created_at).getTime(),
        type: "purchase",
        referenceNumber: p.invoice_number || `Purchase #${p.id}`,
        description: `Purchase Bill #${p.invoice_number || p.id}`,
        debit: 0,
        credit: Number(p.total_amount || 0),
        totalAmount: Number(p.total_amount || 0),
        paidAmount: Number(p.paid_amount || 0),
        balanceAmount: Number(p.balance_amount || 0),
        initialPayment: Number(p.paid_amount || 0) > 0 ? {
          amount: Number(p.paid_amount || 0),
          paymentMethod: "cash"
        } : null
      });
    }

    // 4. Returns (F7). A customer return credits the party (reduces what
    // they owe); a vendor return debits the party (reduces what we owe
    // them). The refund itself is already a payments row (money out to the
    // customer / in from the vendor) and stays in the ledger below, so
    // return + refund net to zero on a fully-paid bill and the final
    // balance equals the current due. Neither entry alone is correct.
    const returns = await query(
      `SELECT r.id, r.return_number, r.return_type, r.reference_type, r.reference_id,
              r.return_date, r.total_refund_amount, r.payment_method, r.reason, r.created_at,
              so.invoice_number AS sale_invoice_number,
              po.invoice_number AS purchase_invoice_number
       FROM order_returns r
       LEFT JOIN sale_orders so ON r.reference_type = 'sale_order' AND so.id = r.reference_id
       LEFT JOIN purchase_orders po ON r.reference_type = 'purchase_order' AND po.id = r.reference_id
       WHERE r.business_id = :businessId
         AND (r.party_id = :id OR so.customer_id = :id OR po.vendor_id = :id)
         AND (r.reference_type != 'sale_order' OR COALESCE(so.is_deleted, 0) = 0)
         AND (r.reference_type != 'purchase_order' OR COALESCE(po.is_deleted, 0) = 0)
       ORDER BY r.return_date ASC, r.id ASC`,
      { id: partyId, businessId }
    );
    for (const r of returns) {
      const rDateStr = dateValue(r.return_date || r.created_at) || "";
      const refund = Number(r.total_refund_amount || 0);
      const isCustomerReturn = r.return_type === "customer_return";
      const against = isCustomerReturn
        ? r.sale_invoice_number || `#${r.reference_id}`
        : r.purchase_invoice_number || `#${r.reference_id}`;
      entries.push({
        id: `return-${r.id}`,
        sortRank: 1.5,
        numId: r.id,
        returnId: r.id,
        returnType: r.return_type,
        referenceType: r.reference_type,
        referenceId: r.reference_id,
        date: rDateStr,
        rawDate: new Date(rDateStr || r.created_at).getTime(),
        type: isCustomerReturn ? "sale_return" : "purchase_return",
        referenceNumber: r.return_number || `RET-${r.id}`,
        description: `${isCustomerReturn ? "Sale Return" : "Purchase Return"} against ${against}${r.reason ? ` — ${r.reason}` : ""}`,
        debit: isCustomerReturn ? 0 : refund,
        credit: isCustomerReturn ? refund : 0,
        totalAmount: refund,
        amount: refund,
        paymentMethod: r.payment_method || "cash"
      });
    }

    // 5. Payments Recorded (Full Amount ONE entry with allocations)
    const payments = await query(
      `SELECT p.id, p.payment_number, p.reference_type, p.reference_id, p.direction,
              p.amount, p.applied_amount, p.advance_amount,
              p.status, p.voucher_kind, p.reversed_at, p.reversal_reason,
              p.payment_date, p.payment_method, p.account, p.notes, p.created_at,
              u.full_name AS created_by_name
       FROM payments p
       LEFT JOIN users u ON u.id = p.created_by
       LEFT JOIN sale_orders so_ref ON p.reference_type = 'sale' AND p.reference_id = so_ref.id
       LEFT JOIN purchase_orders po_ref ON p.reference_type = 'purchase' AND p.reference_id = po_ref.id
       WHERE p.party_id = :id
         AND (p.reference_type != 'sale' OR COALESCE(so_ref.is_deleted, 0) = 0)
         AND (p.reference_type != 'purchase' OR COALESCE(po_ref.is_deleted, 0) = 0)
         AND NOT (
           EXISTS (SELECT 1 FROM payment_allocations pa_void WHERE pa_void.payment_id = p.id)
           AND NOT EXISTS (
             SELECT 1 FROM payment_allocations pa_live
             LEFT JOIN sale_orders so_live ON pa_live.reference_type = 'sale' AND so_live.id = pa_live.reference_id
             LEFT JOIN purchase_orders po_live ON pa_live.reference_type = 'purchase' AND po_live.id = pa_live.reference_id
             WHERE pa_live.payment_id = p.id
               AND (pa_live.reference_type = 'opening_balance'
                    OR COALESCE(so_live.is_deleted, 0) = 0 AND pa_live.reference_type = 'sale'
                    OR COALESCE(po_live.is_deleted, 0) = 0 AND pa_live.reference_type = 'purchase')
           )
         )
       ORDER BY p.payment_date ASC, p.id ASC`,
      { id: partyId }
    );

    for (const pay of payments) {
      const payAllocations = await query(
        `SELECT id, reference_type, reference_id, reference_number, applied_amount
         FROM payment_allocations
         WHERE payment_id = :payId
         ORDER BY id ASC`,
        { payId: pay.id }
      );

      const isReceived = pay.direction === "in";
      const fullAmount = Number(pay.amount || 0);
      const payDateStr = dateValue(pay.payment_date || pay.created_at) || "";

      entries.push({
        id: `payment-${pay.id}`,
        sortRank: 2,
        numId: pay.id,
        paymentId: pay.id,
        paymentNumber: pay.payment_number || null,
        referenceType: pay.reference_type,
        date: payDateStr,
        rawDate: new Date(payDateStr || pay.created_at).getTime(),
        type: isReceived ? "payment_received" : "payment_made",
        direction: pay.direction,
        referenceNumber: pay.payment_number || `PAY-${pay.id}`,
        description:
          pay.voucher_kind === "advance_application"
            ? "Advance Applied"
            : isReceived
            ? "Payment Received"
            : "Payment Made",
        status: pay.status || "posted",
        voucherKind: pay.voucher_kind || "payment",
        account: pay.account || pay.payment_method || "Cash",
        paymentMethod: pay.payment_method || "cash",
        notes: pay.notes || "",
        createdByName: pay.created_by_name || "System",
        amount: fullAmount,
        appliedAmount: Number(pay.applied_amount || fullAmount),
        advanceAmount: Number(pay.advance_amount || 0),
        debit: pay.voucher_kind === "advance_application" ? 0 : !isReceived ? fullAmount : 0,
        credit: pay.voucher_kind === "advance_application" ? 0 : isReceived ? fullAmount : 0,
        allocations: payAllocations.map((a) => ({
          id: a.id,
          referenceType: a.reference_type,
          referenceId: a.reference_id,
          referenceNumber: a.reference_number || (a.reference_type === "opening_balance" ? "Opening Balance" : `#${a.reference_id}`),
          appliedAmount: Number(a.applied_amount || 0)
        }))
      });

      if ((pay.status || "posted") === "reversed" && pay.voucher_kind !== "advance_application") {
        const revDateStr = dateValue(pay.reversed_at) || payDateStr;
        entries.push({
          id: `payment-reversal-${pay.id}`,
          sortRank: 3,
          numId: pay.id,
          paymentId: pay.id,
          paymentNumber: pay.payment_number || null,
          referenceType: pay.reference_type,
          date: revDateStr,
          rawDate: new Date(pay.reversed_at || payDateStr).getTime(),
          type: "payment_reversal",
          direction: isReceived ? "out" : "in",
          referenceNumber: pay.payment_number || `PAY-${pay.id}`,
          description: `Payment Reversed${pay.reversal_reason ? ` — ${pay.reversal_reason}` : ""}`,
          account: pay.account || pay.payment_method || "Cash",
          paymentMethod: pay.payment_method || "cash",
          notes: pay.reversal_reason || "",
          createdByName: pay.created_by_name || "System",
          amount: fullAmount,
          appliedAmount: 0,
          advanceAmount: 0,
          status: "reversed",
          voucherKind: pay.voucher_kind || "payment",
          debit: isReceived ? fullAmount : 0,
          credit: !isReceived ? fullAmount : 0,
          allocations: []
        });
      }
    }

    // Sort entries chronologically: date ASC, then opening balance -> sales/purchases -> payments, then id
    entries.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
      return (a.numId || 0) - (b.numId || 0);
    });

    // Compute running balance based on party perspective
    // For Customer: Debit increases what customer owes us, Credit decreases it
    // For Vendor: Credit increases what we owe vendor, Debit decreases it
    let runningBalance = 0;
    const isCustomerType = party.party_type === "customer";
    const isVendorType = party.party_type === "vendor";

    for (const item of entries) {
      if (isVendorType) {
        runningBalance += (item.credit - item.debit);
      } else {
        runningBalance += (item.debit - item.credit);
      }
      item.runningBalance = runningBalance;
    }

    // Summary calculations
    let totalReceivables = 0;
    let totalPayables = 0;
    let totalReceived = 0;
    let totalPaid = 0;
    let totalSaleReturns = 0;
    let totalPurchaseReturns = 0;

    for (const e of entries) {
      if (e.type === "sale" || (e.type === "opening_balance" && obType === "receivable")) {
        totalReceivables += e.totalAmount;
      }
      if (e.type === "purchase" || (e.type === "opening_balance" && obType === "payable")) {
        totalPayables += e.totalAmount;
      }
      if (e.type === "sale_return") {
        totalSaleReturns += e.totalAmount;
        totalReceivables -= e.totalAmount;
      }
      if (e.type === "purchase_return") {
        totalPurchaseReturns += e.totalAmount;
        totalPayables -= e.totalAmount;
      }
      if (e.type === "payment_received") {
        totalReceived += e.amount;
      }
      if (e.type === "payment_made") {
        totalPaid += e.amount;
      }
    }

    // Calculate current dues
    const currentReceivableDue = sales.reduce((sum, s) => sum + Number(s.balance_amount || 0), 0) + (obType === "receivable" ? obDue : 0);
    const currentPayableDue = purchases.reduce((sum, p) => sum + Number(p.balance_amount || 0), 0) + (obType === "payable" ? obDue : 0);

    res.json({
      party: {
        id: party.id,
        name: party.name,
        partyType: party.party_type,
        phone: party.phone,
        cnic: party.cnic,
        contactPerson: party.contact_person,
        branchId: party.branch_id,
        openingBalance: obTotal,
        openingBalanceType: obType,
        openingBalancePaid: obPaid,
        openingBalanceDue: obDue,
        advanceBalance: Number(party.advance_balance || 0)
      },
      entries,
      summary: {
        totalReceivables,
        totalPayables,
        totalReceived,
        totalPaid,
        totalSaleReturns,
        totalPurchaseReturns,
        currentReceivableDue,
        currentPayableDue,
        advanceBalance: Number(party.advance_balance || 0),
        finalBalance: runningBalance
      }
    });
  })
);

partiesRouter.delete(
  "/:id",
  requirePermission("parties", "delete"),
  asyncHandler(async (req, res) => {
    const partyId = req.params.id;
    const businessId = req.user.business_id;

    const [existing] = await query(
      "SELECT id, name FROM parties WHERE id = :id AND business_id = :businessId",
      { id: partyId, businessId }
    );
    if (!existing) {
      throw badRequest("Party not found");
    }

    const [sales] = await query(
      "SELECT COUNT(*) AS count FROM sale_orders WHERE customer_id = :id AND COALESCE(is_deleted, 0) = 0",
      { id: partyId }
    );
    if (sales && sales.count > 0) {
      throw badRequest("Cannot delete party with associated sale orders.");
    }

    const [purchases] = await query(
      "SELECT COUNT(*) AS count FROM purchase_orders WHERE vendor_id = :id AND COALESCE(is_deleted, 0) = 0",
      { id: partyId }
    );
    if (purchases && purchases.count > 0) {
      throw badRequest("Cannot delete party with associated purchase orders.");
    }

    const [payments] = await query(
      "SELECT COUNT(*) AS count FROM payments WHERE party_id = :id AND COALESCE(status, 'posted') != 'reversed'",
      { id: partyId }
    );
    if (payments && payments.count > 0) {
      throw badRequest("Cannot delete party with associated payment records.");
    }

    const [receivables] = await query(
      "SELECT COUNT(*) AS count FROM receivables r JOIN sale_orders so ON so.id = r.sale_order_id WHERE r.party_id = :id AND COALESCE(so.is_deleted, 0) = 0",
      { id: partyId }
    );
    if (receivables && receivables.count > 0) {
      throw badRequest("Cannot delete party with associated receivables.");
    }

    const [payables] = await query(
      "SELECT COUNT(*) AS count FROM payables pbl JOIN purchase_orders po ON po.id = pbl.purchase_order_id WHERE pbl.party_id = :id AND COALESCE(po.is_deleted, 0) = 0",
      { id: partyId }
    );
    if (payables && payables.count > 0) {
      throw badRequest("Cannot delete party with associated payables.");
    }

    try {
      const [repairs] = await query(
        "SELECT COUNT(*) AS count FROM repair_tickets WHERE customer_id = :id",
        { id: partyId }
      );
      if (repairs && repairs.count > 0) {
        throw badRequest("Cannot delete party with associated repair tickets.");
      }
    } catch (err) {
      if (err.status) throw err;
      if (err.code !== "ER_NO_SUCH_TABLE") throw err;
    }

    try {
      const [returns] = await query(
        "SELECT COUNT(*) AS count FROM order_returns WHERE party_id = :id",
        { id: partyId }
      );
      if (returns && returns.count > 0) {
        throw badRequest("Cannot delete party with associated return records.");
      }
    } catch (err) {
      if (err.status) throw err;
      if (err.code !== "ER_NO_SUCH_TABLE") throw err;
    }

    try {
      await query(
        "DELETE FROM parties WHERE id = :id AND business_id = :businessId",
        { id: partyId, businessId }
      );
    } catch (err) {
      if (err.code === "ER_ROW_IS_REFERENCED_2" || err.errno === 1451) {
        throw badRequest("Cannot delete party: this party is linked to existing transactions or records.");
      }
      throw err;
    }

    res.json({ success: true, message: "Party deleted successfully" });
  })
);


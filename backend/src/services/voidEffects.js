import { badRequest } from "../utils/http.js";

// Shared void-effects rules (22 Dec 2026 audit L1-L10).
// Void = soft delete (is_deleted = 1). One definition of "counted" so every
// total, balance and report excludes voided records the same way.
export function countedCondition(alias) {
  return `COALESCE(${alias}.is_deleted, 0) = 0`;
}

// Due reminders embed the bill balance in their message. Once a sale or
// purchase is voided, that amount must never appear in notifications again:
// the void deletes the bill's reminders (below), the scheduler only creates
// reminders for counted bills, list/dashboard exclude any stale row with
// this predicate, and the startup cleanup removes already-sent stale rows.
// A due reminder is stale when its receivable/payable is gone (void deletes
// the ledger row) or its bill is voided (legacy rows).
export function staleVoidDueNotificationCondition(alias = "n") {
  return `(
    (${alias}.reference_type = 'receivable'
      AND ${alias}.notification_type IN ('receivable_due', 'receivable_overdue')
      AND NOT EXISTS (
        SELECT 1 FROM receivables r
        JOIN sale_orders so ON so.id = r.sale_order_id
        WHERE r.id = ${alias}.reference_id AND ${countedCondition("so")}
      ))
    OR
    (${alias}.reference_type = 'payable'
      AND ${alias}.notification_type IN ('payable_due', 'payable_overdue')
      AND NOT EXISTS (
        SELECT 1 FROM payables pbl
        JOIN purchase_orders po ON po.id = pbl.purchase_order_id
        WHERE pbl.id = ${alias}.reference_id AND ${countedCondition("po")}
      ))
  )`;
}

export function visibleNotificationCondition(alias = "n") {
  return `NOT ${staleVoidDueNotificationCondition(alias)}`;
}

// Delete a bill's due reminders inside the void/restore transaction, before
// the receivable/payable row itself is deleted, so no orphan amount remains.
export async function deleteBillDueNotifications(connection, { referenceType, billId }) {
  if (referenceType === "receivable") {
    const [result] = await connection.execute(
      `DELETE n FROM notifications n
       JOIN receivables r ON r.id = n.reference_id
       WHERE n.reference_type = 'receivable'
         AND n.notification_type IN ('receivable_due', 'receivable_overdue')
         AND r.sale_order_id = ?`,
      [billId]
    );
    return result.affectedRows || 0;
  }
  if (referenceType === "payable") {
    const [result] = await connection.execute(
      `DELETE n FROM notifications n
       JOIN payables pbl ON pbl.id = n.reference_id
       WHERE n.reference_type = 'payable'
         AND n.notification_type IN ('payable_due', 'payable_overdue')
         AND pbl.purchase_order_id = ?`,
      [billId]
    );
    return result.affectedRows || 0;
  }
  throw badRequest(`Unknown due-notification reference type: ${referenceType}`);
}

export function requireVoidReason(body, label = "voiding this transaction") {
  const reason = String(body?.reason || "").trim();
  if (!reason) {
    throw badRequest(`Please provide a reason for ${label}.`);
  }
  return reason;
}

function fmtRs(amount) {
  return `Rs. ${Number(amount || 0).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
}

// Locked payment rule: a bill with later voucher payments allocated to it
// cannot be voided until those payments are reversed first. Only the bill's
// own initial payment (reference_type sale/purchase, no allocations) may
// reverse atomically with the void.
export async function assertNoAllocatedVoucherPayments(connection, { referenceType, referenceId, billLabel }) {
  const [rows] = await connection.execute(
    `SELECT p.id, p.payment_number, pa.applied_amount
     FROM payment_allocations pa
     JOIN payments p ON p.id = pa.payment_id
     WHERE pa.reference_type = ? AND pa.reference_id = ?
       AND COALESCE(p.status, 'posted') != 'reversed'
     ORDER BY p.id ASC`,
    [referenceType, referenceId]
  );
  if (rows.length) {
    const total = rows.reduce((sum, r) => sum + Number(r.applied_amount || 0), 0);
    const vouchers = rows.map((r) => r.payment_number || `PAY-${r.id}`).join(", ");
    throw badRequest(
      `Cannot void ${billLabel}: ${fmtRs(total)} is allocated from payment voucher(s) ${vouchers}. Reverse that payment first, then void.`
    );
  }
  return rows;
}

// Returns stay separate from voids: a bill with returns cannot be voided.
export async function assertNoReturns(connection, { referenceType, referenceId, billLabel }) {
  const [rows] = await connection.execute(
    `SELECT id, return_number, total_refund_amount
     FROM order_returns
     WHERE reference_type = ? AND reference_id = ?
     ORDER BY id ASC`,
    [referenceType, referenceId]
  );
  if (rows.length) {
    const names = rows.map((r) => r.return_number || `RET-${r.id}`).join(", ");
    throw badRequest(
      `Cannot void ${billLabel}: return(s) ${names} already exist against it. Handle the return first; a returned bill cannot be voided.`
    );
  }
  return rows;
}

// Reverse the bill's own initial payment atomically with the void, using the
// retained-reversal fields so cash register, ledger and account figures stop
// counting it while the record stays visible as reversed.
export async function reverseInitialBillPayment(connection, { referenceType, referenceId, userId, reason }) {
  const [rows] = await connection.execute(
    `SELECT id, amount FROM payments
     WHERE reference_type = ? AND reference_id = ?
       AND COALESCE(status, 'posted') != 'reversed'
     ORDER BY id ASC`,
    [referenceType, referenceId]
  );
  let reversedTotal = 0;
  for (const row of rows) {
    await connection.execute(
      `UPDATE payments
       SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversal_reason = ?
       WHERE id = ?`,
      [userId, `Void: ${reason}`, row.id]
    );
    reversedTotal += Number(row.amount || 0);
  }
  return { count: rows.length, total: reversedTotal };
}

// Re-post the initial payment on restore (un-void).
export async function restoreInitialBillPayment(connection, { referenceType, referenceId }) {
  const [result] = await connection.execute(
    `UPDATE payments
     SET status = 'posted', reversed_by = NULL, reversed_at = NULL, reversal_reason = NULL
     WHERE reference_type = ? AND reference_id = ?
       AND COALESCE(status, 'posted') = 'reversed'
       AND reversal_reason LIKE 'Void:%'`,
    [referenceType, referenceId]
  );
  return result.affectedRows || 0;
}

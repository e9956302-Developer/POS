import { query } from "../db/pool.js";

// Current party balance for receipts (owner ruling 27 Dec 2026): a receipt
// shows the party's balance when one exists. One source of truth, using the
// exact formulas of the Parties list (routes/modules/parties.js) so the
// receipt, Parties list and Party Ledger cannot drift:
//
//   receivableDue = unpaid receivable opening balance
//                 + open (non-voided, balance > 0) sale balances
//   payableDue    = unpaid payable opening balance
//                 + open (non-voided, balance > 0) purchase balances
//   advanceBalance = parties.advance_balance, kept separate and NEVER
//                    netted against due (manual Apply Advance only).
//
// Balances are company-wide for the party (not branch-filtered), matching
// the Parties list and ledger. This is the balance at print time; no
// snapshot is stored on the document, so receipts label it
// "Current Party Balance".
// Returns null for walk-in / no party / party outside the business.

function round2(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

export async function getPartyBalance(partyId, businessId) {
  const id = Number(partyId || 0);
  if (!id || !businessId) return null;

  const [row] = await query(
    `SELECT p.party_type,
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
       ) AS payable_due,
       COALESCE(p.advance_balance, 0) AS advance_balance
     FROM parties p
     WHERE p.id = :id AND p.business_id = :businessId
     LIMIT 1`,
    { id, businessId }
  );
  if (!row) return null;

  return {
    receivableDue: round2(row.receivable_due),
    payableDue: round2(row.payable_due),
    advanceBalance: round2(row.advance_balance),
    partyType: row.party_type || "customer"
  };
}

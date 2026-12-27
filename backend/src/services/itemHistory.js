import { query } from "../db/pool.js";
import { isBusinessAdmin, isSingleBranchStaff } from "../middleware/auth.js";
import { badRequest } from "../utils/http.js";

// Item inventory history (owner-approved 27 Dec 2026): one ledger per item
// (accessory/part product, or handset model) over a selected period —
// opening, purchases, sales, returns, transfers, adjustments, closing,
// with a running balance per movement. Derived from the documents
// themselves (voided sale/purchase excluded, cancelled transfer excluded),
// plus product_stock_movements for adjustments recorded from now on.
// Staff always own branch; Company Admin branch or all.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function num(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n : 0;
}

export function validateHistoryPeriod(from, to) {
  if (!DATE_RE.test(String(from || "")) || !DATE_RE.test(String(to || ""))) {
    throw badRequest("From and To dates are required (YYYY-MM-DD)");
  }
  if (from > to) throw badRequest("From date cannot be after To date");
  return { from, to };
}

export async function getItemHistory(user, { kind, id, from, to, branchId }) {
  if (!["product", "model"].includes(kind)) throw badRequest("Item kind must be product or model");
  const itemId = Number(id);
  if (!Number.isInteger(itemId) || itemId <= 0) throw badRequest("Item id is required");
  validateHistoryPeriod(from, to);
  if (user.role_name === "top_admin") {
    const error = new Error("Top admin cannot access tenant branch data");
    error.status = 403;
    throw error;
  }

  const staff = isSingleBranchStaff(user);
  const admin = isBusinessAdmin(user);
  // Staff: own branch always (global guard already rejects other/all).
  // Company Admin: explicit branch, or all when omitted/"all".
  let scopeBranchId = null;
  if (staff) scopeBranchId = Number(user.branch_id);
  else if (branchId && branchId !== "all") scopeBranchId = Number(branchId);
  if (scopeBranchId !== null && (!Number.isInteger(scopeBranchId) || scopeBranchId <= 0)) {
    throw badRequest("Invalid branch");
  }
  if (scopeBranchId !== null && admin) {
    const [branch] = await query(
      "SELECT id FROM branches WHERE id = ? AND business_id = ?",
      [scopeBranchId, user.business_id]
    );
    if (!branch) {
      const error = new Error("You do not have access to this branch");
      error.status = 403;
      throw error;
    }
  }

  const params = { businessId: user.business_id, itemId };
  const branchCond = (alias) => {
    if (scopeBranchId === null) return "";
    params.scopeBranchId = scopeBranchId;
    return ` AND ${alias}.branch_id = :scopeBranchId`;
  };

  let item;
  let currentStock = 0;
  let avgCost = 0;
  let units = [];

  if (kind === "product") {
    const [product] = await query(
      `SELECT p.id, p.name, p.sku, p.barcode, p.item_type, p.has_imei,
              p.cost_price, p.sale_price, p.branch_id, p.opening_stock_quantity,
              p.opening_cost_price, p.created_at, c.name AS category_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.id = :itemId AND p.business_id = :businessId`,
      params
    );
    if (!product) {
      const error = new Error("Product not found");
      error.status = 404;
      throw error;
    }
    item = {
      kind, id: product.id, name: product.name, sku: product.sku, barcode: product.barcode,
      category: product.category_name, itemType: product.item_type,
      salePrice: num(product.sale_price), hasImei: Boolean(product.has_imei)
    };
    const [stock] = await query(
      `SELECT COALESCE(SUM(ps.quantity), 0) AS qty,
              CASE WHEN SUM(ps.quantity) > 0
                   THEN SUM(ps.quantity * COALESCE(ps.avg_cost, 0)) / SUM(ps.quantity)
                   ELSE 0 END AS avg_cost
       FROM product_stocks ps
       JOIN branches b ON b.id = ps.branch_id AND b.business_id = ps.business_id
       WHERE ps.business_id = :businessId AND ps.product_id = :itemId${branchCond("ps")}`,
      params
    );
    currentStock = num(stock?.qty);
    avgCost = num(stock?.avg_cost) || num(product.cost_price);
    item._opening = product;
  } else {
    const [model] = await query(
      `SELECT id, company, model_name, variant, color, storage
       FROM mobile_models WHERE id = :itemId AND business_id = :businessId`,
      params
    );
    if (!model) {
      const error = new Error("Handset model not found");
      error.status = 404;
      throw error;
    }
    item = {
      kind, id: model.id,
      name: [model.company, model.model_name, model.variant].filter(Boolean).join(" "),
      sku: null, barcode: null, category: "Handset", itemType: "handset", hasImei: true
    };
    const [stock] = await query(
      `SELECT COUNT(*) AS qty, COALESCE(AVG(cost_price), 0) AS avg_cost
       FROM mobile_units mu
       WHERE mu.business_id = :businessId AND mu.model_id = :itemId
         AND mu.current_status = 'in_stock'${branchCond("mu")}`,
      params
    );
    currentStock = num(stock?.qty);
    avgCost = num(stock?.avg_cost);
    units = await query(
      `SELECT mu.imei, mu.current_status AS status, mu.cost_price, mu.sale_price,
              b.name AS branch_name
       FROM mobile_units mu
       JOIN branches b ON b.id = mu.branch_id AND b.business_id = mu.business_id
       WHERE mu.business_id = :businessId AND mu.model_id = :itemId${branchCond("mu")}
       ORDER BY mu.created_at DESC LIMIT 500`,
      params
    );
    units = units.map((u) => ({
      imei: u.imei, status: u.status, costPrice: num(u.cost_price),
      salePrice: u.sale_price == null ? null : num(u.sale_price),
      branchName: staff ? null : u.branch_name
    }));
  }

  const itemCond = {
    purchase: kind === "product" ? "poi.product_id = :itemId" : "poi.model_id = :itemId",
    sale: kind === "product" ? "soi.product_id = :itemId" : "COALESCE(soi.model_id, mu.model_id) = :itemId",
    ret: kind === "product" ? "ori.product_id = :itemId" : "mu.model_id = :itemId",
    transfer: kind === "product" ? "sti.product_id = :itemId" : "COALESCE(sti.model_id, mu.model_id) = :itemId"
  };

  const movements = [];
  const push = (row) => movements.push({
    date: dateOnly(row.date),
    dateTime: row.date_time ? String(row.date_time).slice(0, 19).replace("T", " ") : dateOnly(row.date),
    type: row.type,
    documentType: row.document_type,
    documentId: row.document_id,
    documentNumber: row.document_number || (row.document_id ? `#${row.document_id}` : "—"),
    party: row.party || null,
    branchId: row.branch_id || null,
    branchName: row.branch_name || null,
    otherBranchName: row.other_branch_name || null,
    imei: row.imei || null,
    qtyIn: num(row.qty_in),
    qtyOut: num(row.qty_out),
    rate: row.rate == null ? null : num(row.rate),
    user: row.user_name || null,
    notes: row.notes || null
  });

  if (kind === "product" && num(item._opening.opening_stock_quantity) > 0) {
    const opening = item._opening;
    if (scopeBranchId === null || Number(opening.branch_id) === scopeBranchId) {
      const [branch] = await query("SELECT name FROM branches WHERE id = ?", [opening.branch_id]);
      push({
        date: opening.created_at, date_time: opening.created_at, type: "opening",
        document_type: "opening", document_id: opening.id, document_number: "Opening stock",
        branch_id: opening.branch_id, branch_name: branch?.name,
        qty_in: opening.opening_stock_quantity,
        rate: opening.opening_cost_price || opening.cost_price
      });
    }
  }
  delete item._opening;

  const purchases = await query(
    `SELECT po.purchase_date AS date, po.created_at AS date_time, 'purchase' AS type,
            'purchase' AS document_type, po.id AS document_id, po.invoice_number AS document_number,
            p.name AS party, po.branch_id, b.name AS branch_name, poi.imei,
            SUM(poi.quantity) AS qty_in, 0 AS qty_out,
            SUM(poi.quantity * COALESCE(poi.landed_unit_cost, poi.unit_cost, 0)) / NULLIF(SUM(poi.quantity), 0) AS rate,
            u.full_name AS user_name
     FROM purchase_order_items poi
     JOIN purchase_orders po ON po.id = poi.purchase_order_id
     JOIN branches b ON b.id = po.branch_id AND b.business_id = :businessId
     LEFT JOIN parties p ON p.id = po.vendor_id
     LEFT JOIN users u ON u.id = po.created_by
     WHERE ${itemCond.purchase} AND COALESCE(po.is_deleted, 0) = 0${branchCond("po")}
     GROUP BY po.id, po.purchase_date, po.created_at, po.invoice_number, p.name,
              po.branch_id, b.name, poi.imei, u.full_name`,
    params
  );
  purchases.forEach(push);

  const sales = await query(
    `SELECT so.sale_date AS date, so.created_at AS date_time, 'sale' AS type,
            'sale' AS document_type, so.id AS document_id, so.invoice_number AS document_number,
            p.name AS party, so.branch_id, b.name AS branch_name, soi.imei,
            0 AS qty_in, SUM(soi.quantity) AS qty_out,
            SUM(soi.quantity * soi.unit_price) / NULLIF(SUM(soi.quantity), 0) AS rate,
            u.full_name AS user_name
     FROM sale_order_items soi
     JOIN sale_orders so ON so.id = soi.sale_order_id
     JOIN branches b ON b.id = so.branch_id AND b.business_id = :businessId
     LEFT JOIN mobile_units mu ON mu.id = soi.mobile_unit_id
     LEFT JOIN parties p ON p.id = so.customer_id
     LEFT JOIN users u ON u.id = so.created_by
     WHERE ${itemCond.sale} AND COALESCE(so.is_deleted, 0) = 0${branchCond("so")}
     GROUP BY so.id, so.sale_date, so.created_at, so.invoice_number, p.name,
              so.branch_id, b.name, soi.imei, u.full_name`,
    params
  );
  sales.forEach(push);

  const returns = await query(
    `SELECT r.return_date AS date, r.created_at AS date_time,
            CASE WHEN r.return_type = 'customer_return' THEN 'sale_return' ELSE 'purchase_return' END AS type,
            'return' AS document_type, r.id AS document_id, r.return_number AS document_number,
            p.name AS party, r.branch_id, b.name AS branch_name, ori.imei,
            CASE WHEN r.return_type = 'customer_return' THEN SUM(ori.quantity) ELSE 0 END AS qty_in,
            CASE WHEN r.return_type = 'vendor_return' THEN SUM(ori.quantity) ELSE 0 END AS qty_out,
            SUM(ori.quantity * ori.refund_rate) / NULLIF(SUM(ori.quantity), 0) AS rate,
            u.full_name AS user_name, r.reason AS notes
     FROM order_return_items ori
     JOIN order_returns r ON r.id = ori.return_id AND r.business_id = :businessId
     JOIN branches b ON b.id = r.branch_id AND b.business_id = :businessId
     LEFT JOIN mobile_units mu ON mu.id = ori.mobile_unit_id
     LEFT JOIN sale_orders so ON r.reference_type = 'sale_order' AND so.id = r.reference_id
     LEFT JOIN purchase_orders po ON r.reference_type = 'purchase_order' AND po.id = r.reference_id
     LEFT JOIN parties p ON p.id = r.party_id
     LEFT JOIN users u ON u.id = r.created_by
     WHERE ${itemCond.ret}
       AND COALESCE(so.is_deleted, 0) = 0 AND COALESCE(po.is_deleted, 0) = 0${branchCond("r")}
     GROUP BY r.id, r.return_date, r.created_at, r.return_type, r.return_number, p.name,
              r.branch_id, b.name, ori.imei, u.full_name, r.reason`,
    params
  );
  returns.forEach(push);

  const transfersOut = await query(
    `SELECT DATE(COALESCE(t.dispatched_at, t.created_at)) AS date,
            COALESCE(t.dispatched_at, t.created_at) AS date_time, 'transfer_out' AS type,
            'transfer' AS document_type, t.id AS document_id, t.transfer_number AS document_number,
            NULL AS party, t.from_branch_id AS branch_id, fb.name AS branch_name,
            tb.name AS other_branch_name, sti.imei, 0 AS qty_in, SUM(sti.quantity) AS qty_out,
            SUM(sti.quantity * COALESCE(sti.unit_cost, 0)) / NULLIF(SUM(sti.quantity), 0) AS rate,
            u.full_name AS user_name
     FROM stock_transfer_items sti
     JOIN stock_transfers t ON t.id = sti.transfer_id AND t.business_id = :businessId
     JOIN branches fb ON fb.id = t.from_branch_id
     JOIN branches tb ON tb.id = t.to_branch_id
     LEFT JOIN mobile_units mu ON mu.id = sti.mobile_unit_id
     LEFT JOIN users u ON u.id = COALESCE(t.dispatched_by, t.created_by)
     WHERE ${itemCond.transfer} AND t.status <> 'cancelled'
       ${scopeBranchId === null ? "" : "AND t.from_branch_id = :scopeBranchId"}
     GROUP BY t.id, t.dispatched_at, t.created_at, t.transfer_number,
              t.from_branch_id, fb.name, tb.name, sti.imei, u.full_name`,
    params
  );
  transfersOut.forEach(push);

  const transfersIn = await query(
    `SELECT DATE(t.received_at) AS date, t.received_at AS date_time, 'transfer_in' AS type,
            'transfer' AS document_type, t.id AS document_id, t.transfer_number AS document_number,
            NULL AS party, t.to_branch_id AS branch_id, tb.name AS branch_name,
            fb.name AS other_branch_name, sti.imei,
            SUM(CASE WHEN sti.received_quantity > 0 THEN sti.received_quantity ELSE sti.quantity END) AS qty_in,
            0 AS qty_out,
            SUM(sti.quantity * COALESCE(sti.unit_cost, 0)) / NULLIF(SUM(sti.quantity), 0) AS rate,
            u.full_name AS user_name
     FROM stock_transfer_items sti
     JOIN stock_transfers t ON t.id = sti.transfer_id AND t.business_id = :businessId
     JOIN branches fb ON fb.id = t.from_branch_id
     JOIN branches tb ON tb.id = t.to_branch_id
     LEFT JOIN mobile_units mu ON mu.id = sti.mobile_unit_id
     LEFT JOIN users u ON u.id = t.received_by
     WHERE ${itemCond.transfer} AND t.status = 'completed' AND t.received_at IS NOT NULL
       ${scopeBranchId === null ? "" : "AND t.to_branch_id = :scopeBranchId"}
     GROUP BY t.id, t.received_at, t.transfer_number,
              t.to_branch_id, tb.name, fb.name, sti.imei, u.full_name`,
    params
  );
  transfersIn.forEach(push);

  if (kind === "product") {
    const adjustments = await query(
      `SELECT DATE(psm.created_at) AS date, psm.created_at AS date_time,
              psm.movement_type AS type, 'adjustment' AS document_type,
              psm.id AS document_id, CONCAT('ADJ-', psm.id) AS document_number,
              NULL AS party, psm.branch_id, b.name AS branch_name, NULL AS imei,
              CASE WHEN psm.movement_type = 'adjustment_in' THEN psm.quantity ELSE 0 END AS qty_in,
              CASE WHEN psm.movement_type = 'adjustment_out' THEN psm.quantity ELSE 0 END AS qty_out,
              psm.unit_cost AS rate, u.full_name AS user_name, psm.notes
       FROM product_stock_movements psm
       JOIN branches b ON b.id = psm.branch_id AND b.business_id = :businessId
       LEFT JOIN users u ON u.id = psm.created_by
       WHERE psm.business_id = :businessId AND psm.product_id = :itemId${branchCond("psm")}`,
      params
    );
    adjustments.forEach(push);
  } else {
    const adjustments = await query(
      `SELECT DATE(sm.created_at) AS date, sm.created_at AS date_time,
              sm.movement_type AS type, 'adjustment' AS document_type,
              sm.id AS document_id, CONCAT('ADJ-', sm.id) AS document_number,
              NULL AS party, sm.branch_id, b.name AS branch_name, mu.imei,
              CASE WHEN sm.movement_type = 'adjustment_in' THEN ABS(sm.quantity) ELSE 0 END AS qty_in,
              CASE WHEN sm.movement_type = 'adjustment_out' THEN ABS(sm.quantity) ELSE 0 END AS qty_out,
              COALESCE(sm.unit_cost, sm.unit_price) AS rate, u.full_name AS user_name
       FROM stock_movements sm
       JOIN branches b ON b.id = sm.branch_id AND b.business_id = :businessId
       LEFT JOIN mobile_units mu ON mu.id = sm.mobile_unit_id
       LEFT JOIN users u ON u.id = sm.created_by
       WHERE sm.business_id = :businessId AND sm.model_id = :itemId
         AND sm.movement_type IN ('adjustment_in', 'adjustment_out')${branchCond("sm")}`,
      params
    );
    adjustments.forEach(push);
  }

  const typeOrder = { opening: 0, purchase: 1, transfer_in: 2, sale_return: 3, adjustment_in: 4, sale: 5, purchase_return: 6, transfer_out: 7, adjustment_out: 8 };
  movements.sort((a, b) =>
    String(a.date).localeCompare(String(b.date)) ||
    String(a.dateTime).localeCompare(String(b.dateTime)) ||
    (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9) ||
    Number(a.documentId || 0) - Number(b.documentId || 0)
  );

  let balance = 0;
  for (const movement of movements) {
    balance += movement.qtyIn - movement.qtyOut;
    movement.balance = balance;
  }
  const ledgerClosingAllTime = balance;

  const openingBalance = movements
    .filter((m) => m.date < from)
    .reduce((sum, m) => sum + m.qtyIn - m.qtyOut, 0);
  const period = movements.filter((m) => m.date >= from && m.date <= to);
  const sumType = (types, field) => period
    .filter((m) => types.includes(m.type))
    .reduce((sum, m) => sum + m[field], 0);

  const summary = {
    opening: openingBalance,
    openingStock: sumType(["opening"], "qtyIn"),
    purchased: sumType(["purchase"], "qtyIn"),
    sold: sumType(["sale"], "qtyOut"),
    saleReturns: sumType(["sale_return"], "qtyIn"),
    purchaseReturns: sumType(["purchase_return"], "qtyOut"),
    transfersIn: sumType(["transfer_in"], "qtyIn"),
    transfersOut: sumType(["transfer_out"], "qtyOut"),
    adjustmentsIn: sumType(["adjustment_in"], "qtyIn"),
    adjustmentsOut: sumType(["adjustment_out"], "qtyOut")
  };
  summary.closing = summary.opening + summary.openingStock + summary.purchased
    + summary.saleReturns + summary.transfersIn + summary.adjustmentsIn
    - summary.sold - summary.purchaseReturns - summary.transfersOut - summary.adjustmentsOut;

  return {
    item: { ...item, currentStock, avgCost },
    period: { from, to },
    branchId: scopeBranchId,
    isStaff: staff,
    summary,
    movements: period,
    units,
    reconciliation: {
      currentStock,
      ledgerClosingAllTime,
      difference: currentStock - ledgerClosingAllTime
    }
  };
}

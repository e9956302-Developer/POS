import { Router } from "express";
import { query, withTransaction } from "../../db/pool.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { badRequest } from "../../utils/http.js";
import { assertBranchAccess, assertTransferDestinationAccess, isBusinessAdmin, isSingleBranchStaff, requirePermission } from "../../middleware/auth.js";
import { buildInvoiceNumber } from "../../utils/invoice.js";
import { broadcastNotification } from "./notifications.js";
import { stockInAtRate, stockOutAtAverage } from "../../services/avgCost.js";

export const transfersRouter = Router();

transfersRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { branchId, status, search } = req.query;
    let sql = `
      SELECT t.*,
             fb.name AS from_branch_name,
             tb.name AS to_branch_name,
             u.full_name AS created_by_name,
             ru.full_name AS received_by_name,
             COUNT(ti.id) AS total_items,
             COALESCE(SUM(ti.quantity * COALESCE(ti.unit_cost, 0)), 0) AS transfer_value
      FROM stock_transfers t
      JOIN branches fb ON fb.id = t.from_branch_id
      JOIN branches tb ON tb.id = t.to_branch_id
      LEFT JOIN users u ON u.id = t.created_by
      LEFT JOIN users ru ON ru.id = t.received_by
      LEFT JOIN stock_transfer_items ti ON ti.transfer_id = t.id
      WHERE t.business_id = :businessId
    `;
    const params = { businessId: req.user.business_id };

    if (!isBusinessAdmin(req.user)) {
      sql += " AND (t.from_branch_id = :userBranchId OR t.to_branch_id = :userBranchId)";
      params.userBranchId = req.user.branch_id;
    } else if (branchId) {
      sql += " AND (t.from_branch_id = :branchId OR t.to_branch_id = :branchId)";
      params.branchId = branchId;
    }

    if (status) {
      sql += " AND t.status = :status";
      params.status = status;
    }

    if (search) {
      sql += " AND (t.transfer_number LIKE :search OR fb.name LIKE :search OR tb.name LIKE :search OR t.notes LIKE :search)";
      params.search = `%${search}%`;
    }

    sql += " GROUP BY t.id ORDER BY t.created_at DESC";
    const rows = await query(sql, params);
    res.json(rows);
  })
);

transfersRouter.get(
  "/destinations",
  asyncHandler(async (req, res) => {
    if (req.user.role_name === "top_admin") {
      const error = new Error("Top admin cannot access tenant branch data");
      error.status = 403;
      throw error;
    }
    const rows = await query(
      `SELECT b.id, b.name, b.code
       FROM branches b
       JOIN branch_subscriptions bs ON bs.branch_id = b.id
       WHERE b.business_id = :businessId
         AND b.is_active = 1
         AND bs.status IN ('active', 'trialing', 'grace')
         AND (CASE WHEN bs.status = 'grace' THEN COALESCE(bs.grace_ends_on, bs.current_period_ends_on, bs.trial_ends_on) ELSE COALESCE(bs.current_period_ends_on, bs.trial_ends_on) END IS NULL
              OR CASE WHEN bs.status = 'grace' THEN COALESCE(bs.grace_ends_on, bs.current_period_ends_on, bs.trial_ends_on) ELSE COALESCE(bs.current_period_ends_on, bs.trial_ends_on) END >= CURDATE())
         AND (:ownBranchId IS NULL OR b.id <> :ownBranchId)
       ORDER BY b.name`,
      {
        businessId: req.user.business_id,
        ownBranchId: isSingleBranchStaff(req.user) ? req.user.branch_id : null
      }
    );
    res.json(rows);
  })
);

transfersRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const [transfer] = await query(
      `SELECT t.*,
              fb.name AS from_branch_name,
              tb.name AS to_branch_name,
              u.full_name AS created_by_name,
              ru.full_name AS received_by_name
       FROM stock_transfers t
       JOIN branches fb ON fb.id = t.from_branch_id
       JOIN branches tb ON tb.id = t.to_branch_id
       LEFT JOIN users u ON u.id = t.created_by
       LEFT JOIN users ru ON ru.id = t.received_by
       WHERE t.id = ? AND t.business_id = ?`,
      [req.params.id, req.user.business_id]
    );

    if (!transfer) {
      const error = new Error("Transfer not found");
      error.status = 404;
      throw error;
    }

    if (
      isSingleBranchStaff(req.user) &&
      Number(transfer.from_branch_id) !== Number(req.user.branch_id) &&
      Number(transfer.to_branch_id) !== Number(req.user.branch_id)
    ) {
      const error = new Error("Transfer not found");
      error.status = 404;
      throw error;
    }

    const items = await query(
      `SELECT ti.*,
              p.name AS product_name,
              p.sku AS product_sku,
              mm.company AS handset_company,
              mm.model_name AS handset_model
       FROM stock_transfer_items ti
       LEFT JOIN products p ON p.id = ti.product_id
       LEFT JOIN mobile_models mm ON mm.id = ti.model_id
       WHERE ti.transfer_id = ?`,
      [transfer.id]
    );

    res.json({ ...transfer, items });
  })
);

transfersRouter.post(
  "/",
  requirePermission("inventory", "create"),
  asyncHandler(async (req, res) => {
    const { items = [], notes } = req.body;
    const toBranchId = req.body.toBranchId || req.body.destinationBranchId;
    const fromBranchId = isSingleBranchStaff(req.user)
      ? req.user.branch_id
      : (req.body.fromBranchId || req.body.sourceBranchId);

    if (!fromBranchId || !toBranchId) {
      throw badRequest("Destination branch is required");
    }

    if (Number(fromBranchId) === Number(toBranchId)) {
      throw badRequest("Source and destination branch cannot be the same");
    }

    if (!Array.isArray(items) || !items.length) {
      throw badRequest("At least one item must be included in the transfer");
    }

    await assertBranchAccess(req.user, fromBranchId);
    await assertTransferDestinationAccess(req.user, toBranchId);

    const transferId = await withTransaction(async (connection) => {
      // 1. Create transfer record
      const [insertResult] = await connection.execute(
        `INSERT INTO stock_transfers
         (business_id, transfer_number, from_branch_id, to_branch_id, status, notes, created_by, dispatched_by, dispatched_at)
         VALUES (?, 'TEMP', ?, ?, 'in_transit', ?, ?, ?, NOW())`,
        [req.user.business_id, fromBranchId, toBranchId, notes || null, req.user.id, req.user.id]
      );
      const newTransferId = insertResult.insertId;
      const transferNumber = buildInvoiceNumber("TRF", newTransferId);

      await connection.execute(
        "UPDATE stock_transfers SET transfer_number = ? WHERE id = ?",
        [transferNumber, newTransferId]
      );

      // 2. Process each item
      for (const item of items) {
        if (item.imei) {
          const cleanImei = String(item.imei).trim();
          const [units] = await connection.execute(
            `SELECT id, imei, model_id, current_status
             FROM mobile_units
             WHERE business_id = ? AND branch_id = ? AND imei = ? FOR UPDATE`,
            [req.user.business_id, fromBranchId, cleanImei]
          );

          if (!units.length) {
            throw badRequest(`IMEI ${cleanImei} not found at source branch`);
          }

          const unit = units[0];
          if (unit.current_status !== "in_stock") {
            throw badRequest(`IMEI ${cleanImei} is currently ${unit.current_status} and cannot be transferred`);
          }

          // Lock handset to in_transit
          await connection.execute(
            "UPDATE mobile_units SET current_status = 'in_transit' WHERE id = ?",
            [unit.id]
          );

          await connection.execute(
            `INSERT INTO stock_transfer_items
             (transfer_id, mobile_unit_id, imei, model_id, quantity, item_status)
             VALUES (?, ?, ?, ?, 1, 'in_transit')`,
            [newTransferId, unit.id, cleanImei, unit.model_id]
          );

          await connection.execute(
            `INSERT INTO stock_movements
             (business_id, branch_id, mobile_unit_id, model_id, movement_type, reference_type, reference_id, quantity, created_by)
             VALUES (?, ?, ?, ?, 'transfer_out', 'stock_transfer', ?, -1, ?)`,
            [req.user.business_id, fromBranchId, unit.id, unit.model_id, newTransferId, req.user.id]
          );
        } else if (item.productId) {
          const qty = Number(item.quantity || 1);
          if (qty <= 0) {
            throw badRequest("Product quantity must be greater than 0");
          }

          const out = await stockOutAtAverage(connection, {
            businessId: req.user.business_id, branchId: fromBranchId,
            productId: Number(item.productId), quantity: qty
          });
          await connection.execute(
            `INSERT INTO stock_transfer_items
             (transfer_id, product_id, quantity, unit_cost, item_status)
             VALUES (?, ?, ?, ?, 'in_transit')`,
            [newTransferId, item.productId, qty, out.snapshotRate]
          );
        } else {
          throw badRequest("Each item must have an imei or productId");
        }
      }

      await connection.execute(
        `INSERT INTO notifications (branch_id, notification_type, reference_type, reference_id, title, message)
         VALUES (?, 'stock_transfer', 'stock_transfer', ?, ?, ?)`,
        [
          toBranchId,
          newTransferId,
          "Incoming Stock Transfer",
          `Transfer ${transferNumber} has been dispatched to your branch.`
        ]
      );

      return newTransferId;
    });

    const [transfer] = await query("SELECT * FROM stock_transfers WHERE id = ?", [transferId]);

    broadcastNotification({
      businessId: req.user.business_id,
      branchId: toBranchId,
      notification: {
        type: "stock_transfer",
        title: "Incoming Stock Transfer",
        message: `Transfer ${transfer.transfer_number} has been dispatched to your branch.`,
        transferId: transfer.id
      }
    });

    res.status(201).json(transfer);
  })
);

transfersRouter.post(
  "/:id/receive",
  requirePermission("inventory", "edit"),
  asyncHandler(async (req, res) => {
    const [transfer] = await query(
      "SELECT * FROM stock_transfers WHERE id = ? AND business_id = ?",
      [req.params.id, req.user.business_id]
    );

    if (!transfer) {
      const error = new Error("Transfer not found");
      error.status = 404;
      throw error;
    }

    if (transfer.status !== "in_transit") {
      throw badRequest(`Cannot receive transfer with status '${transfer.status}'`);
    }

    await assertBranchAccess(req.user, transfer.to_branch_id);

    await withTransaction(async (connection) => {
      const [items] = await connection.execute(
        "SELECT * FROM stock_transfer_items WHERE transfer_id = ?",
        [transfer.id]
      );

      for (const item of items) {
        if (item.mobile_unit_id) {
          // Handset arrived at destination branch
          await connection.execute(
            `UPDATE mobile_units
             SET branch_id = ?, current_status = 'in_stock'
             WHERE id = ?`,
            [transfer.to_branch_id, item.mobile_unit_id]
          );

          await connection.execute(
            `INSERT INTO stock_movements
             (business_id, branch_id, mobile_unit_id, model_id, movement_type, reference_type, reference_id, quantity, created_by)
             VALUES (?, ?, ?, ?, 'transfer_in', 'stock_transfer', ?, 1, ?)`,
            [req.user.business_id, transfer.to_branch_id, item.mobile_unit_id, item.model_id, transfer.id, req.user.id]
          );
        } else if (item.product_id) {
          let rate = item.unit_cost != null ? Number(item.unit_cost) : null;
          if (rate == null) {
            const [src] = await connection.execute(
              `SELECT COALESCE(ps.avg_cost, p.cost_price, 0) AS rate
               FROM products p
               LEFT JOIN product_stocks ps ON ps.product_id = p.id AND ps.branch_id = ?
               WHERE p.id = ?`,
              [transfer.from_branch_id, item.product_id]
            );
            rate = Number(src[0]?.rate || 0);
          }
          await stockInAtRate(connection, {
            businessId: req.user.business_id, branchId: transfer.to_branch_id,
            productId: item.product_id, quantity: Number(item.quantity), rate
          });
        }

        await connection.execute(
          `UPDATE stock_transfer_items
           SET received_quantity = quantity, item_status = 'received'
           WHERE id = ?`,
          [item.id]
        );
      }

      await connection.execute(
        `UPDATE stock_transfers
         SET status = 'completed', received_by = ?, received_at = NOW()
         WHERE id = ?`,
        [req.user.id, transfer.id]
      );
    });

    const [updated] = await query("SELECT * FROM stock_transfers WHERE id = ?", [transfer.id]);
    res.json(updated);
  })
);

transfersRouter.post(
  "/:id/cancel",
  requirePermission("inventory", "delete"),
  asyncHandler(async (req, res) => {
    const [transfer] = await query(
      "SELECT * FROM stock_transfers WHERE id = ? AND business_id = ?",
      [req.params.id, req.user.business_id]
    );

    if (!transfer) {
      const error = new Error("Transfer not found");
      error.status = 404;
      throw error;
    }

    if (transfer.status !== "in_transit") {
      throw badRequest(`Cannot cancel transfer with status '${transfer.status}'`);
    }

    await assertBranchAccess(req.user, transfer.from_branch_id);

    await withTransaction(async (connection) => {
      const [items] = await connection.execute(
        "SELECT * FROM stock_transfer_items WHERE transfer_id = ?",
        [transfer.id]
      );

      for (const item of items) {
        if (item.mobile_unit_id) {
          // Revert handset back to in_stock at source branch
          await connection.execute(
            `UPDATE mobile_units
             SET current_status = 'in_stock'
             WHERE id = ? AND current_status = 'in_transit'`,
            [item.mobile_unit_id]
          );
        } else if (item.product_id) {
          let rate = item.unit_cost != null ? Number(item.unit_cost) : null;
          if (rate == null) {
            const [src] = await connection.execute(
              `SELECT COALESCE(ps.avg_cost, p.cost_price, 0) AS rate
               FROM products p
               LEFT JOIN product_stocks ps ON ps.product_id = p.id AND ps.branch_id = ?
               WHERE p.id = ?`,
              [transfer.from_branch_id, item.product_id]
            );
            rate = Number(src[0]?.rate || 0);
          }
          await stockInAtRate(connection, {
            businessId: req.user.business_id, branchId: transfer.from_branch_id,
            productId: item.product_id, quantity: Number(item.quantity), rate
          });
        }
      }

      await connection.execute(
        "UPDATE stock_transfers SET status = 'cancelled' WHERE id = ?",
        [transfer.id]
      );
    });

    const [updated] = await query("SELECT * FROM stock_transfers WHERE id = ?", [transfer.id]);
    res.json(updated);
  })
);

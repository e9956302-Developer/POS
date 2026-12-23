import { pool, query } from "./pool.js";

// Weighted average cost (F13, owner-approved 23 Dec 2026). Additive only:
// - product_stocks.avg_cost / last_purchase_rate (per product per branch)
// - purchase_order_items.landed_unit_cost (rate after discount/tax share)
// - sale_order_items.unit_cost (cost snapshot at sale time; NULL for
//   historical sales, which keep current-cost COGS as before)
// - order_return_items.unit_cost (original snapshot / purchase rate)
// - stock_transfer_items.unit_cost (source branch average carried over)
// Existing stock seeds avg_cost from the product master cost (opening
// cost when set). No historical figures are recalculated.
async function tableExists(tableName) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [tableName]
  );
  return Number(rows[0]?.count || 0) > 0;
}

async function columnExists(tableName, columnName) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tableName, columnName]
  );
  return Number(rows[0]?.count || 0) > 0;
}

const COLUMNS = [
  ["product_stocks", "avg_cost", "ALTER TABLE product_stocks ADD COLUMN avg_cost DECIMAL(14,4) NOT NULL DEFAULT 0 AFTER quantity"],
  ["product_stocks", "last_purchase_rate", "ALTER TABLE product_stocks ADD COLUMN last_purchase_rate DECIMAL(12,2) NULL AFTER avg_cost"],
  ["purchase_order_items", "landed_unit_cost", "ALTER TABLE purchase_order_items ADD COLUMN landed_unit_cost DECIMAL(14,4) NULL AFTER unit_cost"],
  ["sale_order_items", "unit_cost", "ALTER TABLE sale_order_items ADD COLUMN unit_cost DECIMAL(14,4) NULL AFTER unit_price"],
  ["order_return_items", "unit_cost", "ALTER TABLE order_return_items ADD COLUMN unit_cost DECIMAL(14,4) NULL AFTER refund_rate"],
  ["stock_transfer_items", "unit_cost", "ALTER TABLE stock_transfer_items ADD COLUMN unit_cost DECIMAL(14,4) NULL AFTER quantity"]
];

export async function migrateAvgCost() {
  console.log("=== Checking Weighted Average Cost Migration ===");
  let addedAvgCost = false;
  for (const [table, column, sql] of COLUMNS) {
    if ((await tableExists(table)) && !(await columnExists(table, column))) {
      await query(sql);
      console.log(`✔ Added ${column} to ${table}`);
      if (table === "product_stocks" && column === "avg_cost") addedAvgCost = true;
    }
  }
  if (addedAvgCost && (await tableExists("products"))) {
    // One-time seed for stock that already exists: opening cost when the
    // product carries one, otherwise current master cost.
    await query(
      `UPDATE product_stocks ps
       JOIN products p ON p.id = ps.product_id
       SET ps.avg_cost = CASE
             WHEN COALESCE(p.opening_cost_price, 0) > 0 THEN p.opening_cost_price
             ELSE COALESCE(p.cost_price, 0)
           END`
    );
    console.log("✔ Seeded avg_cost for existing stock from opening/master cost");
  }
  console.log("=== Weighted Average Cost Migration Complete ===");
}

if (process.argv[1] && process.argv[1].endsWith("migrateAvgCost.js")) {
  migrateAvgCost()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}

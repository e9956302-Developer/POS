import { query } from "./pool.js";

// Item inventory history (owner-approved 27 Dec 2026): product stock
// adjustments previously changed product_stocks with no ledger record, so
// an item's history could never explain them. This table records every
// adjustment from now on; historical adjustments stay visible as the plain
// reconciliation difference on the history page, never plugged.
export async function migrateItemHistory() {
  await query(`
    CREATE TABLE IF NOT EXISTS product_stock_movements (
      id INT AUTO_INCREMENT PRIMARY KEY,
      business_id INT NOT NULL,
      branch_id INT NOT NULL,
      product_id INT NOT NULL,
      movement_type ENUM('adjustment_in', 'adjustment_out') NOT NULL,
      quantity INT NOT NULL DEFAULT 0,
      unit_cost DECIMAL(14,4) NULL,
      notes VARCHAR(255) NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_psm_product (business_id, product_id, created_at),
      INDEX idx_psm_branch (business_id, branch_id),
      FOREIGN KEY (business_id) REFERENCES businesses(id),
      FOREIGN KEY (branch_id) REFERENCES branches(id),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )
  `);
}

if (process.argv[1] && process.argv[1].endsWith("migrateItemHistory.js")) {
  migrateItemHistory()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}

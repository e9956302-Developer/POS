import { query } from "./pool.js";

// Balance Sheet (owner-approved 27 Dec 2026): opening balance per cash/bank
// account, per branch. One row per (business, branch, account); editing the
// opening balance updates that row. Idempotent, runs on server start via
// runMigrations and is also declared in schema.sql for fresh installs.
export async function migrateBalanceSheet() {
  await query(`
    CREATE TABLE IF NOT EXISTS account_opening_balances (
      id INT AUTO_INCREMENT PRIMARY KEY,
      business_id INT NOT NULL,
      branch_id INT NOT NULL,
      account VARCHAR(50) NOT NULL DEFAULT 'cash',
      opening_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      balance_date DATE NOT NULL,
      notes VARCHAR(255) NULL,
      created_by INT NULL,
      updated_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_account_opening (business_id, branch_id, account),
      INDEX idx_account_opening_branch (business_id, branch_id),
      FOREIGN KEY (business_id) REFERENCES businesses(id),
      FOREIGN KEY (branch_id) REFERENCES branches(id)
    )
  `);
}

if (process.argv[1] && process.argv[1].endsWith("migrateBalanceSheet.js")) {
  migrateBalanceSheet()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}

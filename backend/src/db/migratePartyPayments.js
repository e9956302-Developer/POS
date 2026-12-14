import { pool, query } from "./pool.js";

async function tableExists(tableName) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS count
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?`,
    [tableName]
  );
  return Number(rows[0]?.count || 0) > 0;
}

async function columnExists(tableName, columnName) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS count
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?`,
    [tableName, columnName]
  );
  return Number(rows[0]?.count || 0) > 0;
}

export async function migratePartyPayments() {
  console.log("=== Checking Party Payments & Allocations Migration ===");

  // 1. Alter payments table columns
  if (await tableExists("payments")) {
    try {
      await query("ALTER TABLE payments MODIFY COLUMN reference_type VARCHAR(50) NOT NULL");
    } catch (e) {
      console.warn("Notice altering payments.reference_type:", e.message);
    }

    try {
      await query("ALTER TABLE payments MODIFY COLUMN reference_id INT NULL DEFAULT NULL");
    } catch (e) {
      console.warn("Notice altering payments.reference_id:", e.message);
    }

    try {
      await query("ALTER TABLE payments MODIFY COLUMN payment_method VARCHAR(50) NOT NULL DEFAULT 'cash'");
    } catch (e) {
      console.warn("Notice altering payments.payment_method:", e.message);
    }

    if (!(await columnExists("payments", "payment_number"))) {
      await query("ALTER TABLE payments ADD COLUMN payment_number VARCHAR(100) NULL AFTER id");
      console.log("✔ Added payment_number to payments");
    }

    if (!(await columnExists("payments", "account"))) {
      await query("ALTER TABLE payments ADD COLUMN account VARCHAR(100) NULL AFTER payment_method");
      console.log("✔ Added account to payments");
    }

    if (!(await columnExists("payments", "applied_amount"))) {
      await query("ALTER TABLE payments ADD COLUMN applied_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER amount");
      console.log("✔ Added applied_amount to payments");
    }

    if (!(await columnExists("payments", "advance_amount"))) {
      await query("ALTER TABLE payments ADD COLUMN advance_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER applied_amount");
      console.log("✔ Added advance_amount to payments");
    }

    if (!(await columnExists("payments", "reference_number"))) {
      await query("ALTER TABLE payments ADD COLUMN reference_number VARCHAR(120) NULL AFTER account");
      console.log("✔ Added reference_number to payments");
    }
  }

  // 2. Create payment_allocations table
  await query(`
    CREATE TABLE IF NOT EXISTS payment_allocations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      payment_id INT NOT NULL,
      reference_type VARCHAR(50) NOT NULL,
      reference_id INT NULL,
      reference_number VARCHAR(100) NULL,
      applied_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE
    )
  `);
  console.log("✔ Ensured payment_allocations table exists");

  // 3. Alter parties table for opening balance paid & advance balance
  if (await tableExists("parties")) {
    if (!(await columnExists("parties", "opening_balance_paid"))) {
      await query("ALTER TABLE parties ADD COLUMN opening_balance_paid DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER opening_balance_date");
      console.log("✔ Added opening_balance_paid to parties");
    }

    if (!(await columnExists("parties", "advance_balance"))) {
      await query("ALTER TABLE parties ADD COLUMN advance_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER opening_balance_paid");
      console.log("✔ Added advance_balance to parties");
    }
  }

  console.log("=== Party Payments Migration Complete ===");
}

if (process.argv[1] && process.argv[1].endsWith("migratePartyPayments.js")) {
  migratePartyPayments()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}

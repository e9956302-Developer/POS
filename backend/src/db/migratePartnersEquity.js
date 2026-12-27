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

export async function migratePartnersEquity() {
  console.log("=== Checking Partners Equity & Dividend History Migration ===");

  // 1. Branch share history (effective-dated)
  await query(`
    CREATE TABLE IF NOT EXISTS partner_branch_share_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      business_id INT NOT NULL,
      branch_id INT NOT NULL,
      partner_id INT NOT NULL,
      share_percentage DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
      effective_from DATE NOT NULL,
      effective_to DATE NULL,
      changed_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_pbsh_branch_dates (business_id, branch_id, effective_from, effective_to),
      FOREIGN KEY (business_id) REFERENCES businesses(id),
      FOREIGN KEY (branch_id) REFERENCES branches(id),
      FOREIGN KEY (partner_id) REFERENCES partners(id) ON DELETE CASCADE
    )
  `);

  // Seed initial share history from existing partner_branch_shares if not yet seeded
  if (await tableExists("partner_branch_shares")) {
    await query(`
      INSERT INTO partner_branch_share_history
        (business_id, branch_id, partner_id, share_percentage, effective_from, effective_to, changed_by)
      SELECT pbs.business_id, pbs.branch_id, pbs.partner_id, pbs.share_percentage,
             DATE(COALESCE(pbs.created_at, CURRENT_TIMESTAMP)), NULL, NULL
      FROM partner_branch_shares pbs
      WHERE pbs.share_percentage > 0
        AND NOT EXISTS (
          SELECT 1 FROM partner_branch_share_history h
          WHERE h.business_id = pbs.business_id
            AND h.branch_id = pbs.branch_id
            AND h.partner_id = pbs.partner_id
        )
    `);
  }

  // 2. Partner opening balances (explicit dated records per branch & component)
  await query(`
    CREATE TABLE IF NOT EXISTS partner_opening_balances (
      id INT AUTO_INCREMENT PRIMARY KEY,
      business_id INT NOT NULL,
      branch_id INT NOT NULL,
      partner_id INT NOT NULL,
      component ENUM('capital', 'current_profit') NOT NULL,
      amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      balance_date DATE NOT NULL,
      reason VARCHAR(255) NOT NULL,
      created_by INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_pob_partner (business_id, partner_id, branch_id),
      FOREIGN KEY (business_id) REFERENCES businesses(id),
      FOREIGN KEY (branch_id) REFERENCES branches(id),
      FOREIGN KEY (partner_id) REFERENCES partners(id) ON DELETE CASCADE
    )
  `);

  // 3. Dividend declarations (and loss allocations)
  await query(`
    CREATE TABLE IF NOT EXISTS dividend_declarations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      business_id INT NOT NULL,
      branch_id INT NOT NULL,
      declaration_number VARCHAR(60) NOT NULL,
      declaration_type ENUM('dividend', 'loss_allocation', 'legacy_review') NOT NULL DEFAULT 'dividend',
      period_start DATE NULL,
      period_end DATE NULL,
      period_label VARCHAR(120) NULL,
      profit_breakdown_json JSON NULL,
      net_profit DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      total_declared DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      retained_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      status ENUM('open', 'partially_disbursed', 'fully_disbursed', 'loss_allocated', 'reversed', 'legacy_needs_review') NOT NULL DEFAULT 'open',
      is_reversed TINYINT(1) NOT NULL DEFAULT 0,
      reversed_at DATETIME NULL,
      reversed_by INT NULL,
      reversal_reason TEXT NULL,
      declared_by INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_dd_biz_num (business_id, declaration_number),
      INDEX idx_dd_branch_dates (business_id, branch_id, period_start, period_end),
      FOREIGN KEY (business_id) REFERENCES businesses(id),
      FOREIGN KEY (branch_id) REFERENCES branches(id)
    )
  `);

  // 4. Declaration partner lines
  await query(`
    CREATE TABLE IF NOT EXISTS dividend_declaration_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      declaration_id INT NOT NULL,
      business_id INT NOT NULL,
      branch_id INT NOT NULL,
      partner_id INT NOT NULL,
      share_percentage DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
      allocated_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      declared_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      paid_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      remaining_payable DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      status ENUM('unpaid', 'partially_paid', 'paid', 'loss_allocated', 'reversed') NOT NULL DEFAULT 'unpaid',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ddl_partner (business_id, partner_id, remaining_payable),
      FOREIGN KEY (declaration_id) REFERENCES dividend_declarations(id) ON DELETE CASCADE,
      FOREIGN KEY (partner_id) REFERENCES partners(id) ON DELETE CASCADE
    )
  `);

  // 5. Dividend payout allocations (links DIV transaction -> declaration line)
  await query(`
    CREATE TABLE IF NOT EXISTS dividend_payout_allocations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      business_id INT NOT NULL,
      partner_transaction_id INT NOT NULL,
      declaration_id INT NOT NULL,
      declaration_line_id INT NOT NULL,
      partner_id INT NOT NULL,
      allocated_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      is_reversed TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_dpa_tx (partner_transaction_id),
      INDEX idx_dpa_line (declaration_line_id),
      FOREIGN KEY (partner_transaction_id) REFERENCES partner_transactions(id) ON DELETE CASCADE,
      FOREIGN KEY (declaration_id) REFERENCES dividend_declarations(id) ON DELETE CASCADE,
      FOREIGN KEY (declaration_line_id) REFERENCES dividend_declaration_lines(id) ON DELETE CASCADE
    )
  `);

  // 6. Immutable Dividend History Events & All-Partner Snapshots
  await query(`
    CREATE TABLE IF NOT EXISTS dividend_history_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      business_id INT NOT NULL,
      branch_id INT NOT NULL,
      declaration_id INT NULL,
      partner_id INT NULL,
      partner_transaction_id INT NULL,
      event_type VARCHAR(50) NOT NULL,
      event_title VARCHAR(150) NOT NULL,
      period_start DATE NULL,
      period_end DATE NULL,
      amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      voucher_number VARCHAR(60) NULL,
      account VARCHAR(50) NULL,
      payment_method VARCHAR(50) NULL,
      reference_details VARCHAR(255) NULL,
      notes TEXT NULL,
      linked_event_id INT NULL,
      created_by INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_dhe_biz_date (business_id, created_at),
      INDEX idx_dhe_decl (declaration_id),
      INDEX idx_dhe_partner (partner_id)
    )
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS dividend_history_snapshots (
      id INT AUTO_INCREMENT PRIMARY KEY,
      history_event_id INT NOT NULL,
      partner_id INT NOT NULL,
      share_percentage DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
      declared_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      paid_before DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      paid_in_event DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      paid_after DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      remaining_before DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      remaining_after DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      status_after VARCHAR(40) NOT NULL,
      consolidated_payable_before DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      consolidated_payable_after DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      FOREIGN KEY (history_event_id) REFERENCES dividend_history_events(id) ON DELETE CASCADE
    )
  `);

  // 7. Extend partner_transactions for account, component, reversal, and legacy review
  if (await tableExists("partner_transactions")) {
    // Canonical account values include mobile_wallet, which the original
    // payment_method ENUM('cash','bank_transfer','cheque','online') cannot
    // store (wallet capital truncated/500). Widen to VARCHAR like payments.
    await query("ALTER TABLE partner_transactions MODIFY COLUMN payment_method VARCHAR(50) NOT NULL DEFAULT 'cash'");
    if (!(await columnExists("partner_transactions", "account"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN account VARCHAR(50) NULL AFTER payment_method");
    }
    if (!(await columnExists("partner_transactions", "affected_component"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN affected_component VARCHAR(30) NULL AFTER account");
    }
    if (!(await columnExists("partner_transactions", "component_balance_before"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN component_balance_before DECIMAL(14,2) NULL AFTER affected_component");
    }
    if (!(await columnExists("partner_transactions", "component_balance_after"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN component_balance_after DECIMAL(14,2) NULL AFTER component_balance_before");
    }
    if (!(await columnExists("partner_transactions", "is_reversed"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN is_reversed TINYINT(1) NOT NULL DEFAULT 0 AFTER notes");
    }
    if (!(await columnExists("partner_transactions", "reversed_at"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN reversed_at DATETIME NULL AFTER is_reversed");
    }
    if (!(await columnExists("partner_transactions", "reversed_by"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN reversed_by INT NULL AFTER reversed_at");
    }
    if (!(await columnExists("partner_transactions", "reversal_reason"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN reversal_reason TEXT NULL AFTER reversed_by");
    }
    if (!(await columnExists("partner_transactions", "reversed_transaction_id"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN reversed_transaction_id INT NULL AFTER reversal_reason");
    }
    if (!(await columnExists("partner_transactions", "is_legacy_review"))) {
      await query("ALTER TABLE partner_transactions ADD COLUMN is_legacy_review TINYINT(1) NOT NULL DEFAULT 0 AFTER reversed_transaction_id");
    }

    // Classify existing transactions into equity components without changing amounts/dates/vouchers
    await query(`
      UPDATE partner_transactions
      SET account = COALESCE(account, payment_method, 'cash'),
          affected_component = CASE
            WHEN transaction_type IN ('capital_injection', 'capital_withdrawal') THEN 'capital'
            WHEN transaction_type = 'drawing' THEN 'current_profit'
            WHEN transaction_type = 'dividend_payout' THEN 'dividend_payable'
            ELSE affected_component
          END
      WHERE affected_component IS NULL
    `);

    // Mark historical dividend_payouts without a linked declaration allocation as Legacy - Needs Review
    await query(`
      UPDATE partner_transactions pt
      SET pt.is_legacy_review = 1
      WHERE pt.transaction_type = 'dividend_payout'
        AND COALESCE(pt.is_reversed, 0) = 0
        AND NOT EXISTS (
          SELECT 1 FROM dividend_payout_allocations dpa WHERE dpa.partner_transaction_id = pt.id
        )
    `);
  }

  // 8. Expense paid-from account/method and repair parts cost / refunds,
  //    so profit and account balances use recorded data instead of assumptions.
  if (await tableExists("expenses")) {
    if (!(await columnExists("expenses", "payment_method"))) {
      await query("ALTER TABLE expenses ADD COLUMN payment_method VARCHAR(50) NULL AFTER amount");
    }
    if (!(await columnExists("expenses", "account"))) {
      await query("ALTER TABLE expenses ADD COLUMN account VARCHAR(50) NULL AFTER payment_method");
    }
  }
  if (await tableExists("repair_tickets")) {
    if (!(await columnExists("repair_tickets", "parts_cost"))) {
      await query("ALTER TABLE repair_tickets ADD COLUMN parts_cost DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER actual_cost");
    }
    if (!(await columnExists("repair_tickets", "refund_amount"))) {
      await query("ALTER TABLE repair_tickets ADD COLUMN refund_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER parts_cost");
    }
  }

  console.log("=== Partners Equity & Dividend History Migration Complete ===");
}

if (process.argv[1] && process.argv[1].endsWith("migratePartnersEquity.js")) {
  migratePartnersEquity()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}

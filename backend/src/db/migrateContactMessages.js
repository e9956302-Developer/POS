import { query } from "./pool.js";

// Contact form (owner-approved 24 Dec 2026): landing "Contact us" form
// for demo / information / complaint etc. Submissions are saved here and
// read only in the Top Admin portal. No email is sent.
export async function migrateContactMessages() {
  await query(`
    CREATE TABLE IF NOT EXISTS contact_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      mobile VARCHAR(30) NOT NULL,
      business_name VARCHAR(160) NULL,
      city VARCHAR(80) NULL,
      message_type VARCHAR(30) NOT NULL DEFAULT 'information',
      message TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'new',
      ip_address VARCHAR(45) NULL,
      user_agent VARCHAR(255) NULL,
      handled_by INT NULL,
      handled_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_contact_messages_status (status),
      INDEX idx_contact_messages_type (message_type),
      INDEX idx_contact_messages_created (created_at),
      FOREIGN KEY (handled_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `);
  console.log("✔ Ensured contact_messages table exists");
}

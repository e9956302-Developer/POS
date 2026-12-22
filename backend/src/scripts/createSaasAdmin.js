import bcrypt from "bcryptjs";
import { query } from "../db/pool.js";

/**
 * Script to create or update a SaaS Platform Super Admin (role: top_admin).
 *
 * Usage (run directly on the server):
 *   SAAS_ADMIN_EMAIL=<email> SAAS_ADMIN_PASSWORD=<strong-password> \
 *     node src/scripts/createSaasAdmin.js [fullName]
 *
 * There are no default credentials. The password must be supplied
 * explicitly (minimum 12 characters) and is never printed. The account is
 * created with MFA unenrolled and must-change-password set, so the first
 * login forces a password change and TOTP authenticator enrollment before
 * any admin screen can be reached.
 */
async function main() {
  const emailArg = process.env.SAAS_ADMIN_EMAIL || "";
  const passwordArg = process.env.SAAS_ADMIN_PASSWORD || "";
  const nameArg = process.argv[2] || "SaaS Platform Administrator";

  const cleanEmail = emailArg.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    console.error("SAAS_ADMIN_EMAIL is required (no default admin account exists).");
    process.exit(1);
  }
  if (!passwordArg || passwordArg.length < 12) {
    console.error("SAAS_ADMIN_PASSWORD is required and must be at least 12 characters.");
    process.exit(1);
  }

  console.log(`\nRegistering SaaS Platform Super Admin (top_admin)`);
  console.log(` Email: ${cleanEmail}`);
  console.log(` Name:  ${nameArg}\n`);

  const [role] = await query("SELECT id FROM roles WHERE name = 'top_admin'");
  if (!role) {
    console.error("Role 'top_admin' not found. Run migrations first.");
    process.exit(1);
  }

  const passwordHash = await bcrypt.hash(passwordArg, 12);
  const [existingUser] = await query("SELECT id, full_name FROM users WHERE LOWER(email) = ?", [cleanEmail]);

  if (existingUser) {
    await query(
      `UPDATE users
       SET role_id = ?, business_id = NULL, branch_id = NULL, full_name = ?, password_hash = ?,
           is_active = 1, mfa_enabled = 0, mfa_secret = NULL, mfa_enrolled_at = NULL,
           must_change_password = 1, failed_login_attempts = 0, locked_until = NULL
       WHERE id = ?`,
      [role.id, nameArg, passwordHash, existingUser.id]
    );
    await query("DELETE FROM user_recovery_codes WHERE user_id = ?", [existingUser.id]);
    console.log(`User '${cleanEmail}' updated as SaaS Top Admin (ID: ${existingUser.id}). MFA was reset; fresh enrollment is required at next login.`);
  } else {
    const result = await query(
      `INSERT INTO users (business_id, role_id, branch_id, full_name, email, password_hash, is_active, mfa_enabled, mfa_secret, is_break_glass, must_change_password)
       VALUES (NULL, ?, NULL, ?, ?, ?, 1, 0, NULL, 0, 1)`,
      [role.id, nameArg, cleanEmail, passwordHash]
    );
    console.log(`New SaaS Top Admin registered with ID: ${result.insertId}.`);
  }

  console.log(`\nNext login will require a password change and TOTP authenticator enrollment.`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Failed to create SaaS admin:", err.message);
  process.exit(1);
});

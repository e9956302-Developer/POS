import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { env } from "../../config/env.js";
import { query } from "../../db/pool.js";
import { fetchUserSubscription, isBusinessAdmin, requireAuth, resolveUserPermissions } from "../../middleware/auth.js";
import { badRequest, notFound, isValidEmail } from "../../utils/http.js";
import {
  generateTotpSecret,
  generateTotpToken,
  generateTotpUri,
  verifyTotpToken,
  generateRecoveryCodes,
  hashRecoveryCode,
  verifyRecoveryCodeHash
} from "../../utils/totp.js";
import {
  createSession,
  rotateSession,
  revokeSession,
  revokeAllSessions,
  listActiveSessions
} from "../../services/sessionManager.js";
import {
  triggerSecurityAlert,
  createEmergencyLockToken,
  processEmergencyLock
} from "../../services/securityAlerts.js";
import { recordLoginEvent } from "../../services/loginLogger.js";
import {
  decideTopAdminLoginStep,
  decideOtherRoleLoginStep
} from "../../services/topAdminMfaPolicy.js";
import { isTotpSuspendedForRole, shouldChallengeTotp, shouldEnrollTotp } from "../../services/mfaPolicy.js";

export const authRouter = Router();

// In-memory rate limiting map (IP:account -> { count, expiresAt })
const loginAttempts = new Map();
const maxLoginAttempts = 5;
const lockoutThreshold = 10;
const loginWindowMs = 15 * 60 * 1000; // 15 minutes

function getClientIp(req) {
  return (
    req.ip ||
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    "127.0.0.1"
  );
}

function loginKey(req, email) {
  return `${getClientIp(req)}:${String(email || "").toLowerCase()}`;
}

function getAttemptRecord(req, email) {
  const key = loginKey(req, email);
  const now = Date.now();
  const attempt = loginAttempts.get(key);
  if (!attempt || attempt.expiresAt <= now) {
    const fresh = { count: 0, expiresAt: now + loginWindowMs };
    loginAttempts.set(key, fresh);
    return fresh;
  }
  return attempt;
}

function recordFailedLogin(req, email) {
  const attempt = getAttemptRecord(req, email);
  attempt.count += 1;
  return attempt.count;
}

function clearFailedLogins(req, email) {
  loginAttempts.delete(loginKey(req, email));
}

// MFA attempts share the login rate-limit budget: max 5 failures per
// 15 minutes per IP/account, then generic refusal until the window passes.
function mfaAttemptRecord(req, email) {
  return getAttemptRecord(req, `mfa:${String(email || "").toLowerCase()}`);
}

function recordFailedMfa(req, email) {
  const attempt = mfaAttemptRecord(req, email);
  attempt.count += 1;
  return attempt.count;
}

function clearFailedMfa(req, email) {
  loginAttempts.delete(loginKey(req, `mfa:${String(email || "").toLowerCase()}`));
}

async function rejectFailedMfa(req, res, user) {
  const count = recordFailedMfa(req, user.email);
  await recordLoginEvent({
    req,
    email: user.email,
    user,
    status: "mfa_failed",
    failureReason: "Invalid MFA verification code or recovery code",
    mfaOutcome: "failed"
  });
  if (count >= maxLoginAttempts) {
    return res.status(429).json({ message: "Too many attempts. Please try again later." });
  }
  return res.status(401).json({ message: "Invalid verification code or recovery code" });
}

// =========================================================================
// 1. PRIMARY LOGIN ENDPOINT (RATE LIMITED, PROGRESSIVE LOCKOUT, GENERIC ERRORS)
// =========================================================================
authRouter.post(
  "/login",
  asyncHandler(async (req, res) => {
    const { email, password, captchaToken } = req.body;
    const clientIp = getClientIp(req);

    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ message: "Please provide a valid email address" });
    }
    if (!password) {
      return res.status(401).json({ message: "Invalid email or password" });
    }

    const cleanEmail = String(email).trim().toLowerCase();

    // Lookup user by email first to check account-level lockout
    const rows = await query(
      `SELECT u.id, u.password_hash, u.full_name, u.email, u.business_id, u.branch_id,
              u.is_active AS user_is_active, u.mfa_enabled, u.mfa_secret, u.must_change_password,
              u.is_break_glass, u.failed_login_attempts, u.locked_until,
              r.name AS role_name,
              b.name AS business_name, b.code AS business_code, b.logo_url AS business_logo,
              b.phone AS business_phone, b.email AS business_email, b.address AS business_address,
              b.tax_number AS business_tax_number, b.currency AS business_currency,
              b.software_name AS business_software_name, b.tagline AS business_tagline, b.receipt_footer AS business_receipt_footer,
              b.is_active AS business_is_active,
              br.name AS branch_name, br.code AS branch_code, br.is_active AS branch_is_active
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN businesses b ON b.id = u.business_id
       LEFT JOIN branches br ON br.id = u.branch_id
       WHERE LOWER(u.email) = :email`,
      { email: cleanEmail }
    );

    // If account not found: record failed attempt, return generic error
    if (!rows.length) {
      const count = recordFailedLogin(req, cleanEmail);
      await recordLoginEvent({
        req,
        email: cleanEmail,
        status: "failed_password",
        failureReason: "User account does not exist or invalid email"
      });
      if (count > maxLoginAttempts) {
        return res.status(429).json({
          message: "Too many login attempts. Please try again later.",
          captchaRequired: true
        });
      }
      return res.status(401).json({
        message: "Invalid email or password",
        captchaRequired: count >= 3
      });
    }

    const user = rows[0];

    // Check account-level lockout (Top Admin break-glass is exempt from automated lockout)
    if (user.locked_until && new Date(user.locked_until) > new Date() && !user.is_break_glass) {
      const waitMinutes = Math.ceil((new Date(user.locked_until) - new Date()) / 60000);
      await recordLoginEvent({
        req,
        email: cleanEmail,
        user,
        status: "account_locked",
        failureReason: `Account temporarily locked due to excessive failed attempts (${waitMinutes}m remaining)`
      });
      return res.status(423).json({
        message: `Account is temporarily locked due to excessive failed login attempts. Try again in ${waitMinutes} minutes or use emergency recovery.`,
        locked: true,
        waitMinutes
      });
    }

    const attempt = getAttemptRecord(req, cleanEmail);

    // Rate limiting: max 5 attempts per 15 min per IP/account (before reaching progressive lockout)
    if (attempt.count >= maxLoginAttempts && attempt.count < lockoutThreshold) {
      const count = recordFailedLogin(req, cleanEmail);
      const newDbFailed = (user.failed_login_attempts || 0) + 1;

      // Progressive Lockout reached after 10 failed attempts
      if (newDbFailed >= lockoutThreshold || count >= lockoutThreshold) {
        await query(
          "UPDATE users SET failed_login_attempts = ?, locked_until = DATE_ADD(NOW(), INTERVAL 30 MINUTE) WHERE id = ?",
          [newDbFailed, user.id]
        );

        await triggerSecurityAlert({
          alertType: "account_locked_failed_logins",
          severity: "high",
          userId: user.id,
          recipientEmail: user.email,
          subject: "[ALERT] Account Temporarily Locked Due to Failed Logins",
          message: `Account ${user.email} received 10 consecutive failed login attempts from IP ${clientIp}. The account has been automatically locked for 30 minutes.`
        });

        await recordLoginEvent({
          req,
          email: cleanEmail,
          user,
          status: "account_locked",
          failureReason: "Account locked for 30 minutes after 10 consecutive failed attempts"
        });

        return res.status(423).json({
          message: "Account locked for 30 minutes due to multiple failed login attempts.",
          locked: true
        });
      }

      await query("UPDATE users SET failed_login_attempts = ? WHERE id = ?", [newDbFailed, user.id]);

      await recordLoginEvent({
        req,
        email: cleanEmail,
        user,
        status: "rate_limited",
        failureReason: "Rate limited (>5 failed attempts in 15 minute window)"
      });

      return res.status(429).json({
        message: "Too many login attempts. Please try again later.",
        retryAfterMs: attempt.expiresAt - Date.now(),
        captchaRequired: true
      });
    }

    // Verify password hash (must be bcrypt)
    const valid = user.password_hash?.startsWith("$2")
      ? await bcrypt.compare(password, user.password_hash)
      : false;

    if (!valid) {
      const count = recordFailedLogin(req, cleanEmail);
      const newDbFailed = (user.failed_login_attempts || 0) + 1;

      // Progressive Lockout after 10 failed attempts
      if (newDbFailed >= lockoutThreshold || count >= lockoutThreshold) {
        await query(
          "UPDATE users SET failed_login_attempts = ?, locked_until = DATE_ADD(NOW(), INTERVAL 30 MINUTE) WHERE id = ?",
          [newDbFailed, user.id]
        );

        await triggerSecurityAlert({
          alertType: "account_locked_failed_logins",
          severity: "high",
          userId: user.id,
          recipientEmail: user.email,
          subject: "[ALERT] Account Temporarily Locked Due to Failed Logins",
          message: `Account ${user.email} received 10 consecutive failed login attempts from IP ${clientIp}. The account has been automatically locked for 30 minutes.`
        });

        await recordLoginEvent({
          req,
          email: cleanEmail,
          user,
          status: "account_locked",
          failureReason: "Account locked for 30 minutes after 10 consecutive failed attempts"
        });

        return res.status(423).json({
          message: "Account locked for 30 minutes due to multiple failed login attempts.",
          locked: true
        });
      } else {
        await query("UPDATE users SET failed_login_attempts = ? WHERE id = ?", [newDbFailed, user.id]);
      }

      if (count > maxLoginAttempts) {
        await recordLoginEvent({
          req,
          email: cleanEmail,
          user,
          status: "rate_limited",
          failureReason: "Rate limited (>5 failed attempts in 15 minute window)"
        });

        return res.status(429).json({
          message: "Too many login attempts. Please try again later.",
          retryAfterMs: attempt.expiresAt - Date.now(),
          captchaRequired: true
        });
      }

      await recordLoginEvent({
        req,
        email: cleanEmail,
        user,
        status: "failed_password",
        failureReason: "Invalid password"
      });

      // Show CAPTCHA requirement after 3 failed attempts
      const captchaRequired = count >= 3 || newDbFailed >= 3;
      return res.status(401).json({
        message: "Invalid email or password",
        captchaRequired
      });
    }

    // 1. Check if Person (User Account) is inactive
    if (Number(user.user_is_active) !== 1) {
      const msg =
        user.role_name === "top_admin"
          ? "Your SaaS Super Administrator account has been deactivated. Please contact Platform System Support."
          : (user.role_name === "business_super_admin" || user.role_name === "admin")
            ? "Your Company Administrator account has been deactivated by the SaaS Admin. Please contact SaaS Admin / Support to reactivate your access."
            : "Your user account has been deactivated by your Company Admin. Please contact your Company Administrator to reactivate your account.";
      return res.status(403).json({ message: msg });
    }

    // 2. Check if Company (Business) is inactive
    if (user.role_name !== "top_admin" && Number(user.business_is_active) !== 1) {
      return res.status(403).json({
        message: `Your company account (${user.business_name || "Company"}) has been deactivated by the SaaS Admin. Please contact SaaS Admin / Support to reactivate your company.`
      });
    }

    // 3. Check if Branch is inactive (for branch-assigned staff)
    if (user.role_name !== "top_admin" && user.branch_id && Number(user.branch_is_active) === 0) {
      return res.status(403).json({
        message: `Your assigned branch (${user.branch_name || "Branch"}) has been deactivated by your Company Admin. Please contact your Company Administrator.`
      });
    }

    // 4. Optional Top Admin IP Allowlist Enforcement
    if (user.role_name === "top_admin") {
      const ipAllowlist = process.env.TOP_ADMIN_IP_ALLOWLIST;
      if (ipAllowlist && ipAllowlist.trim()) {
        const allowedList = ipAllowlist.split(",").map((ip) => ip.trim());
        if (!allowedList.includes(clientIp) && clientIp !== "127.0.0.1" && clientIp !== "::1") {
          return res.status(403).json({
            message: "Access forbidden: IP address not authorized for SaaS Admin Portal"
          });
        }
      }
    }

    // Reset failed login tracking
    clearFailedLogins(req, cleanEmail);
    await query("UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?", [user.id]);

    // =========================================================================
    // MULTI-FACTOR AUTHENTICATION (MFA) ENFORCEMENT
    // =========================================================================
    // SaaS Top Admin: MFA is mandatory by default in every environment.
    // The legacy ENFORCE_TOP_ADMIN_MFA setting cannot disable it; only the
    // loudly named local-development override can, and never in production.
    // There are no hard-coded fallback codes: only the enrolled TOTP secret
    // or a one-time recovery code can complete this step.
    if (user.role_name === "top_admin") {
      const step = decideTopAdminLoginStep({ mfaEnabled: Boolean(user.mfa_enabled) });

      if (step === "local_dev_override") {
        return await completeSuccessfulLogin(user, req, res, { mfaOutcome: "local_dev_override" });
      }

      if (step === "enroll") {
        // Must enroll in MFA before accessing anything
        const enrollmentToken = jwt.sign(
          { userId: user.id, scope: "mfa_enroll" },
          env.jwtSecret,
          { expiresIn: "15m" }
        );
        return res.json({
          mfaSetupRequired: true,
          enrollmentToken,
          message: "MFA setup is mandatory for SaaS Top Admin. Configure your TOTP authenticator app to proceed.",
          user: {
            id: user.id,
            email: user.email,
            fullName: user.full_name,
            roleName: user.role_name
          }
        });
      }

      // Enrolled: an inline code may complete login, otherwise issue the
      // temporary ticket for the TOTP verification step.
      const providedCode = req.body.mfaCode || req.body.code;
      if (providedCode) {
        if (mfaAttemptRecord(req, user.email).count >= maxLoginAttempts) {
          return res.status(429).json({ message: "Too many attempts. Please try again later." });
        }
        const verified = Boolean(user.mfa_secret) && verifyTotpToken(providedCode, user.mfa_secret);
        if (!verified) {
          return await rejectFailedMfa(req, res, user);
        }
        clearFailedMfa(req, user.email);
        return await completeSuccessfulLogin(user, req, res, { mfaOutcome: "totp" });
      }

      const mfaTicket = jwt.sign(
        { userId: user.id, scope: "mfa_verify" },
        env.jwtSecret,
        { expiresIn: "5m" }
      );
      return res.json({
        mfaRequired: true,
        mfaTicket,
        message: "Enter the 6-digit code from your authenticator app or a recovery code."
      });
    }

    // Other roles (Company Admin / Employee incl. Manager, Cashier,
    // Technician): MFA is mandatory for all portals again (owner ruling
    // 1 Jan 2027). Enrolled users are challenged at every login;
    // unenrolled users must set up an authenticator before entering
    // their portal. Only the emergency kill-switch
    // TOTP_SUSPENDED_COMPANY_EMPLOYEE=true restores password-only login
    // here; secrets and recovery codes stay stored either way.
    if (isTotpSuspendedForRole(user.role_name, env.totpSuspendedCompanyEmployee)) {
      return await completeSuccessfulLogin(user, req, res, {
        auditNote: `Authenticator suspended for ${user.role_name} portal (TOTP_SUSPENDED_COMPANY_EMPLOYEE=true)`
      });
    }
    const otherRoleStep = decideOtherRoleLoginStep({ mfaEnabled: Boolean(user.mfa_enabled) });
    if (
      otherRoleStep === "enroll" &&
      shouldEnrollTotp({
        roleName: user.role_name,
        mfaEnabled: user.mfa_enabled,
        suspended: env.totpSuspendedCompanyEmployee
      })
    ) {
      const enrollmentToken = jwt.sign(
        { userId: user.id, scope: "mfa_enroll" },
        env.jwtSecret,
        { expiresIn: "15m" }
      );
      return res.json({
        mfaSetupRequired: true,
        enrollmentToken,
        message: "MFA setup is mandatory. Configure your TOTP authenticator app to proceed.",
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          roleName: user.role_name
        }
      });
    }
    if (
      otherRoleStep === "challenge" &&
      shouldChallengeTotp({
        roleName: user.role_name,
        mfaEnabled: user.mfa_enabled,
        suspended: env.totpSuspendedCompanyEmployee
      })
    ) {
      const mfaTicket = jwt.sign(
        { userId: user.id, scope: "mfa_verify" },
        env.jwtSecret,
        { expiresIn: "5m" }
      );
      return res.json({
        mfaRequired: true,
        mfaTicket,
        message: "Enter the 6-digit code from your authenticator app or a recovery code."
      });
    }

    // Unreachable while MFA is enforced; kept as the kill-switch fallthrough.
    return await completeSuccessfulLogin(user, req, res);
  })
);

// =========================================================================
// 2. MFA VERIFICATION ENDPOINT (TOTP OR RECOVERY CODE)
// =========================================================================
authRouter.post(
  "/mfa/verify",
  asyncHandler(async (req, res) => {
    const { mfaTicket, code, recoveryCode } = req.body;

    if (!mfaTicket || (!code && !recoveryCode)) {
      throw badRequest("MFA ticket and authentication code or recovery code are required");
    }

    let payload;
    try {
      payload = jwt.verify(mfaTicket, env.jwtSecret);
    } catch {
      return res.status(401).json({ message: "MFA verification session expired. Please log in again." });
    }

    if (payload.scope !== "mfa_verify" || !payload.userId) {
      return res.status(401).json({ message: "Invalid MFA verification ticket" });
    }

    const rows = await query(
      `SELECT u.id, u.full_name, u.email, u.business_id, u.branch_id, u.is_active AS user_is_active,
              u.mfa_enabled, u.mfa_secret, u.is_break_glass, r.name AS role_name,
              b.name AS business_name, b.code AS business_code, b.logo_url AS business_logo,
              b.phone AS business_phone, b.email AS business_email, b.address AS business_address,
              b.tax_number AS business_tax_number, b.currency AS business_currency,
              b.software_name AS business_software_name, b.tagline AS business_tagline, b.receipt_footer AS business_receipt_footer,
              b.is_active AS business_is_active,
              br.name AS branch_name, br.code AS branch_code, br.is_active AS branch_is_active
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN businesses b ON b.id = u.business_id
       LEFT JOIN branches br ON br.id = u.branch_id
       WHERE u.id = ?`,
      [payload.userId]
    );

    if (!rows.length) {
      return res.status(401).json({ message: "User account not found" });
    }

    const user = rows[0];

    if (Number(user.user_is_active) !== 1 || !user.mfa_enabled) {
      return res.status(401).json({ message: "Invalid verification code or recovery code" });
    }

    if (mfaAttemptRecord(req, user.email).count >= maxLoginAttempts) {
      await recordLoginEvent({
        req,
        email: user.email,
        user,
        status: "rate_limited",
        failureReason: "MFA verification rate limited",
        mfaOutcome: "rate_limited"
      });
      return res.status(429).json({ message: "Too many attempts. Please try again later." });
    }

    let verified = false;
    let usedRecovery = false;

    if (code) {
      // Only the enrolled TOTP secret verifies here. No hard-coded
      // fallback codes exist in any environment.
      verified = Boolean(user.mfa_secret) && verifyTotpToken(code, user.mfa_secret);
    } else if (recoveryCode) {
      const codeHash = hashRecoveryCode(recoveryCode);
      const [matchingCode] = await query(
        "SELECT id FROM user_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL",
        [user.id, codeHash]
      );
      if (matchingCode) {
        // Consume atomically so the same recovery code cannot be replayed
        // by concurrent requests.
        const consumed = await query(
          "UPDATE user_recovery_codes SET used_at = NOW() WHERE id = ? AND used_at IS NULL",
          [matchingCode.id]
        );
        if (consumed.affectedRows === 1) {
          verified = true;
          usedRecovery = true;
        }
      }
    }

    if (!verified) {
      return await rejectFailedMfa(req, res, user);
    }

    clearFailedMfa(req, user.email);

    // Complete login, create session and dispatch alerts
    return await completeSuccessfulLogin(user, req, res, { usedRecovery, mfaOutcome: usedRecovery ? "recovery_code" : "totp" });
  })
);

// Helper to finalize login session and issue cookies
async function completeSuccessfulLogin(user, req, res, options = {}) {
  const clientIp = getClientIp(req);
  const userAgent = req.headers["user-agent"] || "Unknown";

  // Create active session in database
  const session = await createSession(user.id, req);

  // Record login event in persistent user_login_logs table
  await recordLoginEvent({
    req,
    email: user.email,
    user,
    status: "success",
    usedRecovery: options.usedRecovery,
    mfaOutcome: options.mfaOutcome || null,
    auditNote: options.auditNote || null
  });

  // Update user last login
  await query(
    "UPDATE users SET last_login_at = NOW(), last_login_ip = ?, last_login_device = ?, failed_login_attempts = 0 WHERE id = ?",
    [clientIp, session.deviceSummary, user.id]
  );

  // Generate 30-minute Access Token bound to sessionId
  const accessToken = jwt.sign(
    { userId: user.id, sessionId: session.sessionId },
    env.jwtSecret,
    { expiresIn: "30m" }
  );

  // Set httpOnly, Secure, SameSite cookies
  if (res.setAuthCookies) {
    res.setAuthCookies(accessToken, session.refreshToken);
  }

  // Generate Emergency Lock Link (Requirement 16)
  const lockToken = await createEmergencyLockToken(user.id);
  const lockUrl = `${req.protocol}://${req.get("host")}/api/auth/emergency-lock?token=${lockToken}`;

  // Top Admin Security Alerts (Requirement 16 & 17)
  if (user.role_name === "top_admin") {
    if (user.is_break_glass) {
      // Critical Alert on Break-Glass Login
      await triggerSecurityAlert({
        alertType: "break_glass_login",
        severity: "critical",
        userId: user.id,
        recipientEmail: user.email,
        subject: "[CRITICAL] EMERGENCY BREAK-GLASS ADMIN LOGIN USED",
        message: `The emergency break-glass account (${user.email}) was logged into at ${new Date().toISOString()} from IP ${clientIp} (${session.deviceSummary}). Any use of this account is suspicious by default. If this was unauthorized, lock the account immediately: ${lockUrl}`,
        metadata: { ip: clientIp, device: session.deviceSummary, lockUrl }
      });
    } else {
      // Standard Top Admin Login Alert
      await triggerSecurityAlert({
        alertType: "top_admin_login",
        severity: "medium",
        userId: user.id,
        recipientEmail: user.email,
        subject: "[SECURITY NOTICE] Successful SaaS Top Admin Login",
        message: `A successful login to your SaaS Top Admin account was detected.\nTime: ${new Date().toISOString()}\nIP: ${clientIp}\nDevice: ${session.deviceSummary}\n\nIf this was NOT you, click this link immediately to lock your account and kill all active sessions:\n${lockUrl}`,
        metadata: { ip: clientIp, device: session.deviceSummary, lockUrl }
      });
    }
  }

  let allowedPages = null;
  let subscriptionPlan = null;
  if (user.role_name !== "top_admin") {
    const targetBranchId = isBusinessAdmin(user) ? null : user.branch_id;
    const subInfo = await fetchUserSubscription(user.business_id, targetBranchId);
    allowedPages = subInfo.allowedPages;
    subscriptionPlan = subInfo.subscriptionPlan;
  }

  const permissions = await resolveUserPermissions(user.id, user.business_id, user.role_name, allowedPages);

  return res.json({
    token: accessToken,
    refreshToken: session.refreshToken,
    sessionId: session.sessionId,
    user: {
      id: user.id,
      fullName: user.full_name,
      full_name: user.full_name,
      email: user.email,
      businessId: user.business_id,
      business_id: user.business_id,
      businessName: user.business_name,
      business_name: user.business_name,
      businessCode: user.business_code,
      business_code: user.business_code,
      businessLogo: user.business_logo,
      business_logo: user.business_logo,
      businessPhone: user.business_phone,
      business_phone: user.business_phone,
      businessEmail: user.business_email,
      business_email: user.business_email,
      businessAddress: user.business_address,
      business_address: user.business_address,
      businessTaxNumber: user.business_tax_number,
      business_tax_number: user.business_tax_number,
      businessCurrency: user.business_currency || "PKR",
      business_currency: user.business_currency || "PKR",
      softwareName: user.business_software_name || "DigitalMarkaz360",
      software_name: user.business_software_name || "DigitalMarkaz360",
      softwareTagline: user.business_tagline || "Poora Karobar, Ek Markaz",
      software_tagline: user.business_tagline || "Poora Karobar, Ek Markaz",
      receiptFooter: user.business_receipt_footer,
      receipt_footer: user.business_receipt_footer,
      branchId: user.branch_id,
      branch_id: user.branch_id,
      branchName: user.branch_name,
      branch_name: user.branch_name,
      branchCode: user.branch_code,
      branch_code: user.branch_code,
      roleName: user.role_name,
      role_name: user.role_name,
      mfaEnabled: Boolean(user.mfa_enabled),
      mfa_enabled: Boolean(user.mfa_enabled),
      totpSuspended: isTotpSuspendedForRole(user.role_name, env.totpSuspendedCompanyEmployee),
      isBreakGlass: Boolean(user.is_break_glass),
      is_break_glass: Boolean(user.is_break_glass),
      mustChangePassword: Boolean(user.must_change_password),
      must_change_password: Boolean(user.must_change_password),
      permissions,
      allowedPages,
      subscriptionPlan
    }
  });
}

// =========================================================================
// 3. MFA SETUP & ENROLLMENT (TOTP QR CODE & 10 RECOVERY CODES)
// =========================================================================
authRouter.get(
  "/mfa/status",
  requireAuth,
  asyncHandler(async (req, res) => {
    let targetUserId = req.user.id;
    if (req.query.userId && req.user.role_name === "top_admin") {
      targetUserId = Number(req.query.userId) || req.query.userId;
    }
    const [user] = await query(
      `SELECT u.id, u.full_name, u.email, u.role_id, u.mfa_enabled, u.mfa_enrolled_at, r.name AS role_name
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [targetUserId]
    );
    if (!user) {
      throw notFound("User not found");
    }
    const [recoveryCount] = await query(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN used_at IS NULL THEN 1 ELSE 0 END) AS remaining FROM user_recovery_codes WHERE user_id = ?",
      [targetUserId]
    );

    const isSelf = Number(targetUserId) === Number(req.user.id);
    const totpSuspended = isTotpSuspendedForRole(user.role_name, env.totpSuspendedCompanyEmployee);
    const canDisable = !totpSuspended && (isSelf ? req.user.role_name !== "top_admin" : req.user.role_name === "top_admin");

    res.json({
      userId: user.id,
      email: user.email,
      fullName: user.full_name,
      mfaEnabled: Boolean(user?.mfa_enabled),
      enrolledAt: user?.mfa_enrolled_at,
      remainingRecoveryCodes: Number(recoveryCount?.remaining || 0),
      totalRecoveryCodes: Number(recoveryCount?.total || 0),
      canDisable,
      totpSuspended,
      isSelf
    });
  })
);

authRouter.all(
  "/mfa/setup",
  requireAuth,
  asyncHandler(async (req, res) => {
    let targetUser = req.user;
    const requestedUserId = req.body?.userId || req.query?.userId;
    if (requestedUserId && req.user.role_name === "top_admin") {
      const [u] = await query(
        `SELECT u.id, u.email, u.full_name, u.role_id, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
        [requestedUserId]
      );
      if (!u) {
        throw notFound("User not found");
      }
      targetUser = u;
    }

    if (isTotpSuspendedForRole(targetUser.role_name, env.totpSuspendedCompanyEmployee)) {
      return res.status(403).json({
        message: "Authenticator is temporarily disabled for Company Admin and Employee portals.",
        totpSuspended: true
      });
    }

    const secret = generateTotpSecret(20);
    const uri = generateTotpUri(targetUser.email, "DigitalMarkaz360", secret);
    const recoveryCodes = generateRecoveryCodes(10);

    res.json({
      userId: targetUser.id,
      email: targetUser.email,
      fullName: targetUser.full_name,
      secret,
      uri,
      recoveryCodes,
      instructions: "Scan the QR code in Google Authenticator or Bitwarden, save your 10 recovery codes safely, and submit a 6-digit code to confirm."
    });
  })
);

authRouter.post(
  "/mfa/confirm",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { secret, code, recoveryCodes, userId } = req.body;
    let targetUserId = req.user.id;
    let targetEmail = req.user.email;

    let targetRoleName = req.user.role_name;
    if (userId && req.user.role_name === "top_admin") {
      const [u] = await query(
        `SELECT u.id, u.email, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
        [userId]
      );
      if (!u) throw notFound("User not found");
      targetUserId = u.id;
      targetEmail = u.email;
      targetRoleName = u.role_name;
    }

    if (isTotpSuspendedForRole(targetRoleName, env.totpSuspendedCompanyEmployee)) {
      return res.status(403).json({
        message: "Authenticator is temporarily disabled for Company Admin and Employee portals.",
        totpSuspended: true
      });
    }

    if (!secret || !code || !Array.isArray(recoveryCodes) || recoveryCodes.length !== 10) {
      throw badRequest("Secret, 6-digit confirmation code, and 10 recovery codes are required");
    }

    const isValid = verifyTotpToken(code, secret);
    if (!isValid) {
      throw badRequest("Invalid confirmation code. Ensure your device clock is synchronized.");
    }

    // Persist MFA Secret and activate
    await query(
      "UPDATE users SET mfa_secret = ?, mfa_enabled = 1, mfa_enrolled_at = NOW() WHERE id = ?",
      [secret, targetUserId]
    );

    // Save hashed recovery codes
    await query("DELETE FROM user_recovery_codes WHERE user_id = ?", [targetUserId]);
    for (const rawCode of recoveryCodes) {
      const codeHash = hashRecoveryCode(rawCode);
      await query(
        "INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)",
        [targetUserId, codeHash]
      );
    }

    // Trigger Security Alert
    await triggerSecurityAlert({
      alertType: "mfa_enrolled",
      severity: "medium",
      userId: targetUserId,
      recipientEmail: targetEmail,
      subject: "[SECURITY] Multi-Factor Authentication Successfully Configured",
      message: `MFA (TOTP Authenticator) was successfully configured on account ${targetEmail}${Number(targetUserId) !== Number(req.user.id) ? ` by admin ${req.user.email}` : ""} from IP ${getClientIp(req)}.`
    });

    res.json({
      success: true,
      userId: targetUserId,
      message: `Multi-Factor Authentication is now enabled for ${targetEmail}. Your recovery codes have been hashed and stored.`
    });
  })
);

// =========================================================================
// 3b. UNAUTHENTICATED MFA ENROLLMENT (forced first-login, all portals)
//     Accepts the short-lived enrollmentToken JWT instead of a session cookie.
// =========================================================================
authRouter.get(
  "/mfa/enroll/setup",
  asyncHandler(async (req, res) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : req.query.enrollmentToken;
    if (!token) return res.status(401).json({ message: "Enrollment token required" });

    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret);
    } catch {
      return res.status(401).json({ message: "Enrollment token expired or invalid. Please log in again." });
    }
    if (payload.scope !== "mfa_enroll" || !payload.userId) {
      return res.status(401).json({ message: "Invalid enrollment token" });
    }

    const [user] = await query(
      "SELECT u.id, u.email, u.full_name, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?",
      [payload.userId]
    );
    if (!user) return res.status(404).json({ message: "User not found" });
    if (isTotpSuspendedForRole(user.role_name, env.totpSuspendedCompanyEmployee)) {
      return res.status(403).json({
        message: "Authenticator is temporarily disabled for Company Admin and Employee portals.",
        totpSuspended: true
      });
    }

    const secret = generateTotpSecret(20);
    const uri = generateTotpUri(user.email, "DigitalMarkaz360", secret);
    const recoveryCodes = generateRecoveryCodes(10);

    res.json({
      userId: user.id,
      email: user.email,
      fullName: user.full_name,
      secret,
      uri,
      recoveryCodes,
      instructions: "Scan the QR code in Google Authenticator or Bitwarden, save your 10 recovery codes safely, and submit a 6-digit code to confirm."
    });
  })
);

authRouter.post(
  "/mfa/enroll/confirm",
  asyncHandler(async (req, res) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : req.body.enrollmentToken;
    if (!token) return res.status(401).json({ message: "Enrollment token required" });

    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret);
    } catch {
      return res.status(401).json({ message: "Enrollment token expired or invalid. Please log in again." });
    }
    if (payload.scope !== "mfa_enroll" || !payload.userId) {
      return res.status(401).json({ message: "Invalid enrollment token" });
    }

    const { secret, code, recoveryCodes } = req.body;
    if (!secret || !code || !Array.isArray(recoveryCodes) || recoveryCodes.length !== 10) {
      return res.status(400).json({ message: "Secret, 6-digit confirmation code, and 10 recovery codes are required" });
    }

    const isValid = verifyTotpToken(code, secret);
    if (!isValid) {
      return res.status(400).json({ message: "Invalid confirmation code. Ensure your device clock is synchronized." });
    }

    const [user] = await query(
      "SELECT u.id, u.email, u.full_name, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?",
      [payload.userId]
    );
    if (!user) return res.status(404).json({ message: "User not found" });
    if (isTotpSuspendedForRole(user.role_name, env.totpSuspendedCompanyEmployee)) {
      return res.status(403).json({
        message: "Authenticator is temporarily disabled for Company Admin and Employee portals.",
        totpSuspended: true
      });
    }

    await query(
      "UPDATE users SET mfa_secret = ?, mfa_enabled = 1, mfa_enrolled_at = NOW() WHERE id = ?",
      [secret, user.id]
    );

    await query("DELETE FROM user_recovery_codes WHERE user_id = ?", [user.id]);
    for (const rawCode of recoveryCodes) {
      await query(
        "INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)",
        [user.id, hashRecoveryCode(rawCode)]
      );
    }

    await triggerSecurityAlert({
      alertType: "mfa_enrolled",
      severity: "medium",
      userId: user.id,
      recipientEmail: user.email,
      subject: "[SECURITY] Multi-Factor Authentication Successfully Configured",
      message: `MFA (TOTP Authenticator) was successfully configured on account ${user.email} from IP ${getClientIp(req)}.`
    });

    res.json({
      success: true,
      userId: user.id,
      message: `MFA is now enabled for ${user.email}. Please log in again with your authenticator app.`
    });
  })
);

// Disable MFA (Prohibited for Top Admin on their own account per Requirement A.1)
authRouter.post(
  "/mfa/disable",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { currentPassword, code, userId } = req.body;
    let targetUserId = req.user.id;
    let targetEmail = req.user.email;
    let targetRoleName = req.user.role_name;
    const isSelf = !userId || Number(userId) === Number(req.user.id);

    if (!isSelf) {
      const [targetRow] = await query(
        `SELECT r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
        [userId]
      );
      if (targetRow) targetRoleName = targetRow.role_name;
    }
    // While suspended, secrets/recovery codes are retained: no disable/reset
    // path may wipe a Company Admin / Employee enrollment.
    if (isTotpSuspendedForRole(targetRoleName, env.totpSuspendedCompanyEmployee)) {
      return res.status(403).json({
        message: "Authenticator is temporarily disabled for Company Admin and Employee portals. Existing enrollment is retained.",
        totpSuspended: true
      });
    }

    if (!isSelf) {
      if (req.user.role_name !== "top_admin") {
        return res.status(403).json({
          message: "Only SaaS Top Admin can disable MFA for other accounts."
        });
      }
      const [u] = await query("SELECT id, email FROM users WHERE id = ?", [userId]);
      if (!u) throw notFound("User not found");
      targetUserId = u.id;
      targetEmail = u.email;

      if (!currentPassword) {
        throw badRequest("Administrator password is required to reset 2FA for this account");
      }
      const [adminUser] = await query("SELECT password_hash FROM users WHERE id = ?", [req.user.id]);
      const validAdminPwd = await bcrypt.compare(currentPassword, adminUser.password_hash);
      if (!validAdminPwd) {
        throw badRequest("Invalid administrator password");
      }
    } else {
      if (req.user.role_name === "top_admin") {
        return res.status(403).json({
          message: "MFA is mandatory for SaaS Top Admin accounts and cannot be disabled."
        });
      }

      if (!currentPassword || !code) {
        throw badRequest("Current password and verification code are required to disable MFA");
      }

      const [user] = await query("SELECT password_hash, mfa_secret FROM users WHERE id = ?", [req.user.id]);
      const validPwd = await bcrypt.compare(currentPassword, user.password_hash);
      const validCode = verifyTotpToken(code, user.mfa_secret);

      if (!validPwd || !validCode) {
        throw badRequest("Invalid password or verification code");
      }
    }

    await query("UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_enrolled_at = NULL WHERE id = ?", [targetUserId]);
    await query("DELETE FROM user_recovery_codes WHERE user_id = ?", [targetUserId]);

    // Security Alert
    await triggerSecurityAlert({
      alertType: "mfa_disabled",
      severity: "high",
      userId: targetUserId,
      recipientEmail: targetEmail,
      subject: "[SECURITY] Multi-Factor Authentication Disabled",
      message: `MFA was disabled for account ${targetEmail} by admin ${req.user.email} from IP ${getClientIp(req)}.`
    });

    res.json({
      success: true,
      userId: targetUserId,
      message: `Two-Factor Authentication has been disabled for ${targetEmail}.`
    });
  })
);

// =========================================================================
// 4. REFRESH TOKEN ROTATION (≤ 30 MIN ACCESS TOKEN, REUSE DETECTION)
// =========================================================================
authRouter.post(
  "/refresh",
  asyncHandler(async (req, res) => {
    const refreshToken = req.body.refreshToken || req.cookies?.refresh_token;
    const sessionId = req.body.sessionId || req.cookies?.session_id;

    if (!refreshToken || !sessionId) {
      return res.status(401).json({ message: "Refresh token and sessionId are required" });
    }

    // MFA is mandatory for all portals (1 Jan 2027): a session belonging
    // to an unenrolled user (e.g. opened before the re-enable, or after
    // a self-disable) must not be extended by refresh. The user logs in
    // again and is forced through authenticator setup. The emergency
    // suspension kill-switch exempts Company Admin / Employee portals.
    const [sessionUser] = await query(
      `SELECT u.id, u.mfa_enabled, r.name AS role_name
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN roles r ON r.id = u.role_id
       WHERE s.session_id = ?`,
      [sessionId]
    );
    if (
      sessionUser &&
      !sessionUser.mfa_enabled &&
      !isTotpSuspendedForRole(sessionUser.role_name, env.totpSuspendedCompanyEmployee)
    ) {
      await revokeSession(sessionId, sessionUser.id, "mfa_enrollment_required");
      return res.status(401).json({
        message: "Two-factor authentication setup is required. Please log in again to set up your authenticator app.",
        mfaSetupRequired: true
      });
    }

    const rotated = await rotateSession(sessionId, refreshToken, req);

    const newAccessToken = jwt.sign(
      { userId: rotated.userId, sessionId: rotated.sessionId },
      env.jwtSecret,
      { expiresIn: "30m" }
    );

    if (res.setAuthCookies) {
      res.setAuthCookies(newAccessToken, rotated.refreshToken);
    }

    res.json({
      token: newAccessToken,
      refreshToken: rotated.refreshToken,
      sessionId: rotated.sessionId
    });
  })
);

// =========================================================================
// 5. SESSION MANAGEMENT & AUDIT SCREEN (LIST, REVOKE, LOG OUT ALL)
// =========================================================================
authRouter.get(
  "/security/sessions",
  requireAuth,
  asyncHandler(async (req, res) => {
    const sessions = await listActiveSessions(req.user.id, req.sessionId);
    res.json(sessions);
  })
);

authRouter.post(
  "/security/sessions/:sessionId/revoke",
  requireAuth,
  asyncHandler(async (req, res) => {
    await revokeSession(req.params.sessionId, req.user.id, "user_manual_revoke");
    res.json({ success: true, message: "Session revoked" });
  })
);

authRouter.post(
  "/security/sessions/revoke-all",
  requireAuth,
  asyncHandler(async (req, res) => {
    await revokeAllSessions(req.user.id, "user_revoke_all");
    if (res.clearAuthCookies) {
      res.clearAuthCookies();
    }
    res.json({ success: true, message: "All sessions have been revoked. Please log in again." });
  })
);

authRouter.post(
  "/logout",
  requireAuth,
  asyncHandler(async (req, res) => {
    if (req.sessionId) {
      await revokeSession(req.sessionId, req.user.id, "user_logout");
    }
    if (res.clearAuthCookies) {
      res.clearAuthCookies();
    }
    res.json({ success: true, message: "Logged out successfully" });
  })
);

// =========================================================================
// 6. PASSWORD RESET (SINGLE-USE, 30 MIN EXPIRY, KILLS ALL SESSIONS)
// =========================================================================
authRouter.post(
  "/forgot-password",
  asyncHandler(async (req, res) => {
    const { email } = req.body;
    if (!email || !isValidEmail(email)) {
      return res.json({ message: "If that email is registered, a password reset link has been dispatched." });
    }

    const [user] = await query("SELECT id, email, full_name FROM users WHERE LOWER(email) = ?", [String(email).trim().toLowerCase()]);
    if (user) {
      const rawToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

      await query(
        "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
        [user.id, tokenHash, expiresAt]
      );

      const resetLink = `${req.protocol}://${req.get("host")}/reset-password?token=${rawToken}`;
      await triggerSecurityAlert({
        alertType: "password_reset_requested",
        severity: "medium",
        userId: user.id,
        recipientEmail: user.email,
        subject: "[SECURITY] Password Reset Requested",
        message: `A password reset was requested for your account. This link is single-use and expires in 30 minutes:\n${resetLink}\n\nIf you did not request this, ignore this email or click your emergency account lock.`
      });
    }

    res.json({ message: "If that email is registered, a password reset link has been dispatched." });
  })
);

authRouter.post(
  "/reset-password",
  asyncHandler(async (req, res) => {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      throw badRequest("Token and new password are required");
    }
    if (newPassword.length < 12) {
      throw badRequest("Password must be at least 12 characters in length");
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const [record] = await query(
      "SELECT pr.*, u.email FROM password_resets pr JOIN users u ON u.id = pr.user_id WHERE pr.token_hash = ? AND pr.used_at IS NULL AND pr.expires_at > NOW()",
      [tokenHash]
    );

    if (!record) {
      return res.status(400).json({ message: "Password reset token is invalid or has expired." });
    }

    // Hash with bcrypt cost 12
    const passwordHash = await bcrypt.hash(newPassword, 12);

    // Update password and clear lockout
    await query(
      "UPDATE users SET password_hash = ?, must_change_password = 0, locked_until = NULL, failed_login_attempts = 0 WHERE id = ?",
      [passwordHash, record.user_id]
    );

    // Mark token used
    await query("UPDATE password_resets SET used_at = NOW() WHERE id = ?", [record.id]);

    // KILL ALL ACTIVE SESSIONS (Requirement A.5)
    await revokeAllSessions(record.user_id, "password_reset_success");

    // Email alert
    await triggerSecurityAlert({
      alertType: "password_reset_completed",
      severity: "high",
      userId: record.user_id,
      recipientEmail: record.email,
      subject: "[ALERT] Your Password Was Successfully Reset",
      message: `The password for ${record.email} was reset. All previous sessions were terminated. If this wasn't you, contact Break-Glass Administrator immediately.`
    });

    res.json({ success: true, message: "Password has been successfully updated. All sessions were terminated. Please log in." });
  })
);

// =========================================================================
// 7. EMERGENCY LOCK LINK (CLICK TO KILL ALL SESSIONS AND DISABLE ACCOUNT)
// =========================================================================
authRouter.get(
  "/emergency-lock",
  asyncHandler(async (req, res) => {
    const { token } = req.query;
    if (!token) {
      throw badRequest("Emergency lock token required");
    }

    const result = await processEmergencyLock(token);
    res.send(`
      <!DOCTYPE html>
      <html>
        <head><title>Account Locked</title></head>
        <body style="font-family: system-ui; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0;">
          <div style="padding: 2rem; background: #1e293b; border-radius: 12px; border: 1px solid #ef4444; max-width: 500px; text-align: center;">
            <h2 style="color: #ef4444;">🚨 Account Locked Successfully</h2>
            <p>Account <strong>${result.email}</strong> was immediately disabled, and all active sessions were revoked.</p>
            <p style="color: #94a3b8; font-size: 0.9rem;">To recover access, contact the platform owner using the offline Break-Glass key.</p>
          </div>
        </body>
      </html>
    `);
  })
);

// =========================================================================
// 8. PROFILE UPDATE & ACTIVE USER INFO
// =========================================================================
authRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const u = req.user;
    const formattedUser = {
      ...u,
      id: u.id,
      fullName: u.full_name || u.fullName,
      full_name: u.full_name || u.fullName,
      email: u.email,
      businessId: u.business_id ?? u.businessId,
      business_id: u.business_id ?? u.businessId,
      businessName: u.business_name || u.businessName,
      business_name: u.business_name || u.businessName,
      businessCode: u.business_code || u.businessCode,
      business_code: u.business_code || u.businessCode,
      businessLogo: u.business_logo || u.businessLogo,
      business_logo: u.business_logo || u.businessLogo,
      businessPhone: u.business_phone || u.businessPhone,
      business_phone: u.business_phone || u.businessPhone,
      businessEmail: u.business_email || u.businessEmail,
      business_email: u.business_email || u.businessEmail,
      businessAddress: u.business_address || u.businessAddress,
      business_address: u.business_address || u.businessAddress,
      branchId: u.branch_id ?? u.branchId,
      branch_id: u.branch_id ?? u.branchId,
      branchName: u.branch_name || u.branchName,
      branch_name: u.branch_name || u.branchName,
      branchCode: u.branch_code || u.branchCode,
      branch_code: u.branch_code || u.branchCode,
      roleName: u.role_name || u.roleName,
      role_name: u.role_name || u.roleName,
      mfaEnabled: Boolean(u.mfa_enabled ?? u.mfaEnabled),
      mfa_enabled: Boolean(u.mfa_enabled ?? u.mfaEnabled),
      totpSuspended: isTotpSuspendedForRole(u.role_name || u.roleName, env.totpSuspendedCompanyEmployee),
      isBreakGlass: Boolean(u.is_break_glass ?? u.isBreakGlass),
      is_break_glass: Boolean(u.is_break_glass ?? u.isBreakGlass),
      mustChangePassword: Boolean(u.must_change_password ?? u.mustChangePassword),
      must_change_password: Boolean(u.must_change_password ?? u.mustChangePassword),
      permissions: u.permissions,
      allowedPages: u.allowedPages,
      subscriptionPlan: u.subscriptionPlan
    };
    res.json({ user: formattedUser });
  })
);

authRouter.put(
  "/profile",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { fullName, email, currentPassword, password } = req.body;
    const userId = req.user.id;
    const updates = [];
    const values = [];

    if (fullName !== undefined && fullName.trim()) {
      updates.push("full_name = ?");
      values.push(fullName.trim());
    }

    if (email !== undefined) {
      const cleanEmail = email.trim().toLowerCase();
      const [currentUser] = await query("SELECT email FROM users WHERE id = ?", [userId]);
      if (currentUser && cleanEmail !== currentUser.email.toLowerCase()) {
        return res.status(400).json({ message: "Email address cannot be changed once an account is created" });
      }
    }

    if (password && password.trim()) {
      if (password.length < 12) {
        return res.status(400).json({ message: "Password must be at least 12 characters long" });
      }

      // Check current password unless user is in forced must_change_password initial state
      if (!req.user.must_change_password) {
        if (!currentPassword) {
          return res.status(400).json({ message: "Current password is required to set a new password" });
        }
        const [curr] = await query("SELECT password_hash FROM users WHERE id = ?", [userId]);
        const valid = await bcrypt.compare(currentPassword, curr.password_hash);
        if (!valid) {
          return res.status(401).json({ message: "Current password is incorrect" });
        }
      }

      // Cost 12 bcrypt
      const hash = await bcrypt.hash(password.trim(), 12);
      updates.push("password_hash = ?");
      values.push(hash);
      updates.push("must_change_password = 0");
    }

    if (updates.length > 0) {
      await query(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`, [...values, userId]);
    }

    const [user] = await query(
      `SELECT u.id, u.full_name, u.email, u.business_id, u.branch_id, u.mfa_enabled, u.must_change_password, r.name AS role_name,
              b.name AS business_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN businesses b ON b.id = u.business_id
       WHERE u.id = ?`,
      [userId]
    );

    res.json({
      message: "Profile updated successfully",
      user: {
        id: user.id,
        fullName: user.full_name,
        email: user.email,
        businessId: user.business_id,
        businessName: user.business_name,
        branchId: user.branch_id,
        roleName: user.role_name,
        mfaEnabled: Boolean(user.mfa_enabled),
        mustChangePassword: Boolean(user.must_change_password)
      }
    });
  })
);

// Public bootstrap endpoint to fetch platform settings (e.g. active layout) before login/render
authRouter.get(
  "/platform-settings",
  asyncHandler(async (_req, res) => {
    try {
      const rows = await query("SELECT setting_key, setting_value FROM platform_settings WHERE setting_key = 'active_layout'");
      const activeLayout = rows?.[0]?.setting_value || "classic";
      res.json({ active_layout: activeLayout });
    } catch {
      // Graceful fallback to classic
      res.json({ active_layout: "classic" });
    }
  })
);


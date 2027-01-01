// SaaS Top Admin MFA is mandatory by default in every environment.
//
// The legacy ENFORCE_TOP_ADMIN_MFA setting is intentionally ignored: setting
// it to "false" (or leaving it unset) must never silently weaken Top Admin
// security. The only escape hatch is a loudly named local-development
// override, and it is ignored unless NODE_ENV is development or test. In
// production it has no effect at all.
export const LOCAL_DEV_TOP_ADMIN_MFA_OVERRIDE =
  "DANGEROUS_LOCAL_DEV_DISABLE_TOP_ADMIN_MFA";

export function isLocalDevTopAdminMfaOverrideActive(envLike = process.env) {
  const nodeEnv = String(envLike.NODE_ENV || "").toLowerCase();
  if (nodeEnv !== "development" && nodeEnv !== "test") return false;
  return envLike[LOCAL_DEV_TOP_ADMIN_MFA_OVERRIDE] === "true";
}

export function isTopAdminMfaEnforced(envLike = process.env) {
  return !isLocalDevTopAdminMfaOverrideActive(envLike);
}

// Returns the login step a Top Admin must complete after a valid password:
// "enroll" (no authenticator yet), "challenge" (authenticator enrolled), or
// "local_dev_override" (explicit local-development escape hatch only).
export function decideTopAdminLoginStep({ mfaEnabled }, envLike = process.env) {
  if (!isTopAdminMfaEnforced(envLike)) return "local_dev_override";
  return mfaEnabled ? "challenge" : "enroll";
}

// Non-Top-Admin roles: MFA is mandatory for all portals (owner ruling
// 1 Jan 2027, re-enabling what was temporarily suspended 22 Dec 2026).
// Enrolled users are challenged at every login; unenrolled users must
// enroll an authenticator before entering their portal. The emergency
// suspension kill-switch lives in mfaPolicy.js and is checked by the
// login route before this decision.
export function decideOtherRoleLoginStep({ mfaEnabled }) {
  return mfaEnabled ? "challenge" : "enroll";
}

// A restricted-scope token (MFA enrollment/verification ticket) must never
// act as a full access token. Only the enrollment scope may reach the small
// allow-list of enrollment endpoints; every other scoped token is refused.
export function isScopedTokenAllowedPath(scope, reqPath = "") {
  if (!scope) return true;
  if (scope !== "mfa_enroll") return false;
  const allowedPaths = [
    "/api/auth/mfa/setup",
    "/api/auth/mfa/confirm",
    "/api/auth/mfa/enroll/setup",
    "/api/auth/mfa/enroll/confirm",
    "/api/auth/me",
    "/api/auth/logout"
  ];
  return allowedPaths.some((p) => String(reqPath).includes(p));
}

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

// Non-Top-Admin roles keep their existing behaviour on this branch: MFA is
// challenged only when the user has voluntarily enrolled. (Company/Employee
// suspension lives on its own branch and is not changed here.)
export function decideOtherRoleLoginStep({ mfaEnabled }) {
  return mfaEnabled ? "challenge" : "complete";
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

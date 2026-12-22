// TOTP suspension policy for Company Admin / Employee portals.
//
// Owner ruling 22 Dec 2026: Google Authenticator code step is temporarily
// suspended for Company Admin and Employee portals (including Manager and
// cashier). SaaS Top Admin MFA is never suspended by this flag.
//
// Switch: TOTP_SUSPENDED_COMPANY_EMPLOYEE
//   unset / "true"  -> suspended (password-only login for non-Top-Admin)
//   "false"         -> re-enabled; enrolled Company/Employee users are
//                      challenged exactly as before. Secrets and recovery
//                      codes are retained while suspended, so re-enabling
//                      needs only the flag flip plus an API redeploy.

export function isTotpSuspendedCompanyEmployee(envValue = process.env.TOTP_SUSPENDED_COMPANY_EMPLOYEE) {
  return String(envValue ?? "true").trim().toLowerCase() !== "false";
}

export function isTotpSuspendedForRole(roleName, suspended = isTotpSuspendedCompanyEmployee()) {
  return Boolean(suspended) && roleName !== "top_admin";
}

// Whether login must issue an MFA ticket for a non-Top-Admin user.
// Top Admin handling stays in its existing mandatory path, untouched.
export function shouldChallengeTotp({ roleName, mfaEnabled, suspended = isTotpSuspendedCompanyEmployee() }) {
  if (roleName === "top_admin") return false;
  return Boolean(mfaEnabled) && !isTotpSuspendedForRole(roleName, suspended);
}

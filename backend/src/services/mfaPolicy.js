// TOTP policy for Company Admin / Employee portals.
//
// Owner ruling 1 Jan 2027: MFA login is re-enabled for all portals. The
// temporary suspension (22 Dec 2026) is over: enrolled Company Admin /
// Employee users (Manager, Cashier, Technician) are challenged at every
// login, and unenrolled users must set up an authenticator before they
// can enter their portal, exactly like SaaS Top Admin. Secrets and
// recovery codes retained during the suspension work again unchanged.
//
// Switch: TOTP_SUSPENDED_COMPANY_EMPLOYEE (emergency kill-switch only)
//   unset / "false" -> MFA enforced for all portals (default)
//   "true"          -> temporarily suspended again for Company Admin /
//                      Employee portals (password-only login, enrollment
//                      retained). SaaS Top Admin MFA is never suspended
//                      by this flag. If Railway still carries the old
//                      value "true", it must be set to "false" (or
//                      removed) and the API redeployed for this
//                      re-enable to take effect live.

export function isTotpSuspendedCompanyEmployee(envValue = process.env.TOTP_SUSPENDED_COMPANY_EMPLOYEE) {
  return String(envValue ?? "false").trim().toLowerCase() === "true";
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

// Whether a non-Top-Admin user must enroll an authenticator before
// entering their portal (mandatory MFA for all portals, 1 Jan 2027).
export function shouldEnrollTotp({ roleName, mfaEnabled, suspended = isTotpSuspendedCompanyEmployee() }) {
  if (roleName === "top_admin") return false;
  return !mfaEnabled && !isTotpSuspendedForRole(roleName, suspended);
}

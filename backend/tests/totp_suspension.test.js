import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isTotpSuspendedCompanyEmployee,
  isTotpSuspendedForRole,
  shouldChallengeTotp,
  shouldEnrollTotp
} from "../src/services/mfaPolicy.js";

// Owner ruling 1 Jan 2027: MFA re-enabled for all portals, ending the
// 22 Dec 2026 temporary suspension. The flag remains only as an
// emergency kill-switch: explicit "true" suspends Company Admin /
// Employee portals again; unset or "false" enforces MFA everywhere.

test("flag defaults to MFA enforced; only explicit true suspends", () => {
  assert.equal(isTotpSuspendedCompanyEmployee(undefined), false);
  assert.equal(isTotpSuspendedCompanyEmployee("false"), false);
  assert.equal(isTotpSuspendedCompanyEmployee(" FALSE "), false);
  assert.equal(isTotpSuspendedCompanyEmployee("true"), true);
  assert.equal(isTotpSuspendedCompanyEmployee(" TRUE "), true);
  assert.equal(isTotpSuspendedCompanyEmployee("anything-else"), false);
});

test("kill-switch covers Company Admin and Employee roles, never Top Admin", () => {
  for (const role of ["business_super_admin", "admin", "manager", "cashier", "technician"]) {
    assert.equal(isTotpSuspendedForRole(role, true), true, role);
    assert.equal(isTotpSuspendedForRole(role, false), false, role);
  }
  assert.equal(isTotpSuspendedForRole("top_admin", true), false);
  assert.equal(isTotpSuspendedForRole("top_admin", false), false);
});

test("enrolled Company/Employee users are challenged when enforced, not while suspended", () => {
  for (const role of ["business_super_admin", "admin", "manager", "cashier", "technician"]) {
    assert.equal(shouldChallengeTotp({ roleName: role, mfaEnabled: 1, suspended: false }), true, role);
    assert.equal(shouldChallengeTotp({ roleName: role, mfaEnabled: 1, suspended: true }), false, role);
    assert.equal(shouldChallengeTotp({ roleName: role, mfaEnabled: 0, suspended: false }), false, role);
  }
});

test("unenrolled Company/Employee users must enroll when enforced, not while suspended", () => {
  for (const role of ["business_super_admin", "admin", "manager", "cashier", "technician"]) {
    assert.equal(shouldEnrollTotp({ roleName: role, mfaEnabled: 0, suspended: false }), true, role);
    assert.equal(shouldEnrollTotp({ roleName: role, mfaEnabled: 0, suspended: true }), false, role);
    assert.equal(shouldEnrollTotp({ roleName: role, mfaEnabled: 1, suspended: false }), false, role);
  }
  // Top Admin enrollment stays in its own mandatory path.
  assert.equal(shouldEnrollTotp({ roleName: "top_admin", mfaEnabled: 0, suspended: false }), false);
  assert.equal(shouldChallengeTotp({ roleName: "top_admin", mfaEnabled: 1, suspended: false }), false);
});

test("login route forces enroll/challenge, audits kill-switch, guards setup/confirm/disable/enroll while suspended", () => {
  const auth = readFileSync(new URL("../src/routes/modules/auth.js", import.meta.url), "utf8");
  assert.match(auth, /Authenticator suspended for \$\{user\.role_name\} portal/);
  // setup, confirm, enroll/setup, enroll/confirm, disable
  assert.equal((auth.match(/totpSuspended: true/g) || []).length, 5);
  assert.match(auth, /Existing enrollment is retained/);
  assert.match(auth, /shouldEnrollTotp/);
  assert.match(auth, /mfaSetupRequired: true/);
  // Refresh must not extend an unenrolled user's session.
  assert.match(auth, /mfa_enrollment_required/);
  // Top Admin mandatory path is not gated by the suspension flag.
  const topAdminBlock = auth.slice(auth.indexOf('if (user.role_name === "top_admin")'), auth.indexOf("// Other roles"));
  assert.doesNotMatch(topAdminBlock, /totpSuspended|isTotpSuspendedForRole/);
});

test("env default is MFA enforced, kill-switch only on explicit true", () => {
  const env = readFileSync(new URL("../src/config/env.js", import.meta.url), "utf8");
  assert.match(env, /TOTP_SUSPENDED_COMPANY_EMPLOYEE \?\? "false"\)\.trim\(\)\.toLowerCase\(\) === "true"/);
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.match(example, /^TOTP_SUSPENDED_COMPANY_EMPLOYEE=false$/m);
});

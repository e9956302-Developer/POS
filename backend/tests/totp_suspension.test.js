import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isTotpSuspendedCompanyEmployee,
  isTotpSuspendedForRole,
  shouldChallengeTotp
} from "../src/services/mfaPolicy.js";

test("flag defaults to suspended and only explicit false re-enables", () => {
  assert.equal(isTotpSuspendedCompanyEmployee(undefined), true);
  assert.equal(isTotpSuspendedCompanyEmployee("true"), true);
  assert.equal(isTotpSuspendedCompanyEmployee("false"), false);
  assert.equal(isTotpSuspendedCompanyEmployee(" FALSE "), false);
});

test("suspension covers Company Admin and Employee roles, never Top Admin", () => {
  for (const role of ["business_super_admin", "admin", "manager", "cashier"]) {
    assert.equal(isTotpSuspendedForRole(role, true), true, role);
    assert.equal(isTotpSuspendedForRole(role, false), false, role);
  }
  assert.equal(isTotpSuspendedForRole("top_admin", true), false);
  assert.equal(isTotpSuspendedForRole("top_admin", false), false);
});

test("enrolled Company/Employee users are not challenged while suspended, challenged when re-enabled", () => {
  for (const role of ["business_super_admin", "manager", "cashier"]) {
    assert.equal(shouldChallengeTotp({ roleName: role, mfaEnabled: 1, suspended: true }), false, role);
    assert.equal(shouldChallengeTotp({ roleName: role, mfaEnabled: 1, suspended: false }), true, role);
    assert.equal(shouldChallengeTotp({ roleName: role, mfaEnabled: 0, suspended: false }), false, role);
  }
});

test("login route audits suspension and guards setup/confirm/disable while suspended", () => {
  const auth = readFileSync(new URL("../src/routes/modules/auth.js", import.meta.url), "utf8");
  assert.match(auth, /Authenticator suspended for \$\{user\.role_name\} portal/);
  assert.equal((auth.match(/totpSuspended: true/g) || []).length, 3);
  assert.match(auth, /Existing enrollment is retained/);
  // Top Admin mandatory path is not gated by the suspension flag.
  const topAdminBlock = auth.slice(auth.indexOf('if (user.role_name === "top_admin")'), auth.indexOf("// Other roles"));
  assert.doesNotMatch(topAdminBlock, /totpSuspended|isTotpSuspendedForRole/);
});

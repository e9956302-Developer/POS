import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isTopAdminMfaEnforced,
  isLocalDevTopAdminMfaOverrideActive,
  decideTopAdminLoginStep,
  decideOtherRoleLoginStep,
  isScopedTokenAllowedPath,
  LOCAL_DEV_TOP_ADMIN_MFA_OVERRIDE
} from "../src/services/topAdminMfaPolicy.js";
import {
  generateTotpSecret,
  generateTotpToken,
  verifyTotpToken,
  generateRecoveryCodes,
  hashRecoveryCode,
  verifyRecoveryCodeHash
} from "../src/utils/totp.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("Top Admin MFA enforced by default; legacy env cannot disable it", () => {
  for (const envLike of [
    {},
    { NODE_ENV: "production" },
    { NODE_ENV: "production", ENFORCE_TOP_ADMIN_MFA: "false" },
    { NODE_ENV: "production", ENFORCE_TOP_ADMIN_MFA: "true" },
    { ENFORCE_TOP_ADMIN_MFA: "false" },
    { NODE_ENV: "staging", ENFORCE_TOP_ADMIN_MFA: "false" }
  ]) {
    assert.equal(isTopAdminMfaEnforced(envLike), true, JSON.stringify(envLike));
  }
});

test("local-dev override works only in development/test, never production", () => {
  const on = { [LOCAL_DEV_TOP_ADMIN_MFA_OVERRIDE]: "true" };
  assert.equal(isLocalDevTopAdminMfaOverrideActive({ ...on, NODE_ENV: "development" }), true);
  assert.equal(isLocalDevTopAdminMfaOverrideActive({ ...on, NODE_ENV: "test" }), true);
  assert.equal(isLocalDevTopAdminMfaOverrideActive({ ...on, NODE_ENV: "production" }), false);
  assert.equal(isLocalDevTopAdminMfaOverrideActive({ ...on, NODE_ENV: "staging" }), false);
  assert.equal(isLocalDevTopAdminMfaOverrideActive({ ...on }), false);
  assert.equal(
    isTopAdminMfaEnforced({ ...on, NODE_ENV: "production", ENFORCE_TOP_ADMIN_MFA: "false" }),
    true
  );
});

test("unenrolled Top Admin must enroll; enrolled is challenged every login", () => {
  const prod = { NODE_ENV: "production", ENFORCE_TOP_ADMIN_MFA: "false" };
  assert.equal(decideTopAdminLoginStep({ mfaEnabled: false }, prod), "enroll");
  assert.equal(decideTopAdminLoginStep({ mfaEnabled: true }, prod), "challenge");
  assert.equal(decideTopAdminLoginStep({ mfaEnabled: false }, {}), "enroll");
  assert.equal(decideTopAdminLoginStep({ mfaEnabled: true }, {}), "challenge");
});

test("Company Admin/Employee: MFA mandatory all portals — enrolled challenged, unenrolled must enroll", () => {
  assert.equal(decideOtherRoleLoginStep({ mfaEnabled: true }), "challenge");
  assert.equal(decideOtherRoleLoginStep({ mfaEnabled: false }), "enroll");
});

test("scoped MFA tickets cannot act as access tokens", () => {
  assert.equal(isScopedTokenAllowedPath(null, "/api/admin/dashboard-stats"), true);
  assert.equal(isScopedTokenAllowedPath("mfa_verify", "/api/admin/dashboard-stats"), false);
  assert.equal(isScopedTokenAllowedPath("mfa_enroll", "/api/admin/dashboard-stats"), false);
  assert.equal(isScopedTokenAllowedPath("mfa_enroll", "/api/auth/mfa/enroll/setup"), true);
  assert.equal(isScopedTokenAllowedPath("mfa_enroll", "/api/auth/me"), true);
});

test("only the enrolled TOTP secret verifies; wrong codes are rejected", () => {
  const secret = generateTotpSecret(20);
  const good = generateTotpToken(secret);
  assert.equal(verifyTotpToken(good, secret), true);
  const wrong = String((Number(good[0]) + 1) % 10) + good.slice(1);
  assert.notEqual(wrong, good);
  assert.equal(verifyTotpToken(wrong, secret), false);
  assert.equal(verifyTotpToken(good, generateTotpSecret(20)), false);
  assert.equal(verifyTotpToken(good, null), false);
});

test("recovery codes verify against their hash and only their hash", () => {
  const [code] = generateRecoveryCodes(1);
  const hash = hashRecoveryCode(code);
  assert.equal(verifyRecoveryCodeHash(code, hash), true);
  assert.equal(verifyRecoveryCodeHash("WRONG-CODE-XXXX", hash), false);
});

test("auth routes contain no hard-coded fallback code comparisons", () => {
  const auth = read("../src/routes/modules/auth.js");
  assert.doesNotMatch(auth, /(providedCode|code)\s*===\s*["']\d+["']/);
  assert.doesNotMatch(auth, /ENFORCE_TOP_ADMIN_MFA\s*!==/);
  assert.match(auth, /decideTopAdminLoginStep/);
  // Recovery consumption is atomic (single-use even under concurrency).
  assert.match(auth, /UPDATE user_recovery_codes SET used_at = NOW\(\) WHERE id = \? AND used_at IS NULL/);
  assert.match(auth, /affectedRows === 1/);
});

test("no default admin credentials are seeded or scripted", () => {
  const seed = read("../src/db/seed.sql");
  assert.doesNotMatch(seed, /INSERT IGNORE INTO users/);
  const migrate = read("../src/db/migrateBusinessAdmin.js");
  assert.doesNotMatch(migrate, /defaultPasswordHash/);
  assert.doesNotMatch(migrate, /mobilepos\.local/);
  const script = read("../src/scripts/createSaasAdmin.js");
  assert.match(script, /SAAS_ADMIN_PASSWORD is required/);
  assert.doesNotMatch(script, /mfa_enabled = 1/);
  assert.doesNotMatch(script, /console\.log\([^)]*passwordArg/);
  const landing = read("../../frontend/src/pages/LandingPage.jsx");
  assert.doesNotMatch(landing, /onQuickDemoLogin\(\{/);
  assert.doesNotMatch(landing, /mobilepos\.local/);
});

test("middleware enforces Top Admin MFA via policy, not legacy env", () => {
  const mw = read("../src/middleware/auth.js");
  assert.match(mw, /isTopAdminMfaEnforced\(\)/);
  assert.doesNotMatch(mw, /ENFORCE_TOP_ADMIN_MFA ===/);
  assert.match(mw, /isScopedTokenAllowedPath/);
});

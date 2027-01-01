import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// MFA re-enable, all portals (owner ruling 1 Jan 2027): forced setup and
// challenge screens are for every account, not SaaS Top Admin only; the
// Two-factor auth menu entry shows whenever the portal is not suspended.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

test("login forced-enrollment copy covers all accounts", () => {
  const login = read("src/pages/LoginPage.jsx");
  assert.match(login, /Two-factor authentication is required for all accounts\. Set it up to continue\./);
  assert.doesNotMatch(login, /required for SaaS Top Admin accounts/);
  // Challenge step offers authenticator code and recovery code.
  assert.match(login, /Use a recovery code instead/);
  assert.match(login, /mfa_enroll/);
  assert.match(login, /mfa_verify/);
});

test("profile menu Two-factor auth entry gated only by suspension flag", () => {
  const layout = read("src/components/layouts/ClassicLayout.jsx");
  assert.match(layout, /\{!session\?\.totpSuspended && \(/);
  assert.match(layout, /<span>Two-factor auth<\/span>/);
});

test("disable warning states mandatory re-setup at next login", () => {
  const modal = read("src/components/MfaSetupModal.jsx");
  assert.match(modal, /Two-factor authentication is mandatory: at your next login you must set up an authenticator again/);
  assert.match(modal, /Mandatory — cannot be disabled/);
  assert.doesNotMatch(modal, /Mandatory for SaaS Top Admin/);
});

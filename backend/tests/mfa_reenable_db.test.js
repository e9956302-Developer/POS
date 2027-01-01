import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";

// MFA re-enable, all portals (owner ruling 1 Jan 2027): enrolled Company
// Admin / Manager / Cashier / Technician challenged at every login,
// unenrolled forced through authenticator setup before portal access,
// recovery codes single-use, wrong codes refused, refresh must not
// extend an unenrolled session, self-disable forces re-enroll next login.
// Disposable MySQL with schema+migrations loaded, then:
//   node --test --test-force-exit --test-concurrency=1 tests/mfa_reenable_db.test.js

process.env.TOTP_SUSPENDED_COMPANY_EMPLOYEE = "false";

const { app } = await import("../src/app.js");
const { pool, query } = await import("../src/db/pool.js");
const { generateTotpSecret, generateTotpToken, generateRecoveryCodes, hashRecoveryCode } =
  await import("../src/utils/totp.js");

let server, baseUrl, businessId, branchId;
const ts = Date.now().toString().slice(-6);
const password = "MfaReenable123!#";
const users = {};

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

const login = (email) => api("/auth/login", { method: "POST", body: { email, password } });

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`MFA Plan ${ts}`, JSON.stringify(["dashboard", "sales", "reports", "admin", "employees"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [
    `MFA Biz ${ts}`, `MFAB_${ts}`
  ]);
  businessId = biz.insertId;
  const br = await query(
    "INSERT INTO branches (business_id, name, code, address, is_active) VALUES (?, 'MFA Branch', ?, 'Addr', 1)",
    [businessId, `MFA-01-${ts}`]
  );
  branchId = br.insertId;
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
    [businessId, branchId, pkg.insertId]
  );

  const hash = await bcrypt.hash(password, 8);
  for (const [key, roleName, branch] of [
    ["companyAdmin", "business_super_admin", null],
    ["manager", "manager", branchId],
    ["cashier", "cashier", branchId],
    ["technician", "technician", branchId]
  ]) {
    const [role] = await query("SELECT id FROM roles WHERE name = ?", [roleName]);
    assert.ok(role, `role ${roleName}`);
    const email = `mfa_${key}_${ts}@test.local`;
    const user = await query(
      "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
      [businessId, branch, role.id, `MFA ${key}`, email, hash]
    );
    users[key] = { id: user.insertId, email, roleName };
  }

  // Manager already enrolled before the suspension: secret + recovery
  // codes retained, must work again unchanged.
  users.manager.secret = generateTotpSecret(20);
  users.manager.recoveryCodes = generateRecoveryCodes(10);
  await query("UPDATE users SET mfa_enabled = 1, mfa_secret = ?, mfa_enrolled_at = NOW() WHERE id = ?", [
    users.manager.secret, users.manager.id
  ]);
  for (const code of users.manager.recoveryCodes) {
    await query("INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)", [
      users.manager.id, hashRecoveryCode(code)
    ]);
  }
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test("unenrolled Company Admin / Cashier / Technician are forced to set up MFA, no token issued", async () => {
  for (const key of ["companyAdmin", "cashier", "technician"]) {
    const res = await login(users[key].email);
    assert.equal(res.status, 200, key);
    assert.equal(res.data.mfaSetupRequired, true, key);
    assert.ok(res.data.enrollmentToken, key);
    assert.equal(res.data.token, undefined, key);
    assert.equal(res.data.user.roleName, users[key].roleName, key);
    users[key].enrollmentToken = res.data.enrollmentToken;
  }
});

test("forced enrollment completes, then login challenges and TOTP verifies", async () => {
  const setup = await api("/auth/mfa/enroll/setup", { token: users.companyAdmin.enrollmentToken });
  assert.equal(setup.status, 200);
  assert.ok(setup.data.secret);
  assert.equal(setup.data.recoveryCodes.length, 10);
  users.companyAdmin.secret = setup.data.secret;
  users.companyAdmin.recoveryCodes = setup.data.recoveryCodes;

  const confirm = await api("/auth/mfa/enroll/confirm", {
    method: "POST",
    body: {
      enrollmentToken: users.companyAdmin.enrollmentToken,
      secret: setup.data.secret,
      code: generateTotpToken(setup.data.secret),
      recoveryCodes: setup.data.recoveryCodes
    }
  });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.data));

  const again = await login(users.companyAdmin.email);
  assert.equal(again.data.mfaRequired, true);
  assert.ok(again.data.mfaTicket);
  assert.equal(again.data.token, undefined);

  const wrong = String((Number(generateTotpToken(users.companyAdmin.secret)[0]) + 1) % 10) +
    generateTotpToken(users.companyAdmin.secret).slice(1);
  const badVerify = await api("/auth/mfa/verify", {
    method: "POST", body: { mfaTicket: again.data.mfaTicket, code: wrong }
  });
  assert.equal(badVerify.status, 401);

  const verify = await api("/auth/mfa/verify", {
    method: "POST",
    body: { mfaTicket: again.data.mfaTicket, code: generateTotpToken(users.companyAdmin.secret) }
  });
  assert.equal(verify.status, 200, JSON.stringify(verify.data));
  assert.ok(verify.data.token);
  assert.equal(verify.data.user.totpSuspended, false);
  assert.equal(verify.data.user.mfaEnabled, true);
  users.companyAdmin.token = verify.data.token;
  users.companyAdmin.refreshToken = verify.data.refreshToken;
  users.companyAdmin.sessionId = verify.data.sessionId;
});

test("enrolled Manager is challenged; recovery code works once and cannot be replayed", async () => {
  const res = await login(users.manager.email);
  assert.equal(res.data.mfaRequired, true);
  assert.equal(res.data.token, undefined);

  const verify = await api("/auth/mfa/verify", {
    method: "POST",
    body: { mfaTicket: res.data.mfaTicket, recoveryCode: users.manager.recoveryCodes[0] }
  });
  assert.equal(verify.status, 200, JSON.stringify(verify.data));
  assert.ok(verify.data.token);
  users.manager.token = verify.data.token;

  const again = await login(users.manager.email);
  assert.equal(again.data.mfaRequired, true);
  const replay = await api("/auth/mfa/verify", {
    method: "POST",
    body: { mfaTicket: again.data.mfaTicket, recoveryCode: users.manager.recoveryCodes[0] }
  });
  assert.equal(replay.status, 401);

  const totpVerify = await api("/auth/mfa/verify", {
    method: "POST",
    body: { mfaTicket: again.data.mfaTicket, code: generateTotpToken(users.manager.secret) }
  });
  assert.equal(totpVerify.status, 200);
  users.manager.token = totpVerify.data.token;
  users.manager.refreshToken = totpVerify.data.refreshToken;
  users.manager.sessionId = totpVerify.data.sessionId;
});

test("Two-Factor status is live again: not suspended, self-disable allowed with password + code", async () => {
  const status = await api("/auth/mfa/status", { token: users.manager.token });
  assert.equal(status.status, 200, JSON.stringify(status.data));
  assert.equal(status.data.mfaEnabled, true);
  assert.equal(status.data.totpSuspended, false);
  assert.equal(status.data.canDisable, true);
  assert.equal(status.data.remainingRecoveryCodes, 9);
});

test("refresh refuses to extend a session after MFA is disabled; next login forces re-enroll", async () => {
  const disable = await api("/auth/mfa/disable", {
    method: "POST",
    token: users.manager.token,
    body: { currentPassword: password, code: generateTotpToken(users.manager.secret) }
  });
  assert.equal(disable.status, 200, JSON.stringify(disable.data));

  const refresh = await api("/auth/refresh", {
    method: "POST",
    body: { refreshToken: users.manager.refreshToken, sessionId: users.manager.sessionId }
  });
  assert.equal(refresh.status, 401);
  assert.equal(refresh.data.mfaSetupRequired, true);

  const res = await login(users.manager.email);
  assert.equal(res.data.mfaSetupRequired, true);
  assert.equal(res.data.token, undefined);
});

test("enrolled Company Admin session refreshes normally", async () => {
  const refresh = await api("/auth/refresh", {
    method: "POST",
    body: { refreshToken: users.companyAdmin.refreshToken, sessionId: users.companyAdmin.sessionId }
  });
  assert.equal(refresh.status, 200, JSON.stringify(refresh.data));
  assert.ok(refresh.data.token);
});

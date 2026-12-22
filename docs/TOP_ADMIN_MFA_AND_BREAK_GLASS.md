# SaaS Top Admin MFA and Break-Glass Recovery

No secret values belong in this document or anywhere in the repository.

## Policy

- SaaS Top Admin MFA (TOTP authenticator) is mandatory by default in every
  environment. An unenrolled Top Admin is forced to enroll before reaching
  any admin screen; an enrolled Top Admin is challenged at every login.
- The legacy `ENFORCE_TOP_ADMIN_MFA` environment variable is ignored. It
  cannot disable Top Admin MFA, whether unset, `false`, or `true`.
- The only escape hatch is `DANGEROUS_LOCAL_DEV_DISABLE_TOP_ADMIN_MFA=true`,
  honoured only when `NODE_ENV` is `development` or `test`. In production
  it is ignored completely. Never set it on a server.
- There are no hard-coded fallback codes and no default administrator
  accounts. Only the enrolled TOTP secret or a one-time recovery code
  completes the MFA step. Recovery codes are stored hashed, consumed
  atomically, and work exactly once.
- MFA failures are rate-limited with the login budget and recorded in the
  login/audit logs with their outcome (totp, recovery_code, failed,
  rate_limited, local_dev_override) — never with the code itself.

## Before merging/deploying the MFA hardening branch (owner steps)

1. In Railway, open the API service variables. The live value of
   `ENFORCE_TOP_ADMIN_MFA` cannot be read from the repository. After this
   change it no longer matters, but remove it (or leave it) knowing it is
   ignored. Confirm `NODE_ENV=production` and that
   `DANGEROUS_LOCAL_DEV_DISABLE_TOP_ADMIN_MFA` is not set.
2. Before merge, sign in as SaaS Top Admin on the current live app and
   confirm the authenticator app produces a working code for the account
   (complete a full logout/login with password + code). Also confirm at
   least one unused recovery code is stored offline in secure storage.
3. Lockout risk: if the Top Admin account was relying on a hard-coded
   fallback code, or its authenticator enrollment is incomplete, the first
   login after deploy will demand real enrollment or a real code. That is
   intended. Do not merge until step 2 passes, or be ready to use the
   break-glass path below.
4. After deploy, repeat the full Top Admin logout/login and confirm the
   code challenge appears and succeeds. Check the login log shows the MFA
   outcome.

## Break-glass recovery (locked out or authenticator lost)

Use in this order; every path forces fresh password + fresh TOTP enrollment
and revokes existing sessions:

1. Recovery code: log in with password, choose recovery code at the MFA
   step, enter one unused offline recovery code. It is consumed once.
   Immediately re-enroll a new authenticator and generate new recovery
   codes; store them offline.
2. Break-glass account: sign in with the emergency break-glass account
   from offline secure storage (its use triggers a critical alert), then
   recover the main Top Admin account from the admin emergency actions.
3. Server console (last resort): on the host, from `backend/`, run
   `node scripts/recover-admin.js --email <top-admin-email>`. It resets the
   password, wipes MFA and recovery codes, revokes sessions, and writes an
   audit record. Hand the temporary password to the verified owner through
   a secure channel only; first login forces password change and TOTP
   enrollment.
4. New installation with no Top Admin: create one explicitly on the server
   with `SAAS_ADMIN_EMAIL` and `SAAS_ADMIN_PASSWORD` (12+ characters) via
   `node src/scripts/createSaasAdmin.js`. There is no default account.

After any recovery: rotate recovery codes, review `audit_logs` and login
logs for the incident window, and confirm no unknown Top Admin accounts
exist.

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { migrateContactMessages } from "../src/db/migrateContactMessages.js";
import { resetContactRateLimit } from "../src/routes/modules/contact.js";

// DB-backed tests for the landing contact form (owner-approved
// 24 Dec 2026): public submit, validation, honeypot, rate limit, and
// Top-Admin-only inbox list/view/status/delete with audit. Requires a
// disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/contact_messages_db.test.js

let server, baseUrl, topToken, managerToken;
const ts = Date.now().toString().slice(-6);

async function api(path, { method = "GET", token, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

const validPayload = {
  name: `Contact Tester ${ts}`,
  mobile: "0300-1234567",
  businessName: `Tester Shop ${ts}`,
  city: "Gujrat",
  type: "demo",
  message: "Please arrange a demo for our shop."
};

before(async () => {
  await migrateContactMessages();
  resetContactRateLimit();
  await new Promise((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}/api`; resolve(); });
  });

  const [topRole] = await query("SELECT id FROM roles WHERE name = 'top_admin'");
  const top = await query(
    `INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active, mfa_enabled)
     VALUES (NULL, NULL, ?, 'Contact Top Admin', ?, 'hash', 1, 1)`,
    [topRole.id, `contact_top_${ts}@test.local`]
  );
  topToken = jwt.sign({ userId: top.insertId }, env.jwtSecret, { expiresIn: "1h" });

  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Contact Biz ${ts}`, `CTB_${ts}`]);
  const br = await query(
    "INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Main', ?, 'Addr')",
    [biz.insertId, `CTB-01-${ts}`]
  );
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, 1, 'active', '2099-12-31')",
    [biz.insertId, br.insertId]
  );
  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgr = await query(
    `INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active)
     VALUES (?, ?, ?, 'Contact Manager', ?, 'hash', 1)`,
    [biz.insertId, br.insertId, managerRole.id, `contact_mgr_${ts}@test.local`]
  );
  managerToken = jwt.sign({ userId: mgr.insertId }, env.jwtSecret, { expiresIn: "1h" });
});

after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
  await pool.end();
});

test("public submit saves message as new with normalized mobile", async () => {
  const r = await api("/contact", { method: "POST", body: validPayload });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(r.data.id > 0);
  const [row] = await query("SELECT * FROM contact_messages WHERE id = ?", [r.data.id]);
  assert.equal(row.mobile, "03001234567");
  assert.equal(row.message_type, "demo");
  assert.equal(row.status, "new");
  assert.equal(row.business_name, validPayload.businessName);
});

test("validation rejects bad mobile, short message, bad type", async () => {
  resetContactRateLimit();
  for (const body of [
    { ...validPayload, mobile: "12345" },
    { ...validPayload, message: "hi" },
    { ...validPayload, type: "sales" },
    { ...validPayload, name: "" }
  ]) {
    const r = await api("/contact", { method: "POST", body });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.ok(Array.isArray(r.data.errors) && r.data.errors.length >= 1);
  }
});

test("honeypot answers success but saves nothing", async () => {
  resetContactRateLimit();
  const before = await query("SELECT COUNT(*) AS c FROM contact_messages WHERE name = ?", [`Bot ${ts}`]);
  const r = await api("/contact", {
    method: "POST",
    body: { ...validPayload, name: `Bot ${ts}`, website: "http://spam.example" }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const afterRows = await query("SELECT COUNT(*) AS c FROM contact_messages WHERE name = ?", [`Bot ${ts}`]);
  assert.equal(Number(afterRows[0].c), Number(before[0].c));
});

test("rate limit blocks after 5 submissions per IP per hour", async () => {
  resetContactRateLimit();
  const headers = { "x-forwarded-for": "203.0.113.77" };
  for (let i = 0; i < 5; i++) {
    const r = await api("/contact", { method: "POST", headers, body: { ...validPayload, message: `Rate message ${i} please` } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  const blocked = await api("/contact", { method: "POST", headers, body: validPayload });
  assert.equal(blocked.status, 429, JSON.stringify(blocked.data));
  resetContactRateLimit();
});

test("inbox is Top Admin only: anonymous 401, manager 403, top admin 200", async () => {
  const anon = await api("/admin/contact-messages");
  assert.equal(anon.status, 401, JSON.stringify(anon.data));
  const mgr = await api("/admin/contact-messages", { token: managerToken });
  assert.equal(mgr.status, 403, JSON.stringify(mgr.data));
  const top = await api("/admin/contact-messages", { token: topToken });
  assert.equal(top.status, 200, JSON.stringify(top.data));
  assert.ok(Array.isArray(top.data.messages));
  assert.ok(top.data.statusCounts.new >= 1);
});

test("search and type/status filters narrow the list", async () => {
  const search = await api(`/admin/contact-messages?search=${encodeURIComponent(`Tester Shop ${ts}`)}`, { token: topToken });
  assert.equal(search.status, 200);
  assert.ok(search.data.messages.length >= 1);
  assert.ok(search.data.messages.every((m) => m.businessName === validPayload.businessName));

  const complaint = await api("/contact", {
    method: "POST",
    body: { ...validPayload, type: "complaint", message: "Receipt printer issue at counter." }
  });
  assert.equal(complaint.status, 201, JSON.stringify(complaint.data));

  const filtered = await api("/admin/contact-messages?type=complaint&status=new", { token: topToken });
  assert.equal(filtered.status, 200);
  assert.ok(filtered.data.messages.some((m) => m.id === complaint.data.id));
  assert.ok(filtered.data.messages.every((m) => m.type === "complaint" && m.status === "new"));
});

test("view, status change with audit, delete with audit", async () => {
  const created = await api("/contact", {
    method: "POST",
    body: { ...validPayload, type: "information", message: "Need information about packages." }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;

  const view = await api(`/admin/contact-messages/${id}`, { token: topToken });
  assert.equal(view.status, 200);
  assert.equal(view.data.message.id, id);
  assert.equal(view.data.message.typeLabel, "Information");

  const badStatus = await api(`/admin/contact-messages/${id}/status`, {
    method: "PUT", token: topToken, body: { status: "done" }
  });
  assert.equal(badStatus.status, 400);

  const replied = await api(`/admin/contact-messages/${id}/status`, {
    method: "PUT", token: topToken, body: { status: "replied" }
  });
  assert.equal(replied.status, 200, JSON.stringify(replied.data));
  assert.equal(replied.data.message.status, "replied");
  assert.ok(replied.data.message.handledByName);

  const audit = await query(
    "SELECT action_type, details FROM audit_logs WHERE entity_type = 'contact_message' AND entity_id = ? ORDER BY id",
    [id]
  );
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action_type, "contact_message_status");

  const mgrDelete = await api(`/admin/contact-messages/${id}`, { method: "DELETE", token: managerToken });
  assert.equal(mgrDelete.status, 403);

  const deleted = await api(`/admin/contact-messages/${id}`, { method: "DELETE", token: topToken });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  const gone = await api(`/admin/contact-messages/${id}`, { token: topToken });
  assert.equal(gone.status, 404);

  const auditAfter = await query(
    "SELECT action_type FROM audit_logs WHERE entity_type = 'contact_message' AND entity_id = ? ORDER BY id",
    [id]
  );
  assert.deepEqual(auditAfter.map((r) => r.action_type), ["contact_message_status", "contact_message_delete"]);
});

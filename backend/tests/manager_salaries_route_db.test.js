import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { query } from "../src/db/pool.js";

// Manager Salaries route fix (28 Dec 2026): the frontend route guard now
// maps employees_* subpages to the parent "employees" right. Backend was
// already correct when the package includes employees or admin; this pins
// that contract: entitled Manager salary APIs 200, Pro Manager (neither
// employees nor admin in package) 403.
// Requires disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/manager_salaries_route_db.test.js

const PRESETS = {
  enterprise: ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "admin", "reports_inventory", "reports_receivables", "reports_payables", "stock_transfers", "partner_shares", "theme_selection", "dual_language"],
  pro: ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "reports_inventory", "stock_transfers", "theme_selection"]
};

const SALARY_APIS = ["/employees", "/employees/salaries", "/employees/history", "/employees/batch-salary-preview"];

let server, baseUrl;
const ts = Date.now().toString().slice(-6);
const tenants = {};

async function api(path, token) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}/api`;
      resolve();
    });
  });

  const managerRoleId = (await query("SELECT id FROM roles WHERE name = 'manager'"))[0].id;

  for (const [presetName, allowedPages] of Object.entries(PRESETS)) {
    const plan = await query(
      `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
       VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
      [`Salaries ${presetName} ${ts}`, JSON.stringify(allowedPages)]
    );
    const biz = await query(
      "INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)",
      [`Salaries Biz ${presetName} ${ts}`, `SLB_${presetName}_${ts}`]
    );
    const branch = await query(
      "INSERT INTO branches (business_id, name, code) VALUES (?, 'Main', ?)",
      [biz.insertId, `SLBR_${presetName}_${ts}`]
    );
    await query(
      `INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on)
       VALUES (?, ?, ?, 'active', '2099-12-31')`,
      [biz.insertId, branch.insertId, plan.insertId]
    );
    const user = await query(
      `INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active)
       VALUES (?, ?, ?, 'Salaries Manager', ?, 'hash', 1)`,
      [biz.insertId, branch.insertId, managerRoleId, `salaries_manager_${presetName}_${ts}@test.local`]
    );
    tenants[presetName] = {
      businessId: biz.insertId,
      branchId: branch.insertId,
      planId: plan.insertId,
      token: jwt.sign({ userId: user.insertId }, env.jwtSecret, { expiresIn: "1h" })
    };
  }
});

after(async () => {
  try {
    for (const tenant of Object.values(tenants)) {
      await query("DELETE FROM branch_subscriptions WHERE branch_id = ?", [tenant.branchId]);
      await query("DELETE FROM users WHERE business_id = ?", [tenant.businessId]);
      await query("DELETE FROM branches WHERE id = ?", [tenant.branchId]);
      await query("DELETE FROM businesses WHERE id = ?", [tenant.businessId]);
      await query("DELETE FROM subscription_plans WHERE id = ?", [tenant.planId]);
    }
  } catch (err) {
    console.error("Cleanup error in manager_salaries_route_db.test.js:", err);
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((res) => server.close(res));
    }
  }
});

test("entitled Manager (Enterprise admin alias): salary APIs 200", async () => {
  for (const path of SALARY_APIS) {
    const res = await api(path, tenants.enterprise.token);
    assert.equal(res.status, 200, `${path}: ${JSON.stringify(res.data)}`);
  }
});

test("Pro Manager (no employees/admin in package): salary APIs 403", async () => {
  for (const path of SALARY_APIS) {
    const res = await api(path, tenants.pro.token);
    assert.equal(res.status, 403, `${path}: ${JSON.stringify(res.data)}`);
  }
});

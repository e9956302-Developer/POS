import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { query } from "../src/db/pool.js";
import { isPackagePageAllowed as backendAllowed } from "../src/middleware/auth.js";
import {
  ENTITY_FORMS,
  SYSTEM_MODULES,
  isPackagePageAllowed as frontendAllowed,
  makePermissionKey
} from "../../frontend/src/services/rightsManagementService.js";

// Rights-save fix DB tests (27 Dec 2026): PUT the FULL rights map exactly as
// the Company Admin UI builds it (getRights seeding gated by frontend
// package rules + backend role overlay from GET /business-role-permissions)
// for manager role, cashier role and a manager user, under every seeded
// package preset plus all-modules. Before the fix Manager save failed on
// every preset (reports_balance_sheet frontend block; settings forms
// backend 400 on Starter/Pro; employees/repairs frontend block on
// Enterprise). Backend strictness for genuinely out-of-package grants must
// stay: enabling tax_rates on Pro still 400s.
// Requires disposable MySQL with schema+migrations loaded:
//   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL=false npm run migrate
//   node --test --test-force-exit --test-concurrency=1 tests/rights_save_full_map_db.test.js

const PRESETS = {
  starter: ["dashboard", "sales", "purchases", "inventory", "cash_register", "parties", "invoices"],
  pro: ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "reports_inventory", "stock_transfers", "theme_selection"],
  enterprise: ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "admin", "reports_inventory", "reports_receivables", "reports_payables", "stock_transfers", "partner_shares", "theme_selection", "dual_language"],
  allModules: SYSTEM_MODULES.map((m) => m.key)
};

let server, baseUrl;
const ts = Date.now().toString().slice(-6);
const tenants = {};

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

// Mirror of frontend getRights("role", role, allowedPages) seeding, then the
// real backend overlay rows from GET /business-role-permissions.
function buildUiRightsMap(role, allowedPages, overlayRows) {
  const rightsMap = {};
  ENTITY_FORMS.forEach((form) => {
    const isModuleAllowed = frontendAllowed(form.id, allowedPages);
    form.rights.forEach((right) => {
      const k = makePermissionKey(form.id, right);
      if (!isModuleAllowed) {
        rightsMap[k] = false;
      } else if (role === "manager") {
        rightsMap[k] = right !== "delete" || !["audit_logs", "subscriptions"].includes(form.id);
      } else if (role === "cashier") {
        rightsMap[k] = (
          (form.id === "sales" && (right === "view" || right === "create")) ||
          (form.id === "invoices" && right === "view") ||
          (form.id === "cash_register" && (right === "view" || right === "create")) ||
          (form.id === "inventory" && right === "view") ||
          (form.id === "parties" && (right === "view" || right === "create")) ||
          (form.id === "repairs" && (right === "view" || right === "create"))
        );
      } else {
        rightsMap[k] = true;
      }
    });
  });
  overlayRows.forEach((p) => {
    rightsMap[makePermissionKey(p.pageKey, p.actionKey)] = Boolean(p.isAllowed);
  });
  return rightsMap;
}

function toPermissionsArray(rightsMap) {
  return Object.entries(rightsMap).map(([key, isAllowed]) => {
    const [pageKey, actionKey] = key.split(":");
    return { pageKey, actionKey, isAllowed: Boolean(isAllowed) };
  });
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}/api`;
      resolve();
    });
  });

  const roleId = async (name) => (await query("SELECT id FROM roles WHERE name = ?", [name]))[0].id;

  for (const [presetName, allowedPages] of Object.entries(PRESETS)) {
    const plan = await query(
      `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
       VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
      [`Rights ${presetName} ${ts}`, JSON.stringify(allowedPages)]
    );
    const biz = await query(
      "INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)",
      [`Rights Biz ${presetName} ${ts}`, `RTB_${presetName}_${ts}`]
    );
    const branch = await query(
      "INSERT INTO branches (business_id, name, code) VALUES (?, 'Main', ?)",
      [biz.insertId, `RTBR_${presetName}_${ts}`]
    );
    await query(
      `INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on)
       VALUES (?, ?, ?, 'active', '2099-12-31')`,
      [biz.insertId, branch.insertId, plan.insertId]
    );
    const mkUser = async (role, label) => {
      const user = await query(
        `INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active)
         VALUES (?, ?, ?, ?, ?, 'hash', 1)`,
        [biz.insertId, branch.insertId, await roleId(role), label, `${label.replace(/\W+/g, "_")}_${presetName}_${ts}@test.local`]
      );
      return { id: user.insertId, token: jwt.sign({ userId: user.insertId }, env.jwtSecret, { expiresIn: "1h" }) };
    };
    const admin = await mkUser("business_super_admin", "Rights Admin");
    const manager = await mkUser("manager", "Rights Manager");
    tenants[presetName] = {
      allowedPages,
      businessId: biz.insertId,
      branchId: branch.insertId,
      planId: plan.insertId,
      adminToken: admin.token,
      managerUserId: manager.id
    };
  }
});

after(async () => {
  try {
    for (const tenant of Object.values(tenants)) {
      await query("DELETE FROM user_permissions WHERE user_id IN (SELECT id FROM users WHERE business_id = ?)", [tenant.businessId]);
      await query("DELETE FROM business_role_permissions WHERE business_id = ?", [tenant.businessId]);
      await query("DELETE FROM branch_subscriptions WHERE branch_id = ?", [tenant.branchId]);
      await query("DELETE FROM users WHERE business_id = ?", [tenant.businessId]);
      await query("DELETE FROM branches WHERE id = ?", [tenant.branchId]);
      await query("DELETE FROM businesses WHERE id = ?", [tenant.businessId]);
      await query("DELETE FROM subscription_plans WHERE id = ?", [tenant.planId]);
    }
  } catch (err) {
    console.error("Cleanup error in rights_save_full_map_db.test.js:", err);
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((res) => server.close(res));
    }
  }
});

for (const presetName of Object.keys(PRESETS)) {
  test(`full UI rights map saves for manager, cashier and manager user on ${presetName}`, async () => {
    const tenant = tenants[presetName];

    const get = await api("/admin/business-role-permissions", { token: tenant.adminToken });
    assert.equal(get.status, 200);
    assert.deepEqual([...get.data.allowedPages].sort(), [...tenant.allowedPages].sort());

    for (const role of ["manager", "cashier"]) {
      const rightsMap = buildUiRightsMap(role, tenant.allowedPages, get.data.roles[role]);

      // Frontend pre-validation (RightsManagementUI.handleConfirmSave) must pass.
      const invalid = new Set();
      Object.entries(rightsMap).forEach(([key, val]) => {
        if (val && !frontendAllowed(key.split(":")[0], tenant.allowedPages)) {
          invalid.add(key.split(":")[0]);
        }
      });
      assert.deepEqual([...invalid], [], `${presetName}/${role} frontend pre-validation blockers`);

      const permissions = toPermissionsArray(rightsMap);
      const put = await api(`/admin/business-role-permissions/${role}`, {
        method: "PUT",
        token: tenant.adminToken,
        body: { permissions }
      });
      assert.equal(put.status, 200, `${presetName}/${role} PUT: ${JSON.stringify(put.data)}`);

      // Saved rows = map entries the backend package gate allows (PUT skips
      // out-of-package rows), values matching the map.
      const expected = permissions.filter((p) => backendAllowed(p.pageKey, tenant.allowedPages));
      assert.equal(put.data.permissions.length, expected.length, `${presetName}/${role} saved row count`);
      const savedByKey = new Map(put.data.permissions.map((p) => [`${p.page_key}:${p.action_key}`, Number(p.is_allowed)]));
      for (const p of expected) {
        assert.equal(savedByKey.get(`${p.pageKey}:${p.actionKey}`), p.isAllowed ? 1 : 0,
          `${presetName}/${role} ${p.pageKey}:${p.actionKey}`);
      }

      // Manager Balance Sheet view preserved when a reports_* module is in
      // the package, absent/0 when none is (Starter).
      if (role === "manager") {
        const balanceSheetView = savedByKey.get("reports_balance_sheet:view");
        if (presetName === "starter") {
          assert.ok(balanceSheetView === undefined || balanceSheetView === 0,
            "starter manager must not gain Balance Sheet view");
        } else {
          assert.equal(balanceSheetView, 1, `${presetName} manager Balance Sheet view preserved`);
        }
      }
    }

    // Manager user save with the same full map (UI user target).
    const userMap = buildUiRightsMap("manager", tenant.allowedPages, get.data.roles.manager);
    const userPermissions = toPermissionsArray(userMap);
    const userPut = await api(`/admin/users/${tenant.managerUserId}/permissions`, {
      method: "PUT",
      token: tenant.adminToken,
      body: { permissions: userPermissions }
    });
    assert.equal(userPut.status, 200, `${presetName}/manager-user PUT: ${JSON.stringify(userPut.data)}`);
    const expectedUserRows = userPermissions.filter((p) => backendAllowed(p.pageKey, tenant.allowedPages));
    assert.equal(userPut.data.permissions.length, expectedUserRows.length, `${presetName}/manager-user saved row count`);
  });
}

test("backend strictness kept: genuinely out-of-package grant still rejected", async () => {
  const tenant = tenants.pro;
  const put = await api("/admin/business-role-permissions/manager", {
    method: "PUT",
    token: tenant.adminToken,
    body: {
      permissions: [
        { pageKey: "sales", actionKey: "view", isAllowed: 1 },
        { pageKey: "tax_rates", actionKey: "view", isAllowed: 1 }
      ]
    }
  });
  assert.equal(put.status, 400);
  assert.match(put.data.message, /tax_rates/);
});

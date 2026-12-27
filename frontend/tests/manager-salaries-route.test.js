import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

let vite;
let AppMod;
const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");

const EMPLOYEE_ROUTES = [
  "employees_attendance",
  "employees_advances",
  "employees_payroll",
  "employees_batch_salary",
  "employees_staff",
  "employees_daily"
];

// Package presets exactly as seeded in backend migrateBusinessAdmin.js.
const STARTER = ["dashboard", "sales", "purchases", "inventory", "cash_register", "parties", "invoices"];
const PRO = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "reports_inventory", "stock_transfers", "theme_selection"];
const ENTERPRISE = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "admin", "reports_inventory", "reports_receivables", "reports_payables", "stock_transfers", "partner_shares", "theme_selection", "dual_language"];
const ALL_MODULES = [...new Set([...ENTERPRISE, "employees", "repairs", "reports", "reports_balance_sheet"])];

const granted = [
  { page_key: "employees", action_key: "view", is_allowed: 1 },
  { page_key: "employees", action_key: "create", is_allowed: 1 },
  { page_key: "employees", action_key: "edit", is_allowed: 1 }
];

function manager(allowedPages, permissions = granted) {
  const user = { id: 10, role_name: "manager", branch_id: 1, permissions };
  if (allowedPages !== undefined) user.allowedPages = allowedPages;
  return user;
}

before(async () => {
  vite = await createServer({
    root: frontendRoot,
    configFile: false,
    plugins: [reactPlugin()],
    resolve: { dedupe: ["react", "react-dom"] },
    ssr: { noExternal: ["lucide-react"] },
    server: {
      middlewareMode: true,
      fs: {
        strict: true,
        allow: [frontendRoot, resolve(frontendRoot, "..", "node_modules")]
      }
    },
    appType: "custom",
    logLevel: "silent"
  });
  AppMod = await vite.ssrLoadModule("/src/App.jsx");
});

after(async () => {
  await vite?.close();
});

test("Manager: all six Salaries & Payroll subpage routes allowed when entitled", () => {
  for (const [label, user] of [
    ["Enterprise (admin alias)", manager(ENTERPRISE)],
    ["employees module", manager(["dashboard", "employees"])],
    ["all modules", manager(ALL_MODULES)],
    ["no package list", manager(undefined)]
  ]) {
    for (const route of EMPLOYEE_ROUTES) {
      assert.equal(AppMod.isTabAllowedForUser(user, route), true, `${label}: ${route} route allowed`);
      assert.equal(AppMod.canUse(user, route, "view"), true, `${label}: canUse ${route}`);
    }
    // Parent menu + all six subitems visible.
    const tab = AppMod.getVisibleTabs(user).find((t) => t.key === "employees");
    assert.ok(tab, `${label}: Salaries & Payroll menu visible`);
    assert.deepEqual(tab.subItems.map((s) => s.key), EMPLOYEE_ROUTES, `${label}: subitems`);
  }
});

test("Manager: Salaries routes denied without package entitlement or when revoked", () => {
  for (const [label, user] of [
    ["Starter preset", manager(STARTER)],
    ["Pro preset", manager(PRO)],
    [
      "employees:view revoked",
      manager(ALL_MODULES, [
        { page_key: "employees", action_key: "view", is_allowed: 0 },
        { page_key: "employees", action_key: "create", is_allowed: 0 }
      ])
    ]
  ]) {
    for (const route of EMPLOYEE_ROUTES) {
      assert.equal(AppMod.isTabAllowedForUser(user, route), false, `${label}: ${route} denied`);
    }
    assert.equal(
      AppMod.getVisibleTabs(user).some((t) => t.key === "employees"),
      false,
      `${label}: menu hidden`
    );
  }
});

test("Cashier and Technician: Salaries routes denied even with stray grants", () => {
  for (const role of ["cashier", "technician"]) {
    const user = { id: 20, role_name: role, branch_id: 1, allowedPages: ALL_MODULES, permissions: granted };
    for (const route of EMPLOYEE_ROUTES) {
      assert.equal(AppMod.isTabAllowedForUser(user, route), false, `${role}: ${route} denied`);
      assert.equal(AppMod.canUse(user, route, "view"), false, `${role}: canUse ${route} denied`);
    }
    assert.equal(AppMod.getVisibleTabs(user).some((t) => t.key === "employees"), false, `${role}: menu hidden`);
  }
});

test("Company Admin: Salaries routes stay out of the management portal", () => {
  const user = { id: 1, role_name: "business_super_admin", allowedPages: ALL_MODULES };
  for (const route of EMPLOYEE_ROUTES) {
    assert.equal(AppMod.isTabAllowedForUser(user, route), false, `company admin: ${route} denied`);
  }
  assert.deepEqual(
    AppMod.getVisibleTabs(user).map((t) => t.key),
    ["dashboard", "reports", "admin"]
  );
});

test("canUse package alias: payroll entity keys follow backend employees/salaries/payroll/admin", () => {
  for (const entity of ["attendance", "advances", "salaries", "commissions"]) {
    assert.equal(AppMod.canUse(manager(["dashboard", "employees"]), entity, "view"), true, `${entity} via employees`);
    assert.equal(AppMod.canUse(manager(ENTERPRISE), entity, "view"), true, `${entity} via admin`);
    assert.equal(AppMod.canUse(manager(PRO), entity, "view"), false, `${entity} denied on Pro`);
  }
});

test("SUB_ENTITY_MAP: every employees_* route maps to parent employees", () => {
  for (const route of EMPLOYEE_ROUTES) {
    assert.equal(AppMod.SUB_ENTITY_MAP[route], "employees", route);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { hasPermission, isPackagePageAllowed, LEDGER_PERMISSION_MAP } from "../src/middleware/auth.js";

// Ledgers under Reports (Batch 0): backend per-ledger gate. No DB queries;
// auth.js import only constructs the pool.

const STARTER = ["dashboard", "sales", "purchases", "inventory", "cash_register", "parties", "invoices"];
const PRO = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "reports_inventory", "stock_transfers", "theme_selection"];
const ENTERPRISE = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "admin", "reports_inventory", "reports_receivables", "reports_payables", "stock_transfers", "partner_shares", "theme_selection", "dual_language"];
const ALL_MODULES = [...new Set([...ENTERPRISE, "employees", "repairs", "reports", "reports_balance_sheet"])];

const ROUTES = Object.keys(LEDGER_PERMISSION_MAP);

function user(role_name, allowedPages, permissions = []) {
  return { id: 1, role_name, business_id: 1, branch_id: 1, allowedPages, permissions };
}

const managerPerms = ["parties", "employees", "cash_register", "reports"].map((page_key) => ({
  page_key,
  action_key: "view",
  is_allowed: 1
}));

test("ledger map covers eight ledgers gated on existing permissions", () => {
  assert.deepEqual(ROUTES.sort(), [
    "reports_ledgers_bank",
    "reports_ledgers_cash",
    "reports_ledgers_dividend",
    "reports_ledgers_employee",
    "reports_ledgers_partner",
    "reports_ledgers_party",
    "reports_ledgers_payables",
    "reports_ledgers_receivables"
  ]);
  assert.equal(LEDGER_PERMISSION_MAP.reports_ledgers_party.permission, "parties");
  assert.equal(LEDGER_PERMISSION_MAP.reports_ledgers_bank.permission, "bank_accounts");
  assert.equal(LEDGER_PERMISSION_MAP.reports_ledgers_partner.companyAdminOnly, true);
  assert.equal(LEDGER_PERMISSION_MAP.reports_ledgers_dividend.companyAdminOnly, true);
});

test("manager: Enterprise opens Manager ledgers, Partner/Dividend stay Company-Admin only", () => {
  const mgr = user("manager", ENTERPRISE, managerPerms);
  for (const route of ROUTES) {
    const expected = !["reports_ledgers_partner", "reports_ledgers_dividend"].includes(route);
    assert.equal(hasPermission(mgr, route, "view"), expected, route);
  }
  assert.equal(hasPermission(mgr, "reports_ledgers", "view"), true);
});

test("manager: Starter/Pro package ceiling hides Employee ledger", () => {
  for (const [label, pkg] of [["starter", STARTER], ["pro", PRO]]) {
    const mgr = user("manager", pkg, managerPerms);
    assert.equal(hasPermission(mgr, "reports_ledgers_employee", "view"), false, label);
    assert.equal(hasPermission(mgr, "reports_ledgers_party", "view"), true, label);
    assert.equal(hasPermission(mgr, "reports_ledgers_bank", "view"), true, `${label} bank via cash_register`);
  }
});

test("manager: revoked underlying right and stray grants cannot widen a ledger", () => {
  const revoked = user("manager", ALL_MODULES, [
    ...managerPerms.filter((row) => row.page_key !== "parties"),
    { page_key: "parties", action_key: "view", is_allowed: 0 },
    { page_key: "reports_ledgers_partner", action_key: "view", is_allowed: 1 },
    { page_key: "admin", action_key: "view", is_allowed: 1 }
  ]);
  assert.equal(hasPermission(revoked, "reports_ledgers_party", "view"), false);
  assert.equal(hasPermission(revoked, "reports_ledgers_partner", "view"), false);
  assert.equal(hasPermission(revoked, "reports_ledgers_dividend", "view"), false);
});

test("cashier/technician blocked from every ledger even with grants", () => {
  for (const role of ["cashier", "technician"]) {
    const staff = user(role, ALL_MODULES, managerPerms);
    for (const route of ROUTES) {
      assert.equal(hasPermission(staff, route, "view"), false, `${role} ${route}`);
    }
    assert.equal(hasPermission(staff, "reports_ledgers", "view"), false, role);
  }
});

test("company admin: all ledgers on Enterprise, package ceiling on Starter", () => {
  const adminEnterprise = user("business_super_admin", ENTERPRISE);
  for (const route of ROUTES) {
    assert.equal(hasPermission(adminEnterprise, route, "view"), true, route);
  }
  const adminStarter = user("business_super_admin", STARTER);
  assert.equal(hasPermission(adminStarter, "reports_ledgers_partner", "view"), true);
  assert.equal(hasPermission(adminStarter, "reports_ledgers_dividend", "view"), true);
  assert.equal(hasPermission(adminStarter, "reports_ledgers_employee", "view"), false);
});

test("top admin and non-view actions are refused", () => {
  const top = user("top_admin", ALL_MODULES, managerPerms);
  for (const route of ROUTES) {
    assert.equal(hasPermission(top, route, "view"), false, route);
  }
  const mgr = user("manager", ENTERPRISE, managerPerms);
  assert.equal(hasPermission(mgr, "reports_ledgers_party", "create"), false);
});

test("package aliases per ledger", () => {
  assert.equal(isPackagePageAllowed("reports_ledgers_party", ["parties"]), true);
  assert.equal(isPackagePageAllowed("reports_ledgers_party", ["reports"]), false);
  assert.equal(isPackagePageAllowed("reports_ledgers_employee", ["admin"]), true);
  assert.equal(isPackagePageAllowed("reports_ledgers_cash", ["admin"]), false);
  assert.equal(isPackagePageAllowed("reports_ledgers_bank", ["admin"]), true);
  assert.equal(isPackagePageAllowed("reports_ledgers_receivables", ["parties"]), true);
  assert.equal(isPackagePageAllowed("reports_ledgers_payables", ["purchases"]), true);
  assert.equal(isPackagePageAllowed("reports_ledgers", ["parties"]), true);
  assert.equal(isPackagePageAllowed("reports_ledgers", ["dashboard"]), false);
  assert.equal(isPackagePageAllowed("reports_ledgers_unknown", ALL_MODULES), false);
});

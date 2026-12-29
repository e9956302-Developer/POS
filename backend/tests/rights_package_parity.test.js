import test from "node:test";
import assert from "node:assert/strict";
import { isPackagePageAllowed as backendAllowed } from "../src/middleware/auth.js";
import {
  isPackagePageAllowed as frontendAllowed,
  ENTITY_FORMS,
  SYSTEM_MODULES
} from "../../frontend/src/services/rightsManagementService.js";

// Rights-save fix (27 Dec 2026): the rights UI pre-validates the full rights
// map with the frontend gating function and the API re-validates with the
// backend one. Any drift makes the seeded map unsavable (Manager rights
// could not be saved on any package preset). This matrix locks parity for
// every entity form and module key across the seeded package presets,
// all-modules, empty, legacy alias keys, and every single-module package.
// No DB queries; auth.js import only constructs the pool.

const STARTER = ["dashboard", "sales", "purchases", "inventory", "cash_register", "parties", "invoices"];
const PRO = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "reports_inventory", "stock_transfers", "theme_selection"];
const ENTERPRISE = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "admin", "reports_inventory", "reports_receivables", "reports_payables", "stock_transfers", "partner_shares", "theme_selection", "dual_language"];
const ALL_MODULES = SYSTEM_MODULES.map((m) => m.key);

const PAGE_KEYS = [
  ...new Set([
    ...ENTITY_FORMS.map((f) => f.id),
    ...ALL_MODULES,
    "admin",
    "order_returns",
    "partner_shares",
    "stock_transfers",
    "reports",
    "reports_balance_sheet",
    "reports_inventory",
    "reports_receivables",
    "reports_payables",
    "reports_ledgers",
    "reports_ledgers_party",
    "reports_ledgers_partner",
    "reports_ledgers_employee",
    "reports_ledgers_cash",
    "reports_ledgers_bank",
    "reports_ledgers_receivables",
    "reports_ledgers_payables",
    "reports_ledgers_dividend",
    "theme_selection",
    "dual_language",
    "language",
    "payroll"
  ])
];

const PACKAGES = {
  starter: STARTER,
  pro: PRO,
  enterprise: ENTERPRISE,
  allModules: ALL_MODULES,
  empty: [],
  nullPages: null,
  legacyAliases: ["order_returns", "reports", "partners", "salaries", "payroll", "transfers", "reports_balance_sheet"],
  ...Object.fromEntries(ALL_MODULES.map((key) => [`only_${key}`, [key]]))
};

test("rights package parity: frontend gating equals backend gating for every form x package", () => {
  const mismatches = [];
  for (const [packageName, allowedPages] of Object.entries(PACKAGES)) {
    for (const pageKey of PAGE_KEYS) {
      const frontend = frontendAllowed(pageKey, allowedPages);
      const backend = backendAllowed(pageKey, allowedPages);
      if (frontend !== backend) {
        mismatches.push(`${packageName}/${pageKey}: frontend=${frontend} backend=${backend}`);
      }
    }
  }
  assert.deepEqual(mismatches, []);
});

test("rights package parity: seeded-map blockers from the diagnosis are resolved", () => {
  // Balance Sheet blocked Manager save on every preset before the fix.
  assert.equal(frontendAllowed("reports_balance_sheet", PRO), true);
  assert.equal(frontendAllowed("reports_balance_sheet", ENTERPRISE), true);
  assert.equal(frontendAllowed("reports_balance_sheet", ALL_MODULES), true);
  assert.equal(frontendAllowed("reports_balance_sheet", STARTER), false);
  // Settings forms passed frontend but were rejected by backend on Pro/Starter.
  assert.equal(frontendAllowed("tax_rates", PRO), false);
  assert.equal(frontendAllowed("audit_logs", STARTER), false);
  // Employees/Repairs via admin were blocked by frontend on Enterprise.
  assert.equal(frontendAllowed("employees", ENTERPRISE), true);
  assert.equal(frontendAllowed("repairs", ENTERPRISE), true);
});

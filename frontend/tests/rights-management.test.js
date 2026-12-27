import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getForms,
  getRights,
  saveRights,
  makePermissionKey,
  isPackagePageAllowed,
  FORM_TO_MODULE_MAP,
  ENTITY_FORMS,
  CATEGORIES,
  RIGHT_DEFINITIONS
} from "../src/services/rightsManagementService.js";

// Package presets as seeded in backend/src/db/migrateBusinessAdmin.js
const STARTER = ["dashboard", "sales", "purchases", "inventory", "cash_register", "parties", "invoices"];
const PRO = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "reports_inventory", "stock_transfers", "theme_selection"];
const ENTERPRISE = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "admin", "reports_inventory", "reports_receivables", "reports_payables", "stock_transfers", "partner_shares", "theme_selection", "dual_language"];

test("rights management: getForms() returns complete registry of 50 entity forms", async () => {
  const forms = await getForms();
  assert.ok(Array.isArray(forms), "Forms must be an array");
  assert.ok(forms.length >= 50, `Expected at least 50 forms, got ${forms.length}`);

  // Validate form properties
  const seenIds = new Set();
  forms.forEach((form) => {
    assert.ok(form.id, "Form must have an id");
    assert.ok(!seenIds.has(form.id), `Duplicate form ID: ${form.id}`);
    seenIds.add(form.id);

    assert.ok(form.name, `Form ${form.id} must have a name`);
    assert.ok(form.category, `Form ${form.id} must have a category`);
    assert.ok(Array.isArray(form.rights) && form.rights.length > 0, `Form ${form.id} must define supported rights`);

    // Ensure all defined rights are among the known RIGHT_DEFINITIONS
    form.rights.forEach((rightKey) => {
      const knownRight = RIGHT_DEFINITIONS.some((r) => r.key === rightKey);
      assert.ok(knownRight, `Unknown right '${rightKey}' in form ${form.id}`);
    });
  });
});

test("rights management: all operational categories are populated", async () => {
  const forms = await getForms();
  const operationalCategories = CATEGORIES.filter((c) => c !== "All");

  operationalCategories.forEach((cat) => {
    const matching = forms.filter((f) => f.category === cat);
    assert.ok(matching.length > 0, `Category '${cat}' should have registered entity forms`);
  });
});

test("rights management: makePermissionKey generates standard form:right format", () => {
  assert.equal(makePermissionKey("sales", "edit"), "sales:edit");
  assert.equal(makePermissionKey("invoices", "delete"), "invoices:delete");
  assert.equal(makePermissionKey("users", "create"), "users:create");
});

test("rights management: getRights() returns defaults for manager and cashier", async () => {
  const managerRights = await getRights("role", "manager");
  assert.ok(typeof managerRights === "object", "Manager rights must be an object");
  assert.equal(managerRights["sales:view"], true, "Manager should have sales:view");
  assert.equal(managerRights["sales:edit"], true, "Manager should have sales:edit");

  const cashierRights = await getRights("role", "cashier");
  assert.ok(typeof cashierRights === "object", "Cashier rights must be an object");
  assert.equal(cashierRights["sales:view"], true, "Cashier should have sales:view");
  assert.equal(cashierRights["sales:edit"], false, "Cashier should NOT have sales:edit by default");
});

test("rights management: saveRights() transforms map into permissions array", async () => {
  const payload = {
    "sales:view": true,
    "sales:edit": true,
    "sales:delete": false
  };

  const result = await saveRights("role", "custom_role", payload);
  assert.ok(result.success, "saveRights should succeed");
  assert.equal(result.permissions.length, 3);
  assert.deepEqual(result.permissions.find((p) => p.pageKey === "sales" && p.actionKey === "edit"), {
    pageKey: "sales",
    actionKey: "edit",
    isAllowed: true
  });
});

test("rights save fix: frontend package gating mirrors backend rules (27 Dec 2026)", () => {
  // Balance Sheet: allowed by any reports_* module, never a literal package key.
  assert.equal(FORM_TO_MODULE_MAP.reports_balance_sheet, "reports");
  assert.equal(isPackagePageAllowed("reports_balance_sheet", PRO), true);
  assert.equal(isPackagePageAllowed("reports_balance_sheet", ENTERPRISE), true);
  assert.equal(isPackagePageAllowed("reports_balance_sheet", STARTER), false);

  // Settings forms need admin actually in the package (not always-true).
  for (const formId of ["tax_rates", "security_audits", "audit_logs", "print_templates", "support_tickets", "subscriptions", "backups", "integrations"]) {
    assert.equal(isPackagePageAllowed(formId, PRO), false, `${formId} must be out of Pro`);
    assert.equal(isPackagePageAllowed(formId, STARTER), false, `${formId} must be out of Starter`);
    assert.equal(isPackagePageAllowed(formId, ENTERPRISE), true, `${formId} must be in Enterprise via admin`);
  }

  // Employees/Repairs via their module OR admin.
  for (const formId of ["employees", "attendance", "advances", "salaries", "commissions", "repairs", "technician_workbench", "warranty_claims"]) {
    assert.equal(isPackagePageAllowed(formId, ENTERPRISE), true, `${formId} must be in Enterprise via admin`);
    assert.equal(isPackagePageAllowed(formId, PRO), false, `${formId} must be out of Pro`);
  }

  // P&L needs a reports module, not dashboard.
  assert.equal(isPackagePageAllowed("pnl", STARTER), false);
  assert.equal(isPackagePageAllowed("pnl", PRO), true);

  // Inventory sub-entities via inventory/sales/purchases only, not admin/repairs.
  assert.equal(isPackagePageAllowed("models", ["admin"]), false);
  assert.equal(isPackagePageAllowed("models", ["repairs"]), false);
  assert.equal(isPackagePageAllowed("models", ["sales"]), true);

  // Bank accounts via cash_register or admin.
  assert.equal(isPackagePageAllowed("bank_accounts", ["admin"]), true);
  assert.equal(isPackagePageAllowed("bank_accounts", PRO), true);
  assert.equal(isPackagePageAllowed("bank_accounts", ["sales"]), false);
});

test("rights save fix: gating is evaluated by form id, never moduleKey", () => {
  const service = readFileSync(new URL("../src/services/rightsManagementService.js", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/components/RightsManagementUI.jsx", import.meta.url), "utf8");
  assert.equal(service.includes("isPackagePageAllowed(form.moduleKey"), false);
  assert.equal(ui.includes("isPackagePageAllowed(form.moduleKey"), false);
  assert.ok(service.includes("isPackagePageAllowed(form.id, effectiveAllowedPages)"));
  assert.ok(ui.includes("isPackagePageAllowed(form.id, effectiveAllowedPages)"));
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";
import { isSingleBranchStaff, isCompanyAdminRole } from "../src/utils/roles.js";

// Single-branch staff cleanup (owner ruling 27 Dec 2026): Employee/Manager
// see no branch label/selector/filter/column/badge/CSV; dividends are
// Company-Admin-only; transfer destination stays selectable; printed
// letterhead keeps branch name without a redundant "Branch:" line.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

let vite;
let AppMod;

before(async () => {
  vite = await createServer({
    root: frontendRoot,
    configFile: false,
    plugins: [reactPlugin()],
    resolve: { dedupe: ["react", "react-dom"] },
    ssr: { noExternal: ["lucide-react"] },
    server: { middlewareMode: true, fs: { strict: true, allow: [frontendRoot] } },
    appType: "custom",
    logLevel: "silent"
  });
  AppMod = await vite.ssrLoadModule("/src/App.jsx");
});

after(async () => {
  await vite?.close();
});

test("role helper: manager/cashier/technician are single-branch staff, admins are not", () => {
  assert.equal(isSingleBranchStaff({ role_name: "manager" }), true);
  assert.equal(isSingleBranchStaff({ role_name: "cashier" }), true);
  assert.equal(isSingleBranchStaff({ role_name: "technician" }), true);
  assert.equal(isSingleBranchStaff({ role_name: "business_super_admin" }), false);
  assert.equal(isSingleBranchStaff({ role_name: "admin" }), false);
  assert.equal(isSingleBranchStaff({ role_name: "top_admin" }), false);
  assert.equal(isCompanyAdminRole({ role_name: "business_super_admin" }), true);
});

test("canUse: staff dividends/branches denied even with stale grants, Company Admin allowed", () => {
  const manager = {
    id: 10,
    role_name: "manager",
    branch_id: 1,
    allowedPages: ["dashboard", "reports", "admin"],
    permissions: [
      { page_key: "reports", action_key: "view", is_allowed: 1 },
      { page_key: "reports_dividends", action_key: "view", is_allowed: 1 },
      { page_key: "branches", action_key: "view", is_allowed: 1 }
    ]
  };
  assert.equal(AppMod.canUse(manager, "reports_dividends", "view"), false);
  assert.equal(AppMod.canUse(manager, "dividends", "view"), false);
  assert.equal(AppMod.canUse(manager, "branches", "view"), false);
  assert.equal(AppMod.canUse(manager, "reports", "view"), true);

  const admin = { id: 1, role_name: "business_super_admin", allowedPages: ["dashboard", "reports", "admin"] };
  assert.equal(AppMod.canUse(admin, "reports_dividends", "view"), true);

  const managerTabs = AppMod.getVisibleTabs(manager);
  const managerReports = managerTabs.find((t) => t.key === "reports");
  assert.ok(managerReports, "manager still sees Reports");
  assert.ok(!managerReports.subItems.some((s) => s.key === "reports_dividends"), "no Partner Dividends in staff menu");

  const adminTabs = AppMod.getVisibleTabs(admin);
  const adminReports = adminTabs.find((t) => t.key === "reports");
  assert.ok(adminReports.subItems.some((s) => s.key === "reports_dividends"), "Company Admin keeps Partner Dividends");
});

test("staff branch selectors/columns are conditional in named pages", () => {
  const pages = [
    "src/pages/SalesPage.jsx",
    "src/pages/PurchasesPage.jsx",
    "src/pages/ExpensesPage.jsx",
    "src/pages/InvoicesPage.jsx",
    "src/pages/CashRegisterPage.jsx",
    "src/pages/InventoryPage.jsx",
    "src/pages/PartiesPage.jsx",
    "src/pages/EmployeesPage.jsx",
    "src/pages/ReportsPage.jsx"
  ];
  for (const page of pages) {
    const src = read(page);
    assert.match(src, /isSingleBranchStaff/, page);
    assert.match(src, /isStaff/, page);
    assert.match(src, /omitBranch: isStaff|hideBranch|!isStaff/, page);
  }
  const dashboard = read("src/pages/DashboardPage.jsx");
  assert.match(dashboard, /isCompanyAdmin && \(/);
  const layout = read("src/components/layouts/ClassicLayout.jsx");
  assert.match(layout, /Availing packages/);
  assert.match(layout, /!isBranchPortal && pkg\.branchCount > 1/);
});

test("transfer destination remains selectable from same-company destinations endpoint", () => {
  const inventory = read("src/pages/InventoryPage.jsx");
  assert.match(inventory, /Destination Branch \(To\)/);
  assert.match(inventory, /transferDestinations/);
  const api = read("src/api.js");
  assert.match(api, /\/transfers\/destinations/);
});

test("print letterhead keeps branch name, redundant Branch prefix removed, report badge hidden for staff", () => {
  for (const file of ["src/components/ReceiptModal.jsx", "src/components/SalaryVoucherModal.jsx"]) {
    const src = read(file);
    assert.doesNotMatch(src, /Branch: \{branchName\}/, file);
    assert.doesNotMatch(src, /Branch: \{voucher\.branch_name/, file);
  }
  const report = read("src/components/ReportTemplate.jsx");
  assert.match(report, /hideBranchBadge/);
  assert.match(report, /!hideBranchBadge && \(/);
  const reports = read("src/pages/ReportsPage.jsx");
  assert.match(reports, /isStaff && initial === "dividends" \? "pnl"/);
  assert.match(reports, /!isStaff && activeTab === "dividends"/);
});

test("CSV export omitBranch filters branch columns and meta", () => {
  const src = read("src/utils/export.js");
  assert.match(src, /meta\.branchName && !meta\.omitBranch/);
  assert.match(src, /branchKeys/);
  assert.match(src, /!meta\.omitBranch \|\| !branchKeys\.has\(col\.key\)/);
});

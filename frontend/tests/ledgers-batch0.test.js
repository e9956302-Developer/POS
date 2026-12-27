import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

let vite;
let modules;
const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");

const STARTER = ["dashboard", "sales", "purchases", "inventory", "cash_register", "parties", "invoices"];
const PRO = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "reports_inventory", "stock_transfers", "theme_selection"];
const ENTERPRISE = ["dashboard", "sales", "sale_returns", "purchases", "purchase_returns", "inventory", "cash_register", "parties", "expenses", "invoices", "admin", "reports_inventory", "reports_receivables", "reports_payables", "stock_transfers", "partner_shares", "theme_selection", "dual_language"];
const ALL_MODULES = [...new Set([...ENTERPRISE, "employees", "repairs", "reports", "reports_balance_sheet"])];

const LEDGER_ROUTES = [
  "reports_ledgers_party",
  "reports_ledgers_partner",
  "reports_ledgers_employee",
  "reports_ledgers_cash",
  "reports_ledgers_bank",
  "reports_ledgers_receivables",
  "reports_ledgers_payables",
  "reports_ledgers_dividend"
];

const managerPermissions = [
  "parties", "employees", "cash_register", "reports"
].map((page_key) => ({ page_key, action_key: "view", is_allowed: 1 }));

function manager(allowedPages, permissions = managerPermissions) {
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
      fs: { strict: true, allow: [frontendRoot, resolve(frontendRoot, "..", "node_modules")] }
    },
    appType: "custom",
    logLevel: "silent"
  });
  modules = {
    app: await vite.ssrLoadModule("/src/App.jsx"),
    layout: await vite.ssrLoadModule("/src/components/layouts/ClassicLayout.jsx"),
    panel: await vite.ssrLoadModule("/src/components/LedgerPanel.jsx"),
    ledgers: await vite.ssrLoadModule("/src/utils/ledgers.js"),
    translations: await vite.ssrLoadModule("/src/i18n/translations.js")
  };
});

after(async () => {
  await vite?.close();
});

test("Ledgers head is nested inside Reports with eight ledger children", () => {
  const { REPORT_SUB_PAGES, LEDGERS_GROUP, LEDGER_SUB_PAGES, tabs } = modules.app;
  const reports = tabs.find((tab) => tab.key === "reports");
  assert.equal(reports.subItems, REPORT_SUB_PAGES);
  const group = REPORT_SUB_PAGES.find((sub) => sub.key === "reports_ledgers");
  assert.equal(group, LEDGERS_GROUP);
  assert.equal(group.label, "Ledgers");
  assert.deepEqual(group.subItems.map((sub) => sub.key), LEDGER_ROUTES);
  assert.deepEqual(LEDGER_SUB_PAGES.map((sub) => sub.label), [
    "Party Ledgers", "Partner Ledgers", "Employee Ledgers", "Cash Ledger",
    "Bank Ledger", "Accounts Receivable Ledger", "Accounts Payable Ledger", "Dividend Ledger"
  ]);
});

test("Manager gating follows existing rights/packages per ledger", () => {
  const { canUse, isTabAllowedForUser, getVisibleTabs } = modules.app;

  // Enterprise: every Manager ledger except Company-Admin-only Partner/Dividend.
  const enterprise = manager(ENTERPRISE);
  for (const route of LEDGER_ROUTES) {
    const expected = !["reports_ledgers_partner", "reports_ledgers_dividend"].includes(route);
    assert.equal(canUse(enterprise, route, "view"), expected, `enterprise ${route}`);
    assert.equal(isTabAllowedForUser(enterprise, route), expected, `enterprise route ${route}`);
  }
  const enterpriseGroup = getVisibleTabs(enterprise)
    .find((tab) => tab.key === "reports").subItems
    .find((sub) => sub.key === "reports_ledgers");
  assert.deepEqual(
    enterpriseGroup.subItems.map((sub) => sub.key),
    LEDGER_ROUTES.filter((route) => !route.endsWith("_partner") && !route.endsWith("_dividend"))
  );

  // Starter/Pro have no employees/admin: Employee ledger stays hidden.
  for (const [label, pkg] of [["starter", STARTER], ["pro", PRO]]) {
    const user = manager(pkg);
    assert.equal(canUse(user, "reports_ledgers_employee", "view"), false, `${label} employee`);
    assert.equal(canUse(user, "reports_ledgers_party", "view"), true, `${label} party`);
    assert.equal(canUse(user, "reports_ledgers_cash", "view"), true, `${label} cash`);
    assert.equal(canUse(user, "reports_ledgers_bank", "view"), true, `${label} bank via cash_register`);
  }

  // Revoked underlying right closes only that ledger.
  const revoked = manager(ALL_MODULES, [
    ...managerPermissions.filter((row) => row.page_key !== "parties"),
    { page_key: "parties", action_key: "view", is_allowed: 0 }
  ]);
  assert.equal(canUse(revoked, "reports_ledgers_party", "view"), false);
  assert.equal(canUse(revoked, "reports_ledgers_cash", "view"), true);
});

test("Reports parent appears when only a ledger child is permitted", () => {
  const { getVisibleTabs } = modules.app;
  const partyOnly = manager(["dashboard", "parties"], [
    { page_key: "parties", action_key: "view", is_allowed: 1 },
    { page_key: "reports", action_key: "view", is_allowed: 0 },
    { page_key: "reports_receivables", action_key: "view", is_allowed: 0 },
    { page_key: "reports_payables", action_key: "view", is_allowed: 0 }
  ]);
  const reports = getVisibleTabs(partyOnly).find((tab) => tab.key === "reports");
  assert.ok(reports, "Reports menu visible for Party Ledger only");
  assert.deepEqual(reports.subItems.map((sub) => sub.key), ["reports_ledgers"]);
  assert.deepEqual(reports.subItems[0].subItems.map((sub) => sub.key), ["reports_ledgers_party"]);
});

test("Cashier/Technician blocked; Company Admin package ceiling respected", () => {
  const { canUse, isTabAllowedForUser } = modules.app;
  for (const role of ["cashier", "technician"]) {
    const user = { id: 20, role_name: role, branch_id: 1, allowedPages: ALL_MODULES, permissions: managerPermissions };
    for (const route of LEDGER_ROUTES) {
      assert.equal(canUse(user, route, "view"), false, `${role} ${route}`);
      assert.equal(isTabAllowedForUser(user, route), false, `${role} route ${route}`);
    }
  }

  const adminStarter = { id: 1, role_name: "business_super_admin", allowedPages: STARTER };
  assert.equal(canUse(adminStarter, "reports_ledgers_partner", "view"), true);
  assert.equal(canUse(adminStarter, "reports_ledgers_dividend", "view"), true);
  assert.equal(canUse(adminStarter, "reports_ledgers_party", "view"), true);
  assert.equal(canUse(adminStarter, "reports_ledgers_employee", "view"), false, "no employees/admin in Starter");

  assert.equal(canUse(manager(ENTERPRISE), "reports_ledgers_party", "create"), false, "ledger is view-only");
  const adminGroup = modules.app.getVisibleTabs(adminStarter)
    .find((tab) => tab.key === "reports").subItems
    .find((sub) => sub.key === "reports_ledgers");
  assert.equal(adminGroup.subItems.some((sub) => sub.key === "reports_ledgers_employee"), false);

  const adminEnterprise = { id: 1, role_name: "business_super_admin", allowedPages: ENTERPRISE };
  for (const route of LEDGER_ROUTES) {
    assert.equal(canUse(adminEnterprise, route, "view"), true, `company admin ${route}`);
  }
});

test("Sidebar renders nested Ledgers group open on a ledger page; breadcrumb middle segment", () => {
  const { getVisibleTabs } = modules.app;
  const user = manager(ENTERPRISE);
  const html = renderToStaticMarkup(React.createElement(modules.layout.ClassicLayout, {
    session: user,
    activeTab: "reports_ledgers_party",
    tabs: getVisibleTabs(user),
    pageBreadcrumb: {
      isNested: true,
      parent: "Reports",
      middle: "Ledgers",
      current: "Party Ledgers"
    }
  }));
  assert.match(html, /aria-expanded="true"[^>]*>[\s\S]*?Ledgers/);
  assert.match(html, /Party Ledgers/);
  assert.match(html, /Cash Ledger/);
  assert.doesNotMatch(html, /Partner Ledgers/);
  assert.match(html, /Reports[\s\S]*?Ledgers[\s\S]*?Party Ledgers/);
});

test("Ledger shell: previous balance, running balance, filtered totals, empty state", () => {
  const { computeLedgerRows, filterLedgerRows, ledgerTotals, ledgerById } = modules.ledgers;
  const rows = [
    { id: 2, date: "2026-12-02", document: "PAY-2", description: "Payment", debit: 0, credit: 300 },
    { id: 1, date: "2026-12-01", document: "INV-1", description: "Sale", debit: 1000, credit: 0 }
  ];
  const asc = computeLedgerRows(rows, 500, "asc");
  assert.deepEqual(asc.map((row) => row.balance), [1500, 1200]);
  const desc = computeLedgerRows(rows, 500, "desc");
  assert.deepEqual(desc.map((row) => row.document), ["PAY-2", "INV-1"]);
  assert.deepEqual(desc.map((row) => row.balance), [1200, 1500], "running balance computed chronologically");
  assert.deepEqual(ledgerTotals(rows, 500), { count: 2, debit: 1000, credit: 300, closingBalance: 1200 });
  assert.equal(filterLedgerRows(rows, { search: "pay" }).length, 1);
  assert.equal(filterLedgerRows(rows, { from: "2026-12-02" }).length, 1);

  const html = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("party"),
    rows,
    previousBalance: 500,
    isStaff: true
  }));
  assert.match(html, /Previous Balance/);
  assert.match(html, /Rs\. 500/);
  assert.match(html, /INV-1/);
  assert.match(html, /Total \(2 records\)/);
  assert.match(html, /Rs\. 1,200/);
  assert.match(html, /Export CSV/);

  const empty = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("bank"),
    rows: [],
    previousBalance: 0,
    isStaff: true
  }));
  assert.match(empty, /No details/);
});

test("Ledger nav labels exist in English and Urdu", () => {
  const { translations } = modules.translations;
  for (const key of ["reports_ledgers", ...LEDGER_ROUTES]) {
    assert.ok(translations.en.nav[key], `en ${key}`);
    assert.ok(translations.ur.nav[key], `ur ${key}`);
  }
});

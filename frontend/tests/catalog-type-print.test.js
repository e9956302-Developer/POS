import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";
import { buildCatalogRows, catalogColumns, catalogMetaLines, catalogTotals } from "../src/utils/catalogExport.js";
import { buildExcelWorkbook } from "../src/utils/export.js";

// Catalog Type removal + Print PDF / Export Excel (owner-approved
// 27 Dec 2026): Type column gone from Product Catalog & Stock Levels,
// Print PDF + Export Excel over the filtered set with totals and
// letterhead; staff get no branch label, Company Admin does.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

const products = [
  {
    id: 1, name: "Charger & Cable <Fast>", category_name: "Accessories", item_type: "accessory",
    avg_cost: 250.5, last_purchase_rate: 240, stock_value: 2505, sale_price: 499,
    opening_stock_quantity: 20, opening_cost_price: 200, stock_quantity: 10
  },
  {
    id: 2, name: "Cover", category_name: null, item_type: "accessory",
    avg_cost: null, cost_price: 100, last_purchase_rate: null, stock_value: 0, sale_price: 250,
    opening_stock_quantity: 0, opening_cost_price: 0, stock_quantity: 0
  }
];

test("catalog rows/columns carry no Type, totals over filtered set exact", () => {
  const cols = catalogColumns({ isStaff: true });
  assert.ok(!cols.some((c) => c.key === "item_type" || c.label === "Type"));
  assert.equal(cols.at(-1).label, "Stock");
  assert.equal(catalogColumns({ isStaff: false }).at(-1).label, "Branch Stock");

  const rows = buildCatalogRows(products, { branchSelected: true });
  assert.ok(rows.every((r) => !("item_type" in r) && !("type" in r)));
  assert.deepEqual(rows[0], {
    product: "Charger & Cable <Fast>", category: "Accessories", avgCost: 250.5,
    lastBuy: 240, stockValue: 2505, retailPrice: 499, openingQty: 20,
    openingCost: 200, stockQty: 10
  });
  assert.equal(rows[1].category, "General");
  assert.equal(rows[1].avgCost, 100); // falls back to cost_price
  assert.equal(rows[1].lastBuy, "");

  assert.deepEqual(catalogTotals(rows), { count: 2, stockValue: 2505, openingQty: 20, stockQty: 10 });

  // Admin All Branches (no branch selected): stock qty blank like screen.
  const noBranch = buildCatalogRows(products, { branchSelected: false });
  assert.equal(noBranch[0].stockQty, "");
  assert.equal(catalogTotals(noBranch).stockQty, "");
});

test("letterhead meta: staff no branch label, admin branch/all shown", () => {
  const staff = catalogMetaLines({ companyName: "Shop", isStaff: true, branchName: "Main Branch", count: 2 });
  assert.ok(!staff.some(([label]) => label === "Branch"));
  assert.ok(!JSON.stringify(staff).includes("Main Branch"));

  const admin = catalogMetaLines({
    companyName: "Shop", isStaff: false, branchName: "Main Branch",
    search: "charger", categoryName: "Accessories", count: 2, dateLabel: "27 Dec 2026"
  });
  assert.deepEqual(admin, [
    ["Company", "Shop"],
    ["Report", "Product Catalog & Stock Levels"],
    ["Branch", "Main Branch"],
    ["Category", "Accessories"],
    ["Search", "charger"],
    ["Records", 2],
    ["Date", "27 Dec 2026"]
  ]);
  const adminAll = catalogMetaLines({ companyName: "Shop", isStaff: false, branchName: "", count: 0 });
  assert.ok(adminAll.some(([l, v]) => l === "Branch" && v === "All Branches"));
});

test("excel workbook: letterhead, numeric cells, totals row, no Type, escaped", () => {
  const cols = catalogColumns({ isStaff: true });
  const rows = buildCatalogRows(products, { branchSelected: true });
  const xml = buildExcelWorkbook({
    sheetName: "Catalog & Stock Levels",
    metaLines: catalogMetaLines({ companyName: "Shop", isStaff: true, branchName: "Main Branch", count: 2 }),
    columns: cols,
    rows,
    totals: catalogTotals(rows)
  });
  assert.match(xml, /Excel\.Sheet/);
  assert.match(xml, /Product Catalog &amp; Stock Levels/);
  assert.match(xml, /Charger &amp; Cable &lt;Fast&gt;/);
  assert.doesNotMatch(xml, />Type</);
  assert.doesNotMatch(xml, /accessory/);
  assert.doesNotMatch(xml, /Main Branch/);
  // Numeric cells stay numeric; totals row exact.
  assert.match(xml, /<Data ss:Type="Number">250\.5<\/Data>/);
  assert.match(xml, /Total \(2 records\)/);
  assert.match(xml, /<Data ss:Type="Number">2505<\/Data>/);
});

let vite;
let inventoryMod;

const staffContext = {
  session: { id: 10, full_name: "Manager", role_name: "manager", branch_id: 1, business_name: "Test Shop" },
  branches: [{ id: 1, name: "Main Branch" }],
  products: [],
  isSingleBranchStaff: true,
  can: () => true,
  setProducts() {},
  refreshAll() {}
};
const adminContext = {
  ...staffContext,
  session: { id: 2, full_name: "Owner", role_name: "business_super_admin", branch_id: 1, business_name: "Test Shop" },
  isSingleBranchStaff: false
};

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
  inventoryMod = await vite.ssrLoadModule("/src/pages/InventoryPage.jsx");
});

after(async () => { await vite?.close(); });

test("catalog page: Print PDF + Export Excel buttons, no Type column, staff no branch label", () => {
  const html = renderToStaticMarkup(
    React.createElement(inventoryMod.InventoryPage, { context: staffContext, activeSubPage: "products" })
  );
  assert.match(html, /Print PDF/);
  assert.match(html, /Export Excel/);
  assert.doesNotMatch(html, />Type</);
  assert.doesNotMatch(html, /View Stock at Branch/);
  assert.doesNotMatch(html, /Main Branch/);
  assert.match(html, /catalog-print-only/);
  assert.match(html, /Test Shop/);
});

test("catalog page admin: branch selector + print letterhead branch shown", () => {
  const html = renderToStaticMarkup(
    React.createElement(inventoryMod.InventoryPage, { context: adminContext, activeSubPage: "products" })
  );
  assert.match(html, /View Stock at Branch/);
  assert.match(html, /Branch: Main Branch/);
  assert.match(html, /Print PDF/);
  assert.match(html, /Export Excel/);
});

test("wiring: export/print use filtered set, not the paginated page", () => {
  const page = read("src/pages/InventoryPage.jsx");
  assert.ok(page.includes("buildCatalogRows(filteredProducts"));
  assert.ok(page.includes("rows: catalogRows"));
  assert.ok(page.includes("catalogRows.map((row, index)"));
  // Type column gone from the catalog section only (Returns keeps its Type).
  const catalogSection = page.slice(page.indexOf('{activeTab === "products"'), page.indexOf("TAB 3: INTER-BRANCH"));
  assert.ok(!catalogSection.includes('label: "Type"'));
  assert.ok(!catalogSection.includes('key: "item_type"'));
  const css = read("src/styles.css");
  assert.ok(css.includes(".catalog-print-only{display:none}"));
  assert.ok(css.includes(".catalog-screen-only{display:none!important}"));
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";
import { catalogMetaLines, catalogStockStatus, catalogSummary, filterCatalogProducts } from "../src/utils/catalogExport.js";

// Catalog dashboard summary (owner-approved 27 Dec 2026): compact cards
// at the top of Product Catalog & Stock Levels over the filtered set —
// Products, Stock Qty, Stock Value, Retail Value, Out of Stock,
// Low Stock (Opening Qty card removed later the same day; the Opening
// Stock column and export/print opening figures stay). Out/Low cards
// filter the table (and print / Excel); low uses each product's own
// alert_quantity (default 5). Catalog search is client-only and a
// Reset button above the cards clears search/category/status.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

const products = [
  // In stock, above alert qty.
  { id: 1, name: "Charger", stock_quantity: 10, stock_value: 2505, sale_price: 499, opening_stock_quantity: 20, alert_quantity: 5 },
  // Low: qty at its own alert qty.
  { id: 2, name: "Cover", stock_quantity: 3, stock_value: 300, sale_price: 250, opening_stock_quantity: 4, alert_quantity: 3 },
  // Low via default alert qty 5 when none is set.
  { id: 3, name: "Cable", stock_quantity: 5, stock_value: 500, sale_price: 200, opening_stock_quantity: 0, alert_quantity: null },
  // Out of stock: never also counted low.
  { id: 4, name: "Case", stock_quantity: 0, stock_value: 0, sale_price: 999, opening_stock_quantity: 7, alert_quantity: 5 },
  // Negative stock counts as out, values stay truthful.
  { id: 5, name: "Glass", stock_quantity: -2, stock_value: -100, sale_price: 150, opening_stock_quantity: 1, alert_quantity: 5 }
];

test("stock status: out, low at/below own alert qty, default alert 5", () => {
  assert.equal(catalogStockStatus(products[0]), "in");
  assert.equal(catalogStockStatus(products[1]), "low");
  assert.equal(catalogStockStatus(products[2]), "low");
  assert.equal(catalogStockStatus(products[3]), "out");
  assert.equal(catalogStockStatus(products[4]), "out");
  assert.equal(catalogStockStatus({ stock_quantity: 6, alert_quantity: 5 }), "in");
  assert.equal(catalogStockStatus({ stock_quantity: 1, alert_quantity: 0 }), "in");
});

test("dashboard summary over filtered set exact", () => {
  assert.deepEqual(catalogSummary(products, { branchSelected: true }), {
    count: 5,
    stockQty: 16,
    stockValue: 3205,
    retailValue: 10 * 499 + 3 * 250 + 5 * 200 + 0 * 999 + -2 * 150,
    outOfStock: 2,
    lowStock: 2,
    openingQty: 32
  });
  assert.deepEqual(catalogSummary([], { branchSelected: true }), {
    count: 0, stockQty: 0, stockValue: 0, retailValue: 0,
    outOfStock: 0, lowStock: 0, openingQty: 0
  });
});

test("admin All Branches: qty-based figures blank, products/opening still shown", () => {
  assert.deepEqual(catalogSummary(products, { branchSelected: false }), {
    count: 5, stockQty: "", stockValue: "", retailValue: "",
    outOfStock: "", lowStock: "", openingQty: 32
  });
});

test("catalog search client-only: narrows by name/SKU/barcode/category/type, clear restores all", () => {
  const searchable = [
    { id: 1, name: "Charger 65W", sku: "CHG-65", barcode: "8901001", category_name: "Chargers", item_type: "accessory" },
    { id: 2, name: "Cover", sku: "CVR-01", barcode: "8901002", category_name: "Cases", item_type: "accessory" },
    { id: 3, name: "Galaxy A15", sku: "PHN-A15", barcode: "8901003", category_name: "Phones", item_type: "phone" }
  ];
  assert.deepEqual(filterCatalogProducts(searchable, "charger").map((p) => p.id), [1]);
  assert.deepEqual(filterCatalogProducts(searchable, "cvr-01").map((p) => p.id), [2]);
  assert.deepEqual(filterCatalogProducts(searchable, "8901003").map((p) => p.id), [3]);
  assert.deepEqual(filterCatalogProducts(searchable, "Cases").map((p) => p.id), [2]);
  assert.deepEqual(filterCatalogProducts(searchable, "phone").map((p) => p.id), [3]);
  // Trimmed, case-insensitive; cleared search returns the full set.
  assert.deepEqual(filterCatalogProducts(searchable, "  CHARGER ").map((p) => p.id), [1]);
  assert.equal(filterCatalogProducts(searchable, ""), searchable);
  assert.equal(filterCatalogProducts(searchable, "   "), searchable);
  assert.deepEqual(filterCatalogProducts(searchable, "no-such-item"), []);
});

test("print/Excel letterhead names the active stock-status filter", () => {
  const out = catalogMetaLines({ companyName: "Shop", isStaff: true, stockStatus: "out", count: 2 });
  assert.ok(out.some(([l, v]) => l === "Stock" && v === "Out of Stock"));
  assert.ok(!out.some(([l]) => l === "Branch"));
  const low = catalogMetaLines({ companyName: "Shop", isStaff: false, branchName: "Main Branch", stockStatus: "low", count: 2 });
  assert.ok(low.some(([l, v]) => l === "Stock" && v === "Low Stock"));
  assert.ok(low.some(([l, v]) => l === "Branch" && v === "Main Branch"));
  const none = catalogMetaLines({ companyName: "Shop", isStaff: true, count: 5 });
  assert.ok(!none.some(([l]) => l === "Stock"));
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
const adminAllBranchesContext = {
  ...staffContext,
  session: { id: 2, full_name: "Owner", role_name: "business_super_admin", branch_id: "", business_name: "Test Shop" },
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

test("catalog page staff: dashboard cards shown, no branch label", () => {
  const html = renderToStaticMarkup(
    React.createElement(inventoryMod.InventoryPage, { context: staffContext, activeSubPage: "products" })
  );
  assert.match(html, /catalog-dashboard/);
  for (const label of ["Products", "Stock Qty", "Stock Value", "Retail Value", "Out of Stock", "Low Stock"]) {
    assert.match(html, new RegExp(label));
  }
  // Opening Qty card removed; Opening Stock column stays.
  assert.doesNotMatch(html, /Opening Qty/);
  assert.match(html, /Opening Stock/);
  // Small Reset button above the dashboard cards.
  assert.match(html, /> Reset</);
  assert.ok(html.indexOf("> Reset<") < html.indexOf("catalog-dashboard"));
  assert.match(html, /At\/below alert qty/);
  assert.doesNotMatch(html, /Main Branch/);
  assert.doesNotMatch(html, /Select branch/);
  // Out/Low are toggle buttons, unpressed with no filter active.
  assert.match(html, /aria-pressed="false"/);
});

test("catalog page admin All Branches: qty cards ask for a branch, filters disabled", () => {
  const html = renderToStaticMarkup(
    React.createElement(inventoryMod.InventoryPage, { context: adminAllBranchesContext, activeSubPage: "products" })
  );
  assert.match(html, /catalog-dashboard/);
  assert.match(html, /Select branch/);
  assert.match(html, /View Stock at Branch/);
  assert.match(html, /All Branches \/ Global/);
});

test("wiring: cards read base filtered set, Out/Low narrow table/print/Excel", () => {
  const page = read("src/pages/InventoryPage.jsx");
  assert.ok(page.includes("catalogSummary(catalogBaseProducts"));
  assert.ok(page.includes("catalogStockStatus(p) === stockStatusFilter"));
  assert.ok(page.includes("buildCatalogRows(filteredProducts"));
  assert.ok(page.includes("toggleStockStatusFilter(card.status)"));
  assert.ok(page.includes('stockStatus: productBranchId ? stockStatusFilter : ""'));
  // Relative sizing only, wraps on mobile.
  assert.ok(page.includes("repeat(auto-fit, minmax(min(9.5rem, 100%), 1fr))"));
});

test("wiring: search never sent to server, Reset clears filters and reloads full set", () => {
  const page = read("src/pages/InventoryPage.jsx");
  // Client-only search over the full branch/category set.
  assert.ok(page.includes("filterCatalogProducts(products, productSearch)"));
  assert.ok(!page.includes('params.append("search"'));
  // Reset clears search/category/status + page 1 (branch/page size
  // preserved) and reloads with the category explicitly cleared, so
  // the stale closure cannot re-apply the old category.
  assert.ok(page.includes("function resetCatalogFilters()"));
  assert.ok(page.includes('setProductSearch("")'));
  assert.ok(page.includes('setSelectedCategoryFilter("")'));
  assert.ok(page.includes('setStockStatusFilter("")'));
  assert.ok(page.includes('loadCatalog({ categoryId: "" })'));
  assert.ok(page.includes("onClick={resetCatalogFilters}"));
  // Latest loadCatalog request wins over a slow earlier response.
  assert.ok(page.includes("catalogRequestRef"));
  assert.ok(page.includes("requestId !== catalogRequestRef.current"));
  // Category change returns to page 1, like search/branch/status.
  assert.ok(page.includes("setSelectedCategoryFilter(e.target.value); setProductPage(1);"));
  // Opening Qty card gone; summary data and export columns untouched.
  assert.ok(!page.includes('label: "Opening Qty"'));
  const util = read("src/utils/catalogExport.js");
  assert.ok(util.includes("summary.openingQty"));
  assert.ok(util.includes('label: "Opening Stock Qty"'));
});

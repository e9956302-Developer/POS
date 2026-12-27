import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

// Separate inventory pages (owner-approved 27 Dec 2026): Add Product /
// Accessory + Product Categories on their own page; Product Catalog &
// Stock Levels on a separate page. Two side-menu entries under Inventory,
// permissions/package unchanged, staff no branch selector.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

let vite;
let appMod;
let inventoryMod;

const staffContext = {
  session: { id: 10, full_name: "Manager", role_name: "manager", branch_id: 1, business_name: "Test" },
  branches: [{ id: 1, name: "Main Branch" }],
  products: [],
  isSingleBranchStaff: true,
  can: () => true,
  setProducts() {},
  refreshAll() {}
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
  appMod = await vite.ssrLoadModule("/src/App.jsx");
  inventoryMod = await vite.ssrLoadModule("/src/pages/InventoryPage.jsx");
});

after(async () => { await vite?.close(); });

test("menu: two separate entries under Inventory, catalog key preserved", () => {
  const subs = appMod.INVENTORY_SUB_PAGES;
  assert.equal(subs.length, 5);
  assert.deepEqual(
    subs.map((s) => [s.key, s.subKey, s.label]),
    [
      ["inventory_imei", "imei", "Handsets & Serialized IMEIs"],
      ["inventory_add_product", "add_product", "Add Product / Accessory"],
      ["inventory_products", "products", "Product Catalog & Stock Levels"],
      ["inventory_transfers", "transfers", "Inter-Branch Stock Transfers"],
      ["inventory_returns", "returns", "Returns & RMAs"]
    ]
  );
  const invTab = appMod.tabs.find((t) => t.key === "inventory");
  assert.ok(invTab && invTab.subItems === subs);
  assert.equal(appMod.SUB_ENTITY_MAP.inventory_add_product, "inventory");
  assert.equal(appMod.SUB_ENTITY_MAP.inventory_products, "inventory");
});

test("permissions unchanged: both pages ride on inventory view", () => {
  const manager = {
    id: 10,
    role_name: "manager",
    branch_id: 1,
    allowedPages: ["inventory"],
    permissions: [{ page_key: "inventory", action_key: "view", is_allowed: 1 }]
  };
  assert.equal(appMod.canUse(manager, "inventory_add_product"), true);
  assert.equal(appMod.canUse(manager, "inventory_products"), true);
  const noInventory = {
    id: 11,
    role_name: "cashier",
    branch_id: 1,
    allowedPages: ["sales"],
    permissions: [{ page_key: "sales", action_key: "view", is_allowed: 1 }]
  };
  assert.equal(appMod.canUse(noInventory, "inventory_add_product"), false);
  assert.equal(appMod.canUse(noInventory, "inventory_products"), false);
});

test("add page renders Add Product + Categories only, no catalog", () => {
  const html = renderToStaticMarkup(
    React.createElement(inventoryMod.InventoryPage, { context: staffContext, activeSubPage: "add_product" })
  );
  assert.match(html, /Add Product \/ Accessory/);
  assert.match(html, /Product Categories/);
  assert.match(html, /Create Product/);
  assert.doesNotMatch(html, /Product Catalog &amp; Stock Levels/);
  assert.doesNotMatch(html, /Search Products/);
  // Staff: no branch selector for opening stock.
  assert.doesNotMatch(html, /Branch for Opening Stock/);
});

test("catalog page renders Catalog & Stock Levels only, no add form/categories", () => {
  const html = renderToStaticMarkup(
    React.createElement(inventoryMod.InventoryPage, { context: staffContext, activeSubPage: "products" })
  );
  assert.match(html, /Product Catalog &amp; Stock Levels/);
  assert.match(html, /Search Products/);
  assert.doesNotMatch(html, /Create Product/);
  assert.doesNotMatch(html, /Product Categories/);
  // Staff: no branch stock selector.
  assert.doesNotMatch(html, /View Stock at Branch/);
});

test("wiring: App maps both keys, page loads catalog data for both", () => {
  const app = read("src/App.jsx");
  assert.ok(app.includes('activeTab === "inventory_add_product"'));
  assert.ok(app.includes('? "add_product"'));
  const page = read("src/pages/InventoryPage.jsx");
  assert.ok(page.includes('activeTab === "add_product" || activeTab === "products"'));
  assert.ok(page.includes('{activeTab === "add_product" && ('));
  assert.ok(page.includes('{activeTab === "products" && ('));
});

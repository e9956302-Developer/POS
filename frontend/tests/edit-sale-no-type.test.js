import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

// Edit Sale popup Type removal (owner-approved 28 Dec 2026): Type column
// gone from both Edit Sale variants (Sales page + Invoices sale branch).
// Item data/save unchanged — row kind still comes from the existing item
// and the Add Cell Phone / Add Simple Product buttons. Edit Purchase
// popups keep their Type column (out of approved scope).

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

let vite;
let scannerMod;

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
  scannerMod = await vite.ssrLoadModule("/src/components/LineItemScanner.jsx");
});

after(async () => { await vite?.close(); });

const models = [{ id: 1, company: "Samsung", model_name: "A15", selling_price: 45000 }];
const products = [{ id: 2, name: "Charger", sku: "CH-1", retail_price: 499, stock_quantity: 10, category_name: "Accessories" }];
const items = [
  { itemType: "handset", modelId: 1, imei: "123456789012345", quantity: 1, unitPrice: 45000 },
  { itemType: "product", productId: 2, quantity: 2, unitPrice: 499 }
];

function render(props) {
  return renderToStaticMarkup(
    React.createElement(scannerMod.LineItemScanner, {
      models, products, mode: "sale", items, onChange() {}, ...props
    })
  );
}

test("hideTypeColumn: no Type header, no type select, items and totals intact", () => {
  const html = render({ hideTypeColumn: true });
  assert.doesNotMatch(html, />Type</);
  assert.doesNotMatch(html, /value="handset"/);
  assert.doesNotMatch(html, /value="product"/);
  // Remaining columns and data still render.
  assert.match(html, /Item \/ Catalog Selection/);
  assert.match(html, /IMEI \/ Details/);
  assert.match(html, />Qty</);
  assert.match(html, /Unit Price/);
  assert.match(html, /Subtotal/);
  assert.match(html, /123456789012345/);
  assert.match(html, /Add Cell Phone \(IMEI\)/);
  assert.match(html, /Add Simple Product/);
  assert.match(html, /Total: PKR 45,998/);
});

test("hideTypeColumn empty state spans the six remaining columns", () => {
  const html = render({ hideTypeColumn: true, items: [] });
  assert.match(html, /colSpan="6"|colspan="6"/);
  assert.match(html, /No items in order/);
  assert.doesNotMatch(html, />Type</);
});

test("default (Edit Purchase) keeps Type column and seven-column empty state", () => {
  const html = render({ mode: "purchase", items: [] });
  assert.match(html, />Type</);
  assert.match(html, /colSpan="7"|colspan="7"/);
  const withRows = render({ mode: "purchase" });
  assert.match(withRows, />Type</);
  assert.match(withRows, /Cell Phone/);
});

test("wiring: both Edit Sale variants hide Type, Edit Purchase variants do not", () => {
  const sales = read("src/pages/SalesPage.jsx");
  const invoices = read("src/pages/InvoicesPage.jsx");
  const purchases = read("src/pages/PurchasesPage.jsx");

  // Sales page Edit Sale modal.
  const salesEdit = sales.slice(sales.indexOf("EDIT SALE MODAL"));
  assert.ok(salesEdit.includes("hideTypeColumn"));

  // Invoices: sale branch hides, purchase branch does not.
  const invoiceUsages = invoices.split("<LineItemScanner").slice(1);
  assert.equal(invoiceUsages.length, 2);
  assert.ok(invoiceUsages[0].includes('mode="sale"') && invoiceUsages[0].includes("hideTypeColumn"));
  assert.ok(invoiceUsages[1].includes('mode="purchase"') && !invoiceUsages[1].includes("hideTypeColumn"));

  // Purchases page Edit Purchase unchanged.
  assert.ok(!purchases.includes("hideTypeColumn"));
});

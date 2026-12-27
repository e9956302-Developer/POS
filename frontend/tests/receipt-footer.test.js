import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

// Receipt footer: configured footer prints in addition to policy lines,
// thermal + A4, all ReceiptModal types and the Sales duplicate receipt.
const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const FOOTER = "No exchange after 7 days.\nBring original receipt.";

let vite;
let ReceiptModal;
before(async () => {
  vite = await createServer({
    root: frontendRoot,
    configFile: false,
    plugins: [reactPlugin()],
    resolve: { dedupe: ["react", "react-dom"] },
    ssr: { noExternal: ["lucide-react"] },
    server: { middlewareMode: true, fs: { strict: true, allow: [frontendRoot, resolve(frontendRoot, "..", "node_modules")] } },
    appType: "custom",
    logLevel: "error"
  });
  ({ ReceiptModal } = await vite.ssrLoadModule("/src/components/ReceiptModal.jsx"));
});
after(async () => { await vite?.close(); });

function render(type, mode, extra = {}) {
  return renderToStaticMarkup(React.createElement(ReceiptModal, {
    isOpen: true,
    onClose() {},
    type,
    defaultMode: mode,
    receiptFooter: FOOTER,
    data: {
      id: 1, invoice_number: "INV-1", ticket_number: "R-1", return_number: "RET-1",
      voucher_number: "V-1", total_amount: 1000, paid_amount: 1000, balance_amount: 0,
      items: [{ product_name: "Cover", quantity: 1, unit_price: 1000 }],
      ...extra
    }
  }));
}

for (const type of ["sale", "purchase", "return", "payment", "repair"]) {
  test(`ReceiptModal ${type} thermal shows footer in addition to policy lines`, () => {
    const html = render(type, "thermal");
    assert.ok(html.includes("No exchange after 7 days."), type);
    assert.ok(html.includes("Bring original receipt."), type);
    assert.ok(html.includes("DigitalMarkaz360 POS"), "policy/branding lines kept");
    assert.ok(html.indexOf("No exchange") < html.indexOf("DigitalMarkaz360 POS"), "footer above branding line");
  });
  test(`ReceiptModal ${type} A4 shows footer below signatures`, () => {
    const html = render(type, "standard");
    assert.ok(html.includes("No exchange after 7 days."), type);
    assert.ok(html.indexOf("Authorized Store Stamp") < html.indexOf("No exchange"), "footer below signatures");
  });
}

test("empty footer renders nothing extra", () => {
  const html = renderToStaticMarkup(React.createElement(ReceiptModal, {
    isOpen: true, onClose() {}, type: "sale", defaultMode: "thermal", receiptFooter: "  ",
    data: { id: 1, total_amount: 0, items: [] }
  }));
  assert.ok(!html.includes("No exchange"));
  assert.ok(html.includes("Thank you for your business"));
});

test("footer falls back to data.receipt_footer", () => {
  const html = render("sale", "thermal", { receipt_footer: "Data footer" });
  // prop wins when both present
  assert.ok(html.includes("No exchange after 7 days."));
  const dataOnly = renderToStaticMarkup(React.createElement(ReceiptModal, {
    isOpen: true, onClose() {}, type: "sale", defaultMode: "thermal",
    data: { id: 1, total_amount: 0, items: [], receipt_footer: "Data footer only" }
  }));
  assert.ok(dataOnly.includes("Data footer only"));
});

test("App exposes receiptFooter context + global; Sales duplicate and Admin textarea wired", () => {
  const app = fs.readFileSync(resolve(frontendRoot, "src/App.jsx"), "utf8");
  assert.match(app, /window\.__POS_RECEIPT_FOOTER__ = receiptFooter/);
  assert.match(app, /receiptFooter,\n\s+branches: allocatedBranches/);
  const sales = fs.readFileSync(resolve(frontendRoot, "src/pages/SalesPage.jsx"), "utf8");
  assert.equal((sales.match(/\{receiptFooter && \(/g) || []).length, 2, "Sales thermal + A4 footer");
  assert.match(sales, /context\?\.receiptFooter/);
  const admin = fs.readFileSync(resolve(frontendRoot, "src/pages/AdminPage.jsx"), "utf8");
  assert.match(admin, /Receipt \/ Invoice Footer Note/);
  assert.match(admin, /value=\{companyForm\.receiptFooter\}/);
  assert.match(admin, /context\.refreshAll\(\)/, "save refreshes session so footer prints without re-login");
});

import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

// Party balance on receipts (owner ruling 27 Dec 2026): Current Party
// Balance below the bill Balance Due when nonzero, Advance Balance as a
// separate line (never netted), zero/absent hidden. Thermal + A4, all
// ReceiptModal types.
const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");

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

const BALANCE = { receivableDue: 7500, payableDue: 4200, advanceBalance: 1500, partyType: "both" };

function render(type, mode, extra = {}) {
  return renderToStaticMarkup(React.createElement(ReceiptModal, {
    isOpen: true,
    onClose() {},
    type,
    defaultMode: mode,
    data: {
      id: 1, invoice_number: "INV-1", ticket_number: "R-1", return_number: "RET-1",
      voucher_number: "V-1", total_amount: 1000, paid_amount: 1000, balance_amount: 0,
      total_refund_amount: 1000, amount: 1000,
      estimated_cost: 1000, advance_paid: 0,
      items: [{ product_name: "Cover", quantity: 1, unit_price: 1000 }],
      party_balance: BALANCE,
      ...extra
    }
  }));
}

for (const mode of ["thermal", "standard"]) {
  test(`sale ${mode}: receivable Current Party Balance + separate Advance, bill Balance Due kept`, () => {
    const html = render("sale", mode);
    assert.ok(html.includes("Balance Due") || html.includes("Balance:"), "bill balance line kept");
    assert.ok(html.includes("Current Party Balance:"));
    assert.ok(html.includes("7,500"), "receivable side for customer");
    assert.ok(!html.includes("4,200"), "payable side not shown / not netted");
    assert.ok(html.includes("Advance Balance:"));
    assert.ok(html.includes("1,500"), "advance separate, not netted");
  });

  test(`purchase ${mode}: payable Current Party Balance`, () => {
    const html = render("purchase", mode);
    assert.ok(html.includes("Current Party Balance:"));
    assert.ok(html.includes("4,200"), "payable side for vendor");
    assert.ok(!html.includes("7,500"));
    assert.ok(html.includes("Advance Balance:"));
  });

  test(`customer return ${mode}: receivable; vendor return: payable`, () => {
    const cust = render("return", mode, { return_type: "customer_return" });
    assert.ok(cust.includes("Current Party Balance:") && cust.includes("7,500"));
    const vend = render("return", mode, { return_type: "vendor_return" });
    assert.ok(vend.includes("Current Party Balance:") && vend.includes("4,200"));
    assert.ok(!vend.includes("7,500"));
  });

  test(`payment-in ${mode}: receivable; payment-out: payable`, () => {
    const pin = render("payment", mode, { direction: "in" });
    assert.ok(pin.includes("Current Party Balance:") && pin.includes("7,500"));
    const pout = render("payment", mode, { direction: "out" });
    assert.ok(pout.includes("Current Party Balance:") && pout.includes("4,200"));
  });

  test(`repair ${mode}: linked customer receivable balance`, () => {
    const html = render("repair", mode);
    assert.ok(html.includes("Balance Payable:"));
    assert.ok(html.includes("Current Party Balance:") && html.includes("7,500"));
    assert.ok(html.includes("Advance Balance:") && html.includes("1,500"));
  });
}

test("zero party balance and zero advance hide both lines", () => {
  for (const type of ["sale", "purchase", "return", "payment", "repair"]) {
    const html = render(type, "thermal", {
      party_balance: { receivableDue: 0, payableDue: 0, advanceBalance: 0, partyType: "customer" }
    });
    assert.ok(!html.includes("Current Party Balance:"), type);
    assert.ok(!html.includes("Advance Balance:"), type);
  }
});

test("absent party_balance (walk-in/list fallback) renders nothing, bill balance unchanged", () => {
  const html = render("sale", "thermal", { party_balance: null, balance_amount: 300, paid_amount: 700 });
  assert.ok(!html.includes("Current Party Balance:"));
  assert.ok(html.includes("Balance Due:") && html.includes("300"));
});

test("advance-only party shows Advance Balance without Current Party Balance", () => {
  const html = render("sale", "thermal", {
    party_balance: { receivableDue: 0, payableDue: 0, advanceBalance: 2000, partyType: "customer" }
  });
  assert.ok(!html.includes("Current Party Balance:"));
  assert.ok(html.includes("Advance Balance:") && html.includes("2,000"));
});

test("payment legacy previous/new balance fallback kept only without party_balance", () => {
  const legacy = render("payment", "thermal", {
    party_balance: null, direction: "in", previous_balance: 9000, new_balance: 8000
  });
  assert.ok(legacy.includes("Previous Balance:") && legacy.includes("Remaining Balance:"));
  const current = render("payment", "thermal", {
    direction: "in", previous_balance: 9000, new_balance: 8000
  });
  assert.ok(!current.includes("Previous Balance:"), "no duplicate legacy lines");
  assert.ok(current.includes("Current Party Balance:"));
});

test("Sales duplicate, PaymentDetail and ReturnOrder wiring", () => {
  const sales = fs.readFileSync(resolve(frontendRoot, "src/pages/SalesPage.jsx"), "utf8");
  assert.equal((sales.match(/Current Party Balance:/g) || []).length, 2, "Sales thermal + A4");
  assert.equal((sales.match(/Advance Balance:/g) || []).length, 2, "Sales thermal + A4 advance");
  assert.match(sales, /receiptOrder\.party_balance\?\.receivableDue/);
  const detail = fs.readFileSync(resolve(frontendRoot, "src/components/PaymentDetailModal.jsx"), "utf8");
  assert.match(detail, /Current Party Balance:/);
  assert.match(detail, /payment\.partyBalance\?\.advanceBalance/);
  const ret = fs.readFileSync(resolve(frontendRoot, "src/components/ReturnOrderModal.jsx"), "utf8");
  assert.match(ret, /party_balance: successResult\.party_balance/);
  const repairs = fs.readFileSync(resolve(frontendRoot, "src/pages/RepairsPage.jsx"), "utf8");
  assert.match(repairs, /api\.repair\(t\.id\)/, "slip opens fresh detail with party balance");
});

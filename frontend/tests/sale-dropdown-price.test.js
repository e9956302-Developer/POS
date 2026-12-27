import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const row = fs.readFileSync(path.resolve(__dirname, "../src/components/UniversalEntryRow.jsx"), "utf8");
const sales = fs.readFileSync(path.resolve(__dirname, "../src/pages/SalesPage.jsx"), "utf8");

test("sale dropdown: no category icon/type in sale mode, compact rows", () => {
  // Icons render only outside sale mode (both dropdowns)
  assert.equal((row.match(/mode !== "sale" && \(\s*\n?\s*<span style=\{\{ fontSize: "0\.9/g) || []).length >= 1, true);
  assert.match(row, /mode !== "sale" && \(\s*<span style=\{\{ fontSize: "0\.95rem" \}\}>/);
  // Product secondary text in sale: SKU/barcode only, category only for other modes
  assert.match(row, /mode === "sale"\s*\n?\s*\? \[sku \? `SKU: \$\{sku\}` : null, barcode \? `Barcode: \$\{barcode\}` : null\]/);
  // Phone secondary text empty in sale (no "Mobile Phone Model (Requires IMEI scan)")
  assert.match(row, /mode === "sale"\s*\n?\s*\? ""\s*\n?\s*: isUrdu/);
  // Compact padding + no Select hint in sale
  assert.match(row, /padding: mode === "sale" \? "0\.3rem 0\.6rem"/);
  assert.match(row, /mode !== "sale" && \(item\.inStock \|\| mode === "purchase"\) && \(/);
});

test("Price field before Quantity in sale only, prefilled, Enter to Quantity", () => {
  const idxDropdown = row.indexOf("ref={productDropdownInputRef}");
  const idxPrice = row.indexOf("ref={priceInputRef}");
  const idxQty = row.indexOf("ref={quantityInputRef}");
  assert.ok(idxDropdown !== -1 && idxPrice !== -1 && idxQty !== -1);
  assert.ok(idxDropdown < idxPrice && idxPrice < idxQty, "Product -> Price -> Quantity order");
  assert.match(row, /\{mode === "sale" && \(\s*\n\s*<div style=\{\{ width: "clamp\(6rem/);
  // Prefilled from selected product / phone model sale price
  assert.match(row, /setSalePrice\(String\(stripTrailingZeros\(item\.salePriceValue/);
  // Selection focuses Price in sale mode
  assert.match(row, /if \(mode === "sale"\) \{\s*\n\s*\/\/ Focus jumps to Price field[\s\S]*?focusPriceField\(\);/);
  // Price Enter moves to Quantity; whole rupees; validation >= 0
  const priceSection = row.slice(idxPrice, idxQty);
  assert.match(priceSection, /qtyFieldRef\.current\.focus\(\)/);
  assert.match(priceSection, /replace\(\/\[\^0-9\]\/g, ""\)/);
  assert.match(priceSection, /Price must be 0 or more/);
  assert.match(priceSection, /e\.key === "Tab"[\s\S]*?e\.preventDefault\(\)/);
  // Quantity ArrowLeft returns to Price in sale
  assert.match(row, /if \(mode === "sale"\) \{\s*\n\s*priceFieldRef\.current\?\.focus\(\)/);
});

test("edited price is saved, master unchanged, cart merge applies it", () => {
  // Entry row sends edited price for product and handset
  assert.match(row, /priceVal = Number\(salePrice\);/);
  assert.match(row, /unitPrice: priceVal,/);
  assert.match(row, /unitPrice: editedSalePrice\(\) \?\? numericSalePrice\(selectedEntryItem\.salePrice\)/);
  assert.match(row, /unitPrice: editedSalePrice\(\) \?\? \(unit\.sale_price/);
  // SalesPage passes unitPrice through both paths
  assert.match(sales, /addPhoneToCart\(item\.rawItem, item\.unitPrice \?\? null\)/);
  assert.match(sales, /addProductToCart\(item\.rawItem, item\.quantity, item\.unitPrice \?\? null\)/);
  // Merging into existing line applies edited price; new line uses it; no master write
  assert.match(sales, /function addProductToCart\(product, qty = 1, customPrice = null\)/);
  assert.match(sales, /unitPrice: customPrice !== null && customPrice !== undefined \? stripTrailingZeros\(customPrice\) : it\.unitPrice/);
  assert.doesNotMatch(sales, /product\.sale_price\s*=/);
});

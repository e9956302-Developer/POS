import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const purchasesPagePath = path.resolve(__dirname, "../src/pages/PurchasesPage.jsx");
const shortcutsComponentPath = path.resolve(__dirname, "../src/components/PurchaseHeaderShortcuts.jsx");
const entryRowPath = path.resolve(__dirname, "../src/components/UniversalEntryRow.jsx");
const stylesPath = path.resolve(__dirname, "../src/styles.css");
const classicLayoutPath = path.resolve(__dirname, "../src/components/layouts/ClassicLayout.jsx");
const modernLayoutPath = path.resolve(__dirname, "../src/components/layouts/ModernLayout.jsx");
const executiveLayoutPath = path.resolve(__dirname, "../src/components/layouts/ExecutiveLayout.jsx");

test("Requirement 1: Two columns starting at same top line, panel alongside Row 1, pinned Save button", () => {
  const purchasesSource = fs.readFileSync(purchasesPagePath, "utf8");
  const stylesSource = fs.readFileSync(stylesPath, "utf8");

  // Form contains purchase-left-column and purchase-checkout-panel directly as the two columns
  assert.match(
    purchasesSource,
    /className="pos-screen-layout purchase-counter-form"[\s\S]*?<div\s+className="purchase-left-column">/s,
    "purchase-counter-form must contain purchase-left-column directly"
  );

  // Left column contains Row 1, Row 2, Entry Row, and Cart Container
  assert.match(
    purchasesSource,
    /<div className="purchase-left-column">[\s\S]*?<div className="pos-purchase-row-1[^"]*">/s,
    "Left column must start with Row 1"
  );
  assert.match(
    purchasesSource,
    /<div className="pos-purchase-row-2[^"]*">/,
    "Row 2 must be inside the left column"
  );
  assert.match(
    purchasesSource,
    /<UniversalEntryRow/,
    "Entry row must be inside the left column"
  );
  assert.match(
    purchasesSource,
    /<div className="pos-cart-wrap purchase-cart-container">/,
    "Products table container must be inside the left column"
  );

  // Left column ends before payment panel
  assert.match(
    purchasesSource,
    /<\/div>\s*<\/div>\s*<\/div>[\s\S]*?<div className="pos-checkout-sidebar purchase-checkout-panel purchase-payment-strip">/s,
    "Left column closes before right column purchase-checkout-panel begins"
  );

  // CSS: purchase-counter-form is flex-direction: row, align-items: stretch
  assert.match(
    stylesSource,
    /\.purchase-counter-form\s*\{[^}]*flex-direction:\s*row\s*!important;[^}]*align-items:\s*stretch\s*!important;/s,
    "purchase-counter-form must have flex-direction: row and align-items: stretch"
  );

  // CSS: purchase-left-column takes flex: 1 1 0% and 100% height
  assert.match(
    stylesSource,
    /\.purchase-left-column\s*\{[^}]*flex:\s*1\s+1\s+0%\s*!important;[^}]*height:\s*100%\s*!important;/s,
    "purchase-left-column must be flex: 1 1 0% and 100% height"
  );

  // CSS: purchase-checkout-panel width clamp(17rem, 23%, 20rem)
  assert.match(
    stylesSource,
    /\.purchase-checkout-panel\s*\{[^}]*width:\s*clamp\(17rem,\s*23%,\s*20rem\)\s*!important;/s,
    "purchase-checkout-panel must have width clamp(17rem, 23%, 20rem)"
  );

  // Save button is pinned at bottom with exact label "Save Vendor Purchase"
  assert.match(
    purchasesSource,
    /<button[^>]*className="primary-btn purchase-panel-save-btn"[^>]*>\s*\{isUrdu \? "خریداری محفوظ کریں" : "Save Vendor Purchase"\}\s*<\/button>/s,
    "Save button must read strictly 'Save Vendor Purchase'"
  );
  assert.match(
    stylesSource,
    /\.purchase-checkout-footer\s*\{[^}]*flex-shrink:\s*0;/s,
    "Footer holding Save button must be pinned with flex-shrink: 0"
  );

  // No "Grand Total" and Tax (PKR) label once
  assert.doesNotMatch(purchasesSource, /grand\s*total/i, "'Grand Total' must not appear on purchase page");
  const taxMatches = purchasesSource.match(/\{t\("sales\.tax",\s*"Tax \(PKR\)"\)\}/g) || [];
  assert.equal(taxMatches.length, 1, "'Tax (PKR)' must appear exactly once");
});

test("Requirement 2: Only four shortcut keys exist (F2/Ctrl+Enter, F8, F9, F10) and browser defaults prevented", () => {
  const purchasesSource = fs.readFileSync(purchasesPagePath, "utf8");

  // Intercepts F8, F9, F10 with preventDefault
  assert.match(
    purchasesSource,
    /if\s*\(\s*e\.key === "F8" \|\| e\.key === "F9" \|\| e\.key === "F10"\s*\)\s*\{\s*e\.preventDefault\(\);/s,
    "Must intercept and prevent browser defaults for F8, F9, and F10"
  );

  // Modal check disables shortcuts
  assert.match(
    purchasesSource,
    /const isModalOpen = Boolean\([\s\S]*?\);\s*if\s*\(isModalOpen\)\s*return;/s,
    "Shortcuts must be disabled while a modal dialog is open"
  );

  // F8 focuses scan field and selects text
  assert.match(
    purchasesSource,
    /if\s*\(e\.key === "F8"\)\s*\{[\s\S]*?focusUniversalScanField\(\);[\s\S]*?select/s,
    "F8 must focus Universal Scan Field and select its text"
  );

  // F9 focuses Discount field and selects text
  assert.match(
    purchasesSource,
    /else if\s*\(e\.key === "F9"\)\s*\{[\s\S]*?discountInputRef\.current\.focus\(\);[\s\S]*?discountInputRef\.current\.select/s,
    "F9 must focus Discount field and select its text"
  );

  // F10 focuses Payment Method control
  assert.match(
    purchasesSource,
    /else if\s*\(e\.key === "F10"\)\s*\{[\s\S]*?focusPaymentMethod\(\);/s,
    "F10 must focus Payment Method control"
  );

  // F2 or Ctrl+Enter submits
  assert.match(
    purchasesSource,
    /else if\s*\(e\.key === "F2" \|\| \(\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === "Enter"\)\)/,
    "F2 or Ctrl+Enter must submit purchase"
  );

  // No Alt+letter shortcuts
  assert.doesNotMatch(purchasesSource, /e\.altKey\s*&&/i, "No Alt+key shortcuts should exist on purchase page");
});

test("Requirement 3: Enter-key payment flow through Discount -> Tax -> Modes -> Paid Amount -> Due Date -> Save", () => {
  const purchasesSource = fs.readFileSync(purchasesPagePath, "utf8");

  // 1. Enter in Discount moves to Tax
  assert.match(
    purchasesSource,
    /ref=\{discountInputRef\}[\s\S]*?taxInputRef\.current/s,
    "Enter in Discount must focus Tax"
  );

  // 2. Enter in Tax moves to Payment Method
  assert.match(
    purchasesSource,
    /ref=\{taxInputRef\}[\s\S]*?focusPaymentMethod\(\)/s,
    "Enter in Tax must focus Payment Method control"
  );

  // 3. ArrowLeft / ArrowRight moves between modes wrapping around, Enter applies mode and focuses Paid Amount
  assert.match(
    purchasesSource,
    /const handlePaymentMethodKeyDown = \(e, currentMode\) => \{[\s\S]*?ArrowLeft[\s\S]*?ArrowRight[\s\S]*?Enter[\s\S]*?paymentMethod: chosenMode[\s\S]*?paidAmountInputRef\.current\.focus\(\)/s,
    "Left/Right arrows move highlight with wrap-around without applying; Enter applies mode and focuses Paid Amount"
  );

  // 4. Enter in Paid Amount: if balance > 0 moves to Due Date, else to Save button
  assert.match(
    purchasesSource,
    /ref=\{paidAmountInputRef\}[\s\S]*?if \(balanceAmount > 0\)[\s\S]*?dueDateInputRef\.current/s,
    "Enter in Paid Amount moves to Due Date if balance > 0, else to Save button"
  );

  // 5. Due Date Enter opens calendar via showPicker, selecting date moves to Save button
  assert.match(
    purchasesSource,
    /ref=\{dueDateInputRef\}[\s\S]*?showPicker\(\)[\s\S]*?saveButtonRef\.current/s,
    "Enter in Due Date calls showPicker and date selection advances focus to Save button"
  );

  // 6. Save attempt with balance > 0 and no Due Date blocks and focuses Due Date
  assert.match(
    purchasesSource,
    /if \(balanceAmount > 0\)\s*\{\s*if \(!form\.dueDate\)[\s\S]*?dueDateInputRef\.current/s,
    "Saving with balance > 0 and no Due Date must block and focus Due Date"
  );
});

test("Requirement 4: Paid Amount defaults to Net Amount on Discount and caps at Net Amount", () => {
  const purchasesSource = fs.readFileSync(purchasesPagePath, "utf8");

  // handleDiscountChange updates paidAmount with newNet
  assert.match(
    purchasesSource,
    /const handleDiscountChange = \(e\) => \{[\s\S]*?newNet[\s\S]*?discountAmount: val,\s*paidAmount: newNet/s,
    "handleDiscountChange must auto-fill paidAmount with newNet"
  );

  // Paid Amount capped at Net Amount with error naming both
  assert.match(
    purchasesSource,
    /if \(val > netAmount\)[\s\S]*?paidAmount: netAmount[\s\S]*?cannot exceed Net Amount[\s\S]*?capped at Net Amount/s,
    "handlePaidAmountChange must cap at netAmount and display message naming both amounts"
  );
});

test("Requirement 5: Top bar shortcuts display and field tooltips", () => {
  const shortcutsSource = fs.readFileSync(shortcutsComponentPath, "utf8");
  const stylesSource = fs.readFileSync(stylesPath, "utf8");
  const classicSource = fs.readFileSync(classicLayoutPath, "utf8");
  const modernSource = fs.readFileSync(modernLayoutPath, "utf8");
  const executiveSource = fs.readFileSync(executiveLayoutPath, "utf8");
  const entryRowSource = fs.readFileSync(entryRowPath, "utf8");
  const purchasesSource = fs.readFileSync(purchasesPagePath, "utf8");

  // PurchaseHeaderShortcuts contains the four shortcut keys
  assert.match(
    shortcutsSource,
    /F2[\s\S]*?Save Vendor Purchase[\s\S]*?F8[\s\S]*?Scan Field[\s\S]*?F9[\s\S]*?Discount[\s\S]*?F10[\s\S]*?Payment Modes/s,
    "Shortcuts component must contain F2, F8, F9, and F10"
  );
  assert.match(
    shortcutsSource,
    /tabIndex=\{-1\}/,
    "Shortcuts display must have tabIndex={-1}"
  );

  // Layouts render PurchaseHeaderShortcuts
  assert.match(classicSource, /<PurchaseHeaderShortcuts/, "The one shell renders PurchaseHeaderShortcuts");
  assert.match(modernSource, /ClassicLayout/, "ModernLayout aliases the one shell");
  assert.match(executiveSource, /ClassicLayout/, "ExecutiveLayout aliases the one shell");

  // Width < 80rem media query collapses to popover
  assert.match(
    stylesSource,
    /@media\s*\(max-width:\s*79\.99rem\)[\s\S]*?\.purchase-shortcuts-full\s*\{[^}]*display:\s*none\s*!important;[\s\S]*?\.purchase-shortcuts-collapsed-wrap\s*\{[^}]*display:\s*inline-flex\s*!important;/s,
    "On < 80rem width, shortcuts must collapse to popover"
  );

  // Field tooltips
  assert.match(
    entryRowSource,
    /title=\{mode === "sale" \|\| mode === "purchase" \? "Universal Scan Field \(F8\)" : undefined\}/,
    "Universal scan field must have tooltip 'Universal Scan Field (F8)'"
  );
  assert.match(
    purchasesSource,
    /title="Discount \(F9\)"/,
    "Discount field must have tooltip 'Discount (F9)'"
  );
  assert.match(
    purchasesSource,
    /title="Payment Method \(F10\)"/,
    "Payment Method container must have tooltip 'Payment Method (F10)'"
  );
});

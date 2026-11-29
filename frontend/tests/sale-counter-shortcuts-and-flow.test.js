import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const salesPagePath = path.resolve(__dirname, "../src/pages/SalesPage.jsx");
const universalEntryRowPath = path.resolve(__dirname, "../src/components/UniversalEntryRow.jsx");
const shortcutsComponentPath = path.resolve(__dirname, "../src/components/SaleCounterShortcuts.jsx");
const classicLayoutPath = path.resolve(__dirname, "../src/components/layouts/ClassicLayout.jsx");
const modernLayoutPath = path.resolve(__dirname, "../src/components/layouts/ModernLayout.jsx");
const executiveLayoutPath = path.resolve(__dirname, "../src/components/layouts/ExecutiveLayout.jsx");
const stylesPath = path.resolve(__dirname, "../src/styles.css");
const appPath = path.resolve(__dirname, "../src/App.jsx");

test("Sale Counter: 1. Payment panel starts level with customer info row & two-column structure", () => {
  const salesSource = fs.readFileSync(salesPagePath, "utf8");
  const stylesSource = fs.readFileSync(stylesPath, "utf8");

  // 1. pos-screen-layout is a 2-column flex row directly below breadcrumb
  assert.match(
    stylesSource,
    /\.pos-screen-layout\s*\{[^}]*flex-direction:\s*row\s*!important/s,
    "pos-screen-layout must have flex-direction: row !important"
  );
  assert.match(
    stylesSource,
    /\.pos-screen-left-col\s*\{[^}]*display:\s*flex\s*!important;[^}]*flex-direction:\s*column\s*!important/s,
    "pos-screen-left-col must be a flex column taking full remaining height"
  );

  // 2. pos-screen-left-col contains Row 1 (customer info), Row 2 (entry row), and Cart panel
  const checkoutBlockMatch = salesSource.match(/\{activeTab === "checkout" && \([\s\S]*?<QuickAddProductModal/);
  assert.ok(checkoutBlockMatch, "checkout block found");
  const checkoutJSX = checkoutBlockMatch[0];

  assert.match(
    checkoutJSX,
    /<div className="pos-screen-left-col">[\s\S]*?pos-sale-row-1[\s\S]*?pos-scanner-bar[\s\S]*?pos-cart-wrap/s,
    "pos-screen-left-col must stack customer info row, scanner row, and cart table"
  );

  // 3. Payment panel (pos-checkout-sidebar) is direct sibling of pos-screen-left-col starting level with Row 1
  assert.match(
    checkoutJSX,
    /<\/div>\s*\{\/\*\s*RIGHT COLUMN:[^*]*\*\/\}\s*<div className="pos-checkout-sidebar">/s,
    "pos-checkout-sidebar must be direct sibling column alongside pos-screen-left-col"
  );

  // 4. Payment panel width unchanged (clamp(16.5rem, 22%, 19rem))
  assert.match(
    stylesSource,
    /\.pos-checkout-sidebar\s*\{[^}]*width:\s*clamp\(16\.5rem,\s*22%,\s*19rem\)\s*!important/s,
    "pos-checkout-sidebar width must remain clamp(16.5rem, 22%, 19rem)"
  );

  // 5. Complete Sale button pinned at bottom with exact label "Complete Sale"
  assert.match(
    checkoutJSX,
    /<button[^>]*ref=\{completeSaleBtnRef\}[^>]*>[\s\S]*?<span>💳<\/span>\s*<span>(?:\{t\("sales\.complete_sale",\s*"Complete Sale"\)\}|Complete Sale)<\/span>/s,
    "Complete Sale button must have label always exactly 'Complete Sale'"
  );
});

test("Sale Counter: 2. Only four shortcut keys exist (F2/Ctrl+Enter, F8, F9, F10) and browser default prevented", () => {
  const salesSource = fs.readFileSync(salesPagePath, "utf8");

  // Global keydown handler
  assert.match(salesSource, /function handleGlobalKeyDown\(e\)/, "Global keydown handler defined");

  // F8 -> Universal scan field (select text)
  assert.match(salesSource, /if\s*\(e\.key === "F8"\)\s*\{\s*e\.preventDefault\(\);\s*focusUniversalScanField\(\);/s, "F8 focuses universal scan field and prevents default");

  // F9 -> Discount field (select text)
  assert.match(
    salesSource,
    /if\s*\(e\.key === "F9"\)\s*\{\s*e\.preventDefault\(\);\s*if\s*\(discountInputRef\.current\)\s*\{\s*discountInputRef\.current\.focus\(\);[\s\S]*?select/s,
    "F9 focuses Discount field and selects text"
  );

  // F10 -> Payment Method control (onto selected receiving mode)
  assert.match(
    salesSource,
    /if\s*\(e\.key === "F10"\)\s*\{\s*e\.preventDefault\(\);\s*const curMode = form\.paymentMethod \|\| "cash";\s*focusModeButton\(curMode\);/s,
    "F10 focuses Payment Method onto current receiving mode and prevents default"
  );

  // F2 or Ctrl+Enter -> Complete Sale
  assert.match(
    salesSource,
    /if\s*\(e\.key === "F2" \|\| \(e\.ctrlKey && e\.key === "Enter"\)\)\s*\{\s*e\.preventDefault\(\);\s*handleSubmit\(\);/s,
    "F2 or Ctrl+Enter triggers Complete Sale and prevents default"
  );

  // Modal check suspends shortcuts
  assert.match(salesSource, /isModalOpen/, "Checks if modal is open before handling shortcuts");

  // No Alt shortcuts or Escape shortcut in handleGlobalKeyDown on this page
  const globalKeyHandler = salesSource.match(/function handleGlobalKeyDown\(e\)\s*\{([\s\S]*?)\n    \}/)?.[1] || "";
  assert.doesNotMatch(globalKeyHandler, /e\.key === "Escape"/, "No Escape key in handleGlobalKeyDown");
  assert.doesNotMatch(globalKeyHandler, /e\.altKey/, "No Alt+letter field shortcuts defined in handleGlobalKeyDown");
});

test("Sale Counter: 3. Enter-key flow through payment fields and arrow navigation in Payment Method", () => {
  const salesSource = fs.readFileSync(salesPagePath, "utf8");

  // 1. Enter in Discount field moves focus to Tax field (selecting contents)
  assert.match(
    salesSource,
    /ref=\{discountInputRef\}[\s\S]*?if\s*\(e\.key === "Enter"\)\s*\{\s*e\.preventDefault\(\);\s*if\s*\(taxInputRef\.current\)\s*\{\s*taxInputRef\.current\.focus\(\);[\s\S]*?select/s,
    "Enter in Discount field moves focus to Tax field with text selected"
  );

  // 2. Enter in Tax field moves focus to Payment Method control
  assert.match(
    salesSource,
    /ref=\{taxInputRef\}[\s\S]*?if\s*\(e\.key === "Enter"\)\s*\{\s*e\.preventDefault\(\);\s*focusModeButton\(form\.paymentMethod \|\| "cash"\);/s,
    "Enter in Tax field moves focus to Payment Method control"
  );

  // 3. Arrow navigation in Payment Method
  assert.match(
    salesSource,
    /const handlePaymentModeKeyDown = useCallback\(\(e, modeId\) => \{[\s\S]*?ArrowRight[\s\S]*?ArrowLeft[\s\S]*?e\.key === "Enter"/s,
    "Payment Mode handles ArrowLeft/Right wrapping and Enter key application"
  );

  // Enter on payment mode applies mode and focuses Amount Received
  assert.match(
    salesSource,
    /setForm\(\(prev\) => \(\{ \.\.\.prev, paymentMethod: targetMode \}\)\);[\s\S]*?paidAmountInputRef\.current\.focus\(\);/s,
    "Enter on payment mode applies mode and focuses Amount Received"
  );

  // 4. Enter in Amount Received: checks if received < grandTotal
  assert.match(
    salesSource,
    /ref=\{paidAmountInputRef\}[\s\S]*?if\s*\(e\.key === "Enter"\)\s*\{\s*e\.preventDefault\(\);\s*const paid = Number\(form\.paidAmount \|\| 0\);\s*if\s*\(paid < grandTotal && grandTotal > 0\)\s*\{\s*if\s*\(dueDateInputRef\.current\)\s*\{\s*dueDateInputRef\.current\.focus\(\);/s,
    "Enter in Amount Received moves to Credit Due Date if balance due, or Complete Sale if fully paid"
  );

  // 5. Credit Due Date: disabled and cleared when fully paid
  assert.match(
    salesSource,
    /disabled=\{balanceDue <= 0\}/,
    "Credit Due Date input is disabled when balanceDue <= 0"
  );
  assert.match(
    salesSource,
    /if\s*\(Number\(form\.paidAmount \|\| 0\) >= grandTotal && form\.dueDate\)\s*\{\s*setForm\(\(prev\) => \(prev\.dueDate \? \{ \.\.\.prev, dueDate: "" \} : prev\)\);/s,
    "Credit Due Date is cleared when paidAmount >= grandTotal"
  );

  // Credit Due Date: Enter opens calendar popup (showPicker)
  assert.match(
    salesSource,
    /ref=\{dueDateInputRef\}[\s\S]*?showPicker/s,
    "Credit Due Date opens calendar with showPicker"
  );

  // Submission validation: requires Credit Due Date if balance is due
  assert.match(
    salesSource,
    /const paid = Number\(form\.paidAmount \|\| 0\);\s*const isCreditSale = paid < grandTotal && grandTotal > 0;\s*if\s*\(isCreditSale && !form\.dueDate\)\s*\{\s*setError\([^\)]*Credit Due Date/s,
    "handleSubmit blocks checkout if credit sale has no Credit Due Date"
  );
});

test("Sale Counter: 4. Amount Received defaults to Grand Total when Discount is given/changed", () => {
  const salesSource = fs.readFileSync(salesPagePath, "utf8");

  // handleDiscountValueChange recalculates grandTotal and auto-fills paidAmount
  assert.match(
    salesSource,
    /const handleDiscountValueChange = useCallback\(\(val\) => \{[\s\S]*?hasManuallyEditedReceivedRef\.current = false;[\s\S]*?paidAmount:\s*String\(newTotal\)/s,
    "handleDiscountValueChange auto-fills paidAmount with newTotal"
  );

  // handleDiscountTypeChange recalculates grandTotal and auto-fills paidAmount
  assert.match(
    salesSource,
    /const handleDiscountTypeChange = useCallback\(\(newType\) => \{[\s\S]*?hasManuallyEditedReceivedRef\.current = false;[\s\S]*?paidAmount:\s*String\(newTotal\)/s,
    "handleDiscountTypeChange auto-fills paidAmount with newTotal"
  );

  // Typing in paidAmount sets hasManuallyEditedReceivedRef.current = true
  assert.match(
    salesSource,
    /hasManuallyEditedReceivedRef\.current = true;\s*setForm\(\{ \.\.\.form, paidAmount: e\.target\.value \}\);/s,
    "Manual typing in Amount Received sets hasManuallyEditedReceivedRef to true"
  );
});

test("Sale Counter: 5. Top bar shortcut indicators, popover on narrow screens & field tooltips", () => {
  const shortcutsSource = fs.readFileSync(shortcutsComponentPath, "utf8");
  const entryRowSource = fs.readFileSync(universalEntryRowPath, "utf8");
  const salesSource = fs.readFileSync(salesPagePath, "utf8");
  const classicLayoutSource = fs.readFileSync(classicLayoutPath, "utf8");
  const modernLayoutSource = fs.readFileSync(modernLayoutPath, "utf8");
  const executiveLayoutSource = fs.readFileSync(executiveLayoutPath, "utf8");
  const appSource = fs.readFileSync(appPath, "utf8");
  const stylesSource = fs.readFileSync(stylesPath, "utf8");

  // 1. Exact string in SaleCounterShortcuts
  assert.match(
    shortcutsSource,
    /F2 Complete Sale · F8 Scan Field · F9 Discount · F10 Payment Modes/,
    "Exact text 'F2 Complete Sale · F8 Scan Field · F9 Discount · F10 Payment Modes' rendered"
  );

  // 2. Compact popover toggle on viewports < 80rem
  assert.match(shortcutsSource, /⌨/, "Keyboard icon on collapsed shortcuts button");
  assert.match(shortcutsSource, /Shortcuts/, "Shortcuts label on collapsed button");
  assert.match(shortcutsSource, /event\.key === "Escape"/, "Popover closes on Escape");
  assert.match(shortcutsSource, /handleClickOutside/, "Popover closes on click outside");

  // CSS media query switching at 80rem
  assert.match(stylesSource, /@media\s*\(min-width:\s*80rem\)\s*\{[\s\S]*?\.pos-shortcuts-inline\s*\{[^}]*display:\s*inline-block/s, "Inline shortcuts visible >= 80rem");
  assert.match(stylesSource, /@media\s*\(max-width:\s*79\.99rem\)\s*\{[\s\S]*?\.pos-shortcuts-btn\s*\{[^}]*display:\s*inline-flex/s, "Shortcuts button visible < 80rem");

  // 3. Layout integration
  assert.match(appSource, /isSaleCounter:\s*subKey === "sales_new"/, "App.jsx flags isSaleCounter for POS counter");
  assert.match(classicLayoutSource, /<SaleCounterShortcuts \/>/, "ClassicLayout renders SaleCounterShortcuts");
  assert.match(modernLayoutSource, /<SaleCounterShortcuts \/>/, "ModernLayout renders SaleCounterShortcuts");
  assert.match(executiveLayoutSource, /<SaleCounterShortcuts \/>/, "ExecutiveLayout renders SaleCounterShortcuts");

  // 4. Field Tooltips
  assert.match(entryRowSource, /title=\{[^}]*mode === "sale"[^}]*"Universal Scan Field \(F8\)"/, "Universal Scan Field has tooltip 'Universal Scan Field (F8)'");
  assert.match(salesSource, /title="Discount \(F9\)"/, "Discount field has tooltip 'Discount (F9)'");
  assert.match(salesSource, /title="Payment Method \(F10\)"/, "Payment Method control has tooltip 'Payment Method (F10)'");
});

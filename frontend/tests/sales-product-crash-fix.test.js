import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, resolve, relative, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

// Regression suite for the 27 Dec 2026 page-crash reports:
// 1. Sales/Purchase product field: UniversalEntryRow rendered <Package>
//    without importing it, so opening the product dropdown or scan
//    suggestions threw "Package is not defined" into the error boundary
//    ("Something went wrong while opening this page.").
// 2. Same undefined-icon class: TopPackagesPage <Plus>/<RefreshCw>,
//    TopLoginLogsPage <ClipboardList>.
// 3. Purchase History Receipt button: ReceiptModal called useEffect after
//    its closed-state early return, so opening the always-mounted modal
//    changed the hook count and React threw into the same error boundary.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const srcRoot = resolve(frontendRoot, "src");

function readSrc(rel) {
  return fs.readFileSync(resolve(srcRoot, rel), "utf8");
}

// ---- Static undefined-JSX-identifier check across frontend/src ----

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (/\.(jsx|js)$/.test(entry.name)) out.push(p);
  }
  return out;
}

// Blank out strings, template literals and comments (keeping newlines and
// template ${} expressions) so JSX detection does not fire on plain text.
function blankNonCode(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") { out += " "; i++; }
    } else if (c === "/" && d === "*") {
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += "  ";
      i += 2;
    } else if (c === '"' || c === "'") {
      const q = c;
      out += " ";
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === "\\") { out += "  "; i += 2; }
        else { out += src[i] === "\n" ? "\n" : " "; i++; }
      }
      out += " ";
      i++;
    } else if (c === "`") {
      out += " ";
      i++;
      while (i < n && src[i] !== "`") {
        if (src[i] === "\\") { out += "  "; i += 2; }
        else if (src[i] === "$" && src[i + 1] === "{") {
          let depth = 0;
          while (i < n) {
            const ch = src[i];
            if (ch === "{") depth++;
            if (ch === "}") {
              depth--;
              out += ch;
              i++;
              if (depth === 0) break;
              continue;
            }
            out += ch;
            i++;
          }
        } else {
          out += src[i] === "\n" ? "\n" : " ";
          i++;
        }
      }
      out += " ";
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function definedNames(code) {
  const names = new Set(["React"]);
  for (const m of code.matchAll(/import\s+([\s\S]*?)\s+from\s/g)) {
    const clause = m[1];
    const brace = clause.match(/\{([\s\S]*?)\}/);
    if (brace) {
      for (let part of brace[1].split(",")) {
        part = part.trim();
        if (!part) continue;
        const as = part.split(/\s+as\s+/);
        names.add((as[1] || as[0]).trim());
      }
    }
    const def = clause.replace(/\{[\s\S]*?\}/, "").replace(/,/g, " ").trim();
    const ns = def.match(/\*\s+as\s+(\w+)/);
    if (ns) names.add(ns[1]);
    else if (/^[A-Za-z_$][\w$]*$/.test(def)) names.add(def);
  }
  for (const m of code.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(m[1]);
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s*[\[{]([\s\S]*?)[\]}]\s*=/g)) {
    for (let part of m[1].split(",")) {
      part = part.trim().replace(/^\.\.\./, "");
      if (!part) continue;
      const colon = part.split(":");
      const name = (colon[1] || colon[0]).split("=")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
      for (const inner of part.matchAll(/([A-Za-z_$][\w$]*)\s*(?::|,|}|$)/g)) names.add(inner[1]);
    }
  }
  for (const m of code.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const id of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) names.add(id[0]);
  }
  for (const m of code.matchAll(/\bfunction\s*\w*\s*\(([^()]*)\)/g)) {
    for (const id of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) names.add(id[0]);
  }
  for (const m of code.matchAll(/(?:^|[=(:,])\s*([A-Za-z_$][\w$]*)\s*=>/g)) names.add(m[1]);
  for (const m of code.matchAll(/catch\s*\(\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  return names;
}

test("no undefined JSX component identifiers anywhere in frontend/src", () => {
  const problems = [];
  for (const file of walk(srcRoot)) {
    const code = blankNonCode(fs.readFileSync(file, "utf8"));
    const defined = definedNames(code);
    const used = new Map();
    for (const m of code.matchAll(/<([A-Z][A-Za-z0-9_$]*)/g)) {
      if (!used.has(m[1])) used.set(m[1], code.slice(0, m.index).split("\n").length);
    }
    for (const [name, line] of used) {
      if (!defined.has(name)) problems.push(`${relative(srcRoot, file)}:${line} <${name}>`);
    }
  }
  assert.deepEqual(problems, [], `Undefined JSX identifiers crash the page at render:\n${problems.join("\n")}`);
});

test("the four missing icon imports are present", () => {
  assert.match(readSrc("components/UniversalEntryRow.jsx"), /import \{[^}]*\bPackage\b[^}]*\} from "lucide-react"/);
  const packages = readSrc("pages/TopPackagesPage.jsx");
  assert.match(packages, /import \{[^}]*\bPlus\b[^}]*\} from "lucide-react"/);
  assert.match(packages, /import \{[^}]*\bRefreshCw\b[^}]*\} from "lucide-react"/);
  assert.match(readSrc("pages/TopLoginLogsPage.jsx"), /import \{[^}]*\bClipboardList\b[^}]*\} from "lucide-react"/);
});

test("ReceiptModal hooks run before the closed-state early return", () => {
  const source = readSrc("components/ReceiptModal.jsx");
  const earlyReturn = source.indexOf("if (!isOpen || !data) return null;");
  assert.ok(earlyReturn !== -1, "closed-state early return exists");
  for (const hook of ["useLanguage(", "useState(", "useEffect("]) {
    const idx = source.indexOf(hook, source.indexOf("export function ReceiptModal"));
    assert.ok(idx !== -1 && idx < earlyReturn, `${hook} must run before the early return or opening the modal changes hook count and crashes`);
  }
  assert.equal(source.match(/useEffect\(/g).length, 1, "afterprint effect exists exactly once");
});

test("Sales/Purchase product field keyboard acceptance handlers", () => {
  const source = readSrc("components/UniversalEntryRow.jsx");
  // Typing/focus/click opens the product dropdown (the crash trigger path).
  assert.match(source, /onFocus=\{\(\) => \{\s*setIsDropdownOpen\(true\);/);
  assert.match(source, /setDropdownQuery\(e\.target\.value\);\s*setIsDropdownOpen\(true\);/);
  // Scan suggestions open at >= 2 characters.
  assert.match(source, /val\.trim\(\)\.length >= 2\) \{\s*setIsScanDropdownOpen\(true\);/);
  // Dropdown keyboard: Tab trapped, arrows browse, Enter selects, Esc closes.
  const dropdownKeys = source.slice(source.indexOf("ref={productDropdownInputRef}"));
  for (const key of ["Tab", "ArrowDown", "ArrowUp", "Enter", "Escape"]) {
    assert.match(dropdownKeys, new RegExp(`e\\.key === "${key}"`), `product dropdown handles ${key}`);
  }
  assert.match(dropdownKeys, /handleSelectDropdownItem\(chosen\)/, "Enter selects the highlighted product");
  // Scan keyboard: arrows browse suggestions, Enter picks, Esc closes.
  const scanKeys = source.slice(source.indexOf("ref={transferScannerInputRef}"), source.indexOf("ref={productDropdownInputRef}"));
  for (const key of ["Tab", "ArrowDown", "ArrowUp", "Enter", "Escape"]) {
    assert.match(scanKeys, new RegExp(`e\\.key === "${key}"`), `scan field handles ${key}`);
  }
  assert.match(scanKeys, /handleSelectScanSuggestion\(scanSuggestions\[scanHighlightedIndex\]\)/, "Enter picks the highlighted suggestion");
  // Both pages use the shared row, so both inherit the fix.
  assert.match(readSrc("pages/SalesPage.jsx"), /<UniversalEntryRow[\s\S]*?mode="sale"/);
  assert.match(readSrc("pages/PurchasesPage.jsx"), /<UniversalEntryRow[\s\S]*?mode="purchase"/);
});

// ---- Render regression (SSR through Vite, same harness as pages.test.js) ----

let vite;
let entryRowModule;
let receiptModalModule;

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
  entryRowModule = await vite.ssrLoadModule("/src/components/UniversalEntryRow.jsx");
  receiptModalModule = await vite.ssrLoadModule("/src/components/ReceiptModal.jsx");
});

after(async () => {
  await vite?.close();
});

const sampleProducts = [
  { id: 1, name: "USB Cable", sku: "CAB-1", barcode: "12345", stock_quantity: 10, sale_price: 500, cost_price: 300 },
  { id: 2, name: "Phone Cover", sku: "COV-1", barcode: "67890", stock_quantity: 5, sale_price: 800, cost_price: 450 }
];
const sampleModels = [{ id: 1, company: "Apple", model_name: "iPhone 15" }];

for (const mode of ["sale", "purchase"]) {
  test(`UniversalEntryRow renders in ${mode} mode with products without throwing`, () => {
    const html = renderToStaticMarkup(
      React.createElement(entryRowModule.UniversalEntryRow, {
        mode,
        availableProducts: sampleProducts,
        availableModels: sampleModels,
        branchUnits: [],
        currentItems: [],
        onAddItem() {},
        branchId: 1,
        t: (key, fallback) => fallback || key
      })
    );
    assert.match(html, /Scan Barcode, QR, IMEI/);
    assert.match(html, /Search product or phone by name/);
  });
}

test("ReceiptModal renders closed and open purchase receipt without throwing", () => {
  const closed = renderToStaticMarkup(
    React.createElement(receiptModalModule.ReceiptModal, { isOpen: false, onClose() {}, type: "purchase", data: null })
  );
  assert.equal(closed, "");
  const open = renderToStaticMarkup(
    React.createElement(receiptModalModule.ReceiptModal, {
      isOpen: true,
      onClose() {},
      type: "purchase",
      shopName: "Demo Shop",
      data: {
        id: 7,
        invoice_number: "PUR-7",
        vendor_name: "Demo Vendor",
        total_amount: 1500,
        paid_amount: 1500,
        balance_amount: 0,
        items: [{ product_name: "USB Cable", quantity: 3, unit_cost: 500, total: 1500 }]
      }
    })
  );
  assert.match(open, /Purchase Inward Voucher/);
  assert.match(open, /USB Cable/);
  assert.match(open, /Demo Vendor/);
});

test("Slip buttons in Receipts/Invoices and Repairs open the same ReceiptModal", () => {
  const invoices = readSrc("pages/InvoicesPage.jsx");
  assert.match(invoices, /label="Slip"[\s\S]*?handleOpenInvoiceReceipt\(row, type, "thermal"\)/);
  assert.match(invoices, /<ReceiptModal\s+isOpen=\{receiptModal\.isOpen\}/);
  const repairs = readSrc("pages/RepairsPage.jsx");
  assert.match(repairs, /label="Slip"[\s\S]*?setReceiptTicket\(t\)/);
  assert.match(repairs, /<ReceiptModal\s+isOpen=\{Boolean\(receiptTicket\)\}/);
});

test("ReceiptModal renders sale slip and repair slip without throwing", () => {
  const saleSlip = renderToStaticMarkup(
    React.createElement(receiptModalModule.ReceiptModal, {
      isOpen: true,
      onClose() {},
      type: "sale",
      defaultMode: "thermal",
      shopName: "Demo Shop",
      data: {
        id: 11,
        invoice_number: "SAL-11",
        customer_name: "Demo Customer",
        total_amount: 1000,
        paid_amount: 1000,
        balance_amount: 0,
        items: [{ product_name: "Phone Cover", quantity: 1, unit_price: 1000, total: 1000 }]
      }
    })
  );
  assert.match(saleSlip, /SALE RECEIPT/);
  assert.match(saleSlip, /Phone Cover/);

  const repairSlip = renderToStaticMarkup(
    React.createElement(receiptModalModule.ReceiptModal, {
      isOpen: true,
      onClose() {},
      type: "repair",
      defaultMode: "thermal",
      shopName: "Demo Shop",
      data: {
        id: 5,
        ticket_number: "REP-5",
        customer_name: "Demo Customer",
        status: "received",
        total_amount: 2000,
        paid_amount: 500,
        balance_amount: 1500,
        items: []
      }
    })
  );
  assert.match(repairSlip, /REPAIR INTAKE CLAIM SLIP/);
  assert.match(repairSlip, /Demo Customer/);
});

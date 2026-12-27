import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";
import { compareSortValues, nextSortState, sortRows } from "../src/utils/tableSort.js";
import { buildCatalogRows, catalogTotals } from "../src/utils/catalogExport.js";

// Sorting Batch 0+1 (owner-approved 27 Dec 2026): shared comparator /
// header infra + Sales, Purchases, IMEI, Catalog, Transfers, Returns,
// Parties, Expenses, Invoices. Header click asc -> desc -> default;
// sort full filtered set before pagination; totals unchanged.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

test("toggle cycle asc -> desc -> default, new column starts asc", () => {
  let sort = { key: null, direction: null };
  sort = nextSortState(sort, "name");
  assert.deepEqual(sort, { key: "name", direction: "asc" });
  sort = nextSortState(sort, "name");
  assert.deepEqual(sort, { key: "name", direction: "desc" });
  sort = nextSortState(sort, "name");
  assert.deepEqual(sort, { key: null, direction: null });
  sort = nextSortState({ key: "name", direction: "desc" }, "price");
  assert.deepEqual(sort, { key: "price", direction: "asc" });
});

test("comparator: text numeric-aware, numbers, dates, status, composite", () => {
  assert.ok(compareSortValues("INV-2", "INV-10") < 0);
  assert.ok(compareSortValues("apple", "Banana") < 0);
  assert.ok(compareSortValues(900, 1000) < 0);
  assert.ok(compareSortValues("PKR 1,000", "PKR 900") > 0);
  assert.ok(compareSortValues("2026-12-01", "2026-12-27") < 0);
  assert.ok(compareSortValues("Paid", "Unpaid") < 0);
  assert.ok(compareSortValues(["Paid", 0], ["Paid", 500]) < 0);
  // Phone/CNIC-like strings are text, not numbers/dates.
  assert.ok(compareSortValues("0300-1111111", "0300-2222222") < 0);
});

test("sortRows: asc/desc, nulls last both ways, stable ties, default untouched", () => {
  const rows = [
    { id: 1, name: "Cover", price: 250 },
    { id: 2, name: null, price: 100 },
    { id: 3, name: "Cable", price: 250 },
    { id: 4, name: "", price: 50 },
    { id: 5, name: "Case", price: 999 }
  ];
  const byNameAsc = sortRows(rows, { key: "name", direction: "asc" });
  assert.deepEqual(byNameAsc.map((r) => r.id), [3, 5, 1, 2, 4]);
  const byNameDesc = sortRows(rows, { key: "name", direction: "desc" });
  assert.deepEqual(byNameDesc.map((r) => r.id), [1, 5, 3, 2, 4]);
  const byPriceAsc = sortRows(rows, { key: "price", direction: "asc" });
  assert.deepEqual(byPriceAsc.map((r) => r.id), [4, 2, 1, 3, 5]);
  const byPriceDesc = sortRows(rows, { key: "price", direction: "desc" });
  assert.deepEqual(byPriceDesc.map((r) => r.id), [5, 1, 3, 2, 4]);
  assert.deepEqual(sortRows(rows, { key: null, direction: null }).map((r) => r.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4, 5], "input not mutated");
});

test("sort before paginate: cheapest overall lands on page 1", () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, price: 1000 - i * 10 }));
  const sorted = sortRows(rows, { key: "price", direction: "asc" });
  assert.equal(sorted.slice(0, 10)[0].id, 25);
  assert.equal(sorted.slice(0, 10).length, 10);
});

test("accessor sorts by underlying value, not formatted text", () => {
  const rows = [
    { id: 1, label: "PKR 900", amount: 900 },
    { id: 2, label: "PKR 1,000", amount: 1000 },
    { id: 3, label: "PKR 50", amount: 50 }
  ];
  const sorted = sortRows(rows, { key: "amount", direction: "asc" }, { amount: (r) => r.amount });
  assert.deepEqual(sorted.map((r) => r.id), [3, 1, 2]);
});

test("catalog export/print rows follow sorted order, totals unchanged", () => {
  const products = [
    { id: 1, name: "Charger", stock_quantity: 10, stock_value: 2505, sale_price: 499, opening_stock_quantity: 20 },
    { id: 2, name: "Cover", stock_quantity: 3, stock_value: 300, sale_price: 250, opening_stock_quantity: 4 },
    { id: 3, name: "Cable", stock_quantity: 5, stock_value: 500, sale_price: 200, opening_stock_quantity: 0 }
  ];
  const sorted = sortRows(products, { key: "sale_price", direction: "desc" }, {
    sale_price: (p) => Number(p.sale_price || 0)
  });
  const rows = buildCatalogRows(sorted, { branchSelected: true });
  assert.deepEqual(rows.map((r) => r.product), ["Charger", "Cover", "Cable"]);
  assert.deepEqual(catalogTotals(rows), catalogTotals(buildCatalogRows(products, { branchSelected: true })));
});

let vite;
let sortableMod;
let adaptiveMod;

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
  sortableMod = await vite.ssrLoadModule("/src/components/SortableTh.jsx");
  adaptiveMod = await vite.ssrLoadModule("/src/components/AdaptiveTable.jsx");
});

after(async () => { await vite?.close(); });

test("SortableTh renders button, arrow and aria-sort", () => {
  const { SortableTh } = sortableMod;
  const asc = renderToStaticMarkup(React.createElement(
    "table", null,
    React.createElement("thead", null, React.createElement("tr", null,
      React.createElement(SortableTh, {
        label: "Retail Price", sortKey: "sale_price",
        sort: { key: "sale_price", direction: "asc" }, onSort() {}, align: "right"
      })))
  ));
  assert.match(asc, /aria-sort="ascending"/);
  assert.match(asc, /<button[^>]*type="button"/);
  assert.match(asc, /↑/);
  assert.match(asc, /Retail Price/);

  const idle = renderToStaticMarkup(React.createElement(
    "table", null,
    React.createElement("thead", null, React.createElement("tr", null,
      React.createElement(SortableTh, {
        label: "Product", sortKey: "name",
        sort: { key: null, direction: null }, onSort() {}
      })))
  ));
  assert.doesNotMatch(idle, /aria-sort/);
  assert.match(idle, /⇅/);
});

test("AdaptiveTable sortable columns get header buttons, actions stay plain", () => {
  const { AdaptiveTable } = adaptiveMod;
  const html = renderToStaticMarkup(React.createElement(AdaptiveTable, {
    columns: [
      { key: "name", label: "Product", priority: 1, sortable: true },
      { key: "sale_price", label: "Retail Price", priority: 1, sortable: true, align: "right" }
    ],
    data: [{ id: 1, name: "Cable", sale_price: 200 }],
    sort: { key: "sale_price", direction: "desc" },
    onSort() {},
    actions: () => React.createElement("button", { type: "button" }, "Edit"),
    actionsHeader: "Actions"
  }));
  assert.match(html, /aria-sort="descending"/);
  assert.match(html, /↓/);
  assert.match(html, />Actions</);
  assert.doesNotMatch(html, /Sort by Actions/);
});

test("Batch 1 pages wire sorting over full filtered set before paging", () => {
  const sales = read("src/pages/SalesPage.jsx");
  assert.match(sales, /useTableSort\(filteredSales, salesSortAccessors, \(\) => setPage\(1\)\)/);
  assert.match(sales, /paginatedSales = sortedSales\.slice/);
  assert.equal((sales.match(/sortable: true/g) || []).length, 8);

  const purchases = read("src/pages/PurchasesPage.jsx");
  assert.match(purchases, /useTableSort\(filteredPurchases, purchaseSortAccessors, \(\) => setPage\(1\)\)/);
  assert.match(purchases, /return sortedPurchases\.slice/);
  assert.equal((purchases.match(/<SortableTh/g) || []).length, 8);

  const inventory = read("src/pages/InventoryPage.jsx");
  assert.match(inventory, /useTableSort\(units, imeiSortAccessors, \(\) => setImeiPage\(1\)\)/);
  assert.match(inventory, /useTableSort\(filteredProducts, catalogSortAccessors, \(\) => setProductPage\(1\)\)/);
  assert.match(inventory, /buildCatalogRows\(sortedProducts/);
  assert.match(inventory, /useTableSort\(filteredTransfers, transferSortAccessors, \(\) => setTransferPage\(1\)\)/);
  assert.match(inventory, /useTableSort\(filteredReturns, returnSortAccessors, \(\) => setReturnPage\(1\)\)/);
  assert.equal((inventory.match(/sortable: true/g) || []).length, 26);

  const parties = read("src/pages/PartiesPage.jsx");
  assert.match(parties, /useTableSort\(filteredParties, partySortAccessors, \(\) => setPage\(1\)\)/);
  assert.match(parties, /return sortedParties\.slice/);
  assert.equal((parties.match(/<SortableTh/g) || []).length, 8);

  const expenses = read("src/pages/ExpensesPage.jsx");
  assert.match(expenses, /useTableSort\(filteredExpenses, expenseSortAccessors, \(\) => setPage\(1\)\)/);
  assert.match(expenses, /paginatedExpenses = sortedExpenses\.slice/);
  assert.equal((expenses.match(/<SortableTh/g) || []).length, 5);

  const invoices = read("src/pages/InvoicesPage.jsx");
  assert.match(invoices, /useTableSort\(filteredInvoicesList, invoiceSortAccessors, \(\) => setPage\(1\)\)/);
  assert.match(invoices, /paginatedInvoices = sortedInvoices\.slice/);
  assert.equal((invoices.match(/sortable: true/g) || []).length, 8);
  // Page changes no longer refetch the directory.
  assert.match(invoices, /\}, \[type, statusFilter\]\);/);
  assert.doesNotMatch(invoices, /\[type, page, limit, statusFilter\]/);
});

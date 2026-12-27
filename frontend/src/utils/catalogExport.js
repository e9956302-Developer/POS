// Product Catalog & Stock Levels export/print rows (owner-approved
// 27 Dec 2026): Type column removed from the catalog page, Print PDF +
// Export Excel added. Screen table, Excel file and print (PDF) table all
// read these same filtered rows/columns/totals so they can never differ.
// Type stays in product data / edit form / search; it is simply not a
// catalog column and never appears in the export or print output.

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

// Catalog search is client-only over the full branch/category set
// loadCatalog fetched (owner-approved 27 Dec 2026): the search text is
// never sent to the server, so no reload can replace the full list
// with a search subset and clearing the field (manual or Esc) instantly
// restores every record. Matches name, SKU, barcode, category and
// item type, trimmed and case-insensitive.
export function filterCatalogProducts(products = [], search = "") {
  const q = String(search || "").trim().toLowerCase();
  if (!q) return products;
  return products.filter((p) =>
    [p.name, p.sku, p.barcode, p.category_name, p.item_type].some(
      (value) => value && String(value).toLowerCase().includes(q)
    )
  );
}

export function catalogColumns({ isStaff = false } = {}) {
  return [
    { key: "product", label: "Product", type: "text" },
    { key: "category", label: "Category", type: "text" },
    { key: "avgCost", label: "Avg Cost (PKR)", type: "number", align: "right" },
    { key: "lastBuy", label: "Last Buy (PKR)", type: "number", align: "right" },
    { key: "stockValue", label: "Stock Value (PKR)", type: "number", align: "right" },
    { key: "retailPrice", label: "Retail Price (PKR)", type: "number", align: "right" },
    { key: "openingQty", label: "Opening Stock Qty", type: "number", align: "right" },
    { key: "openingCost", label: "Opening Cost (PKR)", type: "number", align: "right" },
    { key: "stockQty", label: isStaff ? "Stock" : "Branch Stock", type: "number", align: "right" }
  ];
}

// One export/print row per filtered product, mirroring the visible
// catalog columns (Avg Cost cell's Last Buy sub-line and Opening Stock
// cell's qty/@ rate become their own numeric columns in Excel/print).
export function buildCatalogRows(products = [], { branchSelected = true } = {}) {
  return products.map((p) => ({
    product: p.name || "",
    category: p.category_name || "General",
    avgCost: num(p.avg_cost ?? p.cost_price),
    lastBuy: p.last_purchase_rate == null ? "" : num(p.last_purchase_rate),
    stockValue: num(p.stock_value),
    retailPrice: num(p.sale_price),
    openingQty: num(p.opening_stock_quantity),
    openingCost: num(p.opening_cost_price || p.cost_price),
    // Mirror the screen: with no branch selected (admin All Branches)
    // the stock cell shows "Select branch", so export/print leave it blank.
    stockQty: branchSelected ? num(p.stock_quantity) : ""
  }));
}

// Totals over the filtered set (all matching records, not the page).
export function catalogTotals(rows = []) {
  return {
    count: rows.length,
    stockValue: rows.reduce((sum, row) => sum + num(row.stockValue), 0),
    openingQty: rows.reduce((sum, row) => sum + num(row.openingQty), 0),
    stockQty: rows.some((row) => row.stockQty === "")
      ? ""
      : rows.reduce((sum, row) => sum + num(row.stockQty), 0)
  };
}

// Stock status for the catalog dashboard cards + click filters
// (owner-approved 27 Dec 2026). Low uses each product's own Low Stock
// Alert Qty (alert_quantity, default 5) — the same threshold that
// already turns the Stock cell red — and excludes out-of-stock items
// so the two counts never overlap.
export function catalogStockStatus(product = {}) {
  const qty = num(product.stock_quantity);
  if (qty <= 0) return "out";
  const alertQty = product.alert_quantity == null ? 5 : num(product.alert_quantity);
  if (qty <= alertQty) return "low";
  return "in";
}

// Dashboard summary over the filtered catalog set (search + category +
// branch). Qty-based figures need a branch: with none selected (admin
// All Branches) they stay blank, mirroring the table/export "Select
// branch" stock cell, instead of showing one branch's figures as all.
export function catalogSummary(products = [], { branchSelected = true } = {}) {
  const summary = {
    count: products.length,
    stockQty: branchSelected ? 0 : "",
    stockValue: branchSelected ? 0 : "",
    retailValue: branchSelected ? 0 : "",
    outOfStock: branchSelected ? 0 : "",
    lowStock: branchSelected ? 0 : "",
    openingQty: 0
  };
  for (const p of products) {
    summary.openingQty += num(p.opening_stock_quantity);
    if (!branchSelected) continue;
    const qty = num(p.stock_quantity);
    summary.stockQty += qty;
    summary.stockValue += num(p.stock_value);
    summary.retailValue += qty * num(p.sale_price);
    const status = catalogStockStatus(p);
    if (status === "out") summary.outOfStock += 1;
    if (status === "low") summary.lowStock += 1;
  }
  return summary;
}

// Letterhead/meta lines shared by Excel and print. Staff (single-branch
// employee/manager) never get a branch label; Company Admin gets the
// selected branch, or All Branches when none is selected.
export function catalogMetaLines({
  companyName = "DigitalMarkaz360",
  isStaff = false,
  branchName = "",
  search = "",
  categoryName = "",
  stockStatus = "",
  count = 0,
  dateLabel = ""
} = {}) {
  const lines = [
    ["Company", companyName],
    ["Report", "Product Catalog & Stock Levels"]
  ];
  if (!isStaff) lines.push(["Branch", branchName || "All Branches"]);
  if (categoryName) lines.push(["Category", categoryName]);
  if (stockStatus === "out") lines.push(["Stock", "Out of Stock"]);
  if (stockStatus === "low") lines.push(["Stock", "Low Stock"]);
  if (search && search.trim()) lines.push(["Search", search.trim()]);
  lines.push(["Records", count]);
  if (dateLabel) lines.push(["Date", dateLabel]);
  return lines;
}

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

// Letterhead/meta lines shared by Excel and print. Staff (single-branch
// employee/manager) never get a branch label; Company Admin gets the
// selected branch, or All Branches when none is selected.
export function catalogMetaLines({
  companyName = "DigitalMarkaz360",
  isStaff = false,
  branchName = "",
  search = "",
  categoryName = "",
  count = 0,
  dateLabel = ""
} = {}) {
  const lines = [
    ["Company", companyName],
    ["Report", "Product Catalog & Stock Levels"]
  ];
  if (!isStaff) lines.push(["Branch", branchName || "All Branches"]);
  if (categoryName) lines.push(["Category", categoryName]);
  if (search && search.trim()) lines.push(["Search", search.trim()]);
  lines.push(["Records", count]);
  if (dateLabel) lines.push(["Date", dateLabel]);
  return lines;
}

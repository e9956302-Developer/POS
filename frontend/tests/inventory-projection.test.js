import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarizeInventory } from "../src/utils/inventorySummary.js";

// Worked multi-branch example (defects 1-2, 22 Dec 2026):
// - Accessory "Case" home branch is Main, but 10 pcs sit at Branch B
//   (transferred there) and 4 pcs at Main. Cost Rs. 100, sale Rs. 150.
// - 2 handsets in stock at Main, cost Rs. 50,000 each, no stored retail
//   price (avg_price null).
// - 5 repair parts with no sale price set, cost Rs. 200 each.
const rows = [
  { branch_name: "Main", company: "Samsung", model_name: "Galaxy A55", item_type: "handset", quantity: 2, stock_value: 100000, avg_cost: 50000, avg_price: null },
  { branch_name: "Branch B", company: "Accessory / Cases", model_name: "Case", item_type: "accessory", quantity: 10, stock_value: 1000, avg_cost: 100, avg_price: 150 },
  { branch_name: "Main", company: "Accessory / Cases", model_name: "Case", item_type: "accessory", quantity: 4, stock_value: 400, avg_cost: 100, avg_price: 150 },
  { branch_name: "Main", company: "Repair Part / Screens", model_name: "Screen", item_type: "part", quantity: 5, stock_value: 1000, avg_cost: 200, avg_price: 0 }
];

test("projection uses priced stock on both sides, no false handset loss", () => {
  const s = summarizeInventory(rows);
  assert.equal(s.totalUnits, 21);
  // Total cost valuation still covers all stock.
  assert.equal(s.totalCostVal, 102400);
  // Retail: only priced accessories (14 x 150).
  assert.equal(s.totalRetailVal, 2100);
  // Projected cost: only the same priced accessories (14 x 100),
  // not handset/part cost. Old logic gave 2100 - 102400 = -100300.
  assert.equal(s.projectedCostVal, 1400);
  assert.equal(s.projectedProfit, 700);
  // Unpriced stock reported for the card basis label.
  assert.equal(s.excludedUnits, 7);
  assert.equal(s.excludedCostVal, 101000);
});

test("all-priced stock projects over the full valuation", () => {
  const s = summarizeInventory([
    { company: "Accessory", quantity: 3, stock_value: 300, avg_cost: 100, avg_price: 200 }
  ]);
  assert.equal(s.totalRetailVal, 600);
  assert.equal(s.projectedProfit, 300);
  assert.equal(s.excludedUnits, 0);
});

test("empty inventory summarizes to zeros", () => {
  const s = summarizeInventory([]);
  assert.equal(s.totalUnits, 0);
  assert.equal(s.totalCostVal, 0);
  assert.equal(s.projectedProfit, 0);
});

test("inventory SQL reports accessory stock at the holding branch", () => {
  const src = readFileSync(new URL("../../backend/src/routes/modules/reports.js", import.meta.url), "utf8");
  const inventoryRoute = src.slice(src.indexOf('"/inventory"'), src.indexOf('"/receivables"'));
  // Branch comes from product_stocks (holding branch), scoped on it.
  assert.match(inventoryRoute, /JOIN branches b ON b\.id = ps\.branch_id/);
  assert.match(inventoryRoute, /FROM product_stocks ps/);
  // The old home-branch join must be gone from this route.
  assert.doesNotMatch(inventoryRoute, /p\.branch_id/);
  // Branch id in grouping so same-name branches do not merge.
  assert.match(inventoryRoute, /GROUP BY b\.id, b\.name, c\.name/);
  // Handsets carry no retail price; accessories expose retail value.
  assert.match(inventoryRoute, /NULL AS avg_price/);
  assert.match(inventoryRoute, /SUM\(ps\.quantity \* p\.sale_price\)/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dashboardPagePath = path.resolve(__dirname, "../src/pages/DashboardPage.jsx");

test("Manager portal hides the Stock Value card; other portals keep it", () => {
  const source = fs.readFileSync(dashboardPagePath, "utf8");

  // Explicit per-role choice: hidden for Manager, shown for everyone else.
  assert.match(
    source,
    /export function shouldShowStockValue\(role\) \{\s*return role !== "manager";\s*\}/,
    "shouldShowStockValue must hide Stock Value for the manager role only"
  );

  // The card itself still exists and renders only when the choice allows it,
  // so SaaS Top Admin, Company Admin, and Employee/cashier keep it unchanged.
  assert.match(
    source,
    /\{showStockValue && \(\s*<StatCard label="Stock Value"/,
    "Stock Value StatCard must render conditionally on showStockValue"
  );

  // Exactly one Stock Value card on the dashboard: no duplicate left behind.
  const occurrences = source.match(/label="Stock Value"/g) || [];
  assert.equal(occurrences.length, 1, "Dashboard must contain exactly one Stock Value card");

  // Neighbouring cards remain, so the grid closes the gap with no placeholder.
  assert.match(source, /label="Inventory In Hand"/, "Inventory In Hand card must remain");
  assert.match(source, /label="Pending Receivables"/, "Pending Receivables card must remain");
});

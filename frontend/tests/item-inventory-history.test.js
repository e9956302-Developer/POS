import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

// Item inventory history (owner-approved 27 Dec 2026): clickable product /
// model names in inventory + reports, period presets, summary, running
// balance, filters, print/CSV, IMEI list; staff no branch selector/label.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

let vite;
let pageMod;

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
  pageMod = await vite.ssrLoadModule("/src/pages/ItemInventoryHistoryPage.jsx");
});

after(async () => { await vite?.close(); });

test("period presets: today, week (Monday), this month, last month", () => {
  // 2026-12-27 is a Sunday; week starts Monday 2026-12-21.
  assert.deepEqual(pageMod.historyPresetRange("today", "2026-12-27"), { from: "2026-12-27", to: "2026-12-27" });
  assert.deepEqual(pageMod.historyPresetRange("week", "2026-12-27"), { from: "2026-12-21", to: "2026-12-27" });
  assert.deepEqual(pageMod.historyPresetRange("this_month", "2026-12-27"), { from: "2026-12-01", to: "2026-12-27" });
  assert.deepEqual(pageMod.historyPresetRange("last_month", "2026-12-27"), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(pageMod.historyPresetRange("last_month", "2026-01-15"), { from: "2025-12-01", to: "2025-12-31" });
});

test("history page: summary, running balance, filters, print/CSV, IMEI, staff branch hidden", () => {
  const src = read("src/pages/ItemInventoryHistoryPage.jsx");
  for (const text of [
    "Opening", "Purchased", "Sold", "Sale returns", "Purchase returns",
    "Transfers in", "Transfers out", "Adjustments in", "Adjustments out", "Closing",
    "Balance", "Movement type", "Export CSV", "Print", "IMEI units",
    "TOTAL (filtered)", "difference"
  ]) {
    assert.ok(src.includes(text), `missing ${text}`);
  }
  assert.ok(src.includes("{!isStaff && ("), "branch selector admin-only");
  assert.ok(src.includes("omitBranch: isStaff"), "staff CSV omits branch");
});

test("product/model names clickable in inventory and reports, wired in App", () => {
  const inventory = read("src/pages/InventoryPage.jsx");
  assert.ok(inventory.includes('kind: "product", id: p.id'));
  assert.ok(inventory.includes('kind: "model", id: unit.model_id'));
  const reports = read("src/pages/ReportsPage.jsx");
  assert.ok(reports.includes("row.product_id"));
  assert.ok(reports.includes("row.model_id"));
  const app = read("src/App.jsx");
  assert.ok(app.includes("ItemInventoryHistoryPage"));
  assert.ok(app.includes("onOpenItemHistory={openItemHistory}"));
  const api = read("src/api.js");
  assert.ok(api.includes("/inventory/item-history/"));
});

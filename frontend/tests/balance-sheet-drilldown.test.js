import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { after, before, test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import react from "@vitejs/plugin-react";
import { createServer as createViteServer } from "vite";

// DOM regression: Balance Sheet starts with only the main heads
// (ASSETS / LIABILITIES / EQUITY) and their amounts visible; clicking a
// main head expands its consolidated lines, clicking a line (whole row)
// shows its details; keyboard toggles too; empty heads say "No details";
// Expand all / Collapse all; print follows what is visible.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");

function playwrightBrowserPaths() {
  const cacheRoot = resolve(os.homedir(), ".cache/ms-playwright");
  if (!fs.existsSync(cacheRoot)) return [];
  return fs.readdirSync(cacheRoot).sort().reverse().flatMap((entry) => [
    resolve(cacheRoot, entry, "chrome-headless-shell-linux64/chrome-headless-shell"),
    resolve(cacheRoot, entry, "chrome-linux/chrome"),
    resolve(cacheRoot, entry, "chrome-linux64/chrome")
  ]);
}

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  ...playwrightBrowserPaths(),
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/opt/meta-chromium/chrome"
].filter(Boolean);

const harnessSource = `
import React from "react";
import { createRoot } from "react-dom/client";

const lines = (entries) => entries.map(([key, label, amount]) => ({
  key, label, amount, comparisonAmount: 0, change: amount, details: []
}));
const sheet = {
  asOf: "2026-01-31", comparisonDate: "2025-12-31", scope: "all",
  showBranchLabel: true, branch: null, notes: [],
  sections: {
    assets: { total: 6000, lines: lines([
      ["cash_and_bank", "Cash and bank accounts", 0],
      ["inventory", "Inventory at cost", 0],
      ["receivables", "Receivables", 0],
      ["supplier_advances", "Supplier advances", 0],
      ["salary_advances", "Salary advances", 0],
      ["repair_balance_due", "Repair balance due", 6000]
    ]) },
    liabilities: { total: 900, lines: lines([
      ["payables", "Payables", 0],
      ["customer_advances", "Customer advances", 0],
      ["dividend_payable", "Dividend payable", 0],
      ["unpaid_salary", "Unpaid salary", 0],
      ["repair_advances_held", "Repair advances held", 0],
      ["sales_tax_payable", "Sales tax collected", 900]
    ]) },
    equity: { total: 5100, lines: lines([
      ["partner_capital", "Partner capital", 5100],
      ["partner_current_profit", "Partner current profit accounts", 0],
      ["unallocated_retained_profit", "Unallocated retained profit / (loss)", 0],
      ["opening_balances_net", "Opening balances (net)", 0]
    ]) }
  },
  totals: { assets: 6000, liabilities: 900, equity: 5100,
            liabilitiesAndEquity: 6000, difference: 0, balanced: true },
  comparison: {
    sections: { assets: { total: 0 }, liabilities: { total: 0 }, equity: { total: 0 } },
    totals: { assets: 0, liabilities: 0, equity: 0,
              liabilitiesAndEquity: 0, difference: 0, balanced: true }
  }
};

window.fetch = async (url) => {
  const text = String(url);
  let data;
  if (text.includes("/balance-sheet/details")) {
    const line = new URL(text).searchParams.get("line");
    const empty = line === "salary_advances";
    data = {
      line, label: line, asOf: sheet.asOf, comparisonDate: sheet.comparisonDate,
      columns: [{ key: "ticket", label: "Ticket", type: "text" }],
      rows: empty ? [] : [{
        id: line + ":1", label: "Detail for " + line, amount: 6000,
        comparisonAmount: 0, change: 6000, fields: { ticket: "REP-1" }
      }],
      note: null, count: empty ? 0 : 1, totalCount: empty ? 0 : 1,
      page: 1, pageSize: 25, totalPages: 1,
      filteredTotal: empty ? 0 : 6000, filteredComparisonTotal: 0,
      detailTotal: empty ? 0 : 6000, comparisonDetailTotal: 0,
      headAmount: empty ? 0 : 6000, comparisonHeadAmount: 0,
      reconciliationDifference: 0, comparisonReconciliationDifference: 0,
      scope: "all", showBranchLabel: true, branch: null
    };
  } else if (text.includes("/balance-sheet/opening-balances")) {
    data = { openingBalances: [], showBranchLabel: true };
  } else {
    data = sheet;
  }
  return { ok: true, status: 200, json: async () => data };
};

const { BalanceSheetPanel } = await import("/src/components/BalanceSheetPanel.jsx");
createRoot(document.getElementById("root")).render(
  React.createElement(BalanceSheetPanel, {
    context: { session: { role_name: "business_super_admin" }, branches: [], companyName: "Test Co" },
    branchId: "all"
  })
);
`;

let viteServer;
let browser;
let page;
let browserLaunchError = null;

before(async () => {
  const executablePath = CHROME_PATHS.find((candidate) => fs.existsSync(candidate));
  if (!executablePath) return;
  viteServer = await createViteServer({
    root: frontendRoot,
    configFile: false,
    logLevel: "error",
    resolve: { dedupe: ["react", "react-dom"] },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [
      react(),
      {
        name: "balance-sheet-drilldown-harness",
        resolveId(source) {
          if (source === "/__balance-sheet-harness.jsx") return "\0balance-sheet-harness.jsx";
          return null;
        },
        load(id) {
          if (id === "\0balance-sheet-harness.jsx") return harnessSource;
          return null;
        },
        configureServer(server) {
          server.middlewares.use("/__balance-sheet-test.html", async (req, res) => {
            const html = await server.transformIndexHtml(
              req.originalUrl,
              `<!doctype html><html><body><div id="root"></div><script type="module" src="/__balance-sheet-harness.jsx"></script></body></html>`
            );
            res.setHeader("Content-Type", "text/html");
            res.end(html);
          });
        }
      }
    ]
  });
  await viteServer.listen();
  const origin = `http://127.0.0.1:${viteServer.httpServer.address().port}`;
  try {
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    });
    page = await browser.newPage();
    await page.goto(`${origin}/__balance-sheet-test.html`, { waitUntil: "networkidle0" });
    await page.waitForFunction(
      () => document.body.textContent.includes("ASSETS") &&
        document.body.textContent.includes("Liabilities + Equity"),
      { timeout: 5000 }
    );
  } catch (error) {
    browserLaunchError = error;
    page = null;
  }
});

after(async () => {
  if (browser) await browser.close();
  if (viteServer) await viteServer.close();
});

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function clickRowContaining(text) {
  await page.evaluate((needle) => {
    const row = [...document.querySelectorAll("tr[role='button']")]
      .find((candidate) => candidate.textContent.includes(needle));
    if (!row) throw new Error(`row not found: ${needle}`);
    row.click();
  }, text);
  await sleep(150);
}

test("main heads first, then lines, then Repair balance due details", async (t) => {
  if (!page) return t.skip(`No usable Chromium/Chrome: ${browserLaunchError?.message?.split("\n")[0] || "not found"}`);
  // Initially only main heads + amounts, Liabilities + Equity, Difference.
  const initial = await page.evaluate(() => document.body.textContent);
  assert.match(initial, /ASSETS/);
  assert.match(initial, /LIABILITIES/);
  assert.match(initial, /EQUITY/);
  assert.match(initial, /Rs\. 6,000/);
  assert.match(initial, /Rs\. 900/);
  assert.match(initial, /Rs\. 5,100/);
  assert.match(initial, /Liabilities \+ Equity/);
  assert.match(initial, /Balanced/);
  assert.doesNotMatch(initial, /Repair balance due/);
  assert.doesNotMatch(initial, /Cash and bank accounts/);
  assert.doesNotMatch(initial, /Partner capital/);
  assert.doesNotMatch(initial, /Total assets/);
  // Collapsed print shows main heads only: line rows are not in the DOM,
  // and main-head rows stay visible under print media.
  await page.emulateMediaType("print");
  const printRows = await page.evaluate(() =>
    [...document.querySelectorAll("tbody tr")]
      .filter((row) => getComputedStyle(row).display !== "none")
      .map((row) => row.textContent.replace(/\s+/g, " ").trim()));
  assert.ok(printRows.some((row) => row.includes("ASSETS") && row.includes("Rs. 6,000")));
  assert.ok(!printRows.some((row) => row.includes("Repair balance due")));
  await page.emulateMediaType("screen");
  // Click ASSETS main head: consolidated lines appear, details still closed.
  await clickRowContaining("ASSETS");
  const linesShown = await page.evaluate(() => document.body.textContent);
  assert.match(linesShown, /Repair balance due/);
  assert.match(linesShown, /Total assets/);
  assert.doesNotMatch(linesShown, /Detail for repair_balance_due/);
  assert.doesNotMatch(linesShown, /Partner capital/);
  // Click the line: its ticket details appear.
  await clickRowContaining("Repair balance due");
  await page.waitForFunction(
    () => document.body.textContent.includes("Detail for repair_balance_due"),
    { timeout: 5000 }
  );
  const text = await page.evaluate(() => document.body.textContent);
  assert.match(text, /REP-1/);
  assert.match(text, /Detail total:/);
  // Click line again collapses details; click main head hides lines.
  await clickRowContaining("Repair balance due");
  const collapsed = await page.evaluate(() => document.body.textContent);
  assert.doesNotMatch(collapsed, /Detail for repair_balance_due/);
  await clickRowContaining("ASSETS");
  const headsOnly = await page.evaluate(() => document.body.textContent);
  assert.doesNotMatch(headsOnly, /Repair balance due/);
  assert.match(headsOnly, /ASSETS/);
});

test("keyboard Enter expands LIABILITIES then Sales tax; Expand all shows No details for empty head", async (t) => {
  if (!page) return t.skip(`No usable Chromium/Chrome: ${browserLaunchError?.message?.split("\n")[0] || "not found"}`);
  await page.evaluate(() => {
    const row = [...document.querySelectorAll("tr[role='button']")]
      .find((candidate) => candidate.textContent.includes("LIABILITIES"));
    row.focus();
  });
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => document.body.textContent.includes("Sales tax collected"),
    { timeout: 5000 }
  );
  await page.evaluate(() => {
    const row = [...document.querySelectorAll("tr[role='button']")]
      .find((candidate) => candidate.textContent.includes("Sales tax collected"));
    row.focus();
  });
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => document.body.textContent.includes("Detail for sales_tax_payable"),
    { timeout: 5000 }
  );
  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent.trim() === "Expand all").click();
  });
  await page.waitForFunction(
    () => document.body.textContent.includes("No details"),
    { timeout: 5000 }
  );
  const text = await page.evaluate(() => document.body.textContent);
  assert.match(text, /Detail for opening_balances_net/);
  assert.match(text, /Total assets/);
  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent.trim() === "Collapse all").click();
  });
  await sleep(150);
  const collapsed = await page.evaluate(() => document.body.textContent);
  // Collapse all returns to main heads only.
  assert.doesNotMatch(collapsed, /Detail for opening_balances_net/);
  assert.doesNotMatch(collapsed, /Repair balance due/);
  assert.doesNotMatch(collapsed, /Partner capital/);
  assert.match(collapsed, /ASSETS/);
  assert.match(collapsed, /LIABILITIES/);
  assert.match(collapsed, /EQUITY/);
  assert.match(collapsed, /Liabilities \+ Equity/);
});

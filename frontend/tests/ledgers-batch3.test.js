import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import reactPlugin from "@vitejs/plugin-react";

let vite;
let modules;
const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");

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
  modules = {
    panel: await vite.ssrLoadModule("/src/components/LedgerPanel.jsx"),
    ledgers: await vite.ssrLoadModule("/src/utils/ledgers.js")
  };
});

after(async () => {
  await vite?.close();
});

test("Batch 3 receivables panel renders due + advances sections, never netted", () => {
  const { ledgerById } = modules.ledgers;
  const html = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("receivables"),
    isStaff: false,
    sections: [
      {
        id: "accounts_receivable", label: "Accounts Receivable", previousBalance: 13000,
        rows: [
          { id: "adv-1", date: "2026-02-03", document: "PAY-1", description: "Advance Applied — Customer", debit: 0, credit: 2000, branchName: "Main", account: "cash" }
        ]
      },
      {
        id: "customer_advances", label: "Customer Advances", previousBalance: 3000,
        rows: [
          { id: "adv-2", date: "2026-02-03", document: "PAY-1", description: "Advance Applied — Customer", debit: 0, credit: 2000, branchName: "Main", account: "cash" }
        ]
      }
    ]
  }));
  assert.match(html, /Accounts Receivable/);
  assert.match(html, /Customer Advances/);
  assert.match(html, /Previous Balance/);
  assert.match(html, /Rs\. 11,000/);
  assert.match(html, /Rs\. 1,000/);
  assert.match(html, /Export CSV/);
  assert.doesNotMatch(html, /Search Party|Search Partner|Search Employee/);
});

test("Batch 3 dividend panel staff view carries no branch column", () => {
  const { ledgerById } = modules.ledgers;
  const html = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("dividend"),
    isStaff: true,
    sections: [{
      id: "dividend_payable", label: "Dividend Payable", previousBalance: 15500,
      rows: [{ id: "div-1", date: "2026-02-10", document: "DIV-1", description: "Dividend Paid — Partner A", debit: 0, credit: 3000, account: "bank_transfer" }]
    }]
  }));
  assert.match(html, /Rs\. 12,500/);
  assert.doesNotMatch(html, /<th>Branch<\/th>/);
});

test("Batch 3 wiring: receivable/payable/dividend are data ledgers, summary labels", () => {
  const panel = readFileSync(resolve(frontendRoot, "src/components/LedgerPanel.jsx"), "utf8");
  assert.match(panel, /"receivables", "payables", "dividend"/);
  assert.match(panel, /customerAdvanceBalance: "Customer Advances"/);
  assert.match(panel, /supplierAdvanceBalance: "Supplier Advances"/);
  assert.match(panel, /totalDeclared: "Total Declared"/);
  assert.match(panel, /totalDividendPaid: "Total Dividend Paid"/);
});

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

test("Batch 2 bank panel renders per-account sections with previous/closing", () => {
  const { ledgerById } = modules.ledgers;
  const html = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("bank"),
    isStaff: false,
    sections: [
      {
        id: "bank_transfer", label: "Bank", previousBalance: 50000,
        rows: [
          { id: "cap-1", date: "2026-01-05", document: "CAP-1", description: "Capital In — Partner", debit: 100000, credit: 0, branchName: "Main", account: "Bank" },
          { id: "pay-1", date: "2026-01-12", document: "PAY-1", description: "Payment Made — Supplier", debit: 0, credit: 20000, branchName: "Main", account: "Bank" }
        ]
      },
      {
        id: "mobile_wallet", label: "Mobile wallet", previousBalance: 0,
        rows: [{ id: "exp-1", date: "2026-01-20", document: "EXP-1", description: "Internet bill", debit: 0, credit: 700, branchName: "Main", account: "Mobile wallet" }]
      }
    ]
  }));
  assert.match(html, /Bank/);
  assert.match(html, /Mobile wallet/);
  assert.match(html, /Previous Balance/);
  assert.match(html, /Rs\. 130,000/);
  assert.match(html, /Rs\. -700/);
  assert.match(html, /Export CSV/);
  assert.doesNotMatch(html, /Search Party|Search Partner|Search Employee/);
});

test("Batch 2 cash panel staff view carries no branch column", () => {
  const { ledgerById } = modules.ledgers;
  const html = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("cash"),
    isStaff: true,
    sections: [{
      id: "cash", label: "Cash", previousBalance: 6000,
      rows: [{ id: "pay-9", date: "2026-02-03", document: "PAY-9", description: "Payment Received", debit: 1000, credit: 0, account: "Cash" }]
    }]
  }));
  assert.match(html, /Rs\. 7,000/);
  assert.doesNotMatch(html, /<th>Branch<\/th>/);
});

test("Batch 2 wiring: cash/bank are data ledgers without entity selector", () => {
  const panel = readFileSync(resolve(frontendRoot, "src/components/LedgerPanel.jsx"), "utf8");
  assert.match(panel, /DATA_LEDGERS = \[\.\.\.ENTITY_LEDGERS, "cash", "bank", "receivables", "payables", "dividend"\]/);
  assert.match(panel, /isEntityLedger && entityId/);
  assert.match(panel, /closingBalance: "Closing Balance"/);
  assert.match(panel, /totalIn: "Total In"/);
});

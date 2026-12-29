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

test("Batch 1 panel renders sections separately with previous and closing balances", () => {
  const { ledgerById } = modules.ledgers;
  const html = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("partner"),
    isStaff: false,
    sections: [
      {
        id: "capital", label: "Capital", previousBalance: 120000,
        rows: [{ id: "cap-1", date: "2026-02-01", document: "CAP-1", description: "Capital In", debit: 0, credit: 0, branchName: "Main", account: "bank_transfer" }]
      },
      {
        id: "current_profit", label: "Current Profit", previousBalance: 5000,
        rows: [{ id: "cur-1", date: "2026-02-01", document: "DEC-1", description: "Profit Allocated", debit: 30000, credit: 0, branchName: "Main" }]
      },
      {
        id: "dividend_payable", label: "Dividend Payable", previousBalance: 0,
        rows: [
          { id: "div-1", date: "2026-02-01", document: "DEC-1", description: "Dividend Declared", debit: 12000, credit: 0, branchName: "Main" },
          { id: "div-2", date: "2026-02-10", document: "DIV-1", description: "Dividend Paid", debit: 0, credit: 5000, branchName: "Main", account: "cash" }
        ]
      }
    ]
  }));
  assert.match(html, /Capital/);
  assert.match(html, /Current Profit/);
  assert.match(html, /Dividend Payable/);
  assert.match(html, /Previous Balance/);
  assert.match(html, /Rs\. 120,000/);
  assert.match(html, /Rs\. 35,000/);
  assert.match(html, /Rs\. 7,000/);
  assert.match(html, /Branch/);
  assert.match(html, /Account/);
  assert.match(html, /Export CSV/);
});

test("Batch 1 panel staff view carries no branch column", () => {
  const { ledgerById } = modules.ledgers;
  const html = renderToStaticMarkup(React.createElement(modules.panel.LedgerPanel, {
    ledger: ledgerById("employee"),
    isStaff: true,
    sections: [
      {
        id: "salary_payable", label: "Salary Payable", previousBalance: 0,
        rows: [{ id: "sal-1", date: "2026-02-28", document: "Salary 2026-02", description: "Salary Due", debit: 40000, credit: 0 }]
      },
      {
        id: "advance_receivable", label: "Advance Receivable", previousBalance: 10000,
        rows: [{ id: "adv-1", date: "2026-02-15", document: "Advance #2", description: "Advance Granted", debit: 7000, credit: 0 }]
      }
    ]
  }));
  assert.match(html, /Salary Payable/);
  assert.match(html, /Advance Receivable/);
  assert.match(html, /Rs\. 40,000/);
  assert.doesNotMatch(html, /<th>Branch<\/th>/);
});

test("Batch 1 wiring: data endpoint, entity selector, sectioned CSV", () => {
  const panel = readFileSync(resolve(frontendRoot, "src/components/LedgerPanel.jsx"), "utf8");
  const api = readFileSync(resolve(frontendRoot, "src/api.js"), "utf8");
  assert.match(api, /ledgerData:.*\/reports\/ledgers\/.*\/data/s);
  assert.match(panel, /api\.ledgerData\(ledger\.id/);
  assert.match(panel, /entityId/);
  assert.match(panel, /Search \{ENTITY_LABELS\[ledger\.id\]\}/);
  assert.match(panel, /section: section\.label/);
  assert.match(panel, /omitBranch: isStaff/);
  assert.match(panel, /ENTITY_LEDGERS = \["party", "partner", "employee"\]/);
});

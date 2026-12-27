import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Legacy payout Reverse button (owner-approved 27 Dec 2026): beside
// Resolve on each legacy row, confirmation naming voucher/partner/
// branch/amount with a mandatory reason (Esc = cancel via ConfirmModal),
// existing reversal API, reload + success message, errors in panel.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const panel = readFileSync(resolve(frontendRoot, "src/components/PartnerDividendsPanel.jsx"), "utf8");
const api = readFileSync(resolve(frontendRoot, "src/api.js"), "utf8");

test("Reverse button sits beside Resolve on legacy rows", () => {
  const resolveIdx = panel.indexOf("resolveLegacy(row)}>Resolve</button>");
  const reverseIdx = panel.indexOf("setLegacyReverseRow(row); }}>Reverse</button>");
  assert.ok(resolveIdx > -1, "Resolve button present");
  assert.ok(reverseIdx > resolveIdx, "Reverse button after Resolve in same action cell");
});

test("confirmation names voucher, partner, branch, amount; reason mandatory", () => {
  assert.match(panel, /title="Reverse legacy payout"/);
  assert.match(panel, /Reverse \{legacyReverseRow\.voucher_number\} — \{legacyReverseRow\.partner_name\}, \{legacyReverseRow\.branch_name\}, \{money\(legacyReverseRow\.amount\)\}/);
  assert.match(panel, /confirmDisabled=\{busy \|\| !legacyReverseReason\.trim\(\)\}/);
  assert.match(panel, /<span>Reason \*<\/span>/);
  // Esc = cancel comes from ConfirmModal's own Escape handler.
  const confirm = readFileSync(resolve(frontendRoot, "src/components/ConfirmModal.jsx"), "utf8");
  assert.match(confirm, /e\.key === "Escape"[\s\S]*?onCancelRef\.current\?\.\(\)/);
});

test("confirm calls existing reversal API, reloads, success/error in panel", () => {
  assert.match(panel, /await api\.reversePartnerTransaction\(row\.id, reason\)/);
  assert.match(panel, /setMessage\(`\$\{row\.voucher_number\} reversed\. Branch unblocked\.`\)/);
  assert.match(panel, /await reloadData\(\);/);
  assert.match(panel, /setError\(err\.message \|\| "Failed to reverse legacy payout"\)/);
  assert.match(api, /reversePartnerTransaction: \(txId, reason\) =>\s*\n?\s*request\(`\/partners\/transactions\/\$\{txId\}\/reverse`/);
});

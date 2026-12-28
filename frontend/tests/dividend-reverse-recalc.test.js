import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Dividend declaration reverse + recalculate (owner, 28 Dec 2026):
// an order was updated after declaration, so the declaration must be
// reversible even though a payment was recorded against it. Reverse
// used to be a browser prompt (message-style popup) and the server
// refused with "Reverse those dividend payments first."

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const panel = readFileSync(resolve(frontendRoot, "src/components/PartnerDividendsPanel.jsx"), "utf8");

test("declaration Reverse is a centred popup, never a browser prompt/message", () => {
  assert.doesNotMatch(panel, /window\.prompt/);
  assert.doesNotMatch(panel, /window\.confirm/);
  assert.doesNotMatch(panel, /window\.alert/);
  assert.match(panel, /title="Reverse dividend declaration"/);
  assert.match(panel, /confirmText=\{busy \? "Reversing\.\.\." : "Reverse payments and declaration"\}/);
});

test("popup names declaration, period, declared total and every payment", () => {
  assert.match(panel, /declarationReverse\.declaration\.declaration_number/);
  assert.match(panel, /declarationReverse\.declaration\.period_start/);
  assert.match(panel, /declarationReverse\.declaration\.period_end/);
  assert.match(panel, /money\(declarationReverse\.declaration\.total_declared\)/);
  assert.match(panel, /declarationReverse\.payments\.map\(\(payment\)/);
  assert.match(panel, /payment\.voucher_number/);
  assert.match(panel, /payment\.partner_name/);
  assert.match(panel, /money\(payment\.allocated_amount\)/);
  assert.match(panel, /accountLabel\(payment\.account \|\| payment\.payment_method\)/);
  assert.match(panel, /Payment already made — will be reversed first/);
  assert.match(panel, /dateLabel\(payment\.transaction_date\)/);
  assert.match(panel, /No dividend payments are recorded against this declaration\./);
  assert.match(panel, /also covers .* on another declaration, which becomes payable again/);
});

test("reason is mandatory, Esc cancels, error stays inside the popup", () => {
  assert.match(panel, /confirmDisabled=\{busy \|\| !declarationReverseReason\.trim\(\)\}/);
  assert.match(panel, /placeholder="Why is this declaration being reversed\? e\.g\. order updated, recalculate"/);
  assert.match(
    panel,
    /onCancel=\{\(\) => \{ if \(!busy\) \{ setDeclarationReverse\(null\); setDeclarationReverseReason\(""\); \} \}\}/
  );
  // ConfirmModal owns Escape = onCancel and focuses the reason field
  // without stealing focus while typing (confirm-modal-typing tests).
  assert.match(panel, /import \{ ConfirmModal \} from "\.\/ConfirmModal\.jsx";/);
});

test("opening Reverse loads payments from declaration detail first", () => {
  assert.match(panel, /async function openDeclarationReverse\(declaration\)/);
  assert.match(panel, /const detail = await api\.dividendDeclarationDetail\(declaration\.id\);/);
  assert.match(panel, /payments: Array\.isArray\(detail\.payments\) \? detail\.payments : \[\]/);
  assert.match(panel, /onClick=\{\(\) => openDeclarationReverse\(item\)\}/);
  assert.match(panel, /onClick=\{\(\) => openDeclarationReverse\(declarationDetail\.declaration\)\}/);
});

test("after reversal the period is set for recalculation and data reloads", () => {
  assert.match(panel, /const result = await api\.reverseDividendDeclaration\(declaration\.id, reason\);/);
  assert.match(panel, /setPeriodStart\(result\.periodStart\);/);
  assert.match(panel, /setPeriodEnd\(result\.periodEnd\);/);
  assert.match(panel, /is free — recalculate this period and declare again\./);
  assert.match(panel, /await reloadData\(\);/);
});

test("variance warning points at reverse-then-redeclare, not unchanged lines", () => {
  assert.match(panel, /Reverse this declaration \(payments reverse first\), then recalculate and declare again for the same period\./);
  assert.doesNotMatch(panel, /Saved declaration lines remain unchanged/);
});

test("history entries have per-entry Edit and Reverse when actionable", () => {
  assert.match(panel, /event\.can_reverse_edit && \(/);
  assert.match(panel, /openHistoryAction\("edit", event\)/);
  assert.match(panel, /openHistoryAction\("reverse", event\)/);
  assert.match(panel, />Edit<\/button>/);
  assert.match(panel, />Reverse<\/button>/);
  assert.match(panel, /<th className="no-print">Actions<\/th>/);
});

test("history Edit popup: corrected fields per type, same branch, reason mandatory", () => {
  assert.match(panel, /title=\{historyAction\?\.mode === "edit" \? "Edit dividend history entry" : "Reverse dividend history entry"\}/);
  assert.match(panel, /Corrected declared total \(PKR\) \*/);
  assert.match(panel, /Corrected amount \(PKR\) \*/);
  assert.match(panel, /Paid From \(Account\) \*/);
  assert.match(panel, /Corrected payment date \*/);
  assert.match(panel, /Corrected period start \*/);
  assert.match(panel, /Corrected adjustment amount \(PKR, \+ or −\) \*/);
  assert.match(panel, /corrected entry in the same branch/);
  assert.match(panel, /confirmDisabled=\{busy \|\| !historyReason\.trim\(\)\}/);
  assert.match(panel, /api\.editDividendHistoryEntry\(event\.id, reason, corrected\)/);
  assert.match(panel, /api\.reverseDividendHistoryEntry\(event\.id, reason\)/);
  assert.match(panel, /const corrected = \{ branchId: event\.branch_id \};/);
});

test("history filter includes legacy and adjustment entries", () => {
  assert.match(panel, /"legacy_resolved", "legacy_reversed", "payable_adjustment"/);
});

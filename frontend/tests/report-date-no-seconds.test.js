import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  formatReportDateTime,
  formatDateTimePK,
  isDateTimeString
} from "../src/utils/date.js";

// Owner directive 23 Dec 2026: Transaction Date in all reports shows
// date + hours:minutes only, never seconds — screen, print and CSV.

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), "utf8");
const reportFiles = {
  "ReportsPage.jsx": read("../src/pages/ReportsPage.jsx"),
  "PartnerDividendsPanel.jsx": read("../src/components/PartnerDividendsPanel.jsx"),
  "PartyLedgerModal.jsx": read("../src/components/PartyLedgerModal.jsx"),
  "PaymentDetailModal.jsx": read("../src/components/PaymentDetailModal.jsx"),
  "export.js": read("../src/utils/export.js"),
  "date.js": read("../src/utils/date.js")
};

const SECONDS_TIME = /\d{1,2}:\d{2}:\d{2}/;

test("shared formatter: datetime shows HH:MM only, no seconds", () => {
  for (const input of [
    "2026-12-23T00:55:41.000Z",
    "2026-12-23 05:55:41",
    new Date("2026-12-23T00:55:41Z")
  ]) {
    const out = formatReportDateTime(input);
    assert.match(out, /2026/);
    assert.match(out, /\d{1,2}:\d{2}\s?(AM|PM)/i, out);
    assert.doesNotMatch(out, SECONDS_TIME, out);
  }
});

test("shared formatter: date-only stays date-only, empty stays dash", () => {
  const out = formatReportDateTime("2026-12-23");
  assert.match(out, /2026/);
  assert.doesNotMatch(out, /\d{1,2}:\d{2}/, out);
  assert.equal(formatReportDateTime(null), "—");
  assert.equal(formatReportDateTime(""), "—");
});

test("formatDateTimePK ignores a seconds option", () => {
  const out = formatDateTimePK("2026-12-23T00:55:41Z", { second: "2-digit" });
  assert.doesNotMatch(out, SECONDS_TIME, out);
});

test("isDateTimeString recognises CSV datetime cells only", () => {
  assert.equal(isDateTimeString("2026-12-23 05:55:41"), true);
  assert.equal(isDateTimeString("2026-12-23T00:55:41.000Z"), true);
  assert.equal(isDateTimeString("2026-12-23"), false);
  assert.equal(isDateTimeString("INV-0894"), false);
  assert.equal(isDateTimeString(297300), false);
});

test("no report file formats a date with bare toLocaleString()", () => {
  for (const [name, src] of Object.entries(reportFiles)) {
    assert.doesNotMatch(
      src,
      /new Date\([^)]*\)\.toLocaleString\(\)/,
      `${name} still uses bare toLocaleString() on a date`
    );
    assert.doesNotMatch(src, /second:\s*["']2-digit["']/, `${name} requests seconds`);
  }
});

test("every report surface uses the shared formatter", () => {
  assert.match(reportFiles["ReportsPage.jsx"], /formatReportDateTime\(sale\.sale_date\)/);
  assert.match(reportFiles["ReportsPage.jsx"], /formatReportDateTime\(exp\.expense_date\)/);
  assert.match(reportFiles["ReportsPage.jsx"], /formatReportDateTime\(s\.payment_date\)/);
  assert.match(reportFiles["PartnerDividendsPanel.jsx"], /formatReportDateTime\(event\.created_at\)/);
  assert.match(reportFiles["PartyLedgerModal.jsx"], /formatReportDateTime\(row\.date\)/);
  assert.match(reportFiles["PaymentDetailModal.jsx"], /formatReportDateTime\(payment\.createdAt\)/);
  // CSV: exported-date header and datetime cells both go through it.
  assert.match(reportFiles["export.js"], /formatReportDateTime\(new Date\(\)\)/);
  assert.match(reportFiles["export.js"], /isDateTimeString\(val\)/);
});

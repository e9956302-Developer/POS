import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const layout = readFileSync(join(here, "../src/components/layouts/ClassicLayout.jsx"), "utf8");
const app = readFileSync(join(here, "../src/App.jsx"), "utf8");
const packagesCard = layout.slice(
  layout.indexOf('className="sidebar-packages-card"'),
  layout.indexOf('className="sidebar-footer-collapsed"')
);

test("side menu keeps Availing packages and package details", () => {
  assert.match(packagesCard, />Availing packages</);
  assert.match(packagesCard, /className="sidebar-package-name"/);
  assert.match(packagesCard, /\{pkg\.name\}/);
  assert.match(packagesCard, /pkg\.branchCount > 1/);
});

test("side menu package area does not render the Active badge", () => {
  assert.match(
    packagesCard,
    /pkg\.statusLabel && pkg\.statusLabel !== "Active" && \(/
  );
  assert.doesNotMatch(packagesCard, />\s*Active\s*</);
});

test("non-Active package status labels remain available", () => {
  for (const label of ["Master", "Trial", "Grace", "Expired"]) {
    assert.match(app, new RegExp(`statusLabel = "${label}"|statusLabel: "${label}"`));
  }
  assert.match(app, /statusLabel = `\$\{b\.days_left\}d left`/);
});

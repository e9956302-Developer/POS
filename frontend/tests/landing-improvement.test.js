import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const landing = readFileSync(join(here, "../src/pages/LandingPage.jsx"), "utf8");
const css = readFileSync(join(here, "../src/styles.css"), "utf8");
test("modules are grouped counter stock money owner control", () => {
  for (const label of ["Counter (5)", "Stock (4)", "Money (4)", "Owner control (5)"]) assert.match(landing, new RegExp(label.replace(/[()]/g, "\\$&")));
  assert.equal((landing.match(/category: "counter"/g) || []).length, 5);
  assert.equal((landing.match(/category: "owner"/g) || []).length, 5);
});
test("hero counter animation is once, observed and reduced-motion safe", () => {
  assert.match(landing, /IntersectionObserver/);
  assert.match(landing, /hero-scan-line/);
  assert.match(css, /@keyframes hero-scan/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{[^}]*hero-scan-line/);
  assert.doesNotMatch(css.slice(css.indexOf("Landing improvement")), /animation:[^;]*infinite/);
});
test("onboarding, data safety and FAQ present, claims absent", () => {
  assert.match(landing, /Starting a shop/);
  assert.match(landing, /Opening stock and khata/);
  assert.match(landing, /audit log/);
  assert.doesNotMatch(landing, /Pakistan'?s #1|500\+|bank-grade|24\/7|guarantee/i);
});
test("videos are lazy and labelled", () => {
  assert.match(landing, /preload="none"/);
  assert.match(landing, /loading="lazy"/);
  assert.match(landing, /aria-label=\{activeVideo\.description\}/);
});

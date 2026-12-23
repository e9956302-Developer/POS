import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Emerald Light / Dark Day-Night toggle. Browser acceptance needs a signed-in
// portal (Mirza and sons); these static checks lock the contract meanwhile.
const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, p), "utf8");

test("Day/Night switch: one button, switch semantics, slow slide, reduced motion", () => {
  const src = read("../src/components/DayNightSwitch.jsx");
  assert.match(src, /role="switch"/);
  assert.match(src, /aria-checked/);
  assert.match(src, /Switch to dark theme/);
  assert.match(src, /Switch to light theme/);
  assert.doesNotMatch(src, />Day</);
  assert.doesNotMatch(src, />Night</);
  assert.doesNotMatch(src, />AUTO</);
  const css = read("../src/styles.css");
  assert.match(css, /--theme-transition:\s*700ms/);
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(css, /transition:\s*all/);
});

test("only Emerald Light and Dark themes exist", () => {
  const theme = read("../src/utils/theme.js");
  assert.match(theme, /emerald/);
  assert.match(theme, /dark/);
  const css = read("../src/styles.css");
  assert.doesNotMatch(css, /\[data-theme="(cobalt|crimson|high-contrast|day|night)"\]/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const css = fs.readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

function block(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `missing ${selector}`);
  return match[1];
}
function lum(hex) {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("menu colours use theme tokens, active has indicator, no hardcoded white nav", () => {
  const nav = css.slice(css.indexOf(".nav-list {"), css.indexOf("/* Admin Sub-Page Navigation Tabs */"));
  assert.doesNotMatch(nav, /rgba\(255, 255, 255|color: #fff/);
  assert.match(block(".nav-item:hover"), /--sidebar-hover-bg/);
  assert.match(block(".nav-item.active"), /inset 3px 0 0 var\(--sidebar-active-indicator\)/);
  assert.match(block(".sub-nav-item"), /--sidebar-sub-text/);
  assert.match(css, /--sidebar-bg: #d9ede8/);
});

test("button hierarchy: one teal primary, status subtle, danger destructive", () => {
  assert.match(block(".primary-btn"), /background: var\(--primary\)/);
  assert.match(block(".landing-btn-primary"), /background: var\(--primary\)/);
  assert.match(block(".hero-btn-cta.primary"), /background: var\(--primary\)/);
  assert.match(block(".btn-success"), /--positive-bg/);
  assert.match(block(".btn-warning"), /--warning-bg/);
  assert.doesNotMatch(css, /background: var\(--surface-strong\);\s*\n\s*color: #fff/);
});

test("landing Teal Fresh is tinted, not whitish; deep teal dark keeps depth", () => {
  for (const token of ["--landing-paper: #e6f4f1", "--landing-tint: #d9ede8", "--landing-tint-strong: #c4e2da", "--landing-hero: #def0eb", "--landing-paper: #0a1f1d", "--landing-tint-strong: #143832", "--accent-bright: #14b8a6", "--accent-bright: #2dd4bf"]) {
    assert.ok(css.includes(token), token);
  }
  assert.match(css, /\.landing-hero\{background:var\(--landing-hero\)/);
  assert.match(css, /\.modules-section\{background:var\(--landing-paper\)\}/);
  assert.match(css, /\.onboarding-section\{background:var\(--landing-tint\)\}/);
  assert.match(css, /\.hero-counter\{background:var\(--landing-counter\)/);
  assert.doesNotMatch(css.slice(css.indexOf("/* Buttons/menus colour fix")), /gradient|box-shadow: 0 0/);
});

test("contrast: menu and landing text pass 4.5:1 both themes", () => {
  const pairs = [
    ["#12332e", "#d9ede8"], ["#2c4f49", "#d9ede8"], ["#0b4f4a", "#bfe3da"],
    ["#ffffff", "#0f766e"], ["#3f5f59", "#e6f4f1"],
    ["#e6f4f1", "#0c2622"], ["#bfe0d8", "#0c2622"], ["#5eead4", "#17453d"],
    ["#04211d", "#2dd4bf"], ["#a9c6bf", "#0f2b27"],
  ];
  for (const [fg, bg] of pairs) assert.ok(contrast(fg, bg) >= 4.5, `${fg} on ${bg} = ${contrast(fg, bg).toFixed(2)}`);
  assert.ok(contrast("#3a5a54", "#d9ede8") >= 3, "light nav icon");
  assert.ok(contrast("#0f766e", "#bfe3da") >= 3, "light active indicator");
});

test("Teal Fresh animated layer lightened: no floating/reveal, portal accents, reduced motion", () => {
  // Landing lightening 24 Dec 2026: floating shapes + scroll-reveal removed
  // (repaint-heavy); landing motion is hero counter + jelly menu only.
  assert.doesNotMatch(css, /@keyframes teal-float/);
  assert.doesNotMatch(css, /animation-timeline:view\(\)/);
  assert.doesNotMatch(css, /@keyframes teal-reveal/);
  assert.match(css, /\.top-navbar::after/);
  assert.match(css, /@keyframes teal-accent-sweep/);
  assert.match(css, /\.stat-card:hover/);
  const reduced = css.slice(css.indexOf("Teal Fresh animated layer"), css.indexOf("Jelly menu containment"));
  assert.match(reduced, /animation:none!important/);
  assert.match(reduced, /transform:none/);
  assert.doesNotMatch(css.slice(css.indexOf("Teal Fresh animated layer")), /gradient|transition:\s*all/);
});

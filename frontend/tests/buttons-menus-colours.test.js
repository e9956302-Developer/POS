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
  assert.match(css, /--sidebar-bg: #e9f0e8/);
});

test("button hierarchy: one emerald primary, status subtle, danger destructive", () => {
  assert.match(block(".primary-btn"), /background: var\(--primary\)/);
  assert.match(block(".landing-btn-primary"), /background: var\(--primary\)/);
  assert.match(block(".hero-btn-cta.primary"), /background: var\(--primary\)/);
  assert.match(block(".btn-success"), /--positive-bg/);
  assert.match(block(".btn-warning"), /--warning-bg/);
  assert.doesNotMatch(css, /background: var\(--surface-strong\);\s*\n\s*color: #fff/);
});

test("landing Emerald Light is tinted paper, not whitish; dark keeps depth", () => {
  for (const token of ["--landing-paper: #f5f1e5", "--landing-tint: #e9f0e6", "--landing-tint-strong: #dbe9db", "--landing-hero: #edf2e6", "--landing-paper: #111713", "--landing-tint-strong: #1c2b21"]) {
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
    ["#17211b", "#e9f0e8"], ["#354c3f", "#e9f0e8"], ["#115e59", "#cfe5d4"],
    ["#ffffff", "#0f766e"], ["#526257", "#e9f0e6"],
    ["#e8ede9", "#0d1510"], ["#c3d2c7", "#0d1510"], ["#6ee7b7", "#1e3a2b"],
    ["#06231a", "#34d399"], ["#a7b3aa", "#162019"],
  ];
  for (const [fg, bg] of pairs) assert.ok(contrast(fg, bg) >= 4.5, `${fg} on ${bg} = ${contrast(fg, bg).toFixed(2)}`);
  assert.ok(contrast("#42564a", "#e9f0e8") >= 3, "light nav icon");
  assert.ok(contrast("#0f766e", "#cfe5d4") >= 3, "light active indicator");
});

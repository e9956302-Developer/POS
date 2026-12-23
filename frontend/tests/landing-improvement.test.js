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
  assert.match(landing, /Starting a business/);
  assert.match(landing, /Opening stock and khata/);
  assert.match(landing, /audit log/);
  assert.doesNotMatch(landing, /Pakistan'?s #1|500\+|bank-grade|24\/7|guarantee/i);
});
test("new product video is lazy, poster-first and labelled", () => {
  assert.match(landing, /preload="none"/);
  assert.match(landing, /loading="lazy"/);
  assert.match(landing, /poster="\/videos\/digitalmarkaz360_product_video_poster\.webp"/);
  assert.match(landing, /digitalmarkaz360_product_video\.webm/);
  assert.match(landing, /digitalmarkaz360_product_video\.mp4/);
  assert.match(landing, /aria-label="DigitalMarkaz360 product video/);
});

test("compact landing is broader than mobile shops and sections are in order", () => {
  assert.match(landing, /landing-compact/);
  assert.match(landing, /shops, traders and growing businesses/);
  assert.doesNotMatch(landing, /Built for phone shops|for mobile shops|mobile phone shops/i);
  const order = ['id="pos-demo"', 'id="video-tour"', 'id="modules"', 'id="start"', 'id="features"', 'id="faq"', 'id="pricing"'];
  const positions = order.map((marker) => landing.indexOf(marker));
  assert.ok(positions.every((pos) => pos >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.match(css, /\.landing-compact \.landing-nav\{position:sticky/);
  assert.match(css, /\.compact-module-groups\{display:grid/);
});
test("hero copy is the approved broader-business text in two paragraphs", () => {
  const copy = landing.replace(/\s+/g, " ");
  assert.match(copy, /<h1 className="hero-title">Poora Karobar, Ek Markaz<\/h1>/);
  assert.ok(copy.includes("Run your whole business from one place — billing, stock, customer and supplier ledgers, expenses, staff and profit reports, recorded accurately at the counter and clear for the owner."));
  assert.ok(copy.includes("Track every item by barcode, SKU or IMEI, know what sold and what remains, see who owes you and whom you owe, manage repairs and returns, control branches and staff access, and share partner profit from real figures — not registers, not guesswork."));
  assert.equal((landing.match(/className="hero-description/g) || []).length, 2);
  assert.doesNotMatch(copy, /partner accounts for mobile shops, recorded at the counter in one system/);
  assert.match(css, /\.hero-copy \.hero-description-secondary\{[^}]*font-size:1rem/);
});
test("header menu is a slider: pill moves on hover, focus and active section", () => {
  assert.match(landing, /landing-nav-slider-menu/);
  assert.match(landing, /landing-nav-slider/);
  assert.match(landing, /onMouseEnter=\{\(\) => setHighlightedNav\(href\)\}/);
  assert.match(landing, /onFocus=\{\(\) => setHighlightedNav\(href\)\}/);
  assert.match(landing, /aria-current=\{activeNav === href/);
  assert.match(landing, /rootMargin: "-30% 0px -55% 0px"/);
  assert.match(css, /\.landing-nav-slider\{[^}]*transition:transform \.32s/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.landing-compact \.landing-nav-slider\{transition:none!important\}\}/);
  assert.match(css, /\.landing-mobile-dropdown a\.active\{/);
  assert.match(css, /\.landing-nav-slider-menu a:focus-visible\{outline:2px solid/);
});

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
  assert.doesNotMatch(css.slice(css.indexOf("Landing improvement"), css.indexOf("Teal Fresh animated layer")), /animation:[^;]*infinite/);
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
test("header menu is a slow contained jelly pill: whole menu hover, scroll-spy, clamp bounds", () => {
  assert.match(landing, /landing-nav-slider-menu/);
  assert.match(landing, /landing-nav-slider/);
  // Whole menu hoverable: mouse anywhere in the menu maps to nearest link,
  // links flex to fill the menu with no dead gaps.
  assert.match(landing, /onMouseMove=\{\(event\) => \{/);
  assert.match(landing, /nearestDistance/);
  assert.match(landing, /onMouseEnter=\{\(\) => setHighlightedNav\(href\)\}/);
  assert.match(landing, /onFocus=\{\(\) => setHighlightedNav\(href\)\}/);
  assert.match(landing, /onMouseLeave=\{\(\) => setHighlightedNav\(null\)\}/);
  assert.match(css, /\.landing-nav-slider-menu a\{flex:1 1 auto;text-align:center\}/);
  // Scroll-spy highlights the section in view; click highlights and locks
  // the spy briefly so intermediate sections do not steal it.
  assert.match(landing, /aria-current=\{activeNav === href/);
  assert.match(landing, /section\.offsetTop <= marker/);
  assert.match(landing, /addEventListener\("scroll", onScroll, \{ passive: true \}\)/);
  assert.match(landing, /navClickLockRef\.current = Date\.now\(\) \+ 1200/);
  assert.match(landing, /activeNav === href \? "is-active"/);
  assert.match(css, /\.landing-nav-slider-menu a\.is-active\{/);
  // WAAPI jelly: constant travel slower than the mouse, 700ms wobble tail.
  assert.match(landing, /slider\.animate\(/);
  assert.match(landing, /const travelMs = Math\.max\(1200, distance \* 6\);/);
  assert.match(landing, /const totalMs = travelMs \+ 700;/);
  assert.match(landing, /const stretchOffset = \(travelMs \* 0\.55\) \/ totalMs;/);
  assert.match(landing, /const arrivalOffset = travelMs \/ totalMs;/);
  // Containment: every frame clamped inside menu bounds, menu clips the
  // pill, stretch capped small and never spans origin-to-target.
  assert.match(landing, /const clampFrame = \(left, width\) => \{/);
  assert.match(landing, /Math\.min\(width, menuWidth - inset \* 2\)/);
  assert.match(landing, /Math\.max\(inset, Math\.min\(left, menuWidth - inset - clampedWidth\)\)/);
  assert.match(landing, /const stretchExtra = Math\.min\(18, distance \* 0\.18\);/);
  assert.doesNotMatch(landing, /stretchWidth = distance \+/);
  assert.match(css, /\.landing-nav-slider-menu\{overflow:hidden;gap:0\}/);
  assert.match(css, /\.landing-nav-slider\{max-width:calc\(100% - \.5rem\)\}/);
  // Small squash/wobble only, settling exact on the target item.
  assert.match(landing, /scale\(1, 0\.96\) skewX\(\$\{-direction \* 1\}deg\)/);
  assert.match(landing, /scale\(0\.99, 1\.03\)/);
  assert.match(landing, /target\.left - direction \* 1\.5/);
  assert.doesNotMatch(landing, /scale\(1\.04, 0\.95\)|direction \* 4/);
  assert.match(landing, /fill: "forwards"/);
  // Rapid hover retargets from the current computed position, clamped.
  assert.match(landing, /window\.getComputedStyle\(slider\)/);
  assert.match(landing, /navAnimationRef\.current\.cancel\(\)/);
  // Reduced motion places instantly; no plain 320ms CSS slider remains.
  assert.match(landing, /matchMedia\("\(prefers-reduced-motion: reduce\)"\)\.matches/);
  assert.doesNotMatch(css, /\.landing-nav-slider\{[^}]*transition:transform \.32s/);
  assert.match(css, /\.landing-nav-slider\{[^}]*will-change:left,width,transform/);
  // Mobile keeps a simple active row, no slider; focus stays visible.
  assert.match(css, /\.landing-mobile-dropdown a\.active\{/);
  assert.match(css, /\.landing-nav-slider-menu a:focus-visible\{outline:2px solid/);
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

test("modules: names only normally, wide feature popup on hover focus tap, one open", () => {
  // Normal state renders name buttons only; description/features live in popup.
  assert.match(landing, /className="module-name-btn"/);
  assert.match(landing, /aria-expanded=\{isOpen\}/);
  assert.match(landing, /aria-controls=\{popupId\}/);
  assert.doesNotMatch(landing, /<small>\{mod\.desc\}<\/small>/);
  // Hover, keyboard focus and tap all open; leave, blur and Esc close.
  assert.match(landing, /onMouseEnter=\{\(\) => setOpenModule\(mod\.title\)\}/);
  assert.match(landing, /onMouseLeave=\{\(\) => setOpenModule/);
  assert.match(landing, /onFocus=\{\(\) => setOpenModule\(mod\.title\)\}/);
  assert.match(landing, /event\.key === "Escape"/);
  assert.match(landing, /matchMedia\("\(hover: none\)"\)/);
  // One open at a time: single openModule state.
  assert.match(landing, /const \[openModule, setOpenModule\] = useState\(null\)/);
  assert.match(landing, /const isOpen = openModule === mod\.title/);
  // Popup shows description plus full feature list, wide overlay, no jump.
  assert.match(landing, /className="module-popup"/);
  assert.match(landing, /mod\.features\.map/);
  assert.match(css, /\.module-popup\{position:absolute/);
  assert.match(css, /width:min\(22rem,calc\(100vw - 3rem\)\)/);
  assert.match(css, /nth-child\(4\) \.module-popup\{left:auto;right:0\}/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.landing-compact \.module-popup\{animation:none!important\}/);
  // All four groups complete with features on every module.
  for (const label of ["Counter (5)", "Stock (4)", "Money (4)", "Owner control (5)"]) {
    assert.ok(landing.includes(label), label);
  }
  assert.equal((landing.match(/features: \[/g) || []).length, 18);
});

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
  const order = ['id="pos-demo"', 'id="video-tour"', 'id="modules"', 'id="start"', 'id="features"', 'id="pricing"', 'id="contact"', 'id="faq"'];
  const positions = order.map((marker) => landing.indexOf(marker));
  assert.ok(positions.every((pos) => pos >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.match(css, /\.landing-compact \.landing-nav\{position:sticky/);
  assert.match(css, /\.module-boxes\{display:grid/);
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
  const order = ['id="pos-demo"', 'id="video-tour"', 'id="modules"', 'id="start"', 'id="features"', 'id="pricing"', 'id="contact"', 'id="faq"'];
  const positions = order.map((marker) => landing.indexOf(marker));
  assert.ok(positions.every((pos) => pos >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.match(css, /\.landing-compact \.landing-nav\{position:sticky/);
  assert.match(css, /\.module-boxes\{display:grid/);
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

test("modules: shrink-title boxes with bg images, sub-modules inside, one open", () => {
  // Four main boxes, each with its generated background image, lazy loaded.
  for (const img of ["/module-counter.webp", "/module-stock.webp", "/module-money.webp", "/module-owner.webp"]) {
    assert.ok(landing.includes(`image: "${img}"`), img);
  }
  assert.match(landing, /className="module-box-bg"[\s\S]*?loading="lazy"[\s\S]*?decoding="async"/);
  assert.match(landing, /className="module-box-title"/);
  assert.match(landing, /aria-expanded=\{isOpen\}/);
  assert.match(landing, /aria-controls=\{subsId\}/);
  // Hover, keyboard focus and tap all open; leave, blur and Esc close.
  assert.match(landing, /onMouseEnter=\{\(\) => setOpenModuleGroup\(group\.key\)\}/);
  assert.match(landing, /onMouseLeave=\{\(\) => setOpenModuleGroup/);
  assert.match(landing, /onFocus=\{\(\) => setOpenModuleGroup\(group\.key\)\}/);
  assert.match(landing, /event\.key === "Escape"/);
  assert.match(landing, /matchMedia\("\(hover: none\)"\)/);
  // One open at a time: single openModuleGroup state.
  assert.match(landing, /const \[openModuleGroup, setOpenModuleGroup\] = useState\(null\)/);
  assert.match(landing, /const isOpen = openModuleGroup === group\.key/);
  // Sub-modules inside: short point-wise bullets only, no descriptions, staggered.
  assert.match(landing, /className="module-subs"/);
  assert.match(landing, /className="module-sub"/);
  assert.match(landing, /"--sub-index": index/);
  assert.match(landing, /mod\.features\.map/);
  const moduleGroups = landing.slice(landing.indexOf("const MODULE_GROUPS"), landing.indexOf("const COMPARISON_ROWS"));
  assert.equal((moduleGroups.match(/features: \[/g) || []).length, 18);
  for (const label of ["Counter (5)", "Stock (4)", "Money (4)", "Owner control (5)"]) {
    assert.ok(landing.includes(label), label);
  }
  // Big name centre normally, shrinks top-left slow/smooth when open.
  assert.match(css, /\.module-box-title\{position:absolute;left:50%;top:50%;transform:translate\(-50%,-50%\);[^}]*font-size:clamp\(2rem,4\.5vw,3rem\)/);
  assert.match(css, /\.module-box\.is-open \.module-box-title\{left:\.65rem;top:\.65rem;transform:translate\(0,0\);font-size:1\.15rem\}/);
  assert.match(css, /transition:left \.85s cubic-bezier/);
  assert.match(css, /\.module-box\.is-open \.module-sub\{opacity:1;transform:none;transition-delay:calc\(\.15s \+ var\(--sub-index,0\)\*\.12s\)\}/);
  // Flat overlay for contrast, no gradient, no blur in module boxes.
  assert.match(css, /\.module-box-overlay\{[^}]*background:rgba\(8,47,43,\.45\)/);
  assert.match(css, /\.module-box\.is-open \.module-box-overlay\{background:rgba\(8,47,43,\.72\)\}/);
  const moduleCss = css.slice(css.indexOf("Landing modules shrink-title"), css.indexOf("Landing lightening: lazy portal"));
  assert.doesNotMatch(moduleCss, /gradient|blur\(/);
  // Reduced motion instant, mobile single column.
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.landing-compact \.module-box-bg/);
  assert.match(css, /@media \(max-width:56rem\)\{\.landing-compact \.module-boxes\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test("module boxes keep same size on hover, menu sticky and hoverable while scrolling", () => {
  // Fixed box height open or closed: no grid expansion, no layout shift.
  assert.match(css, /\.module-box\{[^}]*height:clamp\(21rem,60vh,22rem\)/);
  assert.doesNotMatch(css, /\.module-box\{[^}]*min-height:16rem/);
  assert.match(css, /\.module-boxes\{[^}]*align-items:stretch\}/);
  const moduleCss = css.slice(css.indexOf("Landing modules shrink-title"), css.indexOf("Landing lightening: lazy portal"));
  assert.doesNotMatch(moduleCss, /grid-template-rows/);
  // Sub-modules fit inside the fixed box, compact internal scroll only.
  assert.match(css, /\.module-subs\{position:absolute;[^}]*top:2\.9rem;left:\.65rem;right:\.65rem;bottom:\.6rem/);
  assert.match(css, /\.module-subs-inner\{height:100%;overflow-y:auto/);
  assert.match(css, /\.module-subs-inner>ul\{[^}]*grid-template-columns:minmax\(0,1fr\);grid-auto-rows:1fr/);
  assert.match(css, /@media \(max-width:56rem\)\{[\s\S]*?\.landing-compact \.module-box\{height:clamp\(24rem,78vh,26rem\)\}/);
  // Menu stays visible and hoverable while scrolling: sticky header above
  // content, and no overflow-x:hidden scroll container breaking sticky.
  assert.match(css, /\.landing-compact \.landing-nav\{position:sticky;top:0;z-index:1000/);
  assert.match(css, /body \{[^}]*overflow-x: clip;/);
  assert.match(css, /\.landing-page-root \{[^}]*overflow-x: clip;/);
  // Jelly contained + scroll-spy + click highlight unchanged.
  assert.match(landing, /const clampFrame = \(left, width\) => \{/);
  assert.match(landing, /addEventListener\("scroll", onScroll, \{ passive: true \}\)/);
  assert.match(landing, /onMouseMove=\{\(event\) => \{/);
});

test("starting steps highlight sequentially, auto-loop while watched, reduced motion", () => {
  // Existing content preserved, in order.
  for (const title of ["Company and branch", "Staff and roles", "Opening stock and khata", "Counter work"]) {
    assert.match(landing, new RegExp(title));
  }
  assert.match(landing, /const START_STEPS = \[/);
  // Sequential phase with all-done hold, then loop restarts.
  assert.match(landing, /setStartPhase\(\(phase\) => \(phase \+ 1\) % \(START_STEPS\.length \+ 1\)\)/);
  assert.match(landing, /startAllDone \|\| index < startPhase/);
  assert.match(landing, /aria-current=\{index === startCurrent \? "step" : undefined\}/);
  // Progress line fills to the current step, full when all done.
  assert.match(landing, /"--start-progress": `\$\{startProgress\}%`/);
  assert.match(css, /\.onboarding-fill\{[^}]*width:var\(--start-progress,0%\)/);
  assert.match(css, /\.onboarding-step\.is-current \.onboarding-step-num\{[^}]*background:var\(--primary\)/);
  // Auto-loop while visible, including while the cursor rests over
  // the section: hover/focus must never pause it (scrolling the
  // section under a stationary cursor froze the loop, 24 Dec 2026).
  // Pause only off-screen or hidden tab.
  assert.match(landing, /startSectionRef/);
  assert.match(landing, /if \(!startInView \|\| startReducedMotion \|\| startTabHidden\) return undefined;/);
  assert.doesNotMatch(landing, /startPaused/);
  assert.match(landing, /\{ threshold: 0\.15 \}/);
  assert.match(landing, /visibilitychange/);
  // Reduced motion: all steps highlighted, no loop, no transitions.
  assert.match(landing, /const startAllDone = startReducedMotion \|\| startPhase >= START_STEPS\.length;/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\s*\.landing-compact \.onboarding-step/);
  // Mobile vertical track.
  assert.match(css, /@media \(max-width:56rem\)\{\s*\.landing-compact \.onboarding-track\{left:2\.225rem/);
  assert.match(css, /\.onboarding-fill\{width:100%;height:var\(--start-progress,0%\)/);
  const startCss = css.slice(css.indexOf("Starting a business step highlight"));
  assert.doesNotMatch(startCss, /gradient|blur\(/);
});

test("removed data-safety sentence leaves no replacement or dead spacing", () => {
  assert.doesNotMatch(landing, /Each company stays separate from other companies\. Staff see only what their role allows/);
  assert.doesNotMatch(landing, /data-safety-line/);
  assert.doesNotMatch(css, /data-safety-line/);
});

test("module boxes smaller, all equal, point-wise text only", () => {
  // Smaller than the previous 27-32rem boxes, one fixed height for all four.
  assert.match(css, /\.module-box\{[^}]*height:clamp\(21rem,60vh,22rem\)/);
  assert.doesNotMatch(css, /\.module-box\{[^}]*height:clamp\(27rem/);
  // No long descriptions: no desc fields, no group line, no desc paragraph.
  assert.doesNotMatch(landing, /desc: "/);
  assert.doesNotMatch(landing, /module-box-line|group\.line|mod\.desc/);
  assert.doesNotMatch(css, /module-box-line|module-sub>p/);
  // All 18 sub-modules, exactly two short points each.
  const moduleGroups = landing.slice(landing.indexOf("const MODULE_GROUPS"), landing.indexOf("const COMPARISON_ROWS"));
  const featureLists = [...moduleGroups.matchAll(/features: \[([^\]]*)\]/g)];
  assert.equal(featureLists.length, 18);
  for (const [, list] of featureLists) {
    const points = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.equal(points.length, 2, list);
    for (const point of points) assert.ok(point.length <= 34, point);
  }
  // Point-wise rows: title left, points right, rows share the box equally.
  assert.match(css, /\.module-sub\{display:flex;align-items:center/);
  assert.match(css, /\.module-sub>strong\{flex:0 0 38%/);
  assert.match(css, /grid-auto-rows:1fr/);
});

test("every landing section heading and subtext is centred on the page", () => {
  assert.match(css, /\.landing-compact \.section-header\{margin:0 auto 1\.5rem;max-width:44rem;text-align:center;display:flex;flex-direction:column;align-items:center\}/);
  // Heading own line centre, subtext next line centre below it.
  assert.match(css, /\.landing-compact \.section-header \.section-title,\.landing-compact \.section-header \.section-subtitle\{display:block;width:100%;text-align:center;margin-left:auto;margin-right:auto\}/);
  assert.match(css, /\.compact-contact \.section-title,\.compact-contact \.section-subtitle\{display:block;width:100%;text-align:center/);
  // Video and FAQ headers span the full section width above their content,
  // not a side column, so the heading sits at the centre of the page.
  assert.match(css, /\.compact-video-layout\{display:grid;grid-template-columns:minmax\(0,1fr\);[^}]*justify-items:center\}/);
  assert.match(css, /\.compact-faq-layout\{display:grid;grid-template-columns:minmax\(0,1fr\);[^}]*justify-items:center\}/);
  assert.match(css, /\.compact-contact\{max-width:44rem;margin:0 auto;display:flex;flex-direction:column;[^}]*text-align:center;/);
  // All eight section headings (Pricing plans + Contact added by owner 24 Dec 2026) use the centred header/title classes.
  // Modules subtitle removed by owner 24 Dec 2026, no replacement.
  assert.equal((landing.match(/className="section-title"/g) || []).length, 8);
  assert.equal((landing.match(/className="section-subtitle"/g) || []).length, 7);
  assert.doesNotMatch(landing, /Eighteen modules in four groups, for the counter and for the owner\./);
  // Hero and module-box titles are not section headings and stay as designed.
  assert.match(landing, /<h1 className="hero-title">/);
  assert.doesNotMatch(css, /\.hero-title\{[^}]*text-align:center/);
});

test("comparison redesign: ours centre bigger dark teal, sides smaller, mobile ours first", () => {
  assert.match(landing, /comparison-cards/);
  assert.match(landing, /comparison-badge">DigitalMarkaz360/);
  assert.match(landing, /Poora Karobar, Ek Markaz/);
  assert.match(landing, /Paper register/);
  assert.match(landing, /Generic POS/);
  assert.doesNotMatch(landing, /comparison-table/);
  // Centre column wider, dark teal prominent, badge pill.
  assert.match(css, /\.comparison-cards\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,1\.3fr\) minmax\(0,1fr\)/);
  assert.match(css, /\.comparison-ours\{[^}]*background:#0a3d37[^}]*border:0\.1875rem solid #2dd4bf/);
  assert.match(css, /\.comparison-badge\{[^}]*background:#2dd4bf/);
  assert.match(css, /\.comparison-side\{opacity:\.85/);
  // Mobile: single column, ours first.
  assert.match(css, /@media \(max-width:56rem\)\{\.comparison-cards\{grid-template-columns:minmax\(0,1fr\)\}\.comparison-ours\{order:-1/);
  // Point-wise checks/crosses from the same truthful rows, no new claims.
  assert.match(landing, /<Check size=\{16\}/);
  assert.equal((landing.match(/<X size=\{15\}/g) || []).length, 2);
});

test("see it working: video left, bullets right pop ticked sequentially", () => {
  for (const point of [
    "Scan IMEI / barcode and bill at counter",
    "Stock, branches and reports in one view",
    "Khata, dues and payments clear",
    "Repairs, returns and partner shares",
    "Branches, staff access and Day/Night",
  ]) assert.ok(landing.includes(point), point);
  assert.match(landing, /const VIDEO_POINTS = \[/);
  // Video before bullets in DOM (left on desktop, top on mobile).
  assert.ok(landing.indexOf('className="compact-video-frame"') < landing.indexOf('className="video-points"'));
  assert.match(css, /\.video-points-layout\{display:grid;grid-template-columns:minmax\(0,1\.35fr\) minmax\(0,1fr\)/);
  assert.match(css, /@media \(max-width:56rem\)\{\s*\.landing-compact \.video-points-layout\{grid-template-columns:minmax\(0,1fr\)\}/);
  // Sequential popup: current popped+ticked, done ticked normal, next dim.
  assert.match(landing, /setVideoPhase\(\(phase\) => \(phase \+ 1\) % \(VIDEO_POINTS\.length \+ 1\)\)/);
  assert.match(landing, /videoAllDone \|\| index < videoPhase/);
  assert.match(css, /\.video-point\.is-current\{opacity:1;transform:translateY\(-\.25rem\) scale\(1\.03\)/);
  assert.match(css, /\.video-point\.is-current \.video-point-tick\{background:var\(--primary\)/);
  assert.match(css, /\.video-point\.is-done\{opacity:\.92;transform:none/);
  assert.match(css, /\.video-point\.is-done \.video-point-tick\{background:var\(--primary\)/);
  // Visible only, no hover pause, reduced motion all ticked.
  assert.match(landing, /videoSectionRef/);
  assert.match(landing, /if \(!videoInView \|\| startReducedMotion \|\| startTabHidden\) return undefined;/);
  assert.doesNotMatch(landing, /videoPaused/);
  assert.match(landing, /const videoAllDone = startReducedMotion \|\| videoPhase >= VIDEO_POINTS\.length;/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\s*\.landing-compact \.video-point/);
  const videoCss = css.slice(css.indexOf("See it working bullets"));
  assert.doesNotMatch(videoCss, /gradient|blur\(/);
});

test("pricing plans: three tiers, monthly/yearly 1 month free, 1 branch, multi-branch contact", () => {
  // Menu and footer share NAV_LINKS, so the Pricing link is back in both.
  assert.match(landing, /\["#pricing", "Pricing"\]/);
  assert.match(landing, /id="pricing"/);
  assert.ok(landing.indexOf('id="features"') < landing.indexOf('id="pricing"'));
  assert.ok(landing.indexOf('id="pricing"') < landing.indexOf('id="faq"'));
  // Exact owner prices: monthly, yearly = 11 months (1 month free).
  for (const [name, monthly, yearly] of [["Basic", 2500, 27500], ["Medium", 4000, 44000], ["Complete", 6000, 66000]]) {
    assert.match(landing, new RegExp(`name: "${name}",\\s*monthly: ${monthly},\\s*yearly: ${yearly}`));
    assert.equal(yearly, monthly * 11);
  }
  assert.match(landing, /name: "Medium",[\s\S]*?popular: true/);
  assert.match(landing, /pricing-popular-badge">Popular/);
  // Feature split as approved, point-wise.
  for (const feature of [
    "1 branch", "Billing and receipts", "Stock by IMEI / barcode / SKU",
    "Customer khata", "Basic sales report",
    "Everything in Basic", "Purchases and supplier khata",
    "Repairs and returns", "Expenses and profit & loss",
    "Staff roles and permissions",
    "Everything in Medium", "Partner shares and dividends",
    "Advance payment allocation", "Audit log", "All reports",
  ]) assert.ok(landing.includes(`"${feature}"`), feature);
  assert.equal((landing.match(/"1 branch"/g) || []).length, 3);
  // Monthly/Yearly toggle, yearly tagged 1 month free, pressed state.
  assert.match(landing, /const \[pricingPeriod, setPricingPeriod\] = useState\("monthly"\)/);
  assert.match(landing, /aria-label="Billing period"/);
  assert.match(landing, /aria-pressed=\{pricingPeriod === "monthly"\}/);
  assert.match(landing, /aria-pressed=\{pricingPeriod === "yearly"\}/);
  assert.match(landing, /pricing-free-tag">1 month free/);
  assert.match(landing, /Each plan includes 1 branch\. Yearly billing gives 1 month free\./);
  assert.match(landing, /For multi-branch in any plan, contact us\./);
  // Centre heading/subtext separate lines via the shared section header.
  assert.match(landing, /<h2 className="section-title">Pricing plans<\/h2>/);
  // Medium prominent dark teal, mobile stacks in plan order.
  assert.match(css, /\.pricing-plans-grid\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /\.pricing-plan-card\.is-popular\{background:#0a3d37;border:0\.1875rem solid #2dd4bf/);
  assert.match(css, /@media \(max-width:56rem\)\{\s*\.landing-compact \.pricing-plans-grid\{grid-template-columns:minmax\(0,1fr\)\}/);
  const pricingCss = css.slice(css.indexOf("Pricing plans (owner-approved"));
  assert.doesNotMatch(pricingCss, /gradient|blur\(/);
});

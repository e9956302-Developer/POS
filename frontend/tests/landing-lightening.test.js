import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeBrandAssets, MANIFEST } from "../scripts/decode-landing-video.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), "utf8");
const css = read("../src/styles.css");
const app = read("../src/App.jsx");
const landing = read("../src/pages/LandingPage.jsx");
const viteConfig = read("../vite.config.js");
const indexHtml = read("../index.html");

test("video section is flat teal: no blur glow, no gradient anywhere in CSS", () => {
  assert.doesNotMatch(css, /blur\(/);
  assert.doesNotMatch(css, /linear-gradient|radial-gradient/);
  assert.match(css, /\.video-showcase-section \{\n  background: var\(--landing-paper\);/);
  assert.match(css, /\.landing-compact \.video-showcase-section::before\{content:none\}/);
  // Dead 3-video gallery CSS is gone with the old videos.
  assert.doesNotMatch(css, /video-tabs-wrapper|video-theater|video-card-grid/);
});

test("landing motion is hero + menu only: no floating shapes or scroll reveal", () => {
  assert.doesNotMatch(css, /teal-float|teal-reveal|animation-timeline/);
  assert.match(css, /@keyframes hero-scan/);
  assert.match(landing, /slider\.animate\(/);
  assert.match(css, /prefers-reduced-motion:reduce/);
});

test("portal pages load on demand; landing and login stay eager", () => {
  for (const page of ["AdminPage", "SalesPage", "InventoryPage", "ReportsPage", "DashboardPage", "TopDashboard", "ClassicLayout"]) {
    assert.match(app, new RegExp(`const ${page} = lazyNamed\\(\\(\\) => import\\(`), page);
    assert.doesNotMatch(app, new RegExp(`import \\{ ${page} \\} from`), page);
  }
  assert.match(app, /import \{ LandingPage \} from "\.\/pages\/LandingPage\.jsx";/);
  assert.match(app, /import \{ LoginPage \} from "\.\/pages\/LoginPage\.jsx";/);
  assert.match(app, /<Suspense fallback=\{<PageLoadingFallback \/>\}>/);
});

test("dist prune keeps old videos, b64 chunks and unused images out of the build", () => {
  for (const name of [
    "digitalmarkaz360_product_intro.webm",
    "digitalmarkaz360_mobile_reel.webm",
    "digitalmarkaz360_enterprise_security.webm",
    "landing_hero_showcase.jpg",
    "landing_repair_imei.jpg",
    "login_bg.jpg",
    "logo.png",
    "favicon.png"
  ]) {
    assert.ok(viteConfig.includes(`"${name}"`) || viteConfig.includes(`"videos/${name}"`), name);
  }
  assert.match(viteConfig, /\\\.b64\\\.\\d\+\$/);
  assert.match(viteConfig, /PRUNE_DIRS = new Set\(\["clients"\]\)/);
  assert.match(viteConfig, /closeBundle\(\)/);
});

test("old videos and heavy images are not referenced anywhere in src or index", () => {
  const sources = app + landing + indexHtml + read("../src/pages/LoginPage.jsx") + read("../src/components/layouts/ClassicLayout.jsx");
  assert.doesNotMatch(sources, /product_intro|mobile_reel|enterprise_security|landing_hero_showcase|landing_repair_imei|login_bg|\/logo\.png/);
  assert.match(landing, /\/logo\.webp/);
  assert.match(indexHtml, /href="\/favicon-64\.png"/);
});

test("optimized brand assets decode byte-identical from b64 chunks", () => {
  const publicDir = join(here, "../public");
  const dir = mkdtempSync(join(tmpdir(), "landing-brand-"));
  try {
    for (const file of readdirSync(publicDir).filter((f) => f.includes(".b64."))) {
      copyFileSync(join(publicDir, file), join(dir, file));
    }
    const results = decodeBrandAssets(dir);
    assert.deepEqual(results.map((r) => r.name), ["logo.webp", "favicon-64.png", "login-bg.webp", "login-bg-mobile.webp", "module-counter.webp", "module-stock.webp", "module-money.webp", "module-owner.webp"]);
    for (const entry of MANIFEST.brandFiles) {
      const result = results.find((r) => r.name === entry.name);
      assert.equal(result.sha256, entry.sha256, entry.name);
      assert.equal(result.bytes, entry.bytes, entry.name);
      assert.ok(result.bytes < 45000, `${entry.name} stays light`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("login background is pre-blurred asset with flat overlay, no CSS blur", () => {
  assert.match(css, /\.login-shell\{background-image:url\("\/login-bg\.webp"\);background-size:cover;background-position:center;background-attachment:scroll\}/);
  assert.match(css, /\.login-shell::before\{content:"";position:absolute;inset:0;background:rgba\(230,244,241,\.55\)/);
  assert.match(css, /\[data-theme="dark"\] \.login-shell::before\{background:rgba\(10,31,29,\.68\)\}/);
  assert.match(css, /@media \(max-width:40rem\)\{\.login-shell\{background-image:url\("\/login-bg-mobile\.webp"\)/);
  assert.doesNotMatch(css, /login_bg\.jpg/);
  assert.ok(viteConfig.includes('"login_bg.jpg"'), "old login_bg pruned from dist");
});

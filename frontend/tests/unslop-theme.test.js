import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEVICE_THEME_KEY,
  THEMES,
  getThemeStorageKey,
  migrateTheme,
  readStoredTheme,
  resolveTheme,
  toggleThemeValue
} from "../src/utils/theme.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, "..", rel), "utf8");

const OWNED = [
  "src/styles.css",
  "src/App.jsx",
  "src/main.jsx",
  "index.html",
  "src/utils/theme.js",
  "src/context/LayoutContext.jsx",
  "src/components/DayNightSwitch.jsx",
  "src/components/ThemeSwitcher.jsx",
  "src/components/StatCard.jsx",
  "src/components/Charts.jsx",
  "src/components/layouts/ClassicLayout.jsx",
  "src/components/layouts/ExecutiveLayout.jsx",
  "src/components/layouts/ModernLayout.jsx"
];

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map
  };
}

test("only Teal Fresh and Dark exist as themes", () => {
  assert.deepEqual(THEMES.map((t) => t.key), ["teal", "dark"]);
  assert.deepEqual(THEMES.map((t) => t.name), ["Teal Fresh", "Dark"]);
});

test("migration: removed light incl emerald -> teal, removed dark -> dark, none -> teal", () => {
  for (const removed of ["cobalt", "high-contrast", "day", "light", "emerald"]) {
    assert.equal(migrateTheme(removed), "teal", removed);
  }
  for (const removed of ["crimson", "night"]) {
    assert.equal(migrateTheme(removed), "dark", removed);
  }
  assert.equal(migrateTheme("emerald"), "teal");
  assert.equal(migrateTheme("teal"), "teal");
  assert.equal(migrateTheme("dark"), "dark");
  assert.equal(migrateTheme(null), "teal");
  assert.equal(migrateTheme(undefined), "teal");
  assert.equal(migrateTheme(""), "teal");
  assert.equal(migrateTheme("not-a-theme"), "teal");
  assert.equal(toggleThemeValue("teal"), "dark");
  assert.equal(toggleThemeValue("dark"), "teal");
  assert.equal(toggleThemeValue("cobalt"), "dark");
});

test("migration is saved back so removed names do not linger", () => {
  const storage = fakeStorage({ [DEVICE_THEME_KEY]: "cobalt" });
  assert.equal(readStoredTheme(DEVICE_THEME_KEY, { storage }), "teal");
  assert.equal(storage.map.get(DEVICE_THEME_KEY), "teal");

  const darkStorage = fakeStorage({ [DEVICE_THEME_KEY]: "crimson" });
  assert.equal(readStoredTheme(DEVICE_THEME_KEY, { storage: darkStorage }), "dark");
  assert.equal(darkStorage.map.get(DEVICE_THEME_KEY), "dark");

  const fresh = fakeStorage();
  assert.equal(readStoredTheme(DEVICE_THEME_KEY, { storage: fresh }), "teal");
  assert.equal(fresh.map.get(DEVICE_THEME_KEY), "teal");
});

test("user choice wins over device and company default", () => {
  assert.equal(resolveTheme({ userChoice: "dark", deviceChoice: "emerald", companyDefault: "teal" }), "dark");
  assert.equal(resolveTheme({ userChoice: "cobalt", companyDefault: "dark" }), "teal");
  assert.equal(resolveTheme({ deviceChoice: "night", companyDefault: "teal" }), "dark");
  assert.equal(resolveTheme({ companyDefault: "crimson" }), "dark");
  assert.equal(resolveTheme({}), "teal");
  assert.equal(getThemeStorageKey(null), "mp_theme_guest");
  assert.equal(
    getThemeStorageKey({ id: 7, business_id: 2, branch_id: 3 }),
    "mp_theme_biz_2_br_3_user_7"
  );
});

test("no removed palette is defined or selectable in owned files", () => {
  const css = read("src/styles.css");
  assert.doesNotMatch(css, /\[data-theme="(cobalt|crimson|high-contrast|day|night)"\]/);
  assert.match(css, /\[data-theme="teal"\]/);
  assert.match(css, /\[data-theme="dark"\]/);
  for (const file of OWNED) {
    const source = read(file);
    // Removed names may appear only in migration code, never as a picker
    // entry, label or palette definition.
    assert.doesNotMatch(source, /label:\s*"[^"]*(Cobalt|Crimson|Contrast)/, file);
    assert.doesNotMatch(source, /theme-pill|theme-cycle-btn/, file);
  }
  const switcher = read("src/components/ThemeSwitcher.jsx");
  assert.match(switcher, /DayNightSwitch/);
  assert.doesNotMatch(switcher, /THEMES\.map/);
});

test("no gradients, glow, glass, transition-all, pulse or hover-scale in owned files", () => {
  for (const file of OWNED) {
    const source = read(file);
    assert.doesNotMatch(source, /linear-gradient|radial-gradient/, file);
    assert.doesNotMatch(source, /backdrop-filter/, file);
    assert.doesNotMatch(source, /transition:\s*all\b|transition="all/, file);
    assert.doesNotMatch(source, /animation:[^;]*pulse/i, file);
    assert.doesNotMatch(source, /box-shadow:\s*0 0 [1-9]\d*px/, file);
  }
  const css = read("src/styles.css");
  assert.doesNotMatch(css, /text-transform:\s*uppercase/);
  assert.doesNotMatch(css, /font-weight:\s*(700|800|900|bold)\b/);
  assert.doesNotMatch(css, /transform:\s*scale\(1\.\d+\)/);
});

test("nav icons are Lucide components, not emoji", () => {
  const app = read("src/App.jsx");
  assert.match(app, /from "lucide-react"/);
  assert.doesNotMatch(app, /icon:\s*"/);
  assert.doesNotMatch(app, /parentIcon:\s*"/);
  const shell = read("src/components/layouts/ClassicLayout.jsx");
  assert.match(shell, /strokeWidth=\{1\.5\}/);
  assert.match(shell, /size=\{16\}/);
  for (const file of OWNED) {
    const source = read(file);
    const emoji = [...source].filter((ch) => ch.codePointAt(0) > 0x2500
      && !"—–‘’“”…·".includes(ch));
    assert.deepEqual(emoji, [], `${file} contains emoji/symbol icons`);
  }
});

test("one layout shell; Executive and Modern are aliases", () => {
  for (const name of ["ExecutiveLayout", "ModernLayout"]) {
    const source = read(`src/components/layouts/${name}.jsx`);
    assert.match(source, /ClassicLayout as \w+Layout/);
    assert.doesNotMatch(source, /<aside/);
  }
  const app = read("src/App.jsx");
  assert.match(app, /const LayoutShell = ClassicLayout/);
  assert.doesNotMatch(app, /ModernLayout|ExecutiveLayout/);
  const layoutContext = read("src/context/LayoutContext.jsx");
  assert.match(layoutContext, /ACTIVE_LAYOUT = "classic"/);
});

test("sidebar has no logout or theme control; header has Day/Night and logout", () => {
  const shell = read("src/components/layouts/ClassicLayout.jsx");
  const sidebar = shell.slice(shell.indexOf("<aside"), shell.indexOf("</aside>"));
  assert.doesNotMatch(sidebar, /logout/i);
  assert.doesNotMatch(sidebar, /DayNightSwitch|ThemeSwitcher/);
  const header = shell.slice(shell.indexOf("</aside>"));
  assert.match(header, /<DayNightSwitch/);
  assert.match(header, /setShowLogoutConfirm\(true\)/);
  assert.match(header, /Logout/);
});

test("Day/Night switch: click anywhere, switch semantics, 700ms slide, reduced motion", () => {
  const component = read("src/components/DayNightSwitch.jsx");
  assert.match(component, /role="switch"/);
  assert.match(component, /aria-checked=\{isNight\}/);
  assert.match(component, /Switch to dark theme/);
  assert.match(component, /Switch to light theme/);
  assert.doesNotMatch(component, />Day</);
  assert.doesNotMatch(component, />Night</);
  assert.doesNotMatch(component, /day-night-label/);
  assert.match(component, /THEME_TRANSITION_MS = 700/);
  const css = read("src/styles.css");
  assert.match(css, /--theme-transition: 700ms ease-in-out/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /theme-preload/);
  const index = read("index.html");
  assert.match(index, /data-theme/);
  assert.match(index, /theme-preload/);
});

test("print stays light and figures are tabular", () => {
  const css = read("src/styles.css");
  const print = css.slice(css.indexOf("Printing always renders"));
  assert.match(print, /color-scheme: light/);
  assert.match(print, /--bg: #ffffff/);
  assert.match(css, /font-variant-numeric: tabular-nums/);
  assert.match(css, /\.receipt-grand-total/);
});

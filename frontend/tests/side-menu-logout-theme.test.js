import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const layouts = ["ClassicLayout.jsx", "ExecutiveLayout.jsx", "ModernLayout.jsx"].map((name) => ({
  name,
  source: readFileSync(join(here, "../src/components/layouts", name), "utf8"),
}));

function sidebarOf(source) {
  const start = source.indexOf("<aside");
  const end = source.indexOf("</aside>");
  assert.ok(start >= 0 && end > start, "sidebar aside exists");
  return source.slice(start, end);
}

test("no logout or theme selection control in any side menu", () => {
  for (const { name, source } of layouts) {
    const sidebar = sidebarOf(source);
    assert.doesNotMatch(sidebar, /ThemeSwitcher/, `${name} sidebar theme switcher`);
    assert.doesNotMatch(sidebar, /logout/i, `${name} sidebar logout`);
    assert.doesNotMatch(source, /ThemeSwitcher/, `${name} imports/renders ThemeSwitcher`);
  }
});

test("header logout remains reachable in every layout", () => {
  for (const { name, source } of layouts) {
    const afterSidebar = source.slice(source.indexOf("</aside>"));
    assert.match(afterSidebar, /setShowLogoutConfirm\(true\)/, `${name} header logout`);
    assert.match(afterSidebar, /Logout/, `${name} header logout label`);
  }
  // Classic also keeps its explicit top-bar logout button.
  assert.match(layouts[0].source, /className="top-logout-btn"/);
});

test("header theme control remains and empty sidebar footer leaves no divider", () => {
  for (const { name, source } of layouts) {
    const afterSidebar = source.slice(source.indexOf("</aside>"));
    assert.match(afterSidebar, /handleCycleTheme/, `${name} header theme`);
    assert.match(
      source,
      /!isSalesPage && \(hasLanguageAccess \|\| availedPackages\.length > 0\)/,
      `${name} footer only when it has content`
    );
  }
});

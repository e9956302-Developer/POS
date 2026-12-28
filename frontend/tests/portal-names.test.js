import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatRoleName, ROLE_LABELS } from "../src/utils/roles.js";

// Portal names (owner ruling 28 Dec 2026): proper portal/role names
// everywhere, never raw internal roles (top_admin, business_super_admin…),
// and no old "MobilePOS" branding in visible text.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");
const read = (rel) => readFileSync(resolve(frontendRoot, rel), "utf8");

test("canonical role labels", () => {
  assert.equal(formatRoleName("top_admin"), "SaaS Top Admin");
  assert.equal(formatRoleName("business_super_admin"), "Company Admin");
  assert.equal(formatRoleName("admin"), "Company Admin");
  assert.equal(formatRoleName("manager"), "Branch Manager");
  assert.equal(formatRoleName("cashier"), "Cashier");
  assert.equal(formatRoleName("technician"), "Technician");
  assert.deepEqual(Object.keys(ROLE_LABELS).sort(), [
    "admin", "business_super_admin", "cashier", "manager", "technician", "top_admin"
  ]);
});

test("unknown role title-cases, never raw snake_case", () => {
  assert.equal(formatRoleName("store_supervisor"), "Store Supervisor");
  assert.equal(formatRoleName(""), "");
  assert.equal(formatRoleName(null), "");
});

test("profile dropdown, rights users, letterhead use canonical labels", () => {
  const layout = read("src/components/layouts/ClassicLayout.jsx");
  assert.match(layout, /top-user-dropdown-role">\{formatRoleName\(session\.role_name/);
  const rights = read("src/components/RightsManagementUI.jsx");
  assert.equal((rights.match(/formatRoleName\(u\.role_name/g) || []).length, 2);
  const report = read("src/components/ReportTemplate.jsx");
  assert.match(report, /const userRole = formatRoleName\(/);
  assert.doesNotMatch(report, /session\.role\)\.toUpperCase/);
  const admin = read("src/pages/AdminPage.jsx");
  assert.match(admin, /\{formatRoleName\(resettingUser\.role_name\)\}/);
});

test("login logs and deleted transactions use canonical labels, no local variants", () => {
  for (const page of ["src/pages/TopLoginLogsPage.jsx", "src/pages/TopDeletedTransactionsPage.jsx"]) {
    const src = read(page);
    assert.match(src, /canonicalRoleName/);
    assert.doesNotMatch(src, /SaaS Super Admin|Company Super Admin|Branch Admin|Cashier \/ Staff/);
  }
  const deleted = read("src/pages/TopDeletedTransactionsPage.jsx");
  assert.match(deleted, /\{formatRoleName\(inspectItem\.deleted_by_role\)\}/);
});

test("no raw role interpolation or MobilePOS branding in visible JSX", () => {
  const walk = (dir) => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
  const jsxFiles = walk(resolve(frontendRoot, "src")).filter((f) => f.endsWith(".jsx"));
  assert.ok(jsxFiles.length > 20);
  for (const file of jsxFiles) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /MobilePOS|Mobile POS/, file);
    // Direct JSX interpolation of a raw role field without formatRoleName.
    for (const m of src.matchAll(/\{([^{}]*\b(?:role_name|roleName|deleted_by_role)\b[^{}]*)\}/g)) {
      const expr = m[1];
      if (/formatRoleName|===|!==|includes|value|onChange|className|getRoleBadgeClass|filter|roleName\(|return|=|;|\?|:|,|Form\.|form\./.test(expr)) continue;
      assert.fail(`${file}: raw role display {${expr}}`);
    }
  }
});

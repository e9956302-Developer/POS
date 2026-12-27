import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Opening amount edit fix (owner-approved 27 Dec 2026): save errors show
// inside the Edit Product modal (not behind its backdrop), catalog shows
// the opening amount even at zero opening quantity, and IMEI opening
// behaviour is stated in the modal.

const testDir = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(testDir, "../src/pages/InventoryPage.jsx"), "utf8");

test("edit product save error renders inside the modal", () => {
  assert.match(source, /const \[editProductError, setEditProductError\] = useState\(""\)/);
  assert.match(source, /setEditProductError\(err\.message\)/);
  const modalBody = source.indexOf('className="modal-body"');
  const errorAlert = source.indexOf("{editProductError ? (");
  const formGrid = source.indexOf('<div className="form-grid">', modalBody);
  assert.ok(modalBody > -1 && errorAlert > modalBody, "error alert is inside modal body");
  assert.ok(formGrid > errorAlert, "error alert shows above the form fields");
  assert.match(source, /role="alert"/);
});

test("catalog shows opening amount at zero opening quantity", () => {
  assert.match(source, /Number\(p\.opening_cost_price \|\| 0\) > 0 \? \(/);
  assert.match(source, /@ PKR \{Number\(p\.opening_cost_price\)\.toLocaleString\(\)\}/);
});

test("IMEI opening behaviour is clarified in the edit modal", () => {
  assert.match(source, /editingProduct\.has_imei \? \(/);
  assert.match(source, /stock is managed by handset units/);
  assert.match(source, /do not change handset stock/);
});

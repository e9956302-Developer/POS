import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  clearField,
  fieldHasValue,
  handleEscapeKey,
  installEscBehaviour,
  isEditableField,
  topModalBackdrop
} from "../src/utils/escBehaviour.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
  }
}

function fakeField(props = {}) {
  const events = [];
  return {
    tagName: "INPUT",
    type: "text",
    value: "",
    events,
    ownerDocument: { defaultView: { Event: FakeEvent, InputEvent: FakeEvent } },
    dispatchEvent(event) {
      events.push(event.type);
      return true;
    },
    ...props
  };
}

function fakeBackdrop(zIndex) {
  return {
    style: zIndex === undefined ? {} : { zIndex: String(zIndex) },
    dataset: {},
    clicks: 0,
    getClientRects: () => [{}],
    click() {
      this.clicks += 1;
    }
  };
}

function fakeDoc(backdrops = []) {
  return {
    defaultView: null,
    querySelectorAll: () => backdrops
  };
}

function escEvent(target, props = {}) {
  return {
    key: "Escape",
    target,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...props
  };
}

test("Esc clears text/number/date/textarea fields and fires input+change", () => {
  for (const field of [
    fakeField({ value: "abc" }),
    fakeField({ type: "number", value: "42" }),
    fakeField({ type: "date", value: "2026-12-27" }),
    fakeField({ type: "password", value: "secret" }),
    fakeField({ tagName: "TEXTAREA", type: undefined, value: "note" })
  ]) {
    const event = escEvent(field);
    assert.equal(handleEscapeKey(event, fakeDoc()), "field");
    assert.equal(field.value, "");
    assert.deepEqual(field.events, ["input", "change"]);
    assert.equal(event.defaultPrevented, true);
  }
});

test("Esc clears select selection and checkbox", () => {
  const select = fakeField({
    tagName: "SELECT",
    type: undefined,
    value: "5",
    options: [{ value: "" }, { value: "5" }]
  });
  assert.equal(handleEscapeKey(escEvent(select), fakeDoc()), "field");
  assert.equal(select.value, "");
  assert.deepEqual(select.events, ["input", "change"]);

  const noEmpty = fakeField({
    tagName: "SELECT",
    type: undefined,
    value: "all",
    selectedIndex: 0,
    options: [{ value: "all" }, { value: "1" }]
  });
  assert.equal(handleEscapeKey(escEvent(noEmpty), fakeDoc()), "field");
  assert.equal(noEmpty.selectedIndex, -1);

  const checkbox = fakeField({ type: "checkbox", value: "on", checked: true });
  assert.equal(handleEscapeKey(escEvent(checkbox), fakeDoc()), "field");
  assert.equal(checkbox.checked, false);
});

test("Esc in a filled field inside a popup clears the field only; second Esc closes popup", () => {
  const backdrop = fakeBackdrop(1100);
  const field = fakeField({ value: "typed" });
  const doc = fakeDoc([backdrop]);

  assert.equal(handleEscapeKey(escEvent(field), doc), "field");
  assert.equal(field.value, "");
  assert.equal(backdrop.clicks, 0);

  assert.equal(handleEscapeKey(escEvent(field), doc), "modal");
  assert.equal(backdrop.clicks, 1);
});

test("Esc closes only the top popup: highest z-index, later DOM order on tie", () => {
  const parent = fakeBackdrop(1080);
  const nested = fakeBackdrop(1120);
  const confirm = fakeBackdrop(99999);
  const doc = fakeDoc([parent, nested, confirm]);
  assert.equal(topModalBackdrop(doc), confirm);
  assert.equal(handleEscapeKey(escEvent({ tagName: "BUTTON" }), doc), "modal");
  assert.equal(confirm.clicks, 1);
  assert.equal(nested.clicks, 0);
  assert.equal(parent.clicks, 0);

  const first = fakeBackdrop(1100);
  const second = fakeBackdrop(1100);
  assert.equal(topModalBackdrop(fakeDoc([first, second])), second);
});

test("Esc already handled by a dropdown/confirmation is not handled again", () => {
  const backdrop = fakeBackdrop(1100);
  const field = fakeField({ value: "keep" });
  const event = escEvent(field, { defaultPrevented: true });
  assert.equal(handleEscapeKey(event, fakeDoc([backdrop])), null);
  assert.equal(field.value, "keep");
  assert.equal(backdrop.clicks, 0);
});

test("Esc with nothing to clear and no popup does nothing; modifiers ignored", () => {
  assert.equal(handleEscapeKey(escEvent(fakeField({ value: "" })), fakeDoc()), null);
  assert.equal(handleEscapeKey(escEvent({ tagName: "BODY" }), fakeDoc()), null);
  const field = fakeField({ value: "keep" });
  assert.equal(handleEscapeKey(escEvent(field, { ctrlKey: true }), fakeDoc()), null);
  assert.equal(field.value, "keep");
  assert.equal(handleEscapeKey(escEvent(field, { key: "Enter" }), fakeDoc()), null);
});

test("disabled/read-only/hidden fields are not cleared; popup still closes", () => {
  const backdrop = fakeBackdrop(1100);
  for (const field of [
    fakeField({ value: "x", disabled: true }),
    fakeField({ value: "x", readOnly: true }),
    fakeField({ type: "hidden", value: "x" })
  ]) {
    assert.equal(isEditableField(field), false);
    assert.equal(fieldHasValue(field), false);
    assert.equal(clearField(field), false);
    assert.equal(handleEscapeKey(escEvent(field), fakeDoc([backdrop])), "modal");
  }
  assert.equal(backdrop.clicks, 3);
});

test("installEscBehaviour registers one bubble keydown listener", () => {
  const listeners = [];
  const win = {
    document: fakeDoc(),
    addEventListener: (type, fn, capture) => listeners.push([type, fn, capture]),
    removeEventListener: () => {}
  };
  installEscBehaviour(win);
  installEscBehaviour(win);
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0][0], "keydown");
  assert.equal(listeners[0][2], undefined);
});

test("wiring: shared handler installed; custom dropdowns clear selection on Esc", () => {
  assert.match(read("../src/main.jsx"), /installEscBehaviour\(window\)/);

  const searchable = read("../src/components/SearchableSelect.jsx");
  assert.match(searchable, /e\.key === "Escape"[\s\S]*triggerChange\(""\)/);
  assert.doesNotMatch(searchable, /Escape[\s\S]{0,200}inputRef\.current\.blur/);

  const entryRow = read("../src/components/UniversalEntryRow.jsx");
  assert.match(entryRow, /Escape[\s\S]*setSelectedEntryItem\(null\)[\s\S]*setEntryQuantity\("1"\)[\s\S]*setPurchaseRate\(""\)/);
  assert.match(entryRow, /Escape[\s\S]*setScanInput\(""\)/);

  const inventory = read("../src/pages/InventoryPage.jsx");
  assert.match(inventory, /Escape[\s\S]*setSelectedEntryItem\(null\)[\s\S]*setProductDropdownQuery\(""\)/);

  for (const page of ["../src/pages/SalesPage.jsx", "../src/pages/PurchasesPage.jsx"]) {
    assert.match(read(page), /Escape[\s\S]*setUniversalScanInput\(""\)/);
  }
});

test("wiring: confirmation Esc cancels; Admin multi-close handler removed; menus close", () => {
  const confirm = read("../src/components/ConfirmModal.jsx");
  assert.match(confirm, /e\.key === "Escape"[\s\S]*onCancelRef\.current\?\.\(\)/);

  const admin = read("../src/pages/AdminPage.jsx");
  assert.doesNotMatch(admin, /if \(deletingBranch\) setDeletingBranch\(null\)/);

  const layout = read("../src/components/layouts/ClassicLayout.jsx");
  assert.match(layout, /Escape[\s\S]*setNotifDropdownOpen\(false\)/);
  assert.match(layout, /Escape[\s\S]*setUserDropdownOpen\(false\)/);

  const session = read("../src/components/SessionExpiredModal.jsx");
  assert.doesNotMatch(session, /key === "Enter" \|\| e\.key === "Escape"/);
});

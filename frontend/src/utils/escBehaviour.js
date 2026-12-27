// App-wide Escape behaviour (owner rule, 27 Dec 2026):
//   - Esc in a field clears that field's text/selection only; focus stays.
//   - Esc in a popup closes the top popup only (nested popups one level).
//   - Esc never submits, deletes, voids, or navigates.
//
// Priority, in order:
//   1. Component handlers run first (React bubble handlers and document
//      listeners fire before this window bubble listener). Custom
//      dropdowns (SearchableSelect, entry-row product/scan fields,
//      shortcuts popovers, ConfirmModal) handle Esc themselves and call
//      preventDefault(); this handler then does nothing.
//   2. A focused field with a value/selection is cleared, firing the
//      normal input/change events so controlled state and dependent
//      fields reset through the field's own onChange.
//   3. Otherwise the topmost open popup (.modal-backdrop/.modal-overlay)
//      is closed by clicking its backdrop, which is exactly the same
//      path as Cancel/X/outside-click for every popup in the app,
//      including each popup's own "while submitting" guard.

const NON_CLEARABLE_INPUT_TYPES = new Set([
  "button",
  "submit",
  "reset",
  "image",
  "hidden",
  "color"
]);

export function isEditableField(el) {
  if (!el || typeof el !== "object") return false;
  if (el.disabled || el.readOnly) return false;
  if (el.isContentEditable) return true;
  const tag = String(el.tagName || "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    return !NON_CLEARABLE_INPUT_TYPES.has(String(el.type || "text").toLowerCase());
  }
  return false;
}

export function fieldHasValue(el) {
  if (!isEditableField(el)) return false;
  if (el.isContentEditable) return Boolean(String(el.textContent || "").trim());
  const tag = String(el.tagName || "").toUpperCase();
  const type = String(el.type || "").toLowerCase();
  if (tag === "INPUT" && (type === "checkbox" || type === "radio")) {
    return Boolean(el.checked);
  }
  if (tag === "SELECT") {
    return el.value !== "" && el.value !== null && el.value !== undefined;
  }
  return el.value !== "" && el.value !== null && el.value !== undefined;
}

function setNativeValue(el, value) {
  // React controlled inputs ignore a plain `el.value = ""` assignment
  // because React tracks the value on the element itself; going through
  // the prototype setter makes the following input event register as a
  // real change, so onChange fires with the cleared value.
  const proto = el.constructor && el.constructor.prototype;
  const descriptor = proto && Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor && typeof descriptor.set === "function") {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
}

function fireFieldEvents(el) {
  const view = el.ownerDocument && el.ownerDocument.defaultView;
  const InputEventCtor = (view && view.InputEvent) || globalThis.InputEvent;
  const EventCtor = (view && view.Event) || globalThis.Event;
  if (typeof el.dispatchEvent !== "function" || !EventCtor) return;
  if (InputEventCtor) {
    el.dispatchEvent(new InputEventCtor("input", { bubbles: true, cancelable: true }));
  }
  el.dispatchEvent(new EventCtor("change", { bubbles: true, cancelable: true }));
}

export function clearField(el) {
  if (!fieldHasValue(el)) return false;
  const tag = String(el.tagName || "").toUpperCase();
  const type = String(el.type || "").toLowerCase();

  if (el.isContentEditable) {
    el.textContent = "";
  } else if (tag === "INPUT" && (type === "checkbox" || type === "radio")) {
    el.checked = false;
  } else if (tag === "SELECT") {
    const options = Array.from(el.options || []);
    if (options.some((option) => option.value === "")) {
      setNativeValue(el, "");
    } else {
      // No empty option: clear the selection itself. A controlled select
      // whose state keeps a value will re-render that value; the change
      // event still tells the owner the user cleared the field.
      el.selectedIndex = -1;
      if (el.value !== "") setNativeValue(el, "");
    }
  } else if (tag === "INPUT" && type === "range") {
    setNativeValue(el, el.min !== "" && el.min !== undefined ? String(el.min) : "");
  } else {
    setNativeValue(el, "");
  }

  fireFieldEvents(el);
  return true;
}

function backdropZIndex(el, doc) {
  const inline = el.style && el.style.zIndex;
  const parsedInline = Number.parseInt(inline, 10);
  if (Number.isFinite(parsedInline)) return parsedInline;
  const view = doc && doc.defaultView;
  if (view && typeof view.getComputedStyle === "function") {
    try {
      const parsed = Number.parseInt(view.getComputedStyle(el).zIndex, 10);
      if (Number.isFinite(parsed)) return parsed;
    } catch {
      // fall through to the class default below
    }
  }
  return 1000; // .modal-backdrop default in styles.css
}

function isVisible(el) {
  if (el.hidden) return false;
  if (typeof el.getClientRects === "function") {
    return el.getClientRects().length > 0;
  }
  return true;
}

export function topModalBackdrop(doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return null;
  const backdrops = Array.from(
    doc.querySelectorAll(".modal-backdrop, .modal-overlay")
  ).filter(
    (el) => isVisible(el) && !(el.dataset && el.dataset.escClose === "false")
  );
  if (backdrops.length === 0) return null;
  let top = backdrops[0];
  let topZ = backdropZIndex(top, doc);
  for (let i = 1; i < backdrops.length; i += 1) {
    const z = backdropZIndex(backdrops[i], doc);
    // Highest z-index wins; on a tie the later element in the DOM is the
    // one painted on top (nested popups render after their parent).
    if (z >= topZ) {
      top = backdrops[i];
      topZ = z;
    }
  }
  return top;
}

export function handleEscapeKey(event, doc) {
  if (!event || event.key !== "Escape") return null;
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.altKey || event.ctrlKey || event.metaKey) return null;

  const target = event.target;

  // 2. Clear the focused field first; the popup behind it stays open.
  if (isEditableField(target) && fieldHasValue(target)) {
    event.preventDefault();
    clearField(target);
    return "field";
  }

  // 3. Nothing to clear: close the top popup only. Clicking the backdrop
  // runs that popup's own cancel/close handler, including its guard
  // against closing while a save/delete is submitting.
  const backdrop = topModalBackdrop(doc);
  if (backdrop) {
    event.preventDefault();
    backdrop.click();
    return "modal";
  }

  return null;
}

const INSTALLED = Symbol.for("digitalmarkaz360.escBehaviourInstalled");

export function installEscBehaviour(win) {
  if (!win || typeof win.addEventListener !== "function") return () => {};
  if (win[INSTALLED]) return () => {};
  win[INSTALLED] = true;

  function onKeyDown(event) {
    handleEscapeKey(event, win.document);
  }

  // Bubble phase on window: React handlers (root container) and document
  // listeners run first, so a component that already handled Esc and
  // called preventDefault() is never double-handled here.
  win.addEventListener("keydown", onKeyDown);
  return () => {
    win.removeEventListener("keydown", onKeyDown);
    delete win[INSTALLED];
  };
}

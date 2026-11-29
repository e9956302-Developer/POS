/**
 * Universal Focus Utility for Side Menu Navigation
 * Automatically sets focus on the first input field of any page opened via the side menu,
 * with explicit exclusion for New Sale and New Purchase (which have specialized POS scanner focus flows).
 */

/**
 * Checks if the given route/tab represents "New Sale" or "New Purchase"
 * @param {string} tabKey
 * @param {object} session
 * @returns {boolean}
 */
export function isNewSaleOrNewPurchase(tabKey, session) {
  if (!tabKey) return false;
  const cleanKey = String(tabKey).replace(/^#\/?/, "").toLowerCase().trim();

  // Explicit New Sale views
  if (cleanKey === "sales_new" || cleanKey === "sales_checkout") {
    return true;
  }

  // Explicit New Purchase views
  if (cleanKey === "purchases_new") {
    return true;
  }

  // If user clicks the generic "sales" parent tab, check if it routes to sales_new
  if (cleanKey === "sales") {
    const role = session?.role_name || session?.roleName;
    if (role === "cashier" || role === "technician") {
      return role === "cashier"; // cashier can create sale
    }
    const permissions = session?.permissions || [];
    const hasCreatePerm = permissions.some(
      (p) => p.module === "sales" && (p.action === "create" || p.action === "all")
    );
    if (hasCreatePerm || !session) return true;
  }

  // If user clicks the generic "purchases" parent tab, check if it routes to purchases_new
  if (cleanKey === "purchases") {
    const role = session?.role_name || session?.roleName;
    if (role === "cashier" || role === "technician") {
      return false; // Cashiers cannot create purchases
    }
    const permissions = session?.permissions || [];
    const hasCreatePerm = permissions.some(
      (p) => p.module === "purchases" && (p.action === "create" || p.action === "all")
    );
    if (hasCreatePerm || !session) return true;
  }

  return false;
}

/**
 * Check if a DOM element is visible, enabled, and interactable
 * @param {HTMLElement} el
 * @returns {boolean}
 */
export function isFieldFocusableAndVisible(el) {
  if (!el || typeof el.focus !== "function") return false;
  if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
  if (el.tabIndex < 0) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;

  // Check offsetParent (null if element or any ancestor has display: none, unless position: fixed)
  if (el.offsetParent === null) {
    try {
      const pos = window.getComputedStyle(el).position;
      if (pos !== "fixed") return false;
    } catch {
      return false;
    }
  }

  try {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
  } catch {
    return false;
  }

  try {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}

/**
 * Finds and focuses the 1st input field of the active page container.
 * Prioritizes standard editable <input> fields (text, search, number, date, etc.).
 * Falls back to <textarea> or <select> if no regular <input> exists on the page.
 *
 * @param {HTMLElement|string} [containerOrSelector]
 * @returns {boolean} True if an element was focused, false otherwise
 */
export function focusFirstPageInput(containerOrSelector) {
  if (typeof document === "undefined") return false;

  // If a modal or alert dialog is open, do not steal focus to background content
  const activeModal = document.querySelector(".modal-backdrop, .modal-dialog, [role='dialog']");
  if (activeModal) return false;

  let container = null;
  if (
    containerOrSelector &&
    (typeof containerOrSelector === "object" && typeof containerOrSelector.querySelectorAll === "function")
  ) {
    container = containerOrSelector;
  } else if (typeof containerOrSelector === "string") {
    container = document.querySelector(containerOrSelector);
  } else {
    container = document.querySelector(
      ".main-content, .modern-main-content, .executive-content-area, main, [role='main']"
    );
  }

  if (!container) return false;

  // If an input/textarea/select inside the container is ALREADY focused, keep it
  const active = document.activeElement;
  if (
    active &&
    container.contains(active) &&
    (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")
  ) {
    return true;
  }

  // 1. Primary candidate: visible editable <input> fields
  const primarySelector =
    'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([disabled]):not([readonly])';

  const inputs = Array.from(container.querySelectorAll(primarySelector));
  for (const el of inputs) {
    if (isFieldFocusableAndVisible(el)) {
      try {
        el.focus({ preventScroll: false });
        if (typeof el.select === "function" && (el.type === "text" || el.type === "search")) {
          try { el.select(); } catch {}
        }
        return true;
      } catch {}
    }
  }

  // 2. Fallback candidate: <textarea> or <select> if no regular input field is present
  const fallbackSelector = 'textarea:not([disabled]):not([readonly]), select:not([disabled])';
  const fallbacks = Array.from(container.querySelectorAll(fallbackSelector));
  for (const el of fallbacks) {
    if (isFieldFocusableAndVisible(el)) {
      try {
        el.focus({ preventScroll: false });
        return true;
      } catch {}
    }
  }

  return false;
}

let autoFocusTimerIds = [];

/**
 * Schedules autofocus attempts with progressive delays to reliably focus the first input field
 * after React finishes mounting/updating the DOM.
 *
 * @param {object} [options]
 * @param {number[]} [options.delays] - Array of millisecond delays to attempt focus
 * @param {HTMLElement|string} [options.container] - Target container element or selector
 */
export function scheduleAutoFocusFirstInput(options = {}) {
  if (typeof window === "undefined") return;

  const {
    delays = [30, 80, 180, 350],
    container = null
  } = options;

  // Clear any existing scheduled timers
  autoFocusTimerIds.forEach((id) => clearTimeout(id));
  autoFocusTimerIds = [];

  delays.forEach((delay) => {
    const timerId = setTimeout(() => {
      const focused = focusFirstPageInput(container);
      if (focused) {
        // Clear remaining attempts once successfully focused
        autoFocusTimerIds.forEach((id) => clearTimeout(id));
        autoFocusTimerIds = [];
      }
    }, delay);
    autoFocusTimerIds.push(timerId);
  });
}

let vendorAutoFocusTimerIds = [];

/**
 * Focuses the vendor/supplier field on New Purchase counter
 * @returns {boolean}
 */
export function focusNewPurchaseVendor() {
  if (typeof document === "undefined") return false;

  const activeModal = document.querySelector(".modal-backdrop, .modal-dialog, [role='dialog']");
  if (activeModal) return false;

  const vendorEl = document.querySelector("#purchase-vendor-select, .vendor-field-supplier input, [id*='purchase-vendor']");
  if (vendorEl && typeof vendorEl.focus === "function") {
    try {
      vendorEl.focus({ preventScroll: false });
      if (typeof vendorEl.select === "function") {
        try { vendorEl.select(); } catch {}
      }
      return true;
    } catch {}
  }
  return false;
}

/**
 * Schedules autofocus on the vendor/supplier field with progressive retries
 * when New Purchase is opened from the side menu.
 * @param {object} [options]
 * @param {number[]} [options.delays]
 */
export function scheduleAutoFocusVendor(options = {}) {
  if (typeof window === "undefined") return;

  const { delays = [30, 80, 150, 300] } = options;

  vendorAutoFocusTimerIds.forEach((id) => clearTimeout(id));
  vendorAutoFocusTimerIds = [];

  delays.forEach((delay) => {
    const timerId = setTimeout(() => {
      const focused = focusNewPurchaseVendor();
      if (focused) {
        vendorAutoFocusTimerIds.forEach((id) => clearTimeout(id));
        vendorAutoFocusTimerIds = [];
      }
    }, delay);
    vendorAutoFocusTimerIds.push(timerId);
  });
}

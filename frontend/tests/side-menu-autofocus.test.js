import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  isNewSaleOrNewPurchase,
  focusFirstPageInput,
  isFieldFocusableAndVisible,
  focusNewPurchaseVendor,
  scheduleAutoFocusVendor
} from "../src/utils/focus.js";

describe("Side Menu Autofocus Utility", () => {
  describe("isNewSaleOrNewPurchase exclusion filter", () => {
    const adminSession = {
      role_name: "admin",
      permissions: [
        { module: "sales", action: "create" },
        { module: "purchases", action: "create" }
      ]
    };

    const cashierSession = {
      role_name: "cashier",
      permissions: [
        { module: "sales", action: "create" }
      ]
    };

    it("identifies sales_new and sales_checkout as excluded new sale routes", () => {
      assert.equal(isNewSaleOrNewPurchase("sales_new", adminSession), true);
      assert.equal(isNewSaleOrNewPurchase("sales_checkout", adminSession), true);
      assert.equal(isNewSaleOrNewPurchase("#/sales_new", adminSession), true);
    });

    it("identifies purchases_new as excluded new purchase route", () => {
      assert.equal(isNewSaleOrNewPurchase("purchases_new", adminSession), true);
      assert.equal(isNewSaleOrNewPurchase("#/purchases_new", adminSession), true);
    });

    it("identifies generic sales tab when user has create permission", () => {
      assert.equal(isNewSaleOrNewPurchase("sales", adminSession), true);
      assert.equal(isNewSaleOrNewPurchase("sales", cashierSession), true);
    });

    it("identifies generic purchases tab when user has create permission", () => {
      assert.equal(isNewSaleOrNewPurchase("purchases", adminSession), true);
      assert.equal(isNewSaleOrNewPurchase("purchases", cashierSession), false);
    });

    it("does NOT exclude sales_history (must autofocus 1st input)", () => {
      assert.equal(isNewSaleOrNewPurchase("sales_history", adminSession), false);
      assert.equal(isNewSaleOrNewPurchase("sales_history", cashierSession), false);
    });

    it("does NOT exclude purchases_history (must autofocus 1st input)", () => {
      assert.equal(isNewSaleOrNewPurchase("purchases_history", adminSession), false);
    });

    it("does NOT exclude standard operational and management pages", () => {
      const regularPages = [
        "dashboard",
        "invoices",
        "repairs",
        "cash_register",
        "inventory",
        "inventory_imei",
        "inventory_products",
        "inventory_transfers",
        "inventory_returns",
        "parties",
        "parties_new",
        "parties_directory",
        "expenses",
        "expenses_entry",
        "expenses_directory",
        "employees",
        "employees_attendance",
        "employees_advances",
        "employees_payroll",
        "reports",
        "reports_pnl",
        "reports_sales",
        "admin",
        "admin_branches",
        "admin_users",
        "admin_roles",
        "top_dashboard",
        "top_businesses",
        "top_packages"
      ];

      for (const page of regularPages) {
        assert.equal(
          isNewSaleOrNewPurchase(page, adminSession),
          false,
          `Expected ${page} NOT to be excluded`
        );
      }
    });
  });

  describe("focusFirstPageInput DOM focus logic", () => {
    it("prioritizes editable <input> over preceding <select>", () => {
      let focusedElement = null;

      const mockSelect = {
        tagName: "SELECT",
        disabled: false,
        getAttribute: () => null,
        tabIndex: 0,
        offsetParent: {},
        getBoundingClientRect: () => ({ width: 100, height: 30 }),
        focus: () => { focusedElement = "SELECT"; }
      };

      const mockInput = {
        tagName: "INPUT",
        type: "text",
        disabled: false,
        getAttribute: () => null,
        tabIndex: 0,
        offsetParent: {},
        getBoundingClientRect: () => ({ width: 200, height: 35 }),
        focus: () => { focusedElement = "INPUT"; },
        select: () => {}
      };

      const mockContainer = {
        contains: () => false,
        querySelectorAll: (selector) => {
          if (selector.startsWith("input")) {
            return [mockInput];
          }
          if (selector.startsWith("textarea")) {
            return [mockSelect];
          }
          return [];
        }
      };

      // Mock window.getComputedStyle
      globalThis.window = {
        getComputedStyle: () => ({
          display: "block",
          visibility: "visible",
          opacity: "1",
          position: "static"
        })
      };
      globalThis.document = {
        querySelector: () => null,
        activeElement: null
      };

      const result = focusFirstPageInput(mockContainer);
      assert.equal(result, true);
      assert.equal(focusedElement, "INPUT");
    });

    it("falls back to <select> or <textarea> if no <input> exists", () => {
      let focusedElement = null;

      const mockSelect = {
        tagName: "SELECT",
        disabled: false,
        getAttribute: () => null,
        tabIndex: 0,
        offsetParent: {},
        getBoundingClientRect: () => ({ width: 100, height: 30 }),
        focus: () => { focusedElement = "SELECT"; }
      };

      const mockContainer = {
        contains: () => false,
        querySelectorAll: (selector) => {
          if (selector.startsWith("input")) {
            return []; // no input fields
          }
          if (selector.startsWith("textarea")) {
            return [mockSelect];
          }
          return [];
        }
      };

      globalThis.window = {
        getComputedStyle: () => ({
          display: "block",
          visibility: "visible",
          opacity: "1",
          position: "static"
        })
      };
      globalThis.document = {
        querySelector: () => null,
        activeElement: null
      };

      const result = focusFirstPageInput(mockContainer);
      assert.equal(result, true);
      assert.equal(focusedElement, "SELECT");
    });

    it("skips focus when a modal backdrop is present", () => {
      globalThis.document = {
        querySelector: (sel) => {
          if (sel.includes("modal-backdrop")) return {};
          return null;
        },
        activeElement: null
      };

      const result = focusFirstPageInput({});
      assert.equal(result, false);
    });
  });

  describe("focusNewPurchaseVendor", () => {
    it("focuses #purchase-vendor-select when New Purchase is opened", () => {
      let vendorFocused = false;
      const mockVendorInput = {
        focus: () => { vendorFocused = true; },
        select: () => {}
      };

      globalThis.document = {
        querySelector: (sel) => {
          if (sel.includes("#purchase-vendor-select")) return mockVendorInput;
          return null;
        }
      };

      const result = focusNewPurchaseVendor();
      assert.equal(result, true);
      assert.equal(vendorFocused, true);
    });

    it("does not steal focus if a modal is open", () => {
      globalThis.document = {
        querySelector: (sel) => {
          if (sel.includes("modal-backdrop")) return {};
          return null;
        }
      };

      const result = focusNewPurchaseVendor();
      assert.equal(result, false);
    });
  });
});

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, clearToken, setToken, getToken } from "./api.js";
import { isNewSaleOrNewPurchase, scheduleAutoFocusFirstInput, scheduleAutoFocusVendor } from "./utils/focus.js";
import { LoginPage } from "./pages/LoginPage.jsx";
import { LandingPage } from "./pages/LandingPage.jsx";
import { LayoutProvider, useLayout } from "./context/LayoutContext.jsx";
import {
  ArrowLeftRight, Banknote, BarChart3, BookOpen, Briefcase, Building2, CalendarDays,
  ClipboardList, Coins, CreditCard, Handshake, Inbox, Landmark, Layers, LayoutDashboard,
  LogOut, Package, PackagePlus, Palette, Receipt, ScrollText, Settings, ShieldCheck,
  Scale, ShoppingCart, Smartphone, Store, Trash2, Truck, TrendingDown, TrendingUp,
  TriangleAlert, Undo2, UserPlus, Users, Wallet, Wrench, X
} from "lucide-react";
import {
  DEVICE_THEME_KEY, THEMES, applyTheme, getThemeStorageKey, migrateTheme,
  readStoredTheme, resolveTheme, saveStoredTheme, toggleThemeValue
} from "./utils/theme.js";
import { SessionExpiredModal } from "./components/SessionExpiredModal.jsx";
import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import { useLanguage } from "./context/LanguageContext.jsx";
import { isSingleBranchStaff } from "./utils/roles.js";
import {
  LEDGER_DEFINITIONS, LEDGERS_GROUP_KEY, isLedgerPackageAllowed,
  isLedgerRouteKey, ledgerByRouteKey
} from "./utils/ledgers.js";
import { loadWithChunkReload } from "./utils/chunkReload.js";

// Landing lightening: portal pages, shell and portal-only modals load on
// demand, so a landing visitor does not download the whole portal app.
// Landing + Login stay eager (first paint / sign-in must be instant).
// loadWithChunkReload: a tab left open across a deploy asks for hashed
// chunks that no longer exist — reload once to self-heal instead of
// crashing into the error boundary (see utils/chunkReload.js).
const lazyNamed = (load, name) =>
  lazy(() => loadWithChunkReload(load).then((m) => ({ default: m[name] })));
const AdminPage = lazyNamed(() => import("./pages/AdminPage.jsx"), "AdminPage");
const CashRegisterPage = lazyNamed(() => import("./pages/CashRegisterPage.jsx"), "CashRegisterPage");
const DashboardPage = lazyNamed(() => import("./pages/DashboardPage.jsx"), "DashboardPage");
const ExpensesPage = lazyNamed(() => import("./pages/ExpensesPage.jsx"), "ExpensesPage");
const InventoryPage = lazyNamed(() => import("./pages/InventoryPage.jsx"), "InventoryPage");
const ItemInventoryHistoryPage = lazyNamed(() => import("./pages/ItemInventoryHistoryPage.jsx"), "ItemInventoryHistoryPage");
const InvoicesPage = lazyNamed(() => import("./pages/InvoicesPage.jsx"), "InvoicesPage");
const PartiesPage = lazyNamed(() => import("./pages/PartiesPage.jsx"), "PartiesPage");
const PurchasesPage = lazyNamed(() => import("./pages/PurchasesPage.jsx"), "PurchasesPage");
const SalesPage = lazyNamed(() => import("./pages/SalesPage.jsx"), "SalesPage");
const TopDashboard = lazyNamed(() => import("./pages/TopDashboard.jsx"), "TopDashboard");
const TopBusinessesPage = lazyNamed(() => import("./pages/TopBusinessesPage.jsx"), "TopBusinessesPage");
const TopPackagesPage = lazyNamed(() => import("./pages/TopPackagesPage.jsx"), "TopPackagesPage");
const TopPaymentsPage = lazyNamed(() => import("./pages/TopPaymentsPage.jsx"), "TopPaymentsPage");
const TopAdminsPage = lazyNamed(() => import("./pages/TopAdminsPage.jsx"), "TopAdminsPage");
const TopSaasAdminsPage = lazyNamed(() => import("./pages/TopSaasAdminsPage.jsx"), "TopSaasAdminsPage");
const TopLoginLogsPage = lazyNamed(() => import("./pages/TopLoginLogsPage.jsx"), "TopLoginLogsPage");
const TopContactMessagesPage = lazyNamed(() => import("./pages/TopContactMessagesPage.jsx"), "TopContactMessagesPage");
const TopDeletedTransactionsPage = lazyNamed(() => import("./pages/TopDeletedTransactionsPage.jsx"), "TopDeletedTransactionsPage");
const ReportsPage = lazyNamed(() => import("./pages/ReportsPage.jsx"), "ReportsPage");
const RepairsPage = lazyNamed(() => import("./pages/RepairsPage.jsx"), "RepairsPage");
const EmployeesPage = lazyNamed(() => import("./pages/EmployeesPage.jsx"), "EmployeesPage");
const TopSettingsPage = lazyNamed(() => import("./pages/TopSettingsPage.jsx"), "TopSettingsPage");
const MfaSetupModal = lazyNamed(() => import("./components/MfaSetupModal.jsx"), "MfaSetupModal");
const ClassicLayout = lazyNamed(() => import("./components/layouts/ClassicLayout.jsx"), "ClassicLayout");
const ConfirmModal = lazyNamed(() => import("./components/ConfirmModal.jsx"), "ConfirmModal");

function PageLoadingFallback() {
  return (
    <div className="page-loading-fallback" role="status" aria-live="polite">
      Loading…
    </div>
  );
}


export const ADMIN_SUB_PAGES = [
  { key: "admin_branches", subKey: "branches", label: "Branches & Outlets", icon: Building2 },
  { key: "admin_users", subKey: "users", label: "Staff Accounts", icon: Users },
  { key: "admin_roles", subKey: "roles", label: "Roles & Permissions", icon: ShieldCheck },
  { key: "admin_partners", subKey: "partners", label: "Partners & Equity", icon: Handshake },
  { key: "admin_company", subKey: "company", label: "Company Profile & Logo", icon: Store },
  { key: "admin_themes", subKey: "themes", label: "Appearance", icon: Palette }
];

export const PURCHASE_SUB_PAGES = [
  { key: "purchases_new", subKey: "new", label: "Create Purchase (Inward Counter)", icon: Inbox, permissionAction: "create" },
  { key: "purchases_history", subKey: "history", label: "Purchases Directory & History", icon: ScrollText, permissionAction: "view" }
];

export const SALE_SUB_PAGES = [
  { key: "sales_new", subKey: "new", label: "Create Sale (POS Counter)", icon: ShoppingCart, permissionAction: "create" },
  { key: "sales_history", subKey: "history", label: "Sale Directory & History", icon: ScrollText, permissionAction: "view" }
];

export const INVENTORY_SUB_PAGES = [
  { key: "inventory_imei", subKey: "imei", label: "Handsets & Serialized IMEIs", icon: Smartphone, permissionAction: "view" },
  { key: "inventory_add_product", subKey: "add_product", label: "Add Product / Accessory", icon: PackagePlus, permissionAction: "view" },
  { key: "inventory_products", subKey: "products", label: "Product Catalog & Stock Levels", icon: Package, permissionAction: "view" },
  { key: "inventory_transfers", subKey: "transfers", label: "Inter-Branch Stock Transfers", icon: ArrowLeftRight, permissionAction: "view" },
  { key: "inventory_returns", subKey: "returns", label: "Returns & RMAs", icon: Undo2, permissionAction: "view" }
];

export const PARTIES_SUB_PAGES = [
  { key: "parties_new", subKey: "new", label: "Party Master & Registration", icon: UserPlus, permissionAction: "create" },
  { key: "parties_directory", subKey: "directory", label: "Party Details & Directory", icon: ScrollText, permissionAction: "view" }
];

export const EXPENSES_SUB_PAGES = [
  { key: "expenses_entry", subKey: "entry", label: "Record Expense (Outflow Counter)", icon: Banknote, permissionAction: "create" },
  { key: "expenses_directory", subKey: "directory", label: "Expense Directory & History", icon: ScrollText, permissionAction: "view" }
];

export const EMPLOYEE_SUB_PAGES = [
  { key: "employees_attendance", subKey: "attendance", label: "Monthly Attendance", icon: CalendarDays },
  { key: "employees_advances", subKey: "advances", label: "Advances & Loans", icon: Banknote },
  { key: "employees_payroll", subKey: "payroll", label: "Salaries & Payroll", icon: Wallet },
  { key: "employees_batch_salary", subKey: "batch_salary", label: "Batch Monthly Salary", icon: Layers },
  { key: "employees_staff", subKey: "staff", label: "Staff Roster & Add Staff", icon: Briefcase },
  { key: "employees_daily", subKey: "daily", label: "Daily Roll Call", icon: ClipboardList }
];

export const REPORT_REGULAR_SUB_PAGES = [
  { key: "reports_pnl", subKey: "pnl", label: "Profit & Loss", icon: BarChart3 },
  { key: "reports_balance_sheet", subKey: "balance_sheet", label: "Balance Sheet", icon: Scale },
  { key: "reports_sales", subKey: "sales", label: "Sales & Turnover", icon: TrendingUp },
  { key: "reports_expenses", subKey: "expenses", label: "Operating Expenses", icon: TrendingDown },
  { key: "reports_inventory", subKey: "inventory", label: "Inventory Valuation", icon: Package },
  { key: "reports_receivables", subKey: "receivables", label: "Accounts Receivable", icon: CreditCard },
  { key: "reports_payables", subKey: "payables", label: "Accounts Payable", icon: Truck },
  { key: "reports_payroll", subKey: "payroll", label: "Salaries & Payroll", icon: Banknote },
  { key: "reports_dividends", subKey: "dividends", label: "Partner Dividends", icon: Handshake }];

// Ledgers head inside Reports (Batch 0): expandable nested group, each
// ledger gated on its existing right/package (utils/ledgers.js).
const LEDGER_ICONS = {
  party: Users,
  partner: Handshake,
  employee: Briefcase,
  cash: Banknote,
  bank: Landmark,
  receivables: CreditCard,
  payables: Truck,
  dividend: Coins
};

export const LEDGER_SUB_PAGES = LEDGER_DEFINITIONS.map((ledger) => ({
  key: ledger.routeKey,
  subKey: ledger.subKey,
  label: ledger.label,
  icon: LEDGER_ICONS[ledger.id] || BookOpen
}));

export const LEDGERS_GROUP = {
  key: LEDGERS_GROUP_KEY,
  subKey: "ledgers",
  label: "Ledgers",
  icon: BookOpen,
  subItems: LEDGER_SUB_PAGES
};

export const REPORT_SUB_PAGES = [...REPORT_REGULAR_SUB_PAGES, LEDGERS_GROUP];

// Flat list including the Ledgers head and its children, for route,
// breadcrumb and active-tab lookups.
export const REPORT_ALL_SUB_PAGES = [...REPORT_REGULAR_SUB_PAGES, LEDGERS_GROUP, ...LEDGER_SUB_PAGES];

export function flattenSubItems(items = []) {
  return items.flatMap((item) => [item, ...flattenSubItems(item.subItems || [])]);
}

// Separate Profit Report removed 23 Dec 2026 (owner directive): old
// bookmarks, typed hashes and saved navigation for it land on Profit &
// Loss, the one remaining profit report. Saved permissions referencing
// the removed key are never rendered and cannot break permission screens.
export function normalizeLegacyTabKey(tabKey) {
  const clean = String(tabKey || "").replace(/^#\/?/, "").toLowerCase().trim();
  if (clean === "reports_profit" || clean === "profit") return "reports_pnl";
  return clean;
}

export const tabs = [
  { key: "dashboard", label: "Dashboard", pageKey: "dashboard", icon: LayoutDashboard },
  {
    key: "purchases",
    label: "Purchases",
    pageKey: "purchases",
    icon: ShoppingCart,
    subItems: PURCHASE_SUB_PAGES
  },
  {
    key: "sales",
    label: "Sales",
    pageKey: "sales",
    icon: Wallet,
    subItems: SALE_SUB_PAGES
  },
  { key: "cash_register", label: "Cash Register", pageKey: "cash_register", icon: Banknote },
  {
    key: "inventory",
    label: "Inventory",
    pageKey: "inventory",
    icon: Package,
    subItems: INVENTORY_SUB_PAGES
  },
  {
    key: "parties",
    label: "Parties & Accounts",
    pageKey: "parties",
    icon: Users,
    subItems: PARTIES_SUB_PAGES
  },
  {
    key: "expenses",
    label: "Expenses",
    pageKey: "expenses",
    icon: TrendingDown,
    subItems: EXPENSES_SUB_PAGES
  },
  { key: "invoices", label: "Invoices", pageKey: "invoices", icon: Receipt },
  { key: "repairs", label: "Repairs", pageKey: "repairs", icon: Wrench },
  {
    key: "employees",
    label: "Salaries & Payroll",
    pageKey: "employees",
    icon: Banknote,
    subItems: EMPLOYEE_SUB_PAGES
  },
  {
    key: "reports",
    label: "Reports",
    pageKey: "reports",
    icon: BarChart3,
    subItems: REPORT_SUB_PAGES
  },
  {
    key: "admin",
    label: "Admin",
    pageKey: "admin",
    icon: Settings,
    subItems: ADMIN_SUB_PAGES
  }
];

export const TOP_ADMIN_TABS = [
  { key: "top_dashboard", label: "Overview", pageKey: "top_dashboard", icon: LayoutDashboard },
  { key: "top_businesses", label: "Businesses & Branches", pageKey: "top_businesses", icon: Building2 },
  { key: "top_packages", label: "Subscription Packages", pageKey: "top_packages", icon: Package },
  { key: "top_subscriptions", label: "Assign Branch Packages", pageKey: "top_subscriptions", icon: Store },
  { key: "top_payments", label: "Pending Payments", pageKey: "top_payments", icon: CreditCard },
  { key: "top_contact_messages", label: "Contact Messages", pageKey: "top_contact_messages", icon: Inbox },
  { key: "top_saas_admins", label: "SaaS Super Admins", pageKey: "top_saas_admins", icon: ShieldCheck },
  { key: "top_admins", label: "Company Administrators", pageKey: "top_admins", icon: Users },
  { key: "top_login_logs", label: "User Login History", pageKey: "top_login_logs", icon: ScrollText },
  { key: "top_deleted_transactions", label: "Deleted Transactions", pageKey: "top_deleted_transactions", icon: Trash2 },
  { key: "top_settings", label: "Platform & Layout", pageKey: "top_settings", icon: Settings }
];

export function roleName(user) {
  return user?.role_name || user?.roleName;
}

export function getRoleLandingRoute(user) {
  if (!user) return "dashboard";
  const role = roleName(user);
  if (role === "top_admin") {
    return "top_dashboard";
  }
  return "dashboard";
}

export function isTabAllowedForUser(user, tabKey) {
  if (!user || !tabKey) return false;
  const role = roleName(user);
  const cleanKey = normalizeLegacyTabKey(tabKey);
  if (!cleanKey || cleanKey === "login" || cleanKey === "landing") return false;

  // 1. SaaS Top Admin
  if (role === "top_admin") {
    return cleanKey.startsWith("top_") || cleanKey === "top_dashboard";
  }

  // Non-top_admin cannot access SaaS Top Admin tabs
  if (cleanKey.startsWith("top_")) {
    return false;
  }

  // 2. Company Admin (business_super_admin, admin)
  if (["business_super_admin", "admin"].includes(role)) {
    if (cleanKey === "dashboard") return true;
    if (cleanKey === "admin" || cleanKey.startsWith("admin_")) return true;
    if (cleanKey === "reports" || cleanKey.startsWith("reports_")) return true;
    return false;
  }

  // 3. Operational Staff (Manager, Cashier, Technician) cannot access admin section
  if (cleanKey === "admin" || cleanKey.startsWith("admin_")) {
    return false;
  }

  // 4. Role-specific explicit route blocks
  if (role === "cashier") {
    if (cleanKey === "employees" || cleanKey.startsWith("employees_")) return false;
    if (cleanKey === "purchases" || cleanKey.startsWith("purchases_")) return false;
    if (cleanKey === "expenses" || cleanKey.startsWith("expenses_")) return false;
    if (cleanKey === "reports" || cleanKey.startsWith("reports_")) return false;
  }

  if (role === "technician") {
    if (cleanKey === "sales" || cleanKey.startsWith("sales_")) return false;
    if (cleanKey === "purchases" || cleanKey.startsWith("purchases_")) return false;
    if (cleanKey === "cash_register") return false;
    if (cleanKey === "expenses" || cleanKey.startsWith("expenses_")) return false;
    if (cleanKey === "employees" || cleanKey.startsWith("employees_")) return false;
    if (cleanKey === "reports" || cleanKey.startsWith("reports_")) return false;
    if (cleanKey === "invoices") return false;
  }

  // 5. Check module/sub-entity permission
  return canUse(user, cleanKey, "view") || canUse(user, cleanKey, "create");
}

export function getVisibleTabs(user) {
  if (!user) return [];
  const role = roleName(user);
  const isTopAdmin = role === "top_admin";
  const isCompanyAdmin = ["business_super_admin", "admin"].includes(role);

  if (isTopAdmin) {
    return TOP_ADMIN_TABS;
  }
  if (isCompanyAdmin) {
    return tabs
      .filter((tab) => ["dashboard", "reports", "admin"].includes(tab.key))
      .map((tab) => {
        if (tab.key !== "reports" || !tab.subItems) return tab;
        // Regular report tabs stay as before; ledger children respect
        // the package ceiling (e.g. no Employee Ledger on Starter).
        const subItems = tab.subItems
          .map((sub) =>
            sub.subItems
              ? { ...sub, subItems: sub.subItems.filter((child) => canUse(user, child.key, "view")) }
              : sub
          )
          .filter((sub) => !sub.subItems || sub.subItems.length > 0);
        return { ...tab, subItems };
      });
  }
  return tabs
    .filter((tab) => {
      if (tab.key === "admin") {
        return ["business_super_admin", "admin"].includes(roleName(user));
      }
      if (tab.key === "purchases") {
        return canUse(user, "purchases", "view") || canUse(user, "purchases", "create");
      }
      if (tab.key === "sales") {
        return canUse(user, "sales", "view") || canUse(user, "sales", "create");
      }
      if (tab.key === "parties") {
        return canUse(user, "parties", "view") || canUse(user, "parties", "create");
      }
      if (tab.key === "expenses") {
        return canUse(user, "expenses", "view") || canUse(user, "expenses", "create");
      }
      if (tab.key === "reports") {
        // Reports appears when ANY report or ledger child is permitted
        // (e.g. a Manager entitled only to the Party Ledger).
        return REPORT_ALL_SUB_PAGES.some(
          (sub) => sub.key !== LEDGERS_GROUP_KEY && canUse(user, sub.key, "view")
        );
      }
      return canUse(user, tab.pageKey);
    })
    .map((tab) => {
      if (tab.key === "purchases" && tab.subItems) {
        const canCreate = canUse(user, "purchases", "create");
        const canView = canUse(user, "purchases", "view");
        const filteredSubs = tab.subItems.filter((sub) => {
          if (sub.key === "purchases_new") return canCreate;
          if (sub.key === "purchases_history") return canView;
          return true;
        });
        return { ...tab, subItems: filteredSubs };
      }
      if (tab.key === "sales" && tab.subItems) {
        const canCreate = canUse(user, "sales", "create");
        const canView = canUse(user, "sales", "view");
        const filteredSubs = tab.subItems.filter((sub) => {
          if (sub.key === "sales_new" || sub.key === "sales_checkout") return canCreate;
          if (sub.key === "sales_history") return canView;
          return true;
        });
        return { ...tab, subItems: filteredSubs };
      }
      if (tab.key === "parties" && tab.subItems) {
        const canCreate = canUse(user, "parties", "create");
        const canView = canUse(user, "parties", "view");
        const filteredSubs = tab.subItems.filter((sub) => {
          if (sub.key === "parties_new") return canCreate;
          if (sub.key === "parties_directory") return canView;
          return true;
        });
        return { ...tab, subItems: filteredSubs };
      }
      if (tab.key === "expenses" && tab.subItems) {
        const canCreate = canUse(user, "expenses", "create");
        const canView = canUse(user, "expenses", "view");
        const filteredSubs = tab.subItems.filter((sub) => {
          if (sub.key === "expenses_entry") return canCreate;
          if (sub.key === "expenses_directory") return canView;
          return true;
        });
        return { ...tab, subItems: filteredSubs };
      }
      if (tab.key === "reports" && tab.subItems) {
        const filteredSubs = tab.subItems
          .map((sub) =>
            sub.subItems
              ? { ...sub, subItems: sub.subItems.filter((child) => canUse(user, child.key, "view")) }
              : sub
          )
          .filter((sub) =>
            sub.subItems ? sub.subItems.length > 0 : canUse(user, sub.key, "view")
          );
        return { ...tab, subItems: filteredSubs };
      }
      if (tab.key === "inventory" && tab.subItems) {
        const canViewInventory = canUse(user, "inventory", "view");
        const filteredSubs = tab.subItems.filter(() => canViewInventory);
        return { ...tab, subItems: filteredSubs };
      }
      return tab;
    });
}

export const SUB_ENTITY_MAP = {
  purchases_new: "purchases",
  purchases_history: "purchases",
  sales_new: "sales",
  sales_history: "sales",
  sales_checkout: "sales",
  inventory_imei: "inventory",
  inventory_add_product: "inventory",
  inventory_products: "inventory",
  inventory_transfers: "inventory",
  inventory_returns: "inventory",
  parties_new: "parties",
  parties_directory: "parties",
  expenses_entry: "expenses",
  expenses_directory: "expenses",
  models: "inventory",
  products: "inventory",
  categories: "inventory",
  stock_adjustments: "inventory",
  qr_tags: "inventory",
  imei_history: "inventory",
  transfers: "inventory",
  stock_transfers: "inventory",
  quotations: "sales",
  deliveries: "sales",
  loyalty_discounts: "sales",
  promotions: "sales",
  sale_returns: "sales",
  order_returns: "sales",
  purchase_returns: "purchases",
  supplier_prices: "purchases",
  salaries: "employees",
  attendance: "employees",
  advances: "employees",
  commissions: "employees",
  employees_attendance: "employees",
  employees_advances: "employees",
  employees_payroll: "employees",
  employees_batch_salary: "employees",
  employees_staff: "employees",
  employees_daily: "employees",
  pnl: "reports",
  profit: "reports",
  reports_profit: "reports",
  reports_inventory: "reports",
  reports_receivables: "reports",
  reports_payables: "reports",
  reports_sales: "reports",
  reports_expenses: "reports",
  reports_payroll: "reports",
  reports_dividends: "reports",
  reports_balance_sheet: "reports",
  inventory_valuation: "reports",
  receivables: "reports",
  payables: "reports",
  technician_workbench: "repairs",
  warranty_claims: "repairs",
  bank_accounts: "cash_register",
  reports_ledgers_party: "parties",
  reports_ledgers_employee: "employees",
  reports_ledgers_cash: "cash_register",
  reports_ledgers_bank: "cash_register",
  reports_ledgers_receivables: "reports_receivables",
  reports_ledgers_payables: "reports_payables"
};

export function canUse(user, pageKey, actionKey = "view") {
  if (!user) return false;
  const role = roleName(user);

  let targetPage = pageKey;
  let targetAction = actionKey;
  if (pageKey === "purchases_new") {
    targetPage = "purchases";
    if (actionKey === "view") targetAction = "create";
  } else if (pageKey === "purchases_history") {
    targetPage = "purchases";
    if (actionKey === "view") targetAction = "view";
  } else if (pageKey === "sales_new" || pageKey === "sales_checkout") {
    targetPage = "sales";
    if (actionKey === "view") targetAction = "create";
  } else if (pageKey === "sales_history") {
    targetPage = "sales";
    if (actionKey === "view") targetAction = "view";
  } else if (pageKey === "parties_new") {
    targetPage = "parties";
    if (actionKey === "view") targetAction = "create";
  } else if (pageKey === "parties_directory") {
    targetPage = "parties";
    if (actionKey === "view") targetAction = "view";
  } else if (pageKey === "expenses_entry") {
    targetPage = "expenses";
    if (actionKey === "view") targetAction = "create";
  } else if (pageKey === "expenses_directory") {
    targetPage = "expenses";
    if (actionKey === "view") targetAction = "view";
  } else if (pageKey.startsWith("inventory_")) {
    targetPage = "inventory";
    targetAction = "view";
  } else if (pageKey.startsWith("employees_")) {
    // Salaries & Payroll subpage routes (employees_attendance,
    // employees_payroll, ...) are gated on the parent "employees"
    // right/package module, same as inventory_* subpages.
    targetPage = "employees";
    targetAction = "view";
  }

  if (role === "top_admin") {
    return targetPage.startsWith("top_") || targetPage === "admin";
  }

  // Salaries & Payroll is Manager-only among staff roles; explicit
  // Cashier/Technician route blocks stay even with stray saved grants.
  if ((role === "cashier" || role === "technician") && targetPage === "employees") {
    return false;
  }


  // Ledgers under Reports: per-ledger gate BEFORE the generic reports
  // package rule and Manager reports_* fallback, so a stray saved grant
  // can never widen a ledger. Cashier/Technician stay blocked from
  // Reports entirely; Partner/Dividend ledgers are Company-Admin only.
  if (isLedgerRouteKey(targetPage)) {
    if (targetAction !== "view") {
      return false;
    }
    if (role === "cashier" || role === "technician") {
      return false;
    }
    if (targetPage === LEDGERS_GROUP_KEY) {
      return LEDGER_DEFINITIONS.some((ledger) => canUse(user, ledger.routeKey, targetAction));
    }
    const ledger = ledgerByRouteKey(targetPage);
    const companyAdmin = ["business_super_admin", "admin"].includes(role);
    if (ledger.companyAdminOnly && !companyAdmin) {
      return false;
    }
    let ledgerAllowedPages =
      user?.allowedPages ||
      user?.allowed_pages ||
      user?.subscriptionPlan?.allowedPages ||
      user?.subscription_plan?.allowed_pages;
    if (typeof ledgerAllowedPages === "string") {
      try {
        ledgerAllowedPages = JSON.parse(ledgerAllowedPages);
      } catch {
        ledgerAllowedPages = null;
      }
    }
    if (
      Array.isArray(ledgerAllowedPages) &&
      ledgerAllowedPages.length > 0 &&
      !isLedgerPackageAllowed(targetPage, ledgerAllowedPages) &&
      !(ledger.companyAdminOnly && companyAdmin)
    ) {
      return false;
    }
    if (companyAdmin) {
      return true;
    }
    // Package already checked for the ledger itself; delegate the rights
    // check to the existing permission without re-narrowing by package.
    return canUse(
      { ...user, allowedPages: undefined, allowed_pages: undefined, subscriptionPlan: undefined, subscription_plan: undefined },
      ledger.permission,
      targetAction
    );
  }

  // Enforce branch subscription plan package entitlements if configured
  let allowedPages =
    user?.allowedPages ||
    user?.allowed_pages ||
    user?.subscriptionPlan?.allowedPages ||
    user?.subscription_plan?.allowed_pages;
  if (typeof allowedPages === "string") {
    try {
      allowedPages = JSON.parse(allowedPages);
    } catch {
      allowedPages = null;
    }
  }
  if (Array.isArray(allowedPages) && allowedPages.length > 0) {
    let isPackageAllowed = allowedPages.includes(targetPage);
    if (!isPackageAllowed) {
      if (targetPage === "reports" || targetPage.startsWith("reports_")) {
        isPackageAllowed =
          allowedPages.includes("reports") ||
          allowedPages.includes(targetPage) ||
          allowedPages.includes("reports_inventory") ||
          allowedPages.includes("reports_receivables") ||
          allowedPages.includes("reports_payables") ||
          allowedPages.includes("admin") ||
          ["business_super_admin", "admin"].includes(role);
      } else if (targetPage === "branches") {
        isPackageAllowed = allowedPages.includes("admin") || ["business_super_admin", "admin"].includes(role);
      } else if (
        targetPage === "employees" ||
        ["attendance", "advances", "salaries", "commissions"].includes(targetPage)
      ) {
        // Mirror backend isPackagePageAllowed employee/payroll alias:
        // employees / salaries / payroll / admin in the package.
        isPackageAllowed =
          allowedPages.includes("employees") ||
          allowedPages.includes("salaries") ||
          allowedPages.includes("payroll") ||
          allowedPages.includes("staff") ||
          allowedPages.includes("admin") ||
          ["business_super_admin", "admin"].includes(role);
      } else if (targetPage === "repairs") {
        isPackageAllowed =
          allowedPages.includes("repairs") ||
          allowedPages.includes("admin") ||
          ["business_super_admin", "admin"].includes(role);
      } else if (targetPage === "products" || targetPage === "categories" || targetPage === "models") {
        isPackageAllowed =
          allowedPages.includes("inventory") ||
          allowedPages.includes("sales") ||
          allowedPages.includes("purchases") ||
          allowedPages.includes("repairs") ||
          allowedPages.includes("admin") ||
          ["business_super_admin", "admin"].includes(role);
      } else if (["business_super_admin", "admin"].includes(role)) {
        isPackageAllowed = true;
      }
    }
    if (!isPackageAllowed) {
      return false;
    }
  }

  // Branch-level operational modules:
  // Purchases, Sales, Cash Register, Inventory, Parties, Expenses, Invoices, Repairs, Salaries & Payroll (employees)
  const BRANCH_OPERATIONAL_PAGES = [
    "purchases",
    "sales",
    "cash_register",
    "inventory",
    "parties",
    "expenses",
    "invoices",
    "repairs",
    "employees"
  ];

  // Company Admin Panel:
  // Company Admins govern the business and only access Dashboard, Reports, and Admin Management.
  // All operational pages are branch-only operations and cannot be directly executed by Company Admin.
  if (["business_super_admin", "admin"].includes(role)) {
    if (["create", "close", "reopen", "verify"].includes(targetAction) && (BRANCH_OPERATIONAL_PAGES.includes(targetPage) || targetPage.startsWith("employees_") || targetPage === "returns")) {
      return false;
    }
    return true;
  }

  // Partner dividends are Company-Admin-only, even if an old saved
  // permission grants reports/dividends to a Manager.
  if (targetPage === "reports_dividends" || targetPage === "dividends") {
    return false;
  }

  // Global view allowances:
  if (targetPage === "notifications" && targetAction === "view") {
    return true;
  }
  if (targetPage === "branches" && targetAction === "view") {
    return false;
  }

  // Staff roles (manager, cashier, etc.):
  // 1. Direct permission check in user.permissions
  const effectivePageKey = (targetPage.startsWith("reports_") && !user?.permissions?.some(r => (r.page_key || r.pageKey) === targetPage)) ? "reports" : targetPage;
  const directPermission = user?.permissions?.find(
    (row) => (row.page_key || row.pageKey) === effectivePageKey && (row.action_key || row.actionKey) === targetAction
  );
  if (directPermission !== undefined) {
    return Boolean(directPermission.is_allowed ?? directPermission.isAllowed);
  }

  // 2. Catalog viewing allowance for operational staff
  if ((targetPage === "products" || targetPage === "categories" || targetPage === "models") && targetAction === "view") {
    const hasAnyOps = user?.permissions?.some(
      (p) => ["inventory", "sales", "purchases", "invoices", "repairs", "cash_register"].includes(p.page_key || p.pageKey) && Boolean(p.is_allowed ?? p.isAllowed)
    );
    if (hasAnyOps || ["manager", "cashier"].includes(role)) {
      return true;
    }
  }

  // 3. Parent module mapped permission check in user.permissions
  const parentModule = SUB_ENTITY_MAP[targetPage];
  if (parentModule) {
    const parentPermission = user?.permissions?.find(
      (row) => (row.page_key || row.pageKey) === parentModule && (row.action_key || row.actionKey) === targetAction
    );
    if (parentPermission !== undefined) {
      return Boolean(parentPermission.is_allowed ?? parentPermission.isAllowed);
    }
  }

  // 4. Fallback defaults for manager/cashier
  if (role === "manager") {
    const managerDefaultPages = [
      "dashboard", "sales", "purchases", "cash_register",
      "inventory", "parties", "expenses", "invoices",
      "repairs", "employees", "reports"
    ];
    const targetModule = parentModule || targetPage;
    if (targetAction === "view") {
      return managerDefaultPages.includes(targetModule) || targetPage.startsWith("reports_");
    }
    if (targetAction === "create" || targetAction === "edit") {
      return managerDefaultPages.includes(targetModule);
    }
    if (targetAction === "delete") {
      return ["sales", "purchases", "inventory", "parties", "expenses", "invoices", "repairs"].includes(targetModule);
    }
    if (targetAction === "close" || targetAction === "verify") {
      return targetModule === "cash_register";
    }
    if (targetAction === "payment") {
      return targetModule === "invoices";
    }
    return false;
  }

  if (role === "cashier") {
    const cashierDefaultPages = [
      "dashboard", "sales", "cash_register", "invoices",
      "parties", "repairs", "inventory"
    ];
    const targetModule = parentModule || targetPage;
    if (targetAction === "view") {
      return cashierDefaultPages.includes(targetModule);
    }
    if (targetAction === "create" || targetAction === "payment" || targetAction === "close") {
      return ["sales", "cash_register", "invoices", "parties", "repairs"].includes(targetModule);
    }
    return false;
  }

  if (role === "technician") {
    const technicianDefaultPages = ["dashboard", "repairs", "inventory", "parties"];
    const targetModule = parentModule || targetPage;
    if (targetAction === "view") {
      return technicianDefaultPages.includes(targetModule);
    }
    if (targetModule === "repairs") {
      return ["view", "create", "edit", "delete"].includes(targetAction);
    }
    return false;
  }

  return false;
}

export function canUseTheme() {
  // Teal Fresh / Dark with the Day/Night switch is available in every
  // portal; it is not gated by subscription package.
  return true;
}

export function canUseLanguage(user) {
  if (!user) return true;
  const role = roleName(user);
  if (role === "top_admin") return true;

  // Enforce company / branch subscription plan package entitlements if configured
  let allowedPages =
    user?.allowedPages ||
    user?.allowed_pages ||
    user?.subscriptionPlan?.allowedPages ||
    user?.subscription_plan?.allowed_pages;
  if (typeof allowedPages === "string") {
    try {
      allowedPages = JSON.parse(allowedPages);
    } catch {
      allowedPages = null;
    }
  }
  if (Array.isArray(allowedPages)) {
    if (!allowedPages.includes("dual_language")) {
      return false;
    }
  }

  // Check if role/user permission explicitly denies dual_language
  if (Array.isArray(user?.permissions)) {
    const denied = user.permissions.find(
      (p) => (p.page_key || p.pageKey) === "dual_language" && Number(p.is_allowed ?? p.isAllowed) === 0
    );
    if (denied) return false;
  }

  return true;
}

export { getThemeStorageKey, THEMES };
import { ThemeSwitcher } from "./components/ThemeSwitcher.jsx";
export { ThemeSwitcher };

export function BranchSubscriptionExpiredScreen({ branch, expiredOn, onLogout, hideBranch = false }) {
  const formattedDate = expiredOn || "earlier";
  const branchName = branch?.name || branch?.branch_name || "This Branch";
  const branchCode = branch?.code || branch?.branch_code || "";

  return (
    <div
      className="subscription-expired-screen"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        minHeight: "100vh",
        background: "var(--bg, #0b0f19)",
        color: "var(--text, #f1f5f9)",
        padding: "1.5rem",
        boxSizing: "border-box"
      }}
    >
      <div
        className="subscription-expired-card"
        style={{
          maxWidth: "560px",
          width: "100%",
          background: "var(--surface, #131b2e)",
          border: "1px solid var(--border, #223048)",
          borderRadius: "16px",
          padding: "2.5rem 2rem",
          textAlign: "center",
          boxShadow: "0 20px 50px rgba(0, 0, 0, 0.4)",
          position: "relative"
        }}
      >
        <div
          style={{
            width: "72px",
            height: "72px",
            borderRadius: "50%",
            background: "rgba(239, 68, 68, 0.15)",
            border: "2px solid rgba(239, 68, 68, 0.4)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 1.5rem auto",
            fontSize: "2rem"
          }}
        >
          <TriangleAlert size={32} strokeWidth={1.5} aria-hidden="true" />
        </div>

        <span
          className="badge badge-danger"
          style={{
            fontSize: "0.8rem",
            padding: "0.35rem 0.85rem",
            marginBottom: "1rem",
            display: "inline-flex",
            alignItems: "center",
            gap: "0.4rem"
          }}
        >
          {hideBranch ? "Subscription expired" : `${branchName} ${branchCode ? `(${branchCode})` : ""} — subscription expired`}
        </span>

        <h2
          style={{
            fontSize: "1.6rem",
            margin: "0.5rem 0 1rem 0",
            fontWeight: 600,
            color: "var(--text, #f1f5f9)"
          }}
        >
          {hideBranch ? "Operations Paused" : "Branch Operations Paused"}
        </h2>

        <div
          style={{
            background: "rgba(239, 68, 68, 0.08)",
            border: "1px solid rgba(239, 68, 68, 0.25)",
            borderRadius: "10px",
            padding: "1.25rem",
            margin: "1.25rem 0 2rem 0",
            fontSize: "1.05rem",
            lineHeight: 1.55,
            color: "var(--text, #f1f5f9)"
          }}
        >
          <p style={{ margin: "0 0 0.5rem 0", fontWeight: 600 }}>
            {hideBranch ? `Subscription expired on ${formattedDate}.` : `This branch's subscription expired on ${formattedDate}.`}
          </p>
          <p style={{ margin: 0, color: "var(--text-muted, #94a3b8)" }}>
            All operations are paused. Please contact your Company Admin to renew.
          </p>
        </div>

        <div style={{ display: "flex", justifyContent: "center" }}>
          <button
            type="button"
            className="btn btn-danger btn-lg"
            style={{
              minWidth: "180px",
              padding: "0.85rem 2rem",
              fontSize: "1.05rem",
              fontWeight: 600,
              cursor: "pointer",
              borderRadius: "8px"
            }}
            onClick={onLogout}
          >
            <LogOut size={16} strokeWidth={1.5} aria-hidden="true" /> Logout
          </button>
        </div>
      </div>
    </div>
  );
}

function AppContent() {
  const { language, setLanguage, isRtl, t, formatCurrency } = useLanguage();
  useLayout(); // one shell for every portal; layout choice is retired
  const [session, setSession] = useState(null);
  const [guestView, setGuestView] = useState(() => {
    try {
      if (typeof window !== "undefined") {
        const hash = window.location.hash.toLowerCase();
        const path = window.location.pathname.toLowerCase();
        if (hash.includes("login") || path === "/login" || path.endsWith("/login")) {
          return "login";
        }
        return "landing";
      }
    } catch {}
    return "login";
  });

  useEffect(() => {
    function handleHashChange() {
      try {
        const hash = window.location.hash.toLowerCase();
        const path = window.location.pathname.toLowerCase();
        if (hash.includes("login") || path === "/login" || path.endsWith("/login")) {
          setGuestView("login");
        } else if (hash.includes("landing") || hash === "" || hash === "#") {
          setGuestView("landing");
        } else if (session) {
          const h = normalizeLegacyTabKey(window.location.hash);
          if (h && h !== "login" && h !== "landing") {
            if (isTabAllowedForUser(session, h)) {
              setActiveTab(h);
            } else {
              const landing = getRoleLandingRoute(session);
              setActiveTab(landing);
              try {
                window.location.hash = landing;
              } catch {}
              setError(t ? t("nav.access_denied", "You don't have access to that page.") : "You don't have access to that page.");
            }
          }
        }
      } catch {}
    }
    window.addEventListener("hashchange", handleHashChange);
    window.addEventListener("popstate", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
      window.removeEventListener("popstate", handleHashChange);
    };
  }, [session, t]);
  const [subscriptionExpiredData, setSubscriptionExpiredData] = useState(null);
  const [sessionExpiredData, setSessionExpiredData] = useState(null);
  const [activeTab, setActiveTab] = useState(() => {
    try {
      if (typeof window !== "undefined" && window.location.hash) {
        const h = normalizeLegacyTabKey(window.location.hash);
        if (h && h !== "login" && h !== "landing") {
          return h;
        }
      }
    } catch {}
    return "dashboard";
  });
  const [branches, setBranches] = useState([]);
  const [models, setModels] = useState([]);
  const [parties, setParties] = useState([]);
  const [products, setProducts] = useState([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(() => {
    try {
      return localStorage.getItem("mp_sidebar_collapsed") === "true";
    } catch {
      return false;
    }
  });

  const toggleSidebar = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("mp_sidebar_collapsed", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [theme, setTheme] = useState(() => readStoredTheme(DEVICE_THEME_KEY));

  useEffect(() => {
    if (session && activeTab) {
      if (!isTabAllowedForUser(session, activeTab)) {
        const landing = getRoleLandingRoute(session);
        setActiveTab(landing);
        try {
          window.location.hash = landing;
        } catch {}
        setError(t ? t("nav.access_denied", "You don't have access to that page.") : "You don't have access to that page.");
        return;
      }
      try {
        const currentHash = window.location.hash.replace(/^#\/?/, "").toLowerCase().trim();
        if (currentHash !== activeTab) {
          window.location.hash = activeTab;
        }
      } catch {}
    }
  }, [session, activeTab, t]);

  useEffect(() => {
    function handleSubExpired(e) {
      setSubscriptionExpiredData(e.detail);
    }
    window.addEventListener("pos:subscription_expired", handleSubExpired);
    return () => window.removeEventListener("pos:subscription_expired", handleSubExpired);
  }, []);

  useEffect(() => {
    function handleSessionExpired(e) {
      setSessionExpiredData(e.detail || { message: "Your session has expired. Please log in again to continue." });
    }
    window.addEventListener("pos:session_expired", handleSessionExpired);
    return () => window.removeEventListener("pos:session_expired", handleSessionExpired);
  }, []);

  // Periodic client-side check to proactively detect expired JWT tokens while user is idle
  useEffect(() => {
    if (!session) return;
    const checkTokenExpiry = () => {
      const token = getToken();
      if (!token) return;
      try {
        const parts = token.split(".");
        if (parts.length === 3) {
          const payload = JSON.parse(atob(parts[1]));
          if (payload.exp && Date.now() >= payload.exp * 1000) {
            window.dispatchEvent(
              new CustomEvent("pos:session_expired", {
                detail: { message: "Your session has expired. Please log in again to continue." }
              })
            );
          }
        }
      } catch {
        // ignore
      }
    };
    const timer = setInterval(checkTokenExpiry, 30000);
    return () => clearInterval(timer);
  }, [session]);

  // Load the user's scoped theme whenever the session changes. The user's
  // own saved choice wins, then the device choice from the login screen,
  // then any company default, then Teal Fresh. Removed palettes migrate
  // by lightness and the migrated value is saved back to both layers.
  useEffect(() => {
    if (!session) {
      // Guest views (landing and login) use the shared device choice.
      const deviceTheme = readStoredTheme(DEVICE_THEME_KEY);
      setTheme(deviceTheme);
      applyTheme(deviceTheme);
      return;
    }
    const userKey = getThemeStorageKey(session);
    let userChoice = null;
    let deviceChoice = null;
    try {
      userChoice = localStorage.getItem(userKey);
      deviceChoice = localStorage.getItem(DEVICE_THEME_KEY);
    } catch {
      // Storage unavailable; fall through to the default.
    }
    const resolved = resolveTheme({
      userChoice,
      deviceChoice,
      companyDefault: session.company_theme || session.companyTheme || session.default_theme || session.defaultTheme
    });
    saveStoredTheme(userKey, resolved);
    saveStoredTheme(DEVICE_THEME_KEY, resolved);
    setTheme(resolved);
    applyTheme(resolved);
  }, [session?.id, session?.business_id, session?.businessId, session?.branch_id, session?.branchId, guestView]);

  // Persist theme changes to this user's scoped key and the device key, so
  // the login screen and the next session open in the same theme.
  useEffect(() => {
    const migrated = migrateTheme(theme);
    applyTheme(migrated);
    saveStoredTheme(DEVICE_THEME_KEY, migrated);
    if (session) {
      saveStoredTheme(getThemeStorageKey(session), migrated);
    }
  }, [theme, session?.id, guestView]);

  useEffect(() => {
    if (!getToken()) return;
    api.me()
      .then((data) => {
        setSession(data.user);
        const currentHash = normalizeLegacyTabKey(window.location.hash);
        if (!currentHash || currentHash === "login" || currentHash === "landing" || !isTabAllowedForUser(data.user, currentHash)) {
          const landing = getRoleLandingRoute(data.user);
          setActiveTab(landing);
          try {
            window.location.hash = landing;
          } catch {}
        }
      })
      .catch((err) => {
        clearToken();
        if (err?.message) {
          setError(err.message);
        }
      });
  }, [refreshKey]);

  useEffect(() => {
    if (!session) {
      return;
    }

    if (roleName(session) === "top_admin") {
      setBranches([]);
      setModels([]);
      setParties([]);
      setProducts([]);
      return;
    }

    Promise.all([api.branches(), api.models(), api.parties(), api.products().catch(() => [])])
      .then(([branchRows, modelRows, partyRows, productRows]) => {
        setBranches(branchRows);
        setModels(modelRows);
        setParties(partyRows);
        setProducts(productRows || []);
      })
      .catch((loadError) => setError(loadError.message));
  }, [session, refreshKey]);

  const hasThemeAccess = canUseTheme(session);
  const hasLanguageAccess = canUseLanguage(session);

  // If active user lacks dual language module access, reset and enforce English
  useEffect(() => {
    if (session && !hasLanguageAccess && language !== "en") {
      setLanguage("en");
    }
  }, [session, hasLanguageAccess, language, setLanguage]);

  // On Landing Page, strictly enforce English with no language switching
  useEffect(() => {
    if (!session && guestView === "landing" && language !== "en") {
      setLanguage("en");
    }
  }, [session, guestView, language, setLanguage]);

  const handleSelectTheme = (newTheme) => {
    setTheme(migrateTheme(newTheme));
  };

  const handleToggleTheme = () => {
    if (typeof document !== "undefined") {
      document.documentElement.classList.add("theme-transitioning");
      window.setTimeout(() => {
        document.documentElement.classList.remove("theme-transitioning");
      }, 700);
    }
    setTheme((previous) => toggleThemeValue(previous));
  };

  // Former header cycle control, now the Day/Night toggle.
  const handleCycleTheme = handleToggleTheme;

  const userRole = roleName(session);
  const isTopAdmin = userRole === "top_admin";
  const isCompanyAdmin = ["business_super_admin", "admin"].includes(userRole);
  const isBranchPortal = isSingleBranchStaff(session);

  const handleSwitchBranch = (newBranchId) => {
    if (isBranchPortal) return; // staff are bound to their one branch
    const selected = branches.find((b) => String(b.id) === String(newBranchId));
    if (selected) {
      const isBranchExp =
        selected.is_expired ||
        selected.isExpired ||
        selected.effective_status === "expired" ||
        selected.subscription_status === "expired";
      if (isBranchExp) {
        setError(`Branch "${selected.name}" subscription is expired and cannot be selected.`);
        return;
      }
      setSession((prev) => ({
        ...prev,
        branch_id: selected.id,
        branchId: selected.id,
        branch_name: selected.name,
        branchName: selected.name,
        branch_code: selected.code,
        branchCode: selected.code
      }));
    }
  };

  // When on branch manager/cashier portal, only show branches in drop down list which he is allocated to
  const allocatedBranches = useMemo(() => {
    if (isTopAdmin || isCompanyAdmin) return branches;
    const userAllocatedBranchId = session?.branch_id || session?.branchId;
    if (userAllocatedBranchId) {
      const matched = branches.filter((b) => Number(b.id) === Number(userAllocatedBranchId));
      if (matched.length > 0) return matched;
      return [
        {
          id: userAllocatedBranchId,
          name: session?.branch_name || session?.branchName || "Assigned Branch",
          code: session?.branch_code || session?.branchCode || ""
        }
      ];
    }
    return branches;
  }, [branches, session, isTopAdmin, isCompanyAdmin]);

  const canSwitchBranch = false; // staff never switch; Company Admin uses page selectors

  const currentBranchId = useMemo(() => {
    if (session?.branch_id || session?.branchId) return session?.branch_id || session?.branchId;
    if (allocatedBranches && allocatedBranches.length > 0) return allocatedBranches[0].id;
    return null;
  }, [session, allocatedBranches]);

  const currentBranchName = useMemo(() => {
    if (session?.branch_name) return session.branch_name;
    if (session?.branchName) return session.branchName;
    if (currentBranchId) {
      const found = allocatedBranches.find((b) => Number(b.id) === Number(currentBranchId));
      if (found) return found.name;
    }
    if (allocatedBranches.length === 1) return allocatedBranches[0].name;
    if (allocatedBranches.length > 1) return allocatedBranches[0].name;
    return isTopAdmin ? "All Tenants" : "Main Branch";
  }, [session, currentBranchId, allocatedBranches, isTopAdmin]);

  const companyName = session?.business_name || session?.businessName || (isTopAdmin ? "SaaS Top Admin" : "Company");
  const companyCode = session?.business_code || session?.businessCode || (isTopAdmin ? "ROOT" : "");
  const companyLogo = session?.business_logo || session?.logo_url || session?.businessLogo || null;
  const companyPhone = session?.business_phone || session?.businessPhone || session?.phone || "";
  const receiptFooter = session?.receiptFooter || session?.receipt_footer || session?.business_receipt_footer || "";

  if (typeof window !== "undefined") {
    window.__POS_COMPANY_NAME__ = companyName;
    window.__POS_COMPANY_LOGO__ = companyLogo;
    window.__POS_COMPANY_PHONE__ = companyPhone;
    window.__POS_RECEIPT_FOOTER__ = receiptFooter;
  }

  const context = useMemo(
    () => ({
      session,
      companyName,
      companyLogo,
      receiptFooter,
      branches: allocatedBranches,
      isTopAdmin,
      isCompanyAdmin,
      isSingleBranchStaff: isBranchPortal,
      models,
      setModels,
      parties,
      products,
      setProducts,
      theme,
      setTheme: handleSelectTheme,
      toggleTheme: handleToggleTheme,
      hasThemeAccess,
      hasLanguageAccess,
      canUseLanguage: () => hasLanguageAccess,
      language,
      isRtl,
      t,
      formatCurrency,
      canUseTheme: () => hasThemeAccess,
      can: (pageKey, actionKey = "view") => canUse(session, pageKey, actionKey),
      refreshAll: () => setRefreshKey((value) => value + 1),
      switchBranch: handleSwitchBranch,
      error,
      setError,
      clearError: () => setError("")
    }),
    [session, companyName, companyLogo, receiptFooter, allocatedBranches, isTopAdmin, isCompanyAdmin, isBranchPortal, models, parties, products, setProducts, theme, hasThemeAccess, hasLanguageAccess, error, language]
  );

  const [topNavParams, setTopNavParams] = useState({});

  // Availing package(s) information for the sidebar
  const availedPackages = useMemo(() => {
    if (isTopAdmin) {
      return [
        {
          name: "SaaS Platform Owner",
          statusLabel: "Master",
          statusClass: "status-success",
          branchCount: 0
        }
      ];
    }

    if (branches && branches.length > 0) {
      const planMap = new Map();
      branches.forEach((b) => {
        const pName = b.plan_name || session?.subscriptionPlan?.name || "Starter Monthly";
        const effectiveStatus = b.effective_status || b.subscription_status || "active";
        if (planMap.has(pName)) {
          const item = planMap.get(pName);
          item.branchCount += 1;
        } else {
          let statusLabel = "Active";
          let statusClass = "status-success";
          if (effectiveStatus === "trialing") {
            statusLabel = "Trial";
            statusClass = "status-info";
          } else if (effectiveStatus === "grace") {
            statusLabel = "Grace";
            statusClass = "status-warning";
          } else if (effectiveStatus === "expired" || effectiveStatus === "suspended") {
            statusLabel = "Expired";
            statusClass = "status-danger";
          } else if (b.days_left !== null && b.days_left <= 7 && b.days_left >= 0) {
            statusLabel = `${b.days_left}d left`;
            statusClass = "status-warning";
          }
          planMap.set(pName, {
            name: pName,
            statusLabel,
            statusClass,
            branchCount: 1
          });
        }
      });
      return Array.from(planMap.values());
    }

    const defaultPlanName = session?.subscriptionPlan?.name || "Starter Monthly";
    const status = session?.subscriptionPlan?.status || "active";
    let statusLabel = "Active";
    let statusClass = "status-success";
    if (status === "trialing") {
      statusLabel = "Trial";
      statusClass = "status-info";
    } else if (status === "expired" || status === "suspended") {
      statusLabel = "Expired";
      statusClass = "status-danger";
    } else if (session?.subscriptionPlan?.daysLeft !== null && session?.subscriptionPlan?.daysLeft <= 7 && session?.subscriptionPlan?.daysLeft >= 0) {
      statusLabel = `${session.subscriptionPlan.daysLeft}d left`;
      statusClass = "status-warning";
    }

    return [
      {
        name: defaultPlanName,
        statusLabel,
        statusClass,
        branchCount: 1
      }
    ];
  }, [isTopAdmin, session, branches]);

  // Automatically clear error notifications on tab/page change
  useEffect(() => {
    setError("");
  }, [activeTab]);

  // Auto-dismiss errors after timeout
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => {
      setError("");
    }, 8000);
    return () => clearTimeout(timer);
  }, [error]);

  // User profile & logout confirmation
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const userMenuRef = useRef(null);

  // Close user panel when clicking elsewhere on the page
  useEffect(() => {
    if (!userDropdownOpen) return;
    function handleClickOutside(event) {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target)) {
        setUserDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
    };
  }, [userDropdownOpen]);

  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showEditProfileModal, setShowEditProfileModal] = useState(false);
  const [showMfaModal, setShowMfaModal] = useState(false);
  const [mfaTargetUser, setMfaTargetUser] = useState(null);
  const [editProfileForm, setEditProfileForm] = useState({ fullName: "", email: "", password: "" });
  const [editProfileError, setEditProfileError] = useState("");
  const [editProfileSuccess, setEditProfileSuccess] = useState("");
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  // Notification state
  const [notifications, setNotifications] = useState([]);
  const [notifDropdownOpen, setNotifDropdownOpen] = useState(false);
  const notifBellRef = useRef(null);

  // Fetch notifications periodically
  useEffect(() => {
    if (!session || isTopAdmin) return;
    const fetchNotifications = () => {
      api.notifications()
        .then((data) => {
          const items = Array.isArray(data) ? data : (data?.notifications || data?.rows || []);
          setNotifications(items);
        })
        .catch(() => {});
    };
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 60000);
    return () => clearInterval(interval);
  }, [session, isTopAdmin]);

  // Close notification dropdown when clicking outside
  useEffect(() => {
    if (!notifDropdownOpen) return;
    function handleClickOutside(event) {
      if (notifBellRef.current && !notifBellRef.current.contains(event.target)) {
        setNotifDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
    };
  }, [notifDropdownOpen]);

  const unreadNotifCount = notifications.filter(n => !n.is_read && !n.isRead).length;

  function handleMarkNotifRead(notif) {
    if (notif.is_read || notif.isRead) return;
    api.markNotificationRead(notif.id)
      .then(() => {
        setNotifications(prev =>
          prev.map(n => n.id === notif.id ? { ...n, is_read: 1, isRead: 1 } : n)
        );
      })
      .catch(() => {});
  }

  function handleMarkAllRead() {
    const unread = notifications.filter(n => !n.is_read && !n.isRead);
    Promise.all(unread.map(n => api.markNotificationRead(n.id).catch(() => {})))
      .then(() => {
        setNotifications(prev =>
          prev.map(n => ({ ...n, is_read: 1, isRead: 1 }))
        );
      });
  }

  function handleOpenEditProfile() {
    setEditProfileError("");
    setEditProfileSuccess("");
    setEditProfileForm({
      fullName: session?.full_name || session?.fullName || "",
      email: session?.email || "",
      password: ""
    });
    setUserDropdownOpen(false);
    setShowEditProfileModal(true);
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    setEditProfileError("");
    setEditProfileSuccess("");
    setIsSavingProfile(true);
    try {
      const payload = { fullName: editProfileForm.fullName.trim() };
      if (editProfileForm.password && editProfileForm.password.trim()) {
        payload.password = editProfileForm.password.trim();
      }
      const res = await api.updateProfile(payload);
      setSession(res.user);
      setEditProfileSuccess("Profile updated successfully!");
      setTimeout(() => {
        setShowEditProfileModal(false);
        setEditProfileSuccess("");
      }, 1200);
    } catch (err) {
      setEditProfileError(err.message || "Failed to update profile");
    } finally {
      setIsSavingProfile(false);
    }
  }

  function handleConfirmLogout() {
    setShowLogoutConfirm(false);
    handleLogout();
  }

  const [itemHistoryTarget, setItemHistoryTarget] = useState(null);
  const openItemHistory = useCallback((target) => {
    setItemHistoryTarget({ ...target, returnTab: activeTab });
  }, [activeTab]);

  const handleSideMenuNavigate = useCallback((tabKey) => {
    setItemHistoryTarget(null);
    setError("");
    const cleanKey = normalizeLegacyTabKey(tabKey);
    setActiveTab(cleanKey);
    if (cleanKey === "purchases_new" || (cleanKey === "purchases" && canUse(session, "purchases", "create"))) {
      scheduleAutoFocusVendor();
    } else if (!isNewSaleOrNewPurchase(tabKey, session)) {
      scheduleAutoFocusFirstInput();
    }
  }, [session]);

  function handleTopNavigate(tabKey, params = {}) {
    setError("");
    setTopNavParams(params);
    handleSideMenuNavigate(tabKey);
  }

  const isPurchaseActive = activeTab === "purchases" || activeTab.startsWith("purchases_");
  const activePurchaseSub = activeTab === "purchases_history"
    ? "history"
    : activeTab === "purchases_new"
    ? "new"
    : (canUse(session, "purchases", "create") ? "new" : "history");

  const isSaleActive = activeTab === "sales" || activeTab.startsWith("sales_");
  const activeSaleSub = activeTab === "sales_history"
    ? "history"
    : (activeTab === "sales_new" || activeTab === "sales_checkout")
    ? "new"
    : (canUse(session, "sales", "create") ? "new" : "history");

  const isInventoryActive = activeTab === "inventory" || activeTab.startsWith("inventory_");
  const activeInventorySub = activeTab === "inventory_add_product"
    ? "add_product"
    : activeTab === "inventory_products"
    ? "products"
    : activeTab === "inventory_transfers"
    ? "transfers"
    : activeTab === "inventory_returns"
    ? "returns"
    : activeTab === "inventory_imei"
    ? "imei"
    : "imei";

  const isPartiesActive = activeTab === "parties" || activeTab.startsWith("parties_");
  const activePartiesSub = activeTab === "parties_directory"
    ? "directory"
    : activeTab === "parties_new"
    ? "new"
    : (canUse(session, "parties", "create") ? "new" : "directory");

  const isExpensesActive = activeTab === "expenses" || activeTab.startsWith("expenses_");
  const activeExpensesSub = activeTab === "expenses_directory"
    ? "directory"
    : activeTab === "expenses_entry"
    ? "entry"
    : (canUse(session, "expenses", "create") ? "entry" : "directory");

  const [adminMenuOpen, setAdminMenuOpen] = useState(() => {
    return activeTab === "admin" || activeTab.startsWith("admin_");
  });

  const isAdminActive = activeTab === "admin" || activeTab.startsWith("admin_");
  const activeAdminSub = activeTab.startsWith("admin_") ? activeTab.replace("admin_", "") : "branches";

  useEffect(() => {
    if (isAdminActive) {
      setAdminMenuOpen(true);
    }
  }, [isAdminActive]);

  const [employeeMenuOpen, setEmployeeMenuOpen] = useState(() => {
    return activeTab === "employees" || activeTab.startsWith("employees_");
  });

  const isEmployeeActive = activeTab === "employees" || activeTab.startsWith("employees_");
  const activeEmployeeSub = activeTab.startsWith("employees_") ? activeTab.replace("employees_", "") : "attendance";

  useEffect(() => {
    if (isEmployeeActive) {
      setEmployeeMenuOpen(true);
    }
  }, [isEmployeeActive]);

  const [reportMenuOpen, setReportMenuOpen] = useState(() => {
    return activeTab === "reports" || activeTab.startsWith("reports_");
  });

  const isReportActive = activeTab === "reports" || activeTab.startsWith("reports_");
  const activeReportSub = activeTab.startsWith("reports_") ? activeTab.replace("reports_", "") : "pnl";

  useEffect(() => {
    if (isReportActive) {
      setReportMenuOpen(true);
    }
  }, [isReportActive]);

  const visibleTabs = useMemo(() => {
    return getVisibleTabs(session);
  }, [session]);

  const localizedTabs = useMemo(() => {
    return visibleTabs.map((tab) => {
      const translatedLabel = t(`nav.${tab.key}`, tab.label);
      const translateItems = (items) =>
        items?.map((sub) => ({
          ...sub,
          label: t(`nav.${sub.key}`, sub.label),
          ...(sub.subItems ? { subItems: translateItems(sub.subItems) } : {})
        }));
      const translatedSubItems = translateItems(tab.subItems);
      return {
        ...tab,
        label: translatedLabel,
        subItems: translatedSubItems
      };
    });
  }, [visibleTabs, t, language]);

  const branchSubscriptionAlerts = useMemo(() => {
    if (!branches || !branches.length) return [];
    return branches.filter(
      (b) =>
        b.is_expired ||
        b.effective_status === "expired" ||
        b.is_grace ||
        b.effective_status === "grace"
    );
  }, [branches]);

  useEffect(() => {
    if (
      session &&
      visibleTabs.length &&
      !visibleTabs.some(
        (tab) =>
          tab.key === activeTab ||
          (tab.key === "admin" && activeTab.startsWith("admin_")) ||
          (!isCompanyAdmin && tab.key === "employees" && activeTab.startsWith("employees_")) ||
          (tab.key === "reports" && activeTab.startsWith("reports_")) ||
          (tab.key === "purchases" &&
            (activeTab === "purchases" ||
              tab.subItems?.some((sub) => sub.key === activeTab))) ||
          (tab.key === "sales" &&
            (activeTab === "sales" ||
              activeTab === "sales_checkout" ||
              tab.subItems?.some((sub) => sub.key === activeTab))) ||
          (tab.key === "inventory" &&
            (activeTab === "inventory" ||
              tab.subItems?.some((sub) => sub.key === activeTab))) ||
          (tab.key === "parties" &&
            (activeTab === "parties" ||
              tab.subItems?.some((sub) => sub.key === activeTab))) ||
          (tab.key === "expenses" &&
            (activeTab === "expenses" ||
              tab.subItems?.some((sub) => sub.key === activeTab)))
      )
    ) {
      setActiveTab(visibleTabs[0].key);
    }
  }, [activeTab, session, visibleTabs, isCompanyAdmin]);

  // When a parent menu key is selected directly, land on its first sub-page
  useEffect(() => {
    if (activeTab === "purchases") {
      const purchasesTab = visibleTabs.find((t) => t.key === "purchases");
      const firstSubKey = purchasesTab?.subItems?.[0]?.key || (canUse(session, "purchases", "create") ? "purchases_new" : "purchases_history");
      if (firstSubKey) {
        setActiveTab(firstSubKey);
        try {
          window.location.hash = firstSubKey;
        } catch {}
      }
    } else if (activeTab === "sales") {
      const salesTab = visibleTabs.find((t) => t.key === "sales");
      const firstSubKey = salesTab?.subItems?.[0]?.key || (canUse(session, "sales", "create") ? "sales_new" : "sales_history");
      if (firstSubKey) {
        setActiveTab(firstSubKey);
        try {
          window.location.hash = firstSubKey;
        } catch {}
      }
    } else if (activeTab === "inventory") {
      const invTab = visibleTabs.find((t) => t.key === "inventory");
      const firstSubKey = invTab?.subItems?.[0]?.key || "inventory_imei";
      if (firstSubKey) {
        setActiveTab(firstSubKey);
        try {
          window.location.hash = firstSubKey;
        } catch {}
      }
    } else if (activeTab === "parties") {
      const partTab = visibleTabs.find((t) => t.key === "parties");
      const firstSubKey = partTab?.subItems?.[0]?.key || (canUse(session, "parties", "create") ? "parties_new" : "parties_directory");
      if (firstSubKey) {
        setActiveTab(firstSubKey);
        try {
          window.location.hash = firstSubKey;
        } catch {}
      }
    } else if (activeTab === "expenses") {
      const expTab = visibleTabs.find((t) => t.key === "expenses");
      const firstSubKey = expTab?.subItems?.[0]?.key || (canUse(session, "expenses", "create") ? "expenses_entry" : "expenses_directory");
      if (firstSubKey) {
        setActiveTab(firstSubKey);
        try {
          window.location.hash = firstSubKey;
        } catch {}
      }
    } else if (activeTab === "sales_checkout") {
      setActiveTab("sales_new");
      try {
        window.location.hash = "sales_new";
      } catch {}
    } else if (activeTab === "admin") {
      setActiveTab("admin_branches");
      try {
        window.location.hash = "admin_branches";
      } catch {}
    } else if (activeTab === "reports" || activeTab === LEDGERS_GROUP_KEY) {
      const reportsTab = visibleTabs.find((t) => t.key === "reports");
      const leaves = flattenSubItems(reportsTab?.subItems || []).filter((sub) => !sub.subItems);
      const firstSubKey =
        activeTab === LEDGERS_GROUP_KEY
          ? leaves.find((sub) => isLedgerRouteKey(sub.key))?.key || "reports_pnl"
          : leaves[0]?.key || "reports_pnl";
      setActiveTab(firstSubKey);
      try {
        window.location.hash = firstSubKey;
      } catch {}
    } else if (activeTab === "employees") {
      setActiveTab("employees_attendance");
      try {
        window.location.hash = "employees_attendance";
      } catch {}
    }
  }, [activeTab, visibleTabs, session]);

  const activeTabItem = useMemo(() => {
    if (activeTab === "purchases" || activeTab.startsWith("purchases_")) {
      const subKey = activeTab.startsWith("purchases_")
        ? activeTab
        : `purchases_${activePurchaseSub || "new"}`;
      const sub = PURCHASE_SUB_PAGES.find((s) => s.key === subKey) || PURCHASE_SUB_PAGES[0];
      return { key: sub.key, label: `${t("nav.purchases", "Purchases")}: ${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
    }
    if (activeTab === "sales" || activeTab.startsWith("sales_")) {
      const subKey = activeTab === "sales_history"
        ? "sales_history"
        : (activeTab === "sales_new" || activeTab === "sales_checkout")
        ? "sales_new"
        : (canUse(session, "sales", "create") ? "sales_new" : "sales_history");
      const sub = SALE_SUB_PAGES.find((s) => s.key === subKey) || SALE_SUB_PAGES[0];
      return { key: sub.key, label: `${t("nav.sales", "Sales")}: ${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
    }
    if (activeTab === "inventory" || activeTab.startsWith("inventory_")) {
      const subKey = activeTab.startsWith("inventory_")
        ? activeTab
        : `inventory_${activeInventorySub || "imei"}`;
      const sub = INVENTORY_SUB_PAGES.find((s) => s.key === subKey) || INVENTORY_SUB_PAGES[0];
      return { key: sub.key, label: `${t("nav.inventory", "Inventory")}: ${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
    }
    if (activeTab === "parties" || activeTab.startsWith("parties_")) {
      const subKey = activeTab.startsWith("parties_")
        ? activeTab
        : `parties_${activePartiesSub || "new"}`;
      const sub = PARTIES_SUB_PAGES.find((s) => s.key === subKey) || PARTIES_SUB_PAGES[0];
      return { key: sub.key, label: `${t("nav.parties", "Parties & Accounts")}: ${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
    }
    if (activeTab === "expenses" || activeTab.startsWith("expenses_")) {
      const subKey = activeTab.startsWith("expenses_")
        ? activeTab
        : `expenses_${activeExpensesSub || "entry"}`;
      const sub = EXPENSES_SUB_PAGES.find((s) => s.key === subKey) || EXPENSES_SUB_PAGES[0];
      return { key: sub.key, label: `${t("nav.expenses", "Expenses")}: ${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
    }
    if (activeTab.startsWith("admin_")) {
      const sub = ADMIN_SUB_PAGES.find((s) => s.key === activeTab);
      if (sub) {
        return { key: sub.key, label: `${t("nav.admin", "Admin")}: ${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
      }
    }
    if (activeTab.startsWith("employees_")) {
      const sub = EMPLOYEE_SUB_PAGES.find((s) => s.key === activeTab);
      if (sub) {
        return { key: sub.key, label: `${t("nav.employees", "Salaries & Payroll")}: ${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
      }
    }
    if (activeTab.startsWith("reports_")) {
      const sub = REPORT_ALL_SUB_PAGES.find((s) => s.key === activeTab);
      if (sub) {
        const middle = isLedgerRouteKey(sub.key) && sub.key !== LEDGERS_GROUP_KEY
          ? `${t(`nav.${LEDGERS_GROUP_KEY}`, "Ledgers")}: `
          : "";
        return { key: sub.key, label: `${t("nav.reports", "Reports")}: ${middle}${t(`nav.${sub.key}`, sub.label)}`, icon: sub.icon };
      }
    }
    const found = visibleTabs.find((t) => t.key === activeTab) || visibleTabs[0] || tabs[0];
    return { ...found, label: t(`nav.${found.key}`, found.label) };
  }, [activeTab, activePurchaseSub, activeSaleSub, activeInventorySub, activePartiesSub, activeExpensesSub, visibleTabs, t, language]);

  const pageBreadcrumb = useMemo(() => {
    // 0. Purchases subpages
    if (activeTab === "purchases" || activeTab.startsWith("purchases_")) {
      const subKey = activeTab.startsWith("purchases_")
        ? activeTab
        : `purchases_${activePurchaseSub || "new"}`;
      const sub = PURCHASE_SUB_PAGES.find((s) => s.key === subKey) || PURCHASE_SUB_PAGES[0];
      return {
        parent: t("nav.purchases", "Purchases"),
        parentIcon: ShoppingCart,
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true,
        isPurchaseCounter: subKey === "purchases_new"
      };
    }

    // 0b. Sales subpages
    if (activeTab === "sales" || activeTab.startsWith("sales_")) {
      const subKey = activeTab === "sales_history"
        ? "sales_history"
        : (activeTab === "sales_new" || activeTab === "sales_checkout")
        ? "sales_new"
        : (canUse(session, "sales", "create") ? "sales_new" : "sales_history");
      const sub = SALE_SUB_PAGES.find((s) => s.key === subKey) || SALE_SUB_PAGES[0];
      return {
        parent: t("nav.sales", "Sales"),
        parentIcon: Wallet,
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true,
        isSaleCounter: subKey === "sales_new"
      };
    }

    // 0c. Inventory subpages
    if (activeTab === "inventory" || activeTab.startsWith("inventory_")) {
      const subKey = activeTab.startsWith("inventory_")
        ? activeTab
        : `inventory_${activeInventorySub || "imei"}`;
      const sub = INVENTORY_SUB_PAGES.find((s) => s.key === subKey) || INVENTORY_SUB_PAGES[0];
      return {
        parent: t("nav.inventory", "Inventory"),
        parentIcon: Package,
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true
      };
    }

    // 0d. Parties & Accounts subpages
    if (activeTab === "parties" || activeTab.startsWith("parties_")) {
      const subKey = activeTab.startsWith("parties_")
        ? activeTab
        : `parties_${activePartiesSub || "new"}`;
      const sub = PARTIES_SUB_PAGES.find((s) => s.key === subKey) || PARTIES_SUB_PAGES[0];
      return {
        parent: t("nav.parties", "Parties & Accounts"),
        parentIcon: Users,
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true
      };
    }

    // 0e. Expenses subpages
    if (activeTab === "expenses" || activeTab.startsWith("expenses_")) {
      const subKey = activeTab.startsWith("expenses_")
        ? activeTab
        : `expenses_${activeExpensesSub || "entry"}`;
      const sub = EXPENSES_SUB_PAGES.find((s) => s.key === subKey) || EXPENSES_SUB_PAGES[0];
      return {
        parent: t("nav.expenses", "Expenses"),
        parentIcon: TrendingDown,
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true
      };
    }

    // 1. Admin subpages
    if (activeTab === "admin" || activeTab.startsWith("admin_")) {
      const subKey = activeTab.startsWith("admin_") ? activeTab : `admin_${activeAdminSub || "branches"}`;
      const sub = ADMIN_SUB_PAGES.find((s) => s.key === subKey) || ADMIN_SUB_PAGES[0];
      return {
        parent: t("nav.admin", "Admin"),
        parentIcon: Settings,
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true
      };
    }

    // 2. Employees / Salaries subpages
    if (activeTab === "employees" || activeTab.startsWith("employees_")) {
      const subKey = activeTab.startsWith("employees_") ? activeTab : `employees_${activeEmployeeSub || "attendance"}`;
      const sub = EMPLOYEE_SUB_PAGES.find((s) => s.key === subKey) || EMPLOYEE_SUB_PAGES[0];
      return {
        parent: t("nav.employees", "Salaries & Payroll"),
        parentIcon: Banknote,
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true
      };
    }

    // 3. Reports subpages (Ledgers carry a middle breadcrumb segment)
    if (activeTab === "reports" || activeTab.startsWith("reports_")) {
      const subKey = activeTab.startsWith("reports_") ? activeTab : `reports_${activeReportSub || "pnl"}`;
      const sub = REPORT_ALL_SUB_PAGES.find((s) => s.key === subKey) || REPORT_REGULAR_SUB_PAGES[0];
      const isLedger = isLedgerRouteKey(sub.key) && sub.key !== LEDGERS_GROUP_KEY;
      return {
        parent: t("nav.reports", "Reports"),
        parentIcon: BarChart3,
        ...(isLedger
          ? { middle: t(`nav.${LEDGERS_GROUP_KEY}`, "Ledgers"), middleIcon: BookOpen }
          : {}),
        current: t(`nav.${sub.key}`, sub.label),
        currentIcon: sub.icon,
        isNested: true
      };
    }

    // 4. SaaS Top Admin tabs
    if (isTopAdmin) {
      const topTab = TOP_ADMIN_TABS.find((t) => t.key === activeTab);
      if (topTab) {
        return {
          parent: t("nav.top_dashboard", "SaaS Platform"),
          parentIcon: ShieldCheck,
          current: t(`nav.${topTab.key}`, topTab.label),
          currentIcon: topTab.icon,
          isNested: true
        };
      }
    }

    // 5. Standard single-level operational pages
    const currentTab = tabs.find((t) => t.key === activeTab) || tabs[0];
    return {
      parent: null,
      parentIcon: null,
      current: t(`nav.${currentTab.key}`, currentTab.label),
      currentIcon: currentTab?.icon || LayoutDashboard,
      isNested: false
    };
  }, [activeTab, activePurchaseSub, activeSaleSub, activeInventorySub, activePartiesSub, activeExpensesSub, activeAdminSub, activeEmployeeSub, activeReportSub, isTopAdmin, t, language]);

  async function handleLogin(credentials) {
    setError("");
    setSubscriptionExpiredData(null);
    const result = await api.login(credentials);
    if (result?.mfaRequired || result?.mfaSetupRequired) {
      return result;
    }
    setToken(result.token);
    setSession(result.user);
    const landing = getRoleLandingRoute(result.user);
    setActiveTab(landing);
    try {
      window.location.hash = landing;
    } catch {}
    return result;
  }

  function handleCompleteLogin(loginResult) {
    setError("");
    setSubscriptionExpiredData(null);
    setToken(loginResult.token);
    setSession(loginResult.user);
    const landing = getRoleLandingRoute(loginResult.user);
    setActiveTab(landing);
    try {
      window.location.hash = landing;
    } catch {}
  }

  function handleGoToLogin() {
    try {
      window.location.hash = "login";
    } catch {}
    setGuestView("login");
  }

  function handleBackToLanding() {
    try {
      window.location.hash = "";
    } catch {}
    setGuestView("landing");
  }

  function handleLogout() {
    clearToken();
    setSession(null);
    setSubscriptionExpiredData(null);
    setSessionExpiredData(null);
    setActiveTab("dashboard");
    try {
      window.location.hash = "";
    } catch {}
    setGuestView("landing");
  }

  function handleSessionExpiredOk() {
    setSessionExpiredData(null);
    clearToken();
    setSession(null);
    setSubscriptionExpiredData(null);
    setError("");
    try {
      if (typeof window !== "undefined") {
        window.location.hash = "login";
        if (window.location.pathname !== "/" && window.location.pathname !== "/login") {
          window.history.replaceState(null, "", "/#login");
        }
      }
    } catch {}
    setGuestView("login");
  }

  if (!session) {
    return (
      <>
        {guestView === "login" ? (
          <LoginPage
            onLogin={handleLogin}
            onCompleteLogin={handleCompleteLogin}
            error={error}
            onBackToLanding={handleBackToLanding}
            onMfaSetupRequired={({ enrollmentToken, user: enrollUser }) => {
              setMfaTargetUser({ ...(enrollUser || {}), enrollmentToken });
              setShowMfaModal(true);
            }}
          />
        ) : (
          <LandingPage
            onGoToLogin={handleGoToLogin}
          />
        )}
        {sessionExpiredData && (
          <SessionExpiredModal
            message={sessionExpiredData.message}
            onOk={handleSessionExpiredOk}
          />
        )}
      </>
    );
  }

  // Branch Subscription Expired check for branch users
  const isBranchExpired =
    !isTopAdmin &&
    !isCompanyAdmin &&
    (subscriptionExpiredData !== null ||
      session?.subscriptionPlan?.isExpired ||
      session?.subscriptionPlan?.status === "expired" ||
      (currentBranchId &&
        branches.some(
          (b) =>
            Number(b.id) === Number(currentBranchId) &&
            (b.is_expired || b.isExpired || b.effective_status === "expired" || b.subscription_status === "expired")
        )));

  if (isBranchExpired) {
    const expiredOn =
      subscriptionExpiredData?.expiredOn ||
      session?.subscriptionPlan?.expiredOn ||
      session?.subscriptionPlan?.currentPeriodEndsOn ||
      (currentBranchId && branches.find((b) => Number(b.id) === Number(currentBranchId))?.current_period_ends_on);
    const branchInfo = subscriptionExpiredData?.branch || {
      id: currentBranchId,
      name: currentBranchName,
      code: session?.branch_code || session?.branchCode || ""
    };

    return (
      <>
        <BranchSubscriptionExpiredScreen
          branch={branchInfo}
          expiredOn={expiredOn}
          onLogout={handleLogout}
          hideBranch={isSingleBranchStaff(session)}
        />
        {sessionExpiredData && (
          <SessionExpiredModal
            message={sessionExpiredData.message}
            onOk={handleSessionExpiredOk}
          />
        )}
      </>
    );
  }

  const LayoutShell = ClassicLayout; // one shell for every portal

  return (
    <>
      <Suspense fallback={<PageLoadingFallback />}>
      <LayoutShell
        session={session}
        companyName={companyName}
        companyCode={companyCode}
        companyLogo={companyLogo}
        isTopAdmin={isTopAdmin}
        isCompanyAdmin={isCompanyAdmin}
        isBranchPortal={isBranchPortal}
        canSwitchBranch={canSwitchBranch}
        currentBranchId={currentBranchId}
        currentBranchName={currentBranchName}
        branches={allocatedBranches}
        handleSwitchBranch={handleSwitchBranch}
        activeTab={activeTab}
        setActiveTab={handleSideMenuNavigate}
        activePurchaseSub={activePurchaseSub}
        activeSaleSub={activeSaleSub}
        setError={setError}
        tabs={localizedTabs}
        pageBreadcrumb={pageBreadcrumb}
        theme={theme}
        hasThemeAccess={hasThemeAccess}
        hasLanguageAccess={hasLanguageAccess}
        handleToggleTheme={handleToggleTheme}
        handleCycleTheme={handleCycleTheme}
        handleSelectTheme={handleSelectTheme}
        notifications={notifications}
        unreadNotifCount={unreadNotifCount}
        notifDropdownOpen={notifDropdownOpen}
        setNotifDropdownOpen={setNotifDropdownOpen}
        notifBellRef={notifBellRef}
        handleMarkAllRead={handleMarkAllRead}
        handleMarkNotifRead={handleMarkNotifRead}
        userDropdownOpen={userDropdownOpen}
        setUserDropdownOpen={setUserDropdownOpen}
        userMenuRef={userMenuRef}
        handleOpenEditProfile={handleOpenEditProfile}
        setShowMfaModal={setShowMfaModal}
        setShowLogoutConfirm={setShowLogoutConfirm}
        availedPackages={availedPackages}
      >
          {error ? (
            <div
              className="alert error"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "0.75rem",
                marginBottom: "1rem"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" />
                <span>{error}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                {(error.toLowerCase().includes("session") && (error.toLowerCase().includes("expired") || error.toLowerCase().includes("login"))) ? (
                  <button
                    type="button"
                    className="primary-btn btn-sm"
                    onClick={handleSessionExpiredOk}
                    style={{ padding: "0.25rem 0.75rem", fontSize: "0.85rem", background: "var(--danger)", borderColor: "var(--danger)", color: "var(--primary-contrast)" }}
                  >
                    OK
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    if (error.toLowerCase().includes("session") && (error.toLowerCase().includes("expired") || error.toLowerCase().includes("login"))) {
                      handleSessionExpiredOk();
                    } else {
                      setError("");
                    }
                  }}
                  style={{
                    background: "transparent",
                    border: "none",
                    color: "inherit",
                    fontSize: "1.2rem",
                    cursor: "pointer",
                    padding: "0 0.5rem",
                    lineHeight: 1
                  }}
                  title="Dismiss"
                  aria-label="Dismiss error"
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
          {/* Expiring Soon Warning Banner for Branch Users */}
          {session?.subscriptionPlan?.isExpiringSoon && !isTopAdmin && !isCompanyAdmin && (
            <div
              className="alert-banner alert-warning"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.75rem",
                marginBottom: "1rem",
                padding: "0.85rem 1.25rem",
                borderRadius: "10px"
              }}
            >
              <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" />
              <div>
                <strong>Subscription Expiring Soon:</strong> Subscription expires on{" "}
                {session.subscriptionPlan.currentPeriodEndsOn || `${session.subscriptionPlan.daysLeft} days`}.
              </div>
            </div>
          )}
          {/* Branch-Specific Subscription Alert Notice for Company Admin */}
          {branchSubscriptionAlerts.length > 0 && ["business_super_admin", "admin"].includes(roleName(session)) && (
            <div
              className="alert-banner alert-warning"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "1rem",
                marginBottom: "1rem",
                padding: "0.85rem 1.25rem",
                borderRadius: "10px"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" />
                <div>
                  <strong style={{ display: "block", marginBottom: "2px" }}>
                    Branch Subscription Notice ({branchSubscriptionAlerts.length} branch{branchSubscriptionAlerts.length > 1 ? "es" : ""}):
                  </strong>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                    {branchSubscriptionAlerts.map((b) => (
                      <span
                        key={b.id}
                        className="badge"
                        style={{
                          background: b.effective_status === "expired" ? "rgba(239, 68, 68, 0.15)" : "rgba(245, 158, 11, 0.15)",
                          color: b.effective_status === "expired" ? "#ef4444" : "#f59e0b",
                          border: `1px solid ${b.effective_status === "expired" ? "rgba(239, 68, 68, 0.3)" : "rgba(245, 158, 11, 0.3)"}`,
                          padding: "2px 8px",
                          borderRadius: "6px",
                          fontSize: "0.82rem"
                        }}
                      >
                        {b.name} ({b.code}) — {b.effective_status === "expired" ? "Subscription Expired" : "Grace Period"}
                      </span>
                    ))}
                    <span className="small muted" style={{ marginLeft: "4px" }}>
                      Other active store branches continue operating normally.
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="secondary-btn btn-sm"
                style={{ whiteSpace: "nowrap" }}
                onClick={() => {
                  setActiveTab("admin_branches");
                }}
              >
                Manage Branches →
              </button>
            </div>
          )}
          <Suspense fallback={<PageLoadingFallback />}>
          <ErrorBoundary
            key={activeTab}
            onReset={() => {
              const landing = getRoleLandingRoute(session);
              setActiveTab(landing);
              try {
                window.location.hash = landing;
              } catch {}
            }}
          >
            {activeTab === "top_dashboard" ? (
              <TopDashboard context={context} onNavigate={handleTopNavigate} />
            ) : null}
            {activeTab === "top_businesses" ? (
              <TopBusinessesPage
                context={context}
                initialView={topNavParams.view || "companies"}
                initialStatus={topNavParams.status || "all"}
                onNavigate={handleTopNavigate}
              />
            ) : null}
            {activeTab === "top_packages" || activeTab === "top_package_access" ? (
              <TopPackagesPage context={context} initialView="packages" />
            ) : null}
            {activeTab === "top_subscriptions" ? (
              <TopPackagesPage context={context} initialView="subscriptions" />
            ) : null}
            {activeTab === "top_payments" ? (
              <TopPaymentsPage
                context={context}
                initialStatus={topNavParams.status || "all"}
              />
            ) : null}
            {activeTab === "top_contact_messages" ? (
              <TopContactMessagesPage context={context} />
            ) : null}
            {activeTab === "top_saas_admins" ? (
              <TopSaasAdminsPage
                context={context}
                onOpenMfaSetup={(targetAdm) => {
                  setMfaTargetUser(targetAdm || session);
                  setShowMfaModal(true);
                }}
              />
            ) : null}
            {activeTab === "top_admins" ? (
              <TopAdminsPage
                context={context}
                initialBusinessId={topNavParams.businessId || ""}
                onOpenMfaSetup={(targetAdm) => {
                  setMfaTargetUser(targetAdm || session);
                  setShowMfaModal(true);
                }}
              />
            ) : null}
            {activeTab === "top_deleted_transactions" ? (
              <TopDeletedTransactionsPage context={context} />
            ) : null}
            {activeTab === "top_login_logs" ? (
              <TopLoginLogsPage context={context} />
            ) : null}
            {activeTab === "top_settings" ? (
              <TopSettingsPage context={context} />
            ) : null}
            {itemHistoryTarget ? (
              <ItemInventoryHistoryPage
                context={context}
                target={itemHistoryTarget}
                onBack={() => setItemHistoryTarget(null)}
                onOpenDocument={(row) => {
                  const dest = {
                    sale: "sales_history", purchase: "purchases_history",
                    transfer: "inventory_transfers", return: "inventory_returns"
                  }[row.documentType];
                  if (dest) handleSideMenuNavigate(dest);
                }}
              />
            ) : null}
            {!itemHistoryTarget && activeTab === "dashboard" ? <DashboardPage context={context} onNavigate={handleSideMenuNavigate} /> : null}
            {(isPurchaseActive || activeTab === "purchases") &&
            (canUse(session, "purchases", activePurchaseSub === "history" ? "view" : "create") ||
             canUse(session, "purchases", "view") ||
             canUse(session, "purchases", "create")) ? (
              <PurchasesPage
                context={context}
                activeSubPage={activePurchaseSub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(`purchases_${subKey}`);
                }}
              />
            ) : null}
            {(isSaleActive || activeTab === "sales") &&
            (canUse(session, activeTab === "sales_history" ? "sales_history" : "sales_new") ||
             canUse(session, "sales", activeSaleSub === "history" ? "view" : "create") ||
             (activeTab === "sales" && (canUse(session, "sales", "create") || canUse(session, "sales", "view")))) ? (
              <SalesPage
                context={context}
                activeSubPage={activeSaleSub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(subKey === "checkout" ? "sales_new" : `sales_${subKey}`);
                }}
              />
            ) : null}
            {activeTab === "cash_register" && !isCompanyAdmin && canUse(session, "cash_register") ? <CashRegisterPage context={context} /> : null}
            {!itemHistoryTarget && (isInventoryActive || activeTab === "inventory") && !isCompanyAdmin && canUse(session, "inventory") ? (
              <InventoryPage
                context={context}
                onOpenItemHistory={openItemHistory}
                activeSubPage={activeInventorySub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(`inventory_${subKey}`);
                }}
              />
            ) : null}
            {(isPartiesActive || activeTab === "parties") &&
            !isCompanyAdmin &&
            (canUse(session, "parties", "view") || canUse(session, "parties", "create")) ? (
              <PartiesPage
                context={context}
                activeSubPage={activePartiesSub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(`parties_${subKey}`);
                }}
              />
            ) : null}
            {(isExpensesActive || activeTab === "expenses") &&
            (canUse(session, "expenses", "view") || canUse(session, "expenses", "create")) ? (
              <ExpensesPage
                context={context}
                activeSubPage={activeExpensesSub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(`expenses_${subKey}`);
                }}
              />
            ) : null}
            {activeTab === "invoices" && !isCompanyAdmin && canUse(session, "invoices") ? <InvoicesPage context={context} /> : null}
            {activeTab === "repairs" && !isCompanyAdmin && canUse(session, "repairs") ? <RepairsPage context={context} /> : null}
            {isEmployeeActive && !isCompanyAdmin && canUse(session, "employees") ? (
              <EmployeesPage
                context={context}
                activeSubPage={activeEmployeeSub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(`employees_${subKey}`);
                }}
              />
            ) : null}
            {!itemHistoryTarget && isReportActive ? (
              <ReportsPage
                context={context}
                onOpenItemHistory={openItemHistory}
                activeSubPage={activeReportSub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(`reports_${subKey}`);
                }}
              />
            ) : null}
            {isAdminActive ? (
              <AdminPage
                context={context}
                activeSubPage={activeAdminSub}
                onNavigateSubPage={(subKey) => {
                  handleSideMenuNavigate(`admin_${subKey}`);
                }}
              />
            ) : null}
          </ErrorBoundary>
          </Suspense>
      </LayoutShell>
      </Suspense>

      {/* Edit Profile Modal */}
      {showEditProfileModal && (
        <div className="modal-backdrop" onClick={() => !isSavingProfile && setShowEditProfileModal(false)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
            <form onSubmit={handleSaveProfile}>
              <div className="modal-header">
                <h3>Edit Profile</h3>
                <button
                  type="button"
                  className="close-btn"
                  disabled={isSavingProfile}
                  onClick={() => setShowEditProfileModal(false)}
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>

              <div className="modal-body form-grid modal-compact-form">
                {editProfileError && <div className="alert error full-span">{editProfileError}</div>}
                {editProfileSuccess && <div className="alert success full-span">{editProfileSuccess}</div>}

                <label className="full-span">
                  <span>Full Name *</span>
                  <input
                    type="text"
                    value={editProfileForm.fullName}
                    onChange={(e) => setEditProfileForm({ ...editProfileForm, fullName: e.target.value })}
                    required
                  />
                </label>

                <label className="full-span">
                  <span>Email Address (Account Login)</span>
                  <input
                    type="email"
                    value={editProfileForm.email}
                    disabled
                    readOnly
                    title="Email address cannot be changed after account creation"
                    style={{ opacity: 0.75, cursor: "not-allowed" }}
                  />
                  <small className="muted" style={{ fontSize: "0.76rem", marginTop: "0.25rem", display: "block" }}>
                    Email address cannot be changed once login credentials have been created.
                  </small>
                </label>

                <label className="full-span">
                  <span>New Password (optional)</span>
                  <input
                    type="password"
                    placeholder="Leave blank to keep current password"
                    value={editProfileForm.password}
                    onChange={(e) => setEditProfileForm({ ...editProfileForm, password: e.target.value })}
                  />
                </label>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={isSavingProfile}
                  onClick={() => setShowEditProfileModal(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="primary-btn" disabled={isSavingProfile}>
                  {isSavingProfile ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Logout Confirmation Modal */}
      {showLogoutConfirm ? (
      <Suspense fallback={null}>
      <ConfirmModal
        isOpen={showLogoutConfirm}
        title={t ? t("nav.confirm_logout", "Confirm Logout") : "Confirm Logout"}
        message={
          session ? (
            <span>
              {t
                ? t("nav.logout_prompt", "Are you sure you want to log out of your session?")
                : "Are you sure you want to log out of your session,"}{" "}
              <strong>{session.full_name || session.fullName}</strong>?
            </span>
          ) : (
            "Are you sure you want to log out?"
          )
        }
        confirmText={t ? t("nav.yes_logout", "Yes, Log Out") : "Yes, Log Out"}
        cancelText={t ? t("common.cancel", "Cancel") : "Cancel"}
        isDanger={true}
        onConfirm={handleConfirmLogout}
        onCancel={() => setShowLogoutConfirm(false)}
      />
      </Suspense>
      ) : null}

      {/* Two-Factor Authentication (2FA/MFA) Setup & Management Modal */}
      {showMfaModal && (
        <Suspense fallback={null}>
        <MfaSetupModal
          isOpen={showMfaModal}
          onClose={() => {
            setShowMfaModal(false);
            setMfaTargetUser(null);
          }}
          user={mfaTargetUser || session}
          currentUser={session}
          onMfaUpdated={(enabled, updatedUser) => {
            const targetId = updatedUser?.id || mfaTargetUser?.id || session?.id;
            if (Number(targetId) === Number(session?.id)) {
              setSession((prev) => ({
                ...prev,
                mfa_enabled: enabled ? 1 : 0,
                mfaEnabled: Boolean(enabled)
              }));
            }
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("mfa:updated", {
                  detail: { userId: targetId, enabled: Boolean(enabled) }
                })
              );
            }
          }}
        />
        </Suspense>
      )}

      {/* Session Expired Modal (All portals: SaaS Admin, Company Admin, Manager, Cashier) */}
      {sessionExpiredData && (
        <SessionExpiredModal
          message={sessionExpiredData.message}
          onOk={handleSessionExpiredOk}
        />
      )}
    </>
  );
}

export function App() {
  return (
    <LayoutProvider>
      <AppContent />
    </LayoutProvider>
  );
}


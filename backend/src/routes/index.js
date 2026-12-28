import { Router } from "express";
import { adminRouter } from "./modules/admin.js";
import { authRouter } from "./modules/auth.js";
import { branchesRouter } from "./modules/branches.js";
import { cashRegisterRouter } from "./modules/cashRegister.js";
import { dashboardRouter } from "./modules/dashboard.js";
import { expensesRouter } from "./modules/expenses.js";
import { inventoryRouter } from "./modules/inventory.js";
import { modelsRouter } from "./modules/models.js";
import { notificationsRouter } from "./modules/notifications.js";
import { partiesRouter } from "./modules/parties.js";
import { paymentsRouter } from "./modules/payments.js";
import { purchasesRouter } from "./modules/purchases.js";
import { reportsRouter } from "./modules/reports.js";
import { salesRouter } from "./modules/sales.js";
import { productsRouter } from "./modules/products.js";
import { partnersRouter } from "./modules/partners.js";
import { transfersRouter } from "./modules/transfers.js";
import { returnsRouter } from "./modules/returns.js";
import { repairsRouter } from "./modules/repairs.js";
import { employeesRouter } from "./modules/employees.js";
import { contactPublicRouter, contactAdminRouter } from "./modules/contact.js";
import { branchSubscriptionGuard, requireAuth, requirePermission, hasPermission } from "../middleware/auth.js";

export const router = Router();

router.use("/auth", authRouter);
// Public landing contact form (demo / information / complaint etc.);
// saved for Top Admin only, no email. Must stay before requireAuth.
router.use("/contact", contactPublicRouter);
router.use(requireAuth);
router.use("/admin/contact-messages", contactAdminRouter);
router.use("/admin", adminRouter);
router.use(branchSubscriptionGuard);
router.use("/branches", requirePermission("branches"), branchesRouter);
router.use("/cash-register", requirePermission("cash_register"), cashRegisterRouter);
router.use("/dashboard", requirePermission("dashboard"), dashboardRouter);
router.use("/expenses", requirePermission("expenses"), expensesRouter);
router.use("/inventory", (req, res, next) => {
  if (req.path.startsWith("/item-history/") &&
      (hasPermission(req.user, "inventory") || hasPermission(req.user, "reports") ||
       hasPermission(req.user, "reports_inventory"))) {
    return next();
  }
  return requirePermission("inventory")(req, res, next);
}, inventoryRouter);
router.use("/models", requirePermission("models"), modelsRouter);
router.use("/notifications", requirePermission("notifications"), notificationsRouter);
router.use("/parties", requirePermission("parties"), partiesRouter);
router.use("/payments", (req, res, next) => {
  if (
    hasPermission(req.user, "invoices", "payment") ||
    hasPermission(req.user, "parties", "create") ||
    hasPermission(req.user, "parties", "view") ||
    hasPermission(req.user, "cash_register", "create") ||
    hasPermission(req.user, "sales", "create") ||
    hasPermission(req.user, "purchases", "create") ||
    hasPermission(req.user, "parties", "delete") ||
    hasPermission(req.user, "invoices", "delete") ||
    hasPermission(req.user, "sales", "delete") ||
    hasPermission(req.user, "purchases", "delete")
  ) {
    return next();
  }
  return requirePermission("invoices", "payment")(req, res, next);
}, paymentsRouter);
router.use("/purchases", requirePermission("purchases"), purchasesRouter);
// Balance Sheet carries its own permission (reports_balance_sheet) and
// each Ledger under Reports carries its own per-ledger gate inside the
// reports router; every other report stays under the reports permission.
router.use("/reports", (req, res, next) => {
  if (req.path.startsWith("/balance-sheet") || req.path.startsWith("/ledgers/")) return next();
  return requirePermission("reports")(req, res, next);
}, reportsRouter);
router.use("/sales", requirePermission("sales"), salesRouter);
router.use("/products", productsRouter);
router.use("/partners", requirePermission("admin"), partnersRouter);
router.use("/transfers", requirePermission("inventory"), transfersRouter);
router.use("/returns", (req, res, next) => {
  if (hasPermission(req.user, "sales") || hasPermission(req.user, "purchases") || hasPermission(req.user, "inventory")) {
    return next();
  }
  return requirePermission("sales")(req, res, next);
}, returnsRouter);
router.use("/repairs", requirePermission("repairs"), repairsRouter);
router.use("/employees", requirePermission("employees"), employeesRouter);


/**
 * Canonical Role Label Registry (Change 13)
 * Provides consistent, human-readable titles across the entire application.
 */
export const ROLE_LABELS = {
  top_admin: "SaaS Top Admin",
  business_super_admin: "Company Admin",
  admin: "Company Admin",
  manager: "Branch Manager",
  cashier: "Cashier",
  technician: "Technician"
};

export function formatRoleName(role) {
  if (!role) return "";
  const key = String(role).trim().toLowerCase();
  if (ROLE_LABELS[key]) return ROLE_LABELS[key];
  return key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function roleKey(userOrRole) {
  if (!userOrRole) return "";
  if (typeof userOrRole === "string") return userOrRole.trim().toLowerCase();
  return String(userOrRole.role_name || userOrRole.roleName || userOrRole.role || "").trim().toLowerCase();
}

export function isCompanyAdminRole(userOrRole) {
  return ["business_super_admin", "admin"].includes(roleKey(userOrRole));
}

export function isSingleBranchStaff(userOrRole) {
  const role = roleKey(userOrRole);
  return Boolean(role) && role !== "top_admin" && !isCompanyAdminRole(role);
}

export function ownBranchId(user) {
  return user?.branch_id || user?.branchId || null;
}

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { query } from "../src/db/pool.js";

// Single-branch staff cleanup (owner ruling 27 Dec 2026): Employee/Manager
// are bound to one branch. The API derives that branch when omitted and
// rejects other/all/common selections; dividends are Company-Admin-only;
// transfer destination is the one same-company exception.

let server;
let baseUrl;
let businessId;
let otherBusinessId;
let ownBranchId;
let destBranchId;
let inactiveBranchId;
let expiredBranchId;
let otherCompanyBranchId;
let adminToken;
let managerToken;
let managerId;
let productId;
let partyId;
let employeeId;
let otherEmployeeId;
const ts = Date.now().toString().slice(-6);

async function api(path, { token = managerToken, method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function makeBranch(bizId, name, code, { active = 1, subStatus = "active", ends = "2099-12-31" } = {}) {
  const br = await query(
    "INSERT INTO branches (business_id, name, code, is_active) VALUES (?, ?, ?, ?)",
    [bizId, name, code, active]
  );
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, 1, ?, ?)",
    [bizId, br.insertId, subStatus, ends]
  );
  return br.insertId;
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Branch Cleanup Biz ${ts}`, `BCB_${ts}`]);
  businessId = biz.insertId;
  const otherBiz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Other Biz ${ts}`, `OB_${ts}`]);
  otherBusinessId = otherBiz.insertId;

  ownBranchId = await makeBranch(businessId, "Own Branch", `OWN_${ts}`);
  destBranchId = await makeBranch(businessId, "Destination Branch", `DST_${ts}`);
  inactiveBranchId = await makeBranch(businessId, "Inactive Branch", `INA_${ts}`, { active: 0 });
  expiredBranchId = await makeBranch(businessId, "Expired Branch", `EXP_${ts}`, { subStatus: "expired", ends: "2020-01-01" });
  otherCompanyBranchId = await makeBranch(otherBusinessId, "Other Company Branch", `OCB_${ts}`);

  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin' LIMIT 1");
  const [mgrRole] = await query("SELECT id FROM roles WHERE name = 'manager' LIMIT 1");
  const passwordHash = await bcrypt.hash("branchCleanup123", 10);

  const admin = await query(
    "INSERT INTO users (business_id, role_id, branch_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Cleanup Admin', ?, ?, 1)",
    [businessId, adminRole.id, ownBranchId, `bc_admin_${ts}@test.local`, passwordHash]
  );
  adminToken = jwt.sign({ userId: admin.insertId }, env.jwtSecret, { expiresIn: "1h" });

  const mgr = await query(
    "INSERT INTO users (business_id, role_id, branch_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Cleanup Manager', ?, ?, 1)",
    [businessId, mgrRole.id, ownBranchId, `bc_mgr_${ts}@test.local`, passwordHash]
  );
  managerId = mgr.insertId;
  managerToken = jwt.sign({ userId: managerId }, env.jwtSecret, { expiresIn: "1h" });

  // Broad explicit grants, including stale dividend/admin grants, so the
  // tests prove role rules win over saved permissions.
  const grants = [
    ["dashboard", "view"], ["sales", "view"], ["sales", "create"],
    ["purchases", "view"], ["purchases", "create"],
    ["expenses", "view"], ["expenses", "create"], ["expenses", "edit"],
    ["cash_register", "view"], ["cash_register", "create"], ["cash_register", "close"],
    ["parties", "view"], ["parties", "create"], ["parties", "edit"],
    ["inventory", "view"], ["inventory", "create"], ["inventory", "edit"], ["inventory", "delete"],
    ["employees", "view"], ["employees", "create"], ["employees", "edit"],
    ["reports", "view"], ["reports_dividends", "view"], ["dividends", "view"],
    ["admin", "view"], ["repairs", "view"], ["repairs", "create"],
    ["invoices", "view"], ["invoices", "payment"], ["notifications", "view"]
  ];
  for (const [page, action] of grants) {
    await query(
      "INSERT INTO user_permissions (user_id, page_key, action_key, is_allowed) VALUES (?, ?, ?, 1)",
      [managerId, page, action]
    );
  }

  const prod = await query(
    "INSERT INTO products (business_id, branch_id, name, sku, item_type, cost_price, sale_price) VALUES (?, ?, 'Cleanup Cable', ?, 'accessory', 100, 200)",
    [businessId, ownBranchId, `BC-CABLE-${ts}`]
  );
  productId = prod.insertId;
  await query(
    "INSERT INTO product_stocks (business_id, branch_id, product_id, quantity, avg_cost) VALUES (?, ?, ?, 50, 100)",
    [businessId, ownBranchId, productId]
  );

  const party = await query(
    "INSERT INTO parties (business_id, branch_id, party_type, name) VALUES (?, ?, 'customer', 'Cleanup Customer')",
    [businessId, ownBranchId]
  );
  partyId = party.insertId;

  const emp = await query(
    "INSERT INTO employees (business_id, branch_id, full_name, designation, monthly_salary, status, joining_date) VALUES (?, ?, 'Own Staff', 'Cashier', 30000, 'active', '2026-01-01')",
    [businessId, ownBranchId]
  );
  employeeId = emp.insertId;
  const otherEmp = await query(
    "INSERT INTO employees (business_id, branch_id, full_name, designation, monthly_salary, status, joining_date) VALUES (?, ?, 'Other Staff', 'Cashier', 30000, 'active', '2026-01-01')",
    [businessId, destBranchId]
  );
  otherEmployeeId = otherEmp.insertId;
});

after(async () => {
  try {
    await query("SET FOREIGN_KEY_CHECKS = 0");
    for (const bizId of [businessId, otherBusinessId].filter(Boolean)) {
      const branches = await query("SELECT id FROM branches WHERE business_id = ?", [bizId]);
      const branchIds = branches.map((b) => b.id);
      if (branchIds.length) {
        const ph = branchIds.map(() => "?").join(",");
        await query(`DELETE FROM payments WHERE branch_id IN (${ph})`, branchIds);
        await query(`DELETE FROM expenses WHERE branch_id IN (${ph})`, branchIds);
        await query(`DELETE FROM cash_register_sessions WHERE branch_id IN (${ph})`, branchIds);
        await query(`DELETE FROM notifications WHERE branch_id IN (${ph})`, branchIds);
        await query(`DELETE FROM product_stocks WHERE branch_id IN (${ph})`, branchIds);
        await query(`DELETE FROM branch_subscriptions WHERE branch_id IN (${ph})`, branchIds);
      }
      await query("DELETE FROM stock_transfer_items WHERE transfer_id IN (SELECT id FROM stock_transfers WHERE business_id = ?)", [bizId]);
      await query("DELETE FROM stock_transfers WHERE business_id = ?", [bizId]);
      await query("DELETE FROM sale_order_items WHERE sale_order_id IN (SELECT id FROM sale_orders WHERE branch_id IN (SELECT id FROM branches WHERE business_id = ?))", [bizId]);
      await query("DELETE FROM sale_orders WHERE branch_id IN (SELECT id FROM branches WHERE business_id = ?)", [bizId]);
      await query("DELETE FROM purchase_order_items WHERE purchase_order_id IN (SELECT id FROM purchase_orders WHERE branch_id IN (SELECT id FROM branches WHERE business_id = ?))", [bizId]);
      await query("DELETE FROM purchase_orders WHERE branch_id IN (SELECT id FROM branches WHERE business_id = ?)", [bizId]);
      await query("DELETE FROM employee_monthly_attendance WHERE business_id = ?", [bizId]);
      await query("DELETE FROM employee_attendance WHERE business_id = ?", [bizId]);
      await query("DELETE FROM employee_salaries WHERE business_id = ?", [bizId]);
      await query("DELETE FROM employee_advances WHERE business_id = ?", [bizId]);
      await query("DELETE FROM employees WHERE business_id = ?", [bizId]);
      await query("DELETE FROM repair_tickets WHERE business_id = ?", [bizId]);
      await query("DELETE FROM order_returns WHERE business_id = ?", [bizId]);
      await query("DELETE FROM products WHERE business_id = ?", [bizId]);
      await query("DELETE FROM categories WHERE business_id = ?", [bizId]);
      await query("DELETE FROM parties WHERE business_id = ?", [bizId]);
      await query("DELETE FROM user_permissions WHERE user_id IN (SELECT id FROM users WHERE business_id = ?)", [bizId]);
      await query("DELETE FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE business_id = ?)", [bizId]);
      await query("DELETE FROM users WHERE business_id = ?", [bizId]);
      await query("DELETE FROM branches WHERE business_id = ?", [bizId]);
      await query("DELETE FROM businesses WHERE id = ?", [bizId]);
    }
    await query("SET FOREIGN_KEY_CHECKS = 1");
  } catch (err) {
    console.error("Cleanup error:", err);
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((res) => server.close(res));
    }
  }
});

test("staff explicit other/all/common branch selections are rejected centrally", async () => {
  for (const path of [
    `/api/sales?branchId=${destBranchId}`,
    "/api/sales?branchId=all",
    "/api/purchases?branchId=common",
    `/api/reports/pnl?branchId=${destBranchId}`,
    `/api/employees?branchId=${destBranchId}`
  ]) {
    const res = await api(path);
    assert.equal(res.status, 403, path);
  }
  const post = await api("/api/expenses", {
    method: "POST",
    body: { branchId: destBranchId, category: "misc", title: "Nope", expenseDate: "2026-12-27", amount: 100 }
  });
  assert.equal(post.status, 403);
  const header = await api("/api/dashboard/summary", { headers: { "x-branch-id": String(destBranchId) } });
  assert.equal(header.status, 403);
  const nested = await api("/api/employees/salaries/batch-pay", {
    method: "POST",
    body: { salaryMonth: "2026-12", disbursements: [{ employeeId, branchId: destBranchId, baseSalary: 30000 }] }
  });
  assert.equal(nested.status, 403);
});

test("staff omitted branch derives own branch for operations and masters", async () => {
  const expense = await api("/api/expenses", {
    method: "POST",
    body: { category: "misc", title: "Cleanup Tea", expenseDate: "2026-12-27", amount: 100 }
  });
  assert.equal(expense.status, 201, JSON.stringify(expense.data));
  assert.equal(Number(expense.data.branch_id), Number(ownBranchId));

  const cash = await api("/api/cash-register/open", {
    method: "POST",
    body: { businessDate: "2026-12-27", openingCash: 1000 }
  });
  assert.ok([200, 201].includes(cash.status), JSON.stringify(cash.data));

  const party = await api("/api/parties", {
    method: "POST",
    body: { name: `Own Party ${ts}`, partyType: "customer" }
  });
  assert.equal(party.status, 201, JSON.stringify(party.data));
  const [partyRow] = await query("SELECT branch_id FROM parties WHERE id = ?", [party.data.id]);
  assert.equal(Number(partyRow.branch_id), Number(ownBranchId));

  const commonParty = await api("/api/parties", {
    method: "POST",
    body: { name: `Common Party ${ts}`, partyType: "customer", branchId: "common" }
  });
  assert.equal(commonParty.status, 403);

  const category = await api("/api/products/categories", {
    method: "POST",
    body: { name: `Cleanup Cat ${ts}` }
  });
  assert.equal(category.status, 201, JSON.stringify(category.data));
  assert.equal(Number(category.data.branch_id), Number(ownBranchId));

  const product = await api("/api/products", {
    method: "POST",
    body: { name: `Cleanup Product ${ts}`, sku: `BC-PROD-${ts}`, itemType: "accessory", costPrice: 50, salePrice: 90 }
  });
  assert.equal(product.status, 201, JSON.stringify(product.data));
  const [productRow] = await query("SELECT branch_id FROM products WHERE id = ?", [product.data.id]);
  assert.equal(Number(productRow.branch_id), Number(ownBranchId));

  const employee = await api("/api/employees", {
    method: "POST",
    body: { fullName: `New Own Staff ${ts}`, designation: "Cashier", monthlySalary: 25000 }
  });
  assert.equal(employee.status, 201, JSON.stringify(employee.data));
  const [empRow] = await query("SELECT branch_id FROM employees WHERE full_name = ?", [`New Own Staff ${ts}`]);
  assert.equal(Number(empRow.branch_id), Number(ownBranchId));

  const attendance = await api("/api/employees/attendance/monthly", {
    method: "POST",
    body: { month: "2026-12", records: [{ employeeId, totalWorkingDays: 30, presentDays: 30 }] }
  });
  assert.equal(attendance.status, 200, JSON.stringify(attendance.data));
  const [attRow] = await query(
    "SELECT branch_id FROM employee_monthly_attendance WHERE employee_id = ? AND month = '2026-12'",
    [employeeId]
  );
  assert.equal(Number(attRow.branch_id), Number(ownBranchId));

  const otherAttendance = await api("/api/employees/attendance/monthly", {
    method: "POST",
    body: { month: "2026-11", records: [{ employeeId: otherEmployeeId, totalWorkingDays: 30, presentDays: 30 }] }
  });
  assert.equal(otherAttendance.status, 400);

  const repair = await api("/api/repairs", {
    method: "POST",
    body: { customerName: "Cleanup Repair", modelName: "Phone", issueDescription: "Screen" }
  });
  assert.equal(repair.status, 201, JSON.stringify(repair.data));
  const [repairRow] = await query("SELECT branch_id FROM repair_tickets WHERE customer_name = 'Cleanup Repair' ORDER BY id DESC LIMIT 1");
  assert.equal(Number(repairRow.branch_id), Number(ownBranchId));
});

test("staff sale and purchase omitted branch derive own branch", async () => {
  const sale = await api("/api/sales", {
    method: "POST",
    body: {
      customerId: partyId,
      saleDate: "2026-12-27",
      paymentMethod: "cash",
      paidAmount: 200,
      items: [{ productId, itemType: "accessory", productName: "Cleanup Cable", quantity: 1, unitPrice: 200, totalPrice: 200 }]
    }
  });
  assert.equal(sale.status, 201, JSON.stringify(sale.data));
  const [saleRow] = await query("SELECT branch_id FROM sale_orders ORDER BY id DESC LIMIT 1");
  assert.equal(Number(saleRow.branch_id), Number(ownBranchId));

  const purchase = await api("/api/purchases", {
    method: "POST",
    body: {
      vendorName: "Cleanup Supplier",
      purchaseDate: "2026-12-27",
      paymentMethod: "cash",
      paidAmount: 100,
      taxAmount: 0,
      items: [{ productId, itemType: "accessory", productName: "Cleanup Cable", quantity: 1, unitCost: 100, totalCost: 100 }]
    }
  });
  assert.equal(purchase.status, 201, JSON.stringify(purchase.data));
  const [purchaseRow] = await query("SELECT branch_id FROM purchase_orders ORDER BY id DESC LIMIT 1");
  assert.equal(Number(purchaseRow.branch_id), Number(ownBranchId));
});

test("dividends are Company-Admin-only even with stale staff grants", async () => {
  const mgrReport = await api(`/api/reports/dividends?branchId=${ownBranchId}`);
  assert.equal(mgrReport.status, 403);
  const mgrPartners = await api("/api/partners");
  assert.equal(mgrPartners.status, 403);

  const adminReport = await api(`/api/reports/dividends?branchId=${ownBranchId}`, { token: adminToken });
  assert.equal(adminReport.status, 200, JSON.stringify(adminReport.data));
  const adminPartners = await api("/api/partners", { token: adminToken });
  assert.equal(adminPartners.status, 200, JSON.stringify(adminPartners.data));
});

test("transfer destinations exclude own/inactive/expired/other-company; staff dispatch derives source", async () => {
  const destinations = await api("/api/transfers/destinations");
  assert.equal(destinations.status, 200, JSON.stringify(destinations.data));
  const ids = destinations.data.map((b) => Number(b.id));
  assert.ok(ids.includes(Number(destBranchId)));
  assert.ok(!ids.includes(Number(ownBranchId)));
  assert.ok(!ids.includes(Number(inactiveBranchId)));
  assert.ok(!ids.includes(Number(expiredBranchId)));
  assert.ok(!ids.includes(Number(otherCompanyBranchId)));

  const dispatch = await api("/api/transfers", {
    method: "POST",
    body: { toBranchId: destBranchId, items: [{ productId, quantity: 2 }] }
  });
  assert.equal(dispatch.status, 201, JSON.stringify(dispatch.data));
  assert.equal(Number(dispatch.data.from_branch_id), Number(ownBranchId));
  assert.equal(Number(dispatch.data.to_branch_id), Number(destBranchId));

  for (const badDest of [inactiveBranchId, expiredBranchId, otherCompanyBranchId, ownBranchId]) {
    const res = await api("/api/transfers", {
      method: "POST",
      body: { toBranchId: badDest, items: [{ productId, quantity: 1 }] }
    });
    assert.ok([400, 403].includes(res.status), `dest ${badDest}: ${res.status} ${JSON.stringify(res.data)}`);
  }

  const sourceMismatch = await api("/api/transfers", {
    method: "POST",
    body: { fromBranchId: destBranchId, toBranchId: destBranchId, items: [{ productId, quantity: 1 }] }
  });
  assert.equal(sourceMismatch.status, 403);
});

test("Company Admin all-branch behaviour unchanged", async () => {
  const salesAll = await api("/api/sales?branchId=all", { token: adminToken });
  assert.equal(salesAll.status, 200, JSON.stringify(salesAll.data));
  const pnlAll = await api("/api/reports/pnl?branchId=all", { token: adminToken });
  assert.equal(pnlAll.status, 200, JSON.stringify(pnlAll.data));
  const destinations = await api("/api/transfers/destinations", { token: adminToken });
  assert.equal(destinations.status, 200);
  const ids = destinations.data.map((b) => Number(b.id));
  assert.ok(ids.includes(Number(ownBranchId)));
  assert.ok(ids.includes(Number(destBranchId)));
  assert.ok(!ids.includes(Number(otherCompanyBranchId)));
});

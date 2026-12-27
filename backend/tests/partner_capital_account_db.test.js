import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { resolveAccountMethod, normalizeAccountMethod } from "../src/utils/accountMethod.js";

// Partner capital account fix (owner-approved plan, 28 Dec 2026):
// Capital In (Bank) and Capital In (Cash) both landed under the Cash
// head because account defaulted to cash while paymentMethod said bank.
// One canonical account now: missing side derived, mismatch rejected,
// across partner capital, dividend payout, party payments and expenses.

let server;
let baseUrl;
let businessId;
let branchId;
let adminToken;
let managerToken;
let productId;
let partnerId;
let partyId;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}/api`;
      resolve();
    });
  });

  const ts = Date.now().toString().slice(-6);
  const pkg = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Capital Account Plan ${ts}`, JSON.stringify(["dashboard", "sales", "inventory", "parties", "invoices", "expenses", "cash_register", "admin", "reports", "reports_balance_sheet"])]
  );
  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Capital Account Biz ${ts}`, `CAB_${ts}`]);
  businessId = biz.insertId;
  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Main branch', ?, '123 St')", [businessId, `CABR_${ts}`]);
  branchId = br.insertId;
  await query(
    "INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')",
    [businessId, branchId, pkg.insertId]
  );

  const hash = await bcrypt.hash("Pass123!", 6);
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  const adminUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Admin', ?, ?, 1)",
    [businessId, branchId, adminRole.id, `ca_admin_${ts}@test.local`, hash]
  );
  adminToken = jwt.sign({ userId: adminUser.insertId, businessId, branchId, roleName: "business_super_admin" }, env.jwtSecret, { expiresIn: "1h" });

  const [mgrRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgrUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Manager', ?, ?, 1)",
    [businessId, branchId, mgrRole.id, `ca_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgrUser.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });

  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'CA Item', ?, 'accessory', 0, 100000, 1)",
    [businessId, `SKU-CA-${ts}`]
  );
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);

  const party = await query(
    "INSERT INTO parties (business_id, branch_id, party_type, name, opening_balance, opening_balance_type) VALUES (?, ?, 'customer', 'CA Customer', 0, 'receivable')",
    [businessId, branchId]
  );
  partyId = party.insertId;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

async function apiReq(path, method = "GET", body = null, token = adminToken) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test("resolver: derive missing side, canonicalise aliases, reject mismatch", () => {
  assert.deepEqual(resolveAccountMethod({ paymentMethod: "bank_transfer" }), { account: "bank_transfer", paymentMethod: "bank_transfer" });
  assert.deepEqual(resolveAccountMethod({ account: "cash" }), { account: "cash", paymentMethod: "cash" });
  assert.deepEqual(resolveAccountMethod({ paymentMethod: "online" }), { account: "mobile_wallet", paymentMethod: "mobile_wallet" });
  assert.deepEqual(resolveAccountMethod({ account: "bank", paymentMethod: "bank_transfer" }), { account: "bank_transfer", paymentMethod: "bank_transfer" });
  assert.deepEqual(resolveAccountMethod({}), { account: "cash", paymentMethod: "cash" });
  assert.equal(normalizeAccountMethod(""), null);
  assert.throws(
    () => resolveAccountMethod({ account: "cash", paymentMethod: "bank_transfer" }),
    /Account \(Cash\) and Payment Method \(Bank Transfer\) do not match/
  );
  assert.throws(() => resolveAccountMethod({ account: "bitcoin" }), /Unsupported account/);
});

test("capital in bank lands in Bank, capital in cash in Cash, mismatch rejected", async () => {
  const partner = (await apiReq("/partners", "POST", { name: "Capital Partner" })).data;
  partnerId = partner.id;
  const share = await apiReq(`/partners/branches/${branchId}/shares`, "PUT", {
    shares: [{ partnerId, sharePercentage: 100 }]
  });
  assert.equal(share.status, 200, JSON.stringify(share.data));

  // The exact defect: payment method bank, account omitted.
  const bankIn = await apiReq(`/partners/${partnerId}/transactions`, "POST", {
    branchId, transactionType: "capital_injection", amount: 200000,
    paymentMethod: "bank_transfer", transactionDate: "2026-01-02"
  });
  assert.equal(bankIn.status, 201, JSON.stringify(bankIn.data));
  assert.equal(bankIn.data.account, "bank_transfer");
  assert.equal(bankIn.data.payment_method, "bank_transfer");

  const cashIn = await apiReq(`/partners/${partnerId}/transactions`, "POST", {
    branchId, transactionType: "capital_injection", amount: 50000,
    account: "cash", transactionDate: "2026-01-03"
  });
  assert.equal(cashIn.status, 201, JSON.stringify(cashIn.data));
  assert.equal(cashIn.data.account, "cash");
  assert.equal(cashIn.data.payment_method, "cash");

  const walletIn = await apiReq(`/partners/${partnerId}/transactions`, "POST", {
    branchId, transactionType: "capital_injection", amount: 10000,
    paymentMethod: "online", transactionDate: "2026-01-04"
  });
  assert.equal(walletIn.status, 201, JSON.stringify(walletIn.data));
  assert.equal(walletIn.data.account, "mobile_wallet");
  assert.equal(walletIn.data.payment_method, "mobile_wallet");

  const mismatch = await apiReq(`/partners/${partnerId}/transactions`, "POST", {
    branchId, transactionType: "capital_injection", amount: 9999,
    account: "cash", paymentMethod: "bank_transfer", transactionDate: "2026-01-05"
  });
  assert.equal(mismatch.status, 400, JSON.stringify(mismatch.data));
  assert.match(mismatch.data.message, /do not match/);

  const [count] = await query(
    "SELECT COUNT(*) AS n FROM partner_transactions WHERE business_id = ? AND partner_id = ?",
    [businessId, partnerId]
  );
  assert.equal(Number(count.n), 3, "mismatched entry was not saved");
});

test("dividend payout bank-only lands in Bank, mismatch rejected", async () => {
  const sale = await apiReq("/sales", "POST", {
    branchId, saleDate: "2026-01-15", paymentMethod: "cash", paidAmount: 100000,
    items: [{ itemType: "product", productId, name: "CA Item", quantity: 1, unitPrice: 100000 }]
  }, managerToken);
  assert.equal(sale.status, 201, JSON.stringify(sale.data));

  const decl = await apiReq("/partners/declarations", "POST", {
    branchId, startDate: "2026-01-01", endDate: "2026-01-31",
    periodLabel: "Jan 2026", declaredTotal: 40000
  });
  assert.equal(decl.status, 201, JSON.stringify(decl.data));

  const mismatch = await apiReq(`/partners/${partnerId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-02-01", amount: 5000,
    account: "cash", paymentMethod: "bank_transfer"
  });
  assert.equal(mismatch.status, 400, JSON.stringify(mismatch.data));
  assert.match(mismatch.data.message, /do not match/);

  const pay = await apiReq(`/partners/${partnerId}/dividend-payout`, "POST", {
    branchId, payoutDate: "2026-02-01", amount: 15000,
    paymentMethod: "bank_transfer"
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  const [tx] = await query(
    "SELECT account, payment_method FROM partner_transactions WHERE id = ?",
    [pay.data.id]
  );
  assert.equal(tx.account, "bank_transfer");
  assert.equal(tx.payment_method, "bank_transfer");
});

test("party payment and expenses sweep: derive missing side, reject mismatch", async () => {
  const mismatch = await apiReq("/payments", "POST", {
    partyId, branchId, direction: "in", amount: 1000, paymentDate: "2026-02-02",
    account: "cash", paymentMethod: "bank_transfer", referenceNumber: "IBFT-1",
    allocations: [], confirmAdvance: true
  });
  assert.equal(mismatch.status, 400, JSON.stringify(mismatch.data));
  assert.match(mismatch.data.message, /do not match/);

  const pay = await apiReq("/payments", "POST", {
    partyId, branchId, direction: "in", amount: 7000, paymentDate: "2026-02-02",
    paymentMethod: "bank_transfer", referenceNumber: "IBFT-2",
    allocations: [], confirmAdvance: true
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  assert.equal(pay.data.account, "bank_transfer");
  assert.equal(pay.data.paymentMethod, "bank_transfer");

  const expMismatch = await apiReq("/expenses", "POST", {
    branchId, category: "misc", title: "Mismatch rent", expenseDate: "2026-02-03",
    amount: 1000, account: "cash", paymentMethod: "bank_transfer"
  });
  assert.equal(expMismatch.status, 400, JSON.stringify(expMismatch.data));
  assert.match(expMismatch.data.message, /do not match/);

  const exp = await apiReq("/expenses", "POST", {
    branchId, category: "misc", title: "Bank rent", expenseDate: "2026-02-03",
    amount: 3000, paymentMethod: "bank"
  });
  assert.equal(exp.status, 201, JSON.stringify(exp.data));
  assert.equal(exp.data.account, "bank_transfer");
  assert.equal(exp.data.payment_method, "bank_transfer");

  const batch = await apiReq("/expenses/batch", "POST", {
    branchId,
    expenses: [{
      category: "utility_bill", title: "Wallet bill", expenseDate: "2026-02-04",
      amount: 2000, paymentMethod: "online"
    }]
  });
  assert.equal(batch.status, 201, JSON.stringify(batch.data));
  assert.equal(batch.data.expenses[0].account, "mobile_wallet");
  assert.equal(batch.data.expenses[0].payment_method, "mobile_wallet");

  const batchMismatch = await apiReq("/expenses/batch", "POST", {
    branchId,
    expenses: [{
      category: "utility_bill", title: "Bad bill", expenseDate: "2026-02-04",
      amount: 2000, account: "cash", paymentMethod: "cheque"
    }]
  });
  assert.equal(batchMismatch.status, 400, JSON.stringify(batchMismatch.data));
});

test("Balance Sheet cash/bank heads carry each amount under its own account", async () => {
  const detail = await apiReq(
    `/reports/balance-sheet/details?line=cash_and_bank&branchId=${branchId}&asOf=2026-02-28&pageSize=500`
  );
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  const byAccount = Object.fromEntries(detail.data.rows.map((row) => [row.fields.account, row]));

  // Cash: capital 50,000 + sale receipt 100,000. Bank capital must NOT be here.
  assert.equal(byAccount.Cash.fields.partnerIn, 50000);
  assert.equal(byAccount.Cash.fields.paymentsIn, 100000);
  assert.equal(byAccount.Cash.amount, 150000);
  // Bank: capital 200,000 - dividend 15,000 + party receipt 7,000 - expense 3,000.
  assert.equal(byAccount.Bank.fields.partnerIn, 200000);
  assert.equal(byAccount.Bank.fields.partnerOut, 15000);
  assert.equal(byAccount.Bank.fields.paymentsIn, 7000);
  assert.equal(byAccount.Bank.fields.expenses, 3000);
  assert.equal(byAccount.Bank.amount, 189000);
  // Mobile wallet: capital 10,000 - expense 2,000.
  assert.equal(byAccount["Mobile wallet"].fields.partnerIn, 10000);
  assert.equal(byAccount["Mobile wallet"].amount, 8000);
});

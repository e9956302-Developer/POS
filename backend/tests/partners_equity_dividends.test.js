import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";
import { allocateWithCaps, largestRemainderAllocate } from "../src/services/partnerEquity.js";

let server;
let baseUrl;
let businessId;
let branchId;
let planId;
let adminToken;
let managerToken;
let productId;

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
    [`Equity Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "admin", "reports"])]
  );
  planId = pkg.insertId;

  const biz = await query("INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)", [`Equity Biz ${ts}`, `EQB_${ts}`]);
  businessId = biz.insertId;

  const br = await query("INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Main Equity Branch', ?, '123 St')", [businessId, `EQBR_${ts}`]);
  branchId = br.insertId;

  await query(`INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on) VALUES (?, ?, ?, 'active', '2099-12-31')`, [businessId, branchId, planId]);

  const hash = await bcrypt.hash("Pass123!", 6);
  const [adminRole] = await query("SELECT id FROM roles WHERE name = 'business_super_admin'");
  const adminUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Admin', ?, ?, 1)",
    [businessId, branchId, adminRole.id, `eq_admin_${ts}@test.local`, hash]
  );
  adminToken = jwt.sign({ userId: adminUser.insertId, businessId, branchId, roleName: "business_super_admin" }, env.jwtSecret, { expiresIn: "1h" });

  const [mgrRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const mgrUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Manager', ?, ?, 1)",
    [businessId, branchId, mgrRole.id, `eq_mgr_${ts}@test.local`, hash]
  );
  managerToken = jwt.sign({ userId: mgrUser.insertId, businessId, branchId, roleName: "manager" }, env.jwtSecret, { expiresIn: "1h" });

  const prod = await query("INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'Eq Item', ?, 'accessory', 0, 100000, 1)", [businessId, `SKU-EQ-${ts}`]);
  productId = prod.insertId;
  await query("INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)", [businessId, branchId, productId]);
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

test("Largest-remainder whole-rupee rounding sums to exact total", () => {
  const res = largestRemainderAllocate(100, [
    { partnerId: 1, partnerName: "A", sharePercentage: 33.33 },
    { partnerId: 2, partnerName: "B", sharePercentage: 33.33 },
    { partnerId: 3, partnerName: "C", sharePercentage: 33.34 }
  ]);
  const sum = res.reduce((s, r) => s + r.allocated, 0);
  assert.equal(sum, 100);
  assert.ok(res.every((r) => Number.isInteger(r.allocated)));
});

test("Capped declaration allocation redistributes overflow without exceeding partner balance", () => {
  const result = allocateWithCaps(100, [
    { partnerId: 1, partnerName: "A", sharePercentage: 90, maxDistributable: 20 },
    { partnerId: 2, partnerName: "B", sharePercentage: 10, maxDistributable: 100 }
  ], "maxDistributable");

  assert.deepEqual(result.map((item) => item.allocated), [20, 80]);
  assert.equal(result.reduce((sum, item) => sum + item.allocated, 0), 100);
  assert.ok(result.every((item) => item.allocated <= item.maxDistributable));
});

test("Capital correctness, overlap blocking, partial payouts, FIFO carry-forward, history snapshots, and reversals", async () => {
  // 1. Create Partners A (50%), B (30%), C (20%)
  const pA = (await apiReq("/partners", "POST", { name: "Partner A" })).data;
  const pB = (await apiReq("/partners", "POST", { name: "Partner B" })).data;
  const pC = (await apiReq("/partners", "POST", { name: "Partner C" })).data;

  // Non-admin (manager) cannot access partner endpoints -> 403
  const mgrRes = await apiReq("/partners", "GET", null, managerToken);
  assert.equal(mgrRes.status, 403);

  // Set shares 50 / 30 / 20
  const shareRes = await apiReq(`/partners/branches/${branchId}/shares`, "PUT", {
    effectiveFrom: "2026-01-01",
    shares: [
      { partnerId: pA.id, sharePercentage: 50 },
      { partnerId: pB.id, sharePercentage: 30 },
      { partnerId: pC.id, sharePercentage: 20 }
    ]
  });
  assert.equal(shareRes.status, 200);

  const invalidShareTotal = await apiReq(`/partners/branches/${branchId}/shares`, "PUT", {
    shares: [
      { partnerId: pA.id, sharePercentage: 49 },
      { partnerId: pB.id, sharePercentage: 50 }
    ]
  });
  assert.equal(invalidShareTotal.status, 400);
  const unknownSharePartner = await apiReq(`/partners/branches/${branchId}/shares`, "PUT", {
    shares: [{ partnerId: 999999999, sharePercentage: 100 }]
  });
  assert.equal(unknownSharePartner.status, 400);

  // Deactivation guard: Partner A holds 50% share -> blocked
  const deactBlocked = await apiReq(`/partners/${pA.id}`, "PUT", { isActive: false });
  assert.equal(deactBlocked.status, 400);
  assert.match(deactBlocked.data.message, /Main Equity Branch/);

  // Inject Rs. 1,000,000 for Partner A into cash
  const injRes = await apiReq(`/partners/${pA.id}/transactions`, "POST", {
    branchId,
    transactionType: "capital_injection",
    amount: 1000000,
    account: "cash",
    paymentMethod: "cash",
    transactionDate: "2026-01-02"
  });
  assert.equal(injRes.status, 201);
  assert.equal(Number(injRes.data.component_balance_before), 0);
  assert.equal(Number(injRes.data.component_balance_after), 1000000);

  // Create a sale of Rs. 300,000 in Jan 2026 (cost 0 -> Net Profit 300,000)
  const saleRes = await apiReq("/sales", "POST", {
    branchId,
    saleDate: "2026-01-15",
    paymentMethod: "cash",
    paidAmount: 300000,
    items: [{ itemType: "product", productId, name: "Eq Item", quantity: 3, unitPrice: 100000 }]
  }, managerToken);
  assert.equal(saleRes.status, 201, JSON.stringify(saleRes.data));

  // Declare Rs. 300,000 dividend for Jan 2026 -> A: 150,000, B: 90,000, C: 60,000
  const decl1 = await apiReq("/partners/declarations", "POST", {
    branchId,
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    periodLabel: "Jan 2026"
  });
  assert.equal(decl1.status, 201);

  // Overlap check: Q1 (Jan 1 - Mar 31) must be blocked naming decl1
  const overlapRes = await apiReq("/partners/declarations", "POST", {
    branchId,
    startDate: "2026-01-01",
    endDate: "2026-03-31"
  });
  assert.equal(overlapRes.status, 400);
  assert.ok(overlapRes.data.message.includes(decl1.data.declarationNumber));

  // Verify A, B, C all have separate saved Dividend Payable
  const list1 = (await apiReq("/partners")).data;
  const eqA1 = list1.find((p) => p.id === pA.id);
  const eqB1 = list1.find((p) => p.id === pB.id);
  const eqC1 = list1.find((p) => p.id === pC.id);
  assert.equal(eqA1.capitalAccount, 1000000);
  assert.equal(eqA1.currentProfitAccount, 0);
  assert.equal(eqA1.dividendPayable, 150000);
  assert.equal(eqA1.netPartnerEquity, 1000000);
  assert.equal(eqB1.dividendPayable, 90000);
  assert.equal(eqC1.dividendPayable, 60000);

  // Pay Partner A full Rs. 150,000
  const payA = await apiReq(`/partners/${pA.id}/dividend-payout`, "POST", {
    branchId,
    payoutDate: "2026-02-01",
    amount: 150000,
    account: "cash",
    paymentMethod: "cash"
  });
  assert.equal(payA.status, 201);
  const payoutDetail = await apiReq(`/partners/transactions/${payA.data.id}`);
  assert.equal(payoutDetail.status, 200);
  assert.equal(Number(payoutDetail.data.transaction.component_balance_before), 150000);
  assert.equal(Number(payoutDetail.data.transaction.component_balance_after), 0);
  assert.equal(payoutDetail.data.allocations.length, 1);
  assert.equal(Number(payoutDetail.data.allocations[0].payoutEvent.paid_before), 0);
  assert.equal(Number(payoutDetail.data.allocations[0].payoutEvent.remaining_after), 0);

  // Verify A is Paid (Capital 1,000,000, Profit 0, Payable 0, Net Equity 1,000,000), B & C untouched
  const list2 = (await apiReq("/partners")).data;
  const eqA2 = list2.find((p) => p.id === pA.id);
  const eqB2 = list2.find((p) => p.id === pB.id);
  const eqC2 = list2.find((p) => p.id === pC.id);
  assert.equal(eqA2.capitalAccount, 1000000);
  assert.equal(eqA2.dividendPayable, 0);
  assert.equal(eqA2.netPartnerEquity, 1000000);
  assert.equal(eqB2.dividendPayable, 90000);
  assert.equal(eqC2.dividendPayable, 60000);

  const secondSale = await apiReq("/sales", "POST", {
    branchId,
    saleDate: "2026-02-15",
    paymentMethod: "cash",
    paidAmount: 100000,
    items: [{ itemType: "product", productId, name: "Eq Item", quantity: 1, unitPrice: 100000 }]
  }, managerToken);
  assert.equal(secondSale.status, 201);

  const decl2 = await apiReq("/partners/declarations", "POST", {
    branchId,
    startDate: "2026-02-01",
    endDate: "2026-02-28",
    periodLabel: "Feb 2026"
  });
  assert.equal(decl2.status, 201);

  // Partial payout to Partner B: Rs. 40,000 -> remaining 50,000
  const payB = await apiReq(`/partners/${pB.id}/dividend-payout`, "POST", {
    branchId,
    payoutDate: "2026-03-02",
    amount: 40000,
    account: "cash",
    paymentMethod: "cash"
  });
  assert.equal(payB.status, 201);

  const eqB3 = (await apiReq("/partners")).data.find((p) => p.id === pB.id);
  assert.equal(eqB3.dividendPayable, 80000);

  // Over-balance payout blocked
  const overPayB = await apiReq(`/partners/${pB.id}/dividend-payout`, "POST", {
    branchId,
    payoutDate: "2026-03-03",
    amount: 90000,
    account: "cash"
  });
  assert.equal(overPayB.status, 400);

  const payoutHistory = await apiReq(
    `/partners/dividend-history?partnerId=${pB.id}&eventType=dividend_paid_partial`
  );
  const payoutEvent = payoutHistory.data.find((event) => event.voucher_number === payB.data.voucherNumber);
  assert.ok(payoutEvent);
  const payoutSnapshot = (await apiReq(`/partners/dividend-history/${payoutEvent.id}`)).data;
  const bPayoutSnapshot = payoutSnapshot.snapshots.find((snapshot) => snapshot.partner_id === pB.id);
  assert.equal(Number(bPayoutSnapshot.consolidated_payable_before), 120000);
  assert.equal(Number(bPayoutSnapshot.consolidated_payable_after), 80000);

  // Declaration reversal with payouts recorded (owner, 28 Dec 2026):
  // one reverse reverses the payments first (A full 150,000, B partial
  // 40,000), then the declaration; the period is freed to redeclare.
  const decl1Detail = (await apiReq(`/partners/declarations/${decl1.data.id}`)).data;
  assert.equal(decl1Detail.payments.length, 2);
  const revDecl = await apiReq(`/partners/declarations/${decl1.data.id}/reverse`, "POST", { reason: "Order updated, recalculate" });
  assert.equal(revDecl.status, 200, JSON.stringify(revDecl.data));
  assert.equal(revDecl.data.reversedPayments.length, 2);
  assert.equal(revDecl.data.periodStart, "2026-01-01");
  assert.equal(revDecl.data.periodEnd, "2026-01-31");

  // Only February declaration payables remain: A 50,000, B 30,000, C 20,000.
  const eqAfterRev = (await apiReq("/partners")).data;
  assert.equal(eqAfterRev.find((p) => p.id === pA.id).dividendPayable, 50000);
  assert.equal(eqAfterRev.find((p) => p.id === pB.id).dividendPayable, 30000);
  assert.equal(eqAfterRev.find((p) => p.id === pC.id).dividendPayable, 20000);

  // B's payment was already reversed by the declaration reversal.
  const revPayB = await apiReq(`/partners/transactions/${payB.data.id}/reverse`, "POST", { reason: "Wrong amount" });
  assert.equal(revPayB.status, 400);
  assert.match(revPayB.data.message, /already reversed/);

  // History keeps payout_reversed before declaration_reversed, with
  // all-partner snapshots.
  const hist = (await apiReq("/partners/dividend-history")).data;
  assert.ok(hist.length >= 5);
  const declRevEvent = hist.find((event) => event.event_type === "declaration_reversed");
  assert.ok(declRevEvent);
  const evDetail = (await apiReq(`/partners/dividend-history/${declRevEvent.id}`)).data;
  assert.equal(evDetail.snapshots.length, 3);
  const bDeclRevSnapshot = evDetail.snapshots.find((snapshot) => snapshot.partner_id === pB.id);
  // After B's payment reversal B's consolidated payable was 120,000
  // (90,000 January restored + 30,000 February); reversing the
  // declaration removes the January 90,000, leaving 30,000.
  assert.equal(Number(bDeclRevSnapshot.consolidated_payable_before), 120000);
  assert.equal(Number(bDeclRevSnapshot.consolidated_payable_after), 30000);
  assert.equal(Number(bDeclRevSnapshot.remaining_before), 90000);
  assert.equal(Number(bDeclRevSnapshot.remaining_after), 0);

  // January period freed: redeclare a recalculated 270,000
  // (A 135,000, B 81,000, C 54,000) for the same period.
  const redecl = await apiReq("/partners/declarations", "POST", {
    branchId,
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    periodLabel: "Jan 2026 recalculated",
    declaredTotal: 270000
  });
  assert.equal(redecl.status, 201, JSON.stringify(redecl.data));
  const eqRedecl = (await apiReq("/partners")).data;
  assert.equal(eqRedecl.find((p) => p.id === pA.id).dividendPayable, 185000);
  assert.equal(eqRedecl.find((p) => p.id === pB.id).dividendPayable, 111000);
  assert.equal(eqRedecl.find((p) => p.id === pC.id).dividendPayable, 74000);
});

test("Legacy payout resolve unblocks branch, payable adjustment and audit entries", async () => {
  const partners = (await apiReq("/partners")).data;
  const pA = partners.find((p) => p.name === "Partner A");
  const [adminUser] = await query("SELECT id FROM users WHERE business_id = ? ORDER BY id ASC LIMIT 1", [businessId]);

  const legacy = await query(
    `INSERT INTO partner_transactions
     (business_id, branch_id, partner_id, transaction_type, direction, amount, payment_method,
      account, affected_component, transaction_date, voucher_number, is_legacy_review, created_by)
     VALUES (?, ?, ?, 'dividend_payout', 'out', 5000, 'cash', 'cash', 'dividend_payable', '2025-12-15', 'DIV-2025-9001', 1, ?)`,
    [businessId, branchId, pA.id, adminUser.id]
  );

  const blocked = await apiReq("/partners/declarations", "POST", {
    branchId, startDate: "2026-03-01", endDate: "2026-03-31"
  });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.message, /DIV-2025-9001/);

  const legacyList = await apiReq("/partners/legacy-payouts");
  assert.equal(legacyList.status, 200);
  assert.ok(legacyList.data.some((r) => r.id === legacy.insertId));

  const resolved = await apiReq(`/partners/legacy-payouts/${legacy.insertId}/resolve`, "POST", {
    periodStart: "2025-12-01", periodEnd: "2025-12-31", reason: "December 2025 dividend paid from old system"
  });
  assert.equal(resolved.status, 200);

  const afterResolve = (await apiReq("/partners/legacy-payouts")).data;
  assert.ok(!afterResolve.some((r) => r.id === legacy.insertId));

  // Equity reconciles: legacy line fully paid, no payable created, current profit unchanged by resolve
  const histA = (await apiReq(`/partners/${pA.id}/dividend-history`)).data;
  const legacyLine = histA.allLines.find((l) => Number(l.declared_amount) === 5000 && Number(l.paid_amount) === 5000);
  assert.ok(legacyLine);
  assert.equal(Number(legacyLine.remaining_payable), 0);
  // A: recalculated January 135,000 + February 50,000 + legacy 5,000
  // (the reversed original January declaration is excluded).
  assert.equal(histA.summary.totalDeclaredSoFar, 190000);

  // Payable adjustment: reduce an open line by 1,000 with reason, then restore
  const openLine = histA.allLines.find((l) => Number(l.remaining_payable) > 1000);
  assert.ok(openLine);
  const adj = await apiReq(`/partners/declaration-lines/${openLine.id}/adjust`, "POST", {
    amount: -1000, reason: "Correction agreed with partner"
  });
  assert.equal(adj.status, 200);
  assert.equal(adj.data.remainingPayable, Number(openLine.remaining_payable) - 1000);
  const adjBack = await apiReq(`/partners/declaration-lines/${openLine.id}/adjust`, "POST", {
    amount: 1000, reason: "Restore after review"
  });
  assert.equal(adjBack.status, 200);
  assert.equal(adjBack.data.remainingPayable, Number(openLine.remaining_payable));

  const noReason = await apiReq(`/partners/declaration-lines/${openLine.id}/adjust`, "POST", { amount: -500 });
  assert.equal(noReason.status, 400);

  // Audit entries exist for partner create, legacy resolve, adjustment
  const audits = await query(
    "SELECT action_type FROM audit_logs WHERE action_type IN ('create_partner','resolve_legacy_dividend_payout','adjust_dividend_payable')"
  );
  const actions = new Set(audits.map((a) => a.action_type));
  assert.ok(actions.has("create_partner"));
  assert.ok(actions.has("resolve_legacy_dividend_payout"));
  assert.ok(actions.has("adjust_dividend_payable"));
});

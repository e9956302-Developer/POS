import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, query } from "../src/db/pool.js";

let server;
let baseUrl;
let businessId;
let branchId;
let planId;
let managerToken;
let managerUserId;
let productId;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}/api`;
      resolve();
    });
  });

  const ts = Date.now().toString().slice(-6);

  const pkgResult = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`Party Payment Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices"])]
  );
  planId = pkgResult.insertId;

  const biz = await query(
    "INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)",
    [`Party Pay Biz ${ts}`, `PPB_${ts}`]
  );
  businessId = biz.insertId;

  const br = await query(
    "INSERT INTO branches (business_id, name, code, address) VALUES (?, 'Pay Branch', ?, '789 Commercial')",
    [businessId, `PPB-01-${ts}`]
  );
  branchId = br.insertId;

  await query(
    `INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on)
     VALUES (?, ?, ?, 'active', '2099-12-31')`,
    [businessId, branchId, planId]
  );

  const [managerRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  const hash = await bcrypt.hash("Pass123!", 8);
  const managerUser = await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'Branch Manager', ?, ?, 1)",
    [businessId, branchId, managerRole.id, `manager_${ts}@test.local`, hash]
  );
  managerUserId = managerUser.insertId;

  managerToken = jwt.sign(
    {
      userId: managerUserId,
      businessId,
      branchId,
      roleName: "manager"
    },
    env.jwtSecret,
    { expiresIn: "1h" }
  );

  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'Test Product', ?, 'accessory', 50, 100, 1)",
    [businessId, `SKU-FIFO-${ts}`]
  );
  productId = prod.insertId;
  await query(
    "INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 500)",
    [businessId, branchId, productId]
  );
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await pool.end();
});

test("FIFO payment allocation: customer payments oldest-first and partial split", async () => {
  const futureDue = "2099-12-31";

  // 1. Create a customer party
  const partyRes = await fetch(`${baseUrl}/parties`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      branchId,
      partyType: "customer",
      name: "FIFO Customer",
      phone: "03001234567",
      openingBalance: 0
    })
  });
  assert.equal(partyRes.status, 201);
  const partyData = await partyRes.json();
  const customerId = partyData.id;

  // 2. Create Sale #1 (Total 100, Paid 0, Balance 100)
  const s1Res = await fetch(`${baseUrl}/sales`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      branchId,
      customerId,
      saleDate: "2026-11-01",
      paymentMethod: "cash",
      discountType: "fixed",
      discountValue: 0,
      paidAmount: 0,
      dueDate: futureDue,
      items: [
        {
          itemType: "product",
          productId,
          name: "Item A",
          quantity: 1,
          unitPrice: 100
        }
      ]
    })
  });
  assert.equal(s1Res.status, 201);
  const s1Data = await s1Res.json();
  const sale1Id = s1Data.id;
  assert.equal(Number(s1Data.balance_amount), 100);

  // 3. Create Sale #2 (Total 100, Paid 0, Balance 100)
  const s2Res = await fetch(`${baseUrl}/sales`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      branchId,
      customerId,
      saleDate: "2026-11-02",
      paymentMethod: "cash",
      discountType: "fixed",
      discountValue: 0,
      paidAmount: 0,
      dueDate: futureDue,
      items: [
        {
          itemType: "product",
          productId,
          name: "Item B",
          quantity: 1,
          unitPrice: 100
        }
      ]
    })
  });
  assert.equal(s2Res.status, 201);
  const s2Data = await s2Res.json();
  const sale2Id = s2Data.id;
  assert.equal(Number(s2Data.balance_amount), 100);

  // 4. Query open transactions: check FIFO ordering (Sale 1 then Sale 2)
  const openRes = await fetch(`${baseUrl}/payments/party/${customerId}/open-transactions?direction=in`, {
    headers: { Authorization: `Bearer ${managerToken}` }
  });
  assert.equal(openRes.status, 200);
  const openData = await openRes.json();
  assert.equal(openData.openTransactions.length, 2);
  assert.equal(openData.openTransactions[0].referenceId, sale1Id);
  assert.equal(openData.openTransactions[1].referenceId, sale2Id);

  // 5. Post payment of 150 split: 100 to Sale 1, 50 to Sale 2
  const pmtRes = await fetch(`${baseUrl}/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      partyId: customerId,
      branchId,
      direction: "in",
      amount: 150,
      account: "cash",
      paymentMethod: "cash",
      paymentDate: "2026-11-05",
      allocations: [
        { referenceType: "sale", referenceId: sale1Id, amount: 100 },
        { referenceType: "sale", referenceId: sale2Id, amount: 50 }
      ]
    })
  });
  assert.equal(pmtRes.status, 201);
  const pmtData = await pmtRes.json();
  const payment1Id = pmtData.id;
  assert.equal(Number(pmtData.amount), 150);
  assert.equal(Number(pmtData.appliedAmount), 150);
  assert.equal(Number(pmtData.advanceAmount), 0);

  // 6. Verify Sale 1 and Sale 2 statuses and balances
  const checkS1 = await (await fetch(`${baseUrl}/sales/${sale1Id}`, { headers: { Authorization: `Bearer ${managerToken}` } })).json();
  assert.equal(Number(checkS1.paid_amount), 100);
  assert.equal(Number(checkS1.balance_amount), 0);
  assert.equal(checkS1.payment_allocations.length, 1);
  assert.equal(Number(checkS1.payment_allocations[0].applied_amount), 100);

  const checkS2 = await (await fetch(`${baseUrl}/sales/${sale2Id}`, { headers: { Authorization: `Bearer ${managerToken}` } })).json();
  assert.equal(Number(checkS2.paid_amount), 50);
  assert.equal(Number(checkS2.balance_amount), 50);
  assert.equal(checkS2.payment_allocations.length, 1);
  assert.equal(Number(checkS2.payment_allocations[0].applied_amount), 50);

  // 7. Post second payment with Advance balance (Sale 2 has 50 due, customer pays 100 => 50 applied, 50 advance)
  const pmt2Res = await fetch(`${baseUrl}/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      partyId: customerId,
      branchId,
      direction: "in",
      amount: 100,
      account: "cash",
      paymentMethod: "cash",
      paymentDate: "2026-11-06",
      allocations: [
        { referenceType: "sale", referenceId: sale2Id, amount: 50 }
      ]
    })
  });
  assert.equal(pmt2Res.status, 201);
  const pmt2Data = await pmt2Res.json();
  assert.equal(Number(pmt2Data.amount), 100);
  assert.equal(Number(pmt2Data.appliedAmount), 50);
  assert.equal(Number(pmt2Data.advanceAmount), 50);

  // Party advance balance should now be 50
  const [partyRow] = await query("SELECT advance_balance FROM parties WHERE id = ?", [customerId]);
  assert.equal(Number(partyRow.advance_balance), 50);

  // Sale 2 is now fully paid
  const checkS2b = await (await fetch(`${baseUrl}/sales/${sale2Id}`, { headers: { Authorization: `Bearer ${managerToken}` } })).json();
  assert.equal(Number(checkS2b.paid_amount), 100);
  assert.equal(Number(checkS2b.balance_amount), 0);
  assert.equal(checkS2b.payment_allocations.length, 2);

  // 8. Party Ledger Chronological View
  const ledgerRes = await fetch(`${baseUrl}/parties/${customerId}/ledger`, {
    headers: { Authorization: `Bearer ${managerToken}` }
  });
  assert.equal(ledgerRes.status, 200);
  const ledgerData = await ledgerRes.json();
  assert.ok(ledgerData.entries.length >= 4); // 2 sales, 2 payments
  assert.equal(Number(ledgerData.summary.advanceBalance), 50);
  assert.equal(Number(ledgerData.summary.currentReceivableDue), 0);

  // Verify payment entry has full amount and allocations list
  const pmtLedgerEntry = ledgerData.entries.find((e) => e.paymentId === payment1Id);
  assert.ok(pmtLedgerEntry);
  assert.equal(Number(pmtLedgerEntry.amount), 150);
  assert.equal(pmtLedgerEntry.allocations.length, 2);

  // 9. Payment Deletion & Atomic Reversal
  const delRes = await fetch(`${baseUrl}/payments/${payment1Id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${managerToken}` }
  });
  assert.equal(delRes.status, 200);

  // Sale 1 balance should be restored to 100 (since 100 allocation was reversed)
  const checkS1AfterDel = await (await fetch(`${baseUrl}/sales/${sale1Id}`, { headers: { Authorization: `Bearer ${managerToken}` } })).json();
  assert.equal(Number(checkS1AfterDel.paid_amount), 0);
  assert.equal(Number(checkS1AfterDel.balance_amount), 100);
  assert.equal(checkS1AfterDel.payment_allocations.length, 0);

  // Sale 2 balance should be restored to 50 (it had 50 from pmt1 and 50 from pmt2; pmt1 reversed)
  const checkS2AfterDel = await (await fetch(`${baseUrl}/sales/${sale2Id}`, { headers: { Authorization: `Bearer ${managerToken}` } })).json();
  assert.equal(Number(checkS2AfterDel.paid_amount), 50);
  assert.equal(Number(checkS2AfterDel.balance_amount), 50);
  assert.equal(checkS2AfterDel.payment_allocations.length, 1);
});

test("Supplier payment (Make Payment) and opening balance priority", async () => {
  const futureDue = "2099-12-31";

  // 1. Create a vendor party with opening balance of 200 payable
  const partyRes = await fetch(`${baseUrl}/parties`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      branchId,
      partyType: "vendor",
      name: "FIFO Vendor",
      phone: "03119876543",
      openingBalance: 200,
      openingBalanceType: "payable",
      openingBalanceDate: "2026-11-01"
    })
  });
  assert.equal(partyRes.status, 201);
  const vendorData = await partyRes.json();
  const vendorId = vendorData.id;

  // 2. Create Purchase (Total 300, Paid 0, Balance 300)
  const purRes = await fetch(`${baseUrl}/purchases`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      branchId,
      vendorId,
      purchaseDate: "2026-11-03",
      paymentMethod: "cash",
      paidAmount: 0,
      dueDate: futureDue,
      items: [
        {
          itemType: "product",
          productId,
          name: "Vendor Goods",
          quantity: 3,
          unitCost: 100
        }
      ]
    })
  });
  assert.equal(purRes.status, 201);
  const purData = await purRes.json();
  const purchaseId = purData.id;

  // 3. Query open transactions: Opening balance MUST be row 1
  const openRes = await fetch(`${baseUrl}/payments/party/${vendorId}/open-transactions?direction=out`, {
    headers: { Authorization: `Bearer ${managerToken}` }
  });
  assert.equal(openRes.status, 200);
  const openData = await openRes.json();
  assert.equal(openData.openTransactions.length, 2);
  assert.equal(openData.openTransactions[0].referenceType, "opening_balance");
  assert.equal(Number(openData.openTransactions[0].balanceDue), 200);
  assert.equal(openData.openTransactions[1].referenceType, "purchase");
  assert.equal(Number(openData.openTransactions[1].balanceDue), 300);

  // 4. Make payment of 250: 200 to opening balance, 50 to Purchase
  const pmtRes = await fetch(`${baseUrl}/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      partyId: vendorId,
      branchId,
      direction: "out",
      amount: 250,
      account: "cash",
      paymentMethod: "cash",
      paymentDate: "2026-11-05",
      allocations: [
        { referenceType: "opening_balance", referenceId: vendorId, amount: 200 },
        { referenceType: "purchase", referenceId: purchaseId, amount: 50 }
      ]
    })
  });
  assert.equal(pmtRes.status, 201);
  const pmtData = await pmtRes.json();
  const pmtId = pmtData.id;
  assert.equal(Number(pmtData.amount), 250);
  assert.equal(Number(pmtData.appliedAmount), 250);

  // Check opening balance paid on party
  const [vendorRow] = await query("SELECT opening_balance_paid FROM parties WHERE id = ?", [vendorId]);
  assert.equal(Number(vendorRow.opening_balance_paid), 200);

  // Check purchase balance
  const checkPur = await (await fetch(`${baseUrl}/purchases/${purchaseId}`, { headers: { Authorization: `Bearer ${managerToken}` } })).json();
  assert.equal(Number(checkPur.paid_amount), 50);
  assert.equal(Number(checkPur.balance_amount), 250);
  assert.equal(checkPur.payment_allocations.length, 1);

  // Delete supplier payment: should reverse opening_balance_paid and purchase balance atomically
  const delRes = await fetch(`${baseUrl}/payments/${pmtId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${managerToken}` }
  });
  assert.equal(delRes.status, 200);

  const [vendorRowAfter] = await query("SELECT opening_balance_paid FROM parties WHERE id = ?", [vendorId]);
  assert.equal(Number(vendorRowAfter.opening_balance_paid), 0);

  const checkPurAfter = await (await fetch(`${baseUrl}/purchases/${purchaseId}`, { headers: { Authorization: `Bearer ${managerToken}` } })).json();
  assert.equal(Number(checkPurAfter.paid_amount), 0);
  assert.equal(Number(checkPurAfter.balance_amount), 300);
});

test("Validation: boundary checks on payment amounts and transaction limits", async () => {
  // Create customer
  const pRes = await fetch(`${baseUrl}/parties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ branchId, partyType: "customer", name: "Validation Customer", phone: "03009999999" })
  });
  const customer = await pRes.json();

  // Create credit sale with 100 balance
  const sRes = await fetch(`${baseUrl}/sales`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      branchId,
      customerId: customer.id,
      saleDate: "2026-11-10",
      paymentMethod: "cash",
      paidAmount: 0,
      dueDate: "2099-12-31",
      items: [{ itemType: "product", productId, name: "Validation Item", quantity: 1, unitPrice: 100 }]
    })
  });
  const sale = await sRes.json();

  // 1. Amount <= 0 rejected
  const zeroPmt = await fetch(`${baseUrl}/payments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      partyId: customer.id,
      direction: "in",
      amount: 0,
      allocations: []
    })
  });
  assert.equal(zeroPmt.status, 400);

  // 2. Applied amount > Payment amount rejected
  const overAppliedPmt = await fetch(`${baseUrl}/payments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      partyId: customer.id,
      direction: "in",
      amount: 50,
      allocations: [{ referenceType: "sale", referenceId: sale.id, amount: 80 }]
    })
  });
  assert.equal(overAppliedPmt.status, 400);

  // 3. Applied amount > Transaction balance due rejected
  const overBalancePmt = await fetch(`${baseUrl}/payments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      partyId: customer.id,
      direction: "in",
      amount: 150,
      allocations: [{ referenceType: "sale", referenceId: sale.id, amount: 120 }]
    })
  });
  assert.equal(overBalancePmt.status, 400);
});


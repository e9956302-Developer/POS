import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import puppeteer from "puppeteer-core";
import bcrypt from "bcryptjs";
import { app as backendApp } from "../../backend/src/app.js";
import { pool, query } from "../../backend/src/db/pool.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, "..", "dist");

const CHROME_PATHS = [
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
];

function findBrowserPath() {
  for (const p of CHROME_PATHS) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No Chrome or Edge browser executable found on system");
}

let server;
let baseUrl;
let browser;
let page;

let businessId;
let branchId;
let planId;
let managerEmail;
let techEmail;
let productId;
const PASSWORD = "TestUser123!";

async function setInputValue(pageInstance, selector, value) {
  await pageInstance.evaluate(
    (sel, val) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`Element not found: ${sel}`);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(el, String(val));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    },
    selector,
    value
  );
}

async function clickButtonByText(pageInstance, regex, rootSelector = "body") {
  const clicked = await pageInstance.evaluate(
    (pattern, flags, rootSel) => {
      const rx = new RegExp(pattern, flags);
      const root = document.querySelector(rootSel) || document.body;
      const btns = Array.from(root.querySelectorAll("button"));
      const match = btns.find((b) => rx.test(b.innerText || b.textContent || "") && b.offsetParent !== null);
      if (!match) return false;
      match.click();
      return true;
    },
    regex.source,
    regex.flags,
    rootSelector
  );
  assert.ok(clicked, `Expected visible button matching ${regex} in ${rootSelector}`);
}

async function loginAs(email, password) {
  await page.goto(`${baseUrl}/#login`, { waitUntil: "networkidle0" });
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${baseUrl}/#login`, { waitUntil: "networkidle0" });

  await page.evaluate((em, pw) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    const emailInput = document.querySelector("input[type='email'], input[name='email'], input");
    const passInput = document.querySelector("input[type='password']");
    setter.call(emailInput, em);
    emailInput.dispatchEvent(new Event("input", { bubbles: true }));
    setter.call(passInput, pw);
    passInput.dispatchEvent(new Event("input", { bubbles: true }));
    const btn = document.querySelector("button[type='submit']") || document.querySelector(".primary-btn");
    btn.click();
  }, email, password);

  await page.waitForFunction(() => Boolean(localStorage.getItem("mobile_pos_token")), { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 700));
}

async function navigateToTab(tabRegex) {
  await page.evaluate((pattern, flags) => {
    const rx = new RegExp(pattern, flags);
    const btns = Array.from(document.querySelectorAll(".nav-list button, nav button, .sidebar button"));
    const target = btns.find((b) => rx.test(b.innerText || ""));
    if (target) target.click();
  }, tabRegex.source, tabRegex.flags);
  await new Promise((r) => setTimeout(r, 400));
}

async function getTokenFromPage() {
  return page.evaluate(() => localStorage.getItem("mobile_pos_token"));
}

before(async () => {
  assert.ok(fs.existsSync(path.join(DIST_DIR, "index.html")), "frontend/dist must exist (run npm run build)");

  await new Promise((resolve) => {
    server = http.createServer(backendApp);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });

  const ts = Date.now().toString().slice(-6);
  const pkgResult = await query(
    `INSERT INTO subscription_plans (name, monthly_price, price, billing_period, duration_value, duration_unit, max_branches, trial_days, grace_days, is_active, allowed_pages)
     VALUES (?, 1000, 1000, 'monthly', 1, 'month', 10, 14, 7, 1, ?)`,
    [`E2E Pay Plan ${ts}`, JSON.stringify(["dashboard", "sales", "purchases", "inventory", "parties", "invoices", "cash_register"])]
  );
  planId = pkgResult.insertId;

  const biz = await query(
    "INSERT INTO businesses (name, code, is_active) VALUES (?, ?, 1)",
    [`E2E Pay Biz ${ts}`, `EPB_${ts}`]
  );
  businessId = biz.insertId;

  const br = await query(
    "INSERT INTO branches (business_id, name, code, address) VALUES (?, 'E2E Branch', ?, '100 Main Rd')",
    [businessId, `EPB-01-${ts}`]
  );
  branchId = br.insertId;

  await query(
    `INSERT INTO branch_subscriptions (business_id, branch_id, plan_id, status, current_period_ends_on)
     VALUES (?, ?, ?, 'active', '2099-12-31')`,
    [businessId, branchId, planId]
  );

  const hash = await bcrypt.hash(PASSWORD, 6);
  const [mgrRole] = await query("SELECT id FROM roles WHERE name = 'manager'");
  managerEmail = `e2e_mgr_${ts}@test.local`;
  await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'E2E Manager', ?, ?, 1)",
    [businessId, branchId, mgrRole.id, managerEmail, hash]
  );

  const [techRole] = await query("SELECT id FROM roles WHERE name = 'technician'");
  techEmail = `e2e_tech_${ts}@test.local`;
  await query(
    "INSERT INTO users (business_id, branch_id, role_id, full_name, email, password_hash, is_active) VALUES (?, ?, ?, 'E2E Tech', ?, ?, 1)",
    [businessId, branchId, techRole.id, techEmail, hash]
  );

  const prod = await query(
    "INSERT INTO products (business_id, name, sku, item_type, cost_price, sale_price, is_active) VALUES (?, 'E2E Accessory', ?, 'accessory', 50, 100, 1)",
    [businessId, `SKU-E2E-${ts}`]
  );
  productId = prod.insertId;
  await query(
    "INSERT INTO product_stocks (business_id, branch_id, product_id, quantity) VALUES (?, ?, ?, 1000)",
    [businessId, branchId, productId]
  );

  const executablePath = findBrowserPath();
  browser = await puppeteer.launch({
    executablePath,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
  });
  page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 850 });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test("E2E Acceptance Checks 1-9 + Permissions + Responsive Allocation Table Matrix", async () => {
  await loginAs(managerEmail, PASSWORD);
  const token = await getTokenFromPage();

  // Helper to call API cleanly with manager token
  async function apiCall(apiPath, method = "GET", body = null) {
    const res = await fetch(`${baseUrl}/api${apiPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${apiPath} failed (${res.status}): ${data.message}`);
    return data;
  }

  // --- SEED PARTIES & TRANSACTIONS ---
  // Customer A: Sale #01 (100 due), Sale #02 (200 due)
  const custA = await apiCall("/parties", "POST", {
    branchId,
    partyType: "customer",
    name: "Alpha Customer",
    phone: "03001000001",
    openingBalance: 0
  });
  const saleA1 = await apiCall("/sales", "POST", {
    branchId,
    customerId: custA.id,
    saleDate: "2026-11-01",
    paymentMethod: "cash",
    paidAmount: 0,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "Item", quantity: 1, unitPrice: 100 }]
  });
  const saleA2 = await apiCall("/sales", "POST", {
    branchId,
    customerId: custA.id,
    saleDate: "2026-11-02",
    paymentMethod: "cash",
    paidAmount: 0,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "Item", quantity: 2, unitPrice: 100 }]
  });

  // Customer B: Sale #01 (100 due), Sale #02 (200 due) for manual edit + advance + Reset to FIFO + validation checks
  const custB = await apiCall("/parties", "POST", {
    branchId,
    partyType: "customer",
    name: "Beta Customer",
    phone: "03001000002",
    openingBalance: 0
  });
  const saleB1 = await apiCall("/sales", "POST", {
    branchId,
    customerId: custB.id,
    saleDate: "2026-11-01",
    paymentMethod: "cash",
    paidAmount: 0,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "Item", quantity: 1, unitPrice: 100 }]
  });
  const saleB2 = await apiCall("/sales", "POST", {
    branchId,
    customerId: custB.id,
    saleDate: "2026-11-02",
    paymentMethod: "cash",
    paidAmount: 0,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "Item", quantity: 2, unitPrice: 100 }]
  });

  // Customer C: Zero-due customer (button should NOT appear for them)
  await apiCall("/parties", "POST", {
    branchId,
    partyType: "customer",
    name: "Settled Customer",
    phone: "03001000003",
    openingBalance: 0
  });

  // Supplier S: Purchase #01 (500 due), Purchase #02 (300 due)
  const supS = await apiCall("/parties", "POST", {
    branchId,
    partyType: "vendor",
    name: "Sigma Supplier",
    phone: "03002000001",
    openingBalance: 0
  });
  const purS1 = await apiCall("/purchases", "POST", {
    branchId,
    vendorId: supS.id,
    purchaseDate: "2026-11-01",
    paymentMethod: "cash",
    paidAmount: 0,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "Goods", quantity: 5, unitCost: 100 }]
  });
  const purS2 = await apiCall("/purchases", "POST", {
    branchId,
    vendorId: supS.id,
    purchaseDate: "2026-11-02",
    paymentMethod: "cash",
    paidAmount: 0,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "Goods", quantity: 3, unitCost: 100 }]
  });

  // Party O: Opening Balance due 80 + Sale 120 due
  const custO = await apiCall("/parties", "POST", {
    branchId,
    partyType: "customer",
    name: "Opening Bal Customer",
    phone: "03003000001",
    openingBalance: 80,
    openingBalanceType: "receivable",
    openingBalanceDate: "2026-10-01"
  });
  const saleO1 = await apiCall("/sales", "POST", {
    branchId,
    customerId: custO.id,
    saleDate: "2026-11-05",
    paymentMethod: "cash",
    paidAmount: 0,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "OB Item", quantity: 1, unitPrice: 120 }]
  });

  // Customer D: Partially paid single sale (Total 200, Initial Paid 50, Balance 150) for Check 9
  const custD = await apiCall("/parties", "POST", {
    branchId,
    partyType: "customer",
    name: "Single Tx Customer",
    phone: "03004000001",
    openingBalance: 0
  });
  const saleD1 = await apiCall("/sales", "POST", {
    branchId,
    customerId: custD.id,
    saleDate: "2026-11-06",
    paymentMethod: "cash",
    paidAmount: 50,
    dueDate: "2099-12-31",
    items: [{ itemType: "product", productId, name: "Partial Item", quantity: 2, unitPrice: 100 }]
  });

  // Reload Parties page so newly seeded parties appear
  await navigateToTab(/Parties/i);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll(".sub-nav-list button"));
    const dirBtn = btns.find((b) => /Directory/i.test(b.innerText));
    if (dirBtn) dirBtn.click();
  });
  await page.reload({ waitUntil: "networkidle0" });
  await navigateToTab(/Parties/i);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll(".sub-nav-list button"));
    const dirBtn = btns.find((b) => /Directory/i.test(b.innerText));
    if (dirBtn) dirBtn.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("Alpha Customer"), { timeout: 8000 });

  // Verify Settled Customer (0 due) does NOT have Receive Payment button in its Detail Modal
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("table tbody tr"));
    const settledRow = rows.find((r) => r.innerText.includes("Settled Customer"));
    const detailsBtn = Array.from(settledRow.querySelectorAll("button")).find((b) => /Details/i.test(b.innerText));
    detailsBtn.click();
  });
  await page.waitForSelector(".modal-dialog", { timeout: 4000 });
  const settledHasReceive = await page.evaluate(() => {
    const modal = document.querySelector(".modal-dialog");
    return /Receive Payment/i.test(modal.innerText);
  });
  assert.equal(settledHasReceive, false, "Settled customer with 0 due must NOT show Receive Payment button");
  await clickButtonByText(page, /^Close$/i, ".modal-dialog");
  await new Promise((r) => setTimeout(r, 200));

  // === CHECK 1 & 2: Alpha Customer — FIFO 150 -> 100 on #01, 50 on #02; Save untouched ===
  const todayStr = new Date().toISOString().slice(0, 10);
  const cashBefore1 = (await apiCall(`/cash-register/session?branchId=${branchId}&date=${todayStr}`)).summary.cashIn;

  // Open Alpha Customer Ledger -> click Receive Payment
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("table tbody tr"));
    const row = rows.find((r) => r.innerText.includes("Alpha Customer"));
    const ledgerBtn = Array.from(row.querySelectorAll("button")).find((b) => /Ledger/i.test(b.innerText));
    ledgerBtn.click();
  });
  await page.waitForSelector(".party-ledger-modal", { timeout: 5000 });
  await clickButtonByText(page, /Receive Payment/i, ".party-ledger-modal");
  await page.waitForSelector(".party-payment-modal", { timeout: 5000 });

  // Wait for open transactions to load
  await page.waitForFunction(
    (inv1) => document.querySelector(".party-payment-modal")?.innerText.includes(inv1),
    { timeout: 5000 },
    saleA1.invoice_number
  );

  // Verify top field order & labels ("Received In")
  const modalLabels = await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll(".party-payment-modal .payment-top-fields label"));
    return labels.map((l) => l.innerText.trim());
  });
  assert.ok(modalLabels.some((l) => /Received In/i.test(l)), "Customer payment must label Account as 'Received In'");

  // Enter Amount = 150
  await setInputValue(page, ".party-payment-modal input[name='amount']", "150");
  await new Promise((r) => setTimeout(r, 200));

  // Verify Apply shows 100 on #01 and 50 on #02 automatically
  const fifoValues1 = await page.evaluate((id1, id2) => {
    const r1 = document.querySelector(`tr[data-tx-id="sale-${id1}"] input.apply-input`)?.value;
    const r2 = document.querySelector(`tr[data-tx-id="sale-${id2}"] input.apply-input`)?.value;
    return { r1, r2 };
  }, saleA1.id, saleA2.id);
  assert.equal(fifoValues1.r1, "100");
  assert.equal(fifoValues1.r2, "50");

  // Save Payment untouched
  await clickButtonByText(page, /Save Payment/i, ".party-payment-modal");
  await page.waitForFunction(() => !document.querySelector(".party-payment-modal"), { timeout: 5000 });

  // Verify ledger updates in place: ONE receipt entry of 150 with 100/50 breakdown
  await page.waitForFunction(() => document.querySelector(".party-ledger-modal")?.innerText.includes("Payment Received"), { timeout: 5000 });
  const ledgerText1 = await page.evaluate(() => document.querySelector(".party-ledger-modal").innerText);
  assert.match(ledgerText1, /Payment Received/);
  assert.match(ledgerText1, /150/);
  assert.match(ledgerText1, /100/);
  assert.match(ledgerText1, /50/);

  // Verify backend balances & cash account rose by 150 once
  const sA1After = await apiCall(`/sales/${saleA1.id}`);
  const sA2After = await apiCall(`/sales/${saleA2.id}`);
  assert.equal(Number(sA1After.balance_amount), 0);
  assert.equal(Number(sA1After.paid_amount), 100);
  assert.equal(Number(sA2After.balance_amount), 150);
  assert.equal(Number(sA2After.paid_amount), 50);

  const cashAfter1 = (await apiCall(`/cash-register/session?branchId=${branchId}&date=${todayStr}`)).summary.cashIn;
  assert.equal(cashAfter1, cashBefore1 + 150, "Cash account must rise by exactly 150 once");

  // === CHECK 8: Delete that payment from Party Ledger UI and verify full atomic reversal ===
  await page.evaluate(() => {
    const delBtn = document.querySelector(".party-ledger-modal button[title*='Delete payment']");
    if (!delBtn) throw new Error("Delete payment button not found");
    delBtn.click();
  });
  await clickButtonByText(page, /Confirm Delete/i, ".party-ledger-modal");
  await page.waitForFunction(
    () => !document.querySelector(".party-ledger-modal")?.innerText.includes("Payment Received"),
    { timeout: 5000 }
  );

  const sA1Reverted = await apiCall(`/sales/${saleA1.id}`);
  const sA2Reverted = await apiCall(`/sales/${saleA2.id}`);
  assert.equal(Number(sA1Reverted.balance_amount), 100);
  assert.equal(Number(sA1Reverted.paid_amount), 0);
  assert.equal(Number(sA2Reverted.balance_amount), 200);
  assert.equal(Number(sA2Reverted.paid_amount), 0);
  const cashAfterDelete = (await apiCall(`/cash-register/session?branchId=${branchId}&date=${todayStr}`)).summary.cashIn;
  assert.equal(cashAfterDelete, cashBefore1, "Cash account must revert to pre-payment value on delete");

  await clickButtonByText(page, /^Close$/i, ".party-ledger-modal");
  await new Promise((r) => setTimeout(r, 200));

  // === CHECK 3, 4, 5 & RESPONSIVE MATRIX: Beta Customer ===
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("table tbody tr"));
    const row = rows.find((r) => r.innerText.includes("Beta Customer"));
    const receiveBtn = Array.from(row.querySelectorAll("button")).find((b) => /Receive/i.test(b.innerText));
    receiveBtn.click();
  });
  await page.waitForSelector(".party-payment-modal", { timeout: 5000 });
  await page.waitForFunction(
    (inv1) => document.querySelector(".party-payment-modal")?.innerText.includes(inv1),
    { timeout: 5000 },
    saleB1.invoice_number
  );

  // Responsive Matrix Check while modal has rows
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
    { width: 375, height: 667 }
  ]) {
    await page.setViewport(vp);
    await new Promise((r) => setTimeout(r, 150));
    const overflowInfo = await page.evaluate(() => {
      const modal = document.querySelector(".party-payment-modal");
      const wrap = document.querySelector(".payment-allocations-table-wrap");
      return {
        modalOverflow: modal.scrollWidth - modal.clientWidth,
        wrapOverflow: wrap.scrollWidth - wrap.clientWidth
      };
    });
    assert.ok(overflowInfo.modalOverflow <= 2, `Modal must not overflow horizontally at ${vp.width}x${vp.height} (diff=${overflowInfo.modalOverflow})`);
    assert.ok(overflowInfo.wrapOverflow <= 2, `Allocation table must auto-fit without overflow at ${vp.width}x${vp.height} (diff=${overflowInfo.wrapOverflow})`);
  }
  await page.setViewport({ width: 1280, height: 850 });

  // Check 5a: Apply 250 to Sale #02 whose balance is 200 -> inline error names Sale #02 and Save blocked
  await setInputValue(page, ".party-payment-modal input[name='amount']", "300");
  await setInputValue(page, `tr[data-tx-id="sale-${saleB2.id}"] input.apply-input`, "250");
  await new Promise((r) => setTimeout(r, 150));
  const overBalCheck = await page.evaluate((inv2) => {
    const modalText = document.querySelector(".party-payment-modal").innerText;
    const saveBtn = Array.from(document.querySelectorAll(".party-payment-modal button")).find((b) => /Save Payment/i.test(b.innerText));
    return {
      hasNamedError: modalText.includes(inv2) && /cannot be more than its balance of 200/i.test(modalText),
      saveDisabled: saveBtn.disabled
    };
  }, saleB2.invoice_number);
  assert.ok(overBalCheck.hasNamedError, "Inline error must name the transaction and balance");
  assert.equal(overBalCheck.saveDisabled, true, "Save must be blocked when Apply exceeds Balance Due");

  // Check 5b: Total Applied exceeds Payment Amount -> clear message & Save blocked
  await setInputValue(page, ".party-payment-modal input[name='amount']", "150");
  await clickButtonByText(page, /Reset to FIFO/i, ".party-payment-modal");
  await new Promise((r) => setTimeout(r, 100));
  await setInputValue(page, `tr[data-tx-id="sale-${saleB2.id}"] input.apply-input`, "120");
  await new Promise((r) => setTimeout(r, 150));
  const overTotalCheck = await page.evaluate(() => {
    const modalText = document.querySelector(".party-payment-modal").innerText;
    const saveBtn = Array.from(document.querySelectorAll(".party-payment-modal button")).find((b) => /Save Payment/i.test(b.innerText));
    return {
      hasTotalError: /Total Applied.*cannot exceed.*Payment Amount/i.test(modalText),
      saveDisabled: saveBtn.disabled
    };
  });
  assert.ok(overTotalCheck.hasTotalError, "Clear message must be shown when Total Applied exceeds Payment Amount");
  assert.equal(overTotalCheck.saveDisabled, true, "Save must be blocked when Total Applied exceeds Payment Amount");

  // Check 5c: Negative amount rejected
  await setInputValue(page, `tr[data-tx-id="sale-${saleB2.id}"] input.apply-input`, "-10");
  await new Promise((r) => setTimeout(r, 100));
  const negCheck = await page.evaluate(() => {
    const modalText = document.querySelector(".party-payment-modal").innerText;
    const saveBtn = Array.from(document.querySelectorAll(".party-payment-modal button")).find((b) => /Save Payment/i.test(b.innerText));
    return {
      hasNegError: /negative amounts are not allowed/i.test(modalText),
      saveDisabled: saveBtn.disabled
    };
  });
  assert.ok(negCheck.hasNegError, "Negative apply amount must show inline error");
  assert.equal(negCheck.saveDisabled, true, "Save must be blocked for negative amount");

  // Check 4: Manual edit keeps value when Amount changes, Reset to FIFO restores oldest-first
  await clickButtonByText(page, /Reset to FIFO/i, ".party-payment-modal");
  await new Promise((r) => setTimeout(r, 100));
  await setInputValue(page, `tr[data-tx-id="sale-${saleB2.id}"] input.apply-input`, "30");
  await setInputValue(page, ".party-payment-modal input[name='amount']", "180");
  await new Promise((r) => setTimeout(r, 150));
  const afterAmtChange = await page.evaluate((id1, id2) => ({
    r1: document.querySelector(`tr[data-tx-id="sale-${id1}"] input.apply-input`).value,
    r2: document.querySelector(`tr[data-tx-id="sale-${id2}"] input.apply-input`).value
  }), saleB1.id, saleB2.id);
  assert.equal(afterAmtChange.r1, "100", "Untouched row #01 gets 100 by FIFO");
  assert.equal(afterAmtChange.r2, "30", "Manually edited row #02 must keep 30 when Amount changes");

  // Click Reset to FIFO -> 100 on #01, 80 on #02
  await clickButtonByText(page, /Reset to FIFO/i, ".party-payment-modal");
  await new Promise((r) => setTimeout(r, 150));
  const afterReset = await page.evaluate((id1, id2) => ({
    r1: document.querySelector(`tr[data-tx-id="sale-${id1}"] input.apply-input`).value,
    r2: document.querySelector(`tr[data-tx-id="sale-${id2}"] input.apply-input`).value
  }), saleB1.id, saleB2.id);
  assert.equal(afterReset.r1, "100");
  assert.equal(afterReset.r2, "80");

  // Check 3: Set Amount 150, edit #02 from 50 to 30 -> Applied 130, Unapplied 20, Save -> #02 balance 170, advance 20
  await setInputValue(page, ".party-payment-modal input[name='amount']", "150");
  await setInputValue(page, `tr[data-tx-id="sale-${saleB2.id}"] input.apply-input`, "30");
  await new Promise((r) => setTimeout(r, 150));
  const check3Totals = await page.evaluate(() => {
    const totalsText = document.querySelector(".payment-totals-card").innerText;
    const bannerText = document.querySelector(".confirmation-summary-banner").innerText;
    return { totalsText, bannerText };
  });
  assert.match(check3Totals.totalsText, /130/);
  assert.match(check3Totals.totalsText, /20/);
  assert.match(check3Totals.bannerText, /150 will be received.*130 applied to 2 transactions.*20 kept as advance/i);

  // Explicit advance confirmation is required before saving unapplied amount
  await page.evaluate(() => {
    const box = document.querySelector(".party-payment-modal input[type='checkbox']");
    if (box && !box.checked) box.click();
  });
  await clickButtonByText(page, /Save Payment/i, ".party-payment-modal");
  await page.waitForFunction(() => !document.querySelector(".party-payment-modal"), { timeout: 5000 });

  const sB2After = await apiCall(`/sales/${saleB2.id}`);
  assert.equal(Number(sB2After.balance_amount), 170);
  const custBLedger = await apiCall(`/parties/${custB.id}/ledger`);
  assert.equal(Number(custBLedger.summary.advanceBalance), 20);

  // === CHECK 6: Supplier Sigma — Make Payment 600 -> 500 on #01, 100 on #02 ===
  const cashOutBefore = (await apiCall(`/cash-register/session?branchId=${branchId}&date=${todayStr}`)).summary.cashOut;
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("table tbody tr"));
    const row = rows.find((r) => r.innerText.includes("Sigma Supplier"));
    const ledgerBtn = Array.from(row.querySelectorAll("button")).find((b) => /Ledger/i.test(b.innerText));
    ledgerBtn.click();
  });
  await page.waitForSelector(".party-ledger-modal", { timeout: 5000 });
  await clickButtonByText(page, /Make Payment/i, ".party-ledger-modal");
  await page.waitForSelector(".party-payment-modal", { timeout: 5000 });
  await page.waitForFunction(
    (inv1) => document.querySelector(".party-payment-modal")?.innerText.includes(inv1),
    { timeout: 5000 },
    purS1.invoice_number
  );

  const supLabels = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".party-payment-modal .payment-top-fields label")).map((l) => l.innerText.trim())
  );
  assert.ok(supLabels.some((l) => /Paid From/i.test(l)), "Supplier payment must label Account as 'Paid From'");

  await setInputValue(page, ".party-payment-modal input[name='amount']", "600");
  await new Promise((r) => setTimeout(r, 150));
  const supFifo = await page.evaluate((id1, id2) => ({
    r1: document.querySelector(`tr[data-tx-id="purchase-${id1}"] input.apply-input`).value,
    r2: document.querySelector(`tr[data-tx-id="purchase-${id2}"] input.apply-input`).value
  }), purS1.id, purS2.id);
  assert.equal(supFifo.r1, "500");
  assert.equal(supFifo.r2, "100");

  await clickButtonByText(page, /Save Payment/i, ".party-payment-modal");
  await page.waitForFunction(() => !document.querySelector(".party-payment-modal"), { timeout: 5000 });

  const pS2After = await apiCall(`/purchases/${purS2.id}`);
  assert.equal(Number(pS2After.balance_amount), 200);
  const cashOutAfter = (await apiCall(`/cash-register/session?branchId=${branchId}&date=${todayStr}`)).summary.cashOut;
  assert.equal(cashOutAfter, cashOutBefore + 600, "Paid From cash account must decrease by 600 once");
  await clickButtonByText(page, /^Close$/i, ".party-ledger-modal");
  await new Promise((r) => setTimeout(r, 200));

  // === CHECK 7: Opening Balance due 80 + Sale 120 -> Pay 100 -> OB receives 80, Sale receives 20 ===
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("table tbody tr"));
    const row = rows.find((r) => r.innerText.includes("Opening Bal Customer"));
    const receiveBtn = Array.from(row.querySelectorAll("button")).find((b) => /Receive/i.test(b.innerText));
    receiveBtn.click();
  });
  await page.waitForSelector(".party-payment-modal", { timeout: 5000 });
  await page.waitForFunction(
    () => document.querySelector(".party-payment-modal")?.innerText.includes("Opening Balance"),
    { timeout: 5000 }
  );
  await setInputValue(page, ".party-payment-modal input[name='amount']", "100");
  await new Promise((r) => setTimeout(r, 150));

  const obOrderCheck = await page.evaluate((saleId) => {
    const rows = Array.from(document.querySelectorAll(".payment-allocations-table tbody tr"));
    return {
      firstRowId: rows[0]?.getAttribute("data-tx-id"),
      obApply: rows[0]?.querySelector("input.apply-input")?.value,
      saleApply: document.querySelector(`tr[data-tx-id="sale-${saleId}"] input.apply-input`)?.value
    };
  }, saleO1.id);
  assert.equal(obOrderCheck.firstRowId, "opening_balance", "Opening Balance must be the very first row");
  assert.equal(obOrderCheck.obApply, "80");
  assert.equal(obOrderCheck.saleApply, "20");
  await clickButtonByText(page, /^Cancel$/i, ".party-payment-modal");
  await new Promise((r) => setTimeout(r, 200));

  // === CHECK 9: Single Partially Paid Sale -> Record Payment from Sales History -> Paid + History ===
  await navigateToTab(/Sales/i);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll(".sub-nav-list button"));
    const histBtn = btns.find((b) => /History/i.test(b.innerText));
    if (histBtn) histBtn.click();
  });
  await page.waitForFunction(
    (inv) => document.body.innerText.includes(inv),
    { timeout: 8000 },
    saleD1.invoice_number
  );

  // Click Record Payment on saleD1
  await page.evaluate((inv) => {
    const rows = Array.from(document.querySelectorAll("table tbody tr"));
    const row = rows.find((r) => r.innerText.includes(inv));
    const recBtn = Array.from(row.querySelectorAll("button")).find((b) => /Record Payment/i.test(b.innerText));
    if (!recBtn) throw new Error("Record Payment button not found on partially paid sale");
    recBtn.click();
  }, saleD1.invoice_number);

  await page.waitForSelector(".party-payment-modal", { timeout: 5000 });
  await page.waitForFunction(
    (inv) => document.querySelector(".party-payment-modal")?.innerText.includes(inv),
    { timeout: 5000 },
    saleD1.invoice_number
  );

  // Exact balance (150) should be ready; save payment
  const prefilledAmt = await page.evaluate(() => document.querySelector(".party-payment-modal input[name='amount']").value);
  assert.equal(prefilledAmt, "150");
  await clickButtonByText(page, /Save Payment/i, ".party-payment-modal");
  await page.waitForFunction(() => !document.querySelector(".party-payment-modal"), { timeout: 5000 });

  const sD1After = await apiCall(`/sales/${saleD1.id}`);
  assert.equal(Number(sD1After.balance_amount), 0);
  assert.equal(Number(sD1After.paid_amount), 200);
  assert.equal(Number(sD1After.initial_payment.amount), 50);
  assert.equal(Number(sD1After.payment_allocations[0].applied_amount), 150);

  // Open Invoices view and verify payment history shows both initial (50) and later payment (150)
  await navigateToTab(/Invoices/i);
  await page.waitForFunction((inv) => document.body.innerText.includes(inv), { timeout: 8000 }, saleD1.invoice_number);
  await page.evaluate((inv) => {
    const rows = Array.from(document.querySelectorAll("table tbody tr"));
    const row = rows.find((r) => r.innerText.includes(inv));
    row.click();
  }, saleD1.invoice_number);
  await page.waitForFunction(() => document.body.innerText.includes("Payment History"), { timeout: 5000 });
  const invHistText = await page.evaluate(() => document.getElementById("invoice-details-view").innerText);
  assert.match(invHistText, /50 received/);
  assert.match(invHistText, /150 received/);

  // === PERMISSION CHECK: Technician does NOT see Receive / Make / Record Payment buttons ===
  await loginAs(techEmail, PASSWORD);
  await navigateToTab(/Parties/i);
  await page.waitForFunction(() => document.body.innerText.includes("Beta Customer"), { timeout: 8000 });
  const techHasPayBtns = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll("button"));
    return btns.some((b) => /Receive Payment|Make Payment|Record Payment|^Receive$|^Pay$/i.test((b.innerText || "").trim()));
  });
  assert.equal(techHasPayBtns, false, "Technician without payment/cash permissions must not see payment buttons");
});

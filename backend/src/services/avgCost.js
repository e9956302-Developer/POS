// Weighted average cost (F13, owner-approved 23 Dec 2026).
//
// Average cost lives per product per branch on product_stocks.avg_cost.
// Every stock-in re-averages: newAvg = (oldQty*oldAvg + inQty*inRate) /
// (oldQty + inQty). Stock-out at the current average (sale, transfer
// dispatch) leaves the average unchanged and returns it as the cost
// snapshot. Removing stock at a specific rate (purchase void/edit,
// vendor return) reverses that rate out of the average so the prior
// average is restored exactly.
//
// Concurrency: callers run inside a transaction. We lock the product row
// first, then the stock row, so two purchases of the same product
// serialize even when no stock row exists yet.

const num = (v) => Number(v || 0);
export const round4 = (v) => Math.round(num(v) * 10000) / 10000;

export function landedUnitRate(unitCost, subtotal, discount, tax) {
  const rate = num(unitCost);
  const sub = num(subtotal);
  if (sub <= 0) return round4(rate);
  const factor = (sub - num(discount) + num(tax)) / sub;
  return round4(rate * factor);
}

export function averageAfterIn(oldQty, oldAvg, inQty, inRate) {
  const oq = num(oldQty);
  const iq = num(inQty);
  if (iq <= 0) return round4(oldAvg);
  if (oq <= 0) return round4(inRate);
  return round4((oq * num(oldAvg) + iq * num(inRate)) / (oq + iq));
}

export function averageAfterRemoveAtRate(oldQty, oldAvg, outQty, outRate) {
  const oq = num(oldQty);
  const q = num(outQty);
  const remaining = oq - q;
  if (remaining <= 0) return 0;
  const value = oq * num(oldAvg) - q * num(outRate);
  return round4(Math.max(0, value) / remaining);
}

async function lockStock(connection, { businessId, branchId, productId }) {
  const [products] = await connection.execute(
    "SELECT id, name, cost_price, opening_cost_price FROM products WHERE id = ? AND business_id = ? FOR UPDATE",
    [productId, businessId]
  );
  if (!products.length) {
    const err = new Error(`Product ID ${productId} not found`);
    err.status = 400;
    throw err;
  }
  const product = products[0];
  const [rows] = await connection.execute(
    "SELECT id, quantity, avg_cost, last_purchase_rate FROM product_stocks WHERE branch_id = ? AND product_id = ? FOR UPDATE",
    [branchId, productId]
  );
  if (rows.length) return { product, stock: rows[0] };
  // Seed a new branch stock row from opening/master cost so value is
  // never silently zero for stock that already exists elsewhere.
  const seedAvg = num(product.opening_cost_price) || num(product.cost_price);
  const [ins] = await connection.execute(
    "INSERT INTO product_stocks (business_id, branch_id, product_id, quantity, avg_cost) VALUES (?, ?, ?, 0, ?)",
    [businessId, branchId, productId, seedAvg]
  );
  return {
    product,
    stock: { id: ins.insertId, quantity: 0, avg_cost: seedAvg, last_purchase_rate: null }
  };
}

async function saveStock(connection, stockId, quantity, avgCost, lastPurchaseRate) {
  if (lastPurchaseRate === undefined) {
    await connection.execute(
      "UPDATE product_stocks SET quantity = ?, avg_cost = ? WHERE id = ?",
      [quantity, round4(avgCost), stockId]
    );
  } else {
    await connection.execute(
      "UPDATE product_stocks SET quantity = ?, avg_cost = ?, last_purchase_rate = ? WHERE id = ?",
      [quantity, round4(avgCost), lastPurchaseRate, stockId]
    );
  }
}

// Stock in at a rate (purchase, sale return, transfer receive, opening).
export async function stockInAtRate(connection, { businessId, branchId, productId, quantity, rate, lastPurchaseRate }) {
  const qty = num(quantity);
  const { stock } = await lockStock(connection, { businessId, branchId, productId });
  const oldQty = num(stock.quantity);
  const oldAvg = num(stock.avg_cost);
  const avg = averageAfterIn(oldQty, oldAvg, qty, rate);
  await saveStock(connection, stock.id, oldQty + qty, avg, lastPurchaseRate);
  return { quantity: oldQty + qty, avgCost: avg };
}

// Stock out at current average (sale, transfer dispatch). Average is
// unchanged; returns the snapshot rate for the document line.
export async function stockOutAtAverage(connection, { businessId, branchId, productId, quantity, allowNegative = false }) {
  const qty = num(quantity);
  const { product, stock } = await lockStock(connection, { businessId, branchId, productId });
  const oldQty = num(stock.quantity);
  if (!allowNegative && oldQty < qty) {
    const err = new Error(
      `Insufficient stock for ${product.name} (available: ${oldQty}, requested: ${qty})`
    );
    err.status = 400;
    throw err;
  }
  const avg = num(stock.avg_cost) || num(product.cost_price);
  await saveStock(connection, stock.id, oldQty - qty, avg);
  return { quantity: oldQty - qty, avgCost: round4(avg), snapshotRate: round4(avg) };
}

// Remove stock at a specific historical rate (purchase void/edit
// reduction, vendor return). Restores the prior average exactly.
export async function stockRemoveAtRate(connection, { businessId, branchId, productId, quantity, rate }) {
  const qty = num(quantity);
  const { product, stock } = await lockStock(connection, { businessId, branchId, productId });
  const oldQty = num(stock.quantity);
  if (oldQty < qty) {
    const err = new Error(
      `Insufficient stock of ${product.name} in this branch to remove ${qty} (available: ${oldQty}). The stock may already have been sold or transferred.`
    );
    err.status = 400;
    throw err;
  }
  const avg = averageAfterRemoveAtRate(oldQty, stock.avg_cost, qty, rate);
  await saveStock(connection, stock.id, oldQty - qty, avg);
  return { quantity: oldQty - qty, avgCost: avg };
}

// Opening-stock correction delta (owner-approved 27 Dec 2026).
// Editing a product's opening quantity/amount must apply only the
// difference to current stock, never remove the whole old opening
// quantity first: some of it may already be sold/transferred, and an
// amount-only edit must still save. Current stock quantity moves by
// the opening quantity delta; current stock value moves by the
// opening value delta; the average is re-derived from those.
export function openingCorrection({ oldOpeningQty, oldOpeningCost, newOpeningQty, newOpeningCost, currentQty, currentAvg }) {
  const qtyDelta = num(newOpeningQty) - num(oldOpeningQty);
  const valueDelta =
    num(newOpeningQty) * num(newOpeningCost) - num(oldOpeningQty) * num(oldOpeningCost);
  const quantity = num(currentQty) + qtyDelta;
  const value = num(currentQty) * num(currentAvg) + valueDelta;
  return { qtyDelta, valueDelta: round4(valueDelta), quantity, value: round4(value) };
}

export async function applyOpeningCorrection(connection, { businessId, branchId, productId, oldOpeningQty, oldOpeningCost, newOpeningQty, newOpeningCost }) {
  const { product, stock } = await lockStock(connection, { businessId, branchId, productId });
  const currentQty = num(stock.quantity);
  const currentAvg = num(stock.avg_cost);
  const { qtyDelta, quantity, value } = openingCorrection({
    oldOpeningQty, oldOpeningCost, newOpeningQty, newOpeningCost,
    currentQty, currentAvg
  });
  if (quantity < 0) {
    const err = new Error(
      `Cannot reduce opening stock of ${product.name} by ${Math.abs(qtyDelta)}: only ${currentQty} in stock. The rest may already have been sold or transferred.`
    );
    err.status = 400;
    throw err;
  }
  if (quantity > 0 && value < -0.005) {
    const err = new Error(
      `This opening correction would make the stock value of ${product.name} negative. Check the opening quantity and amount.`
    );
    err.status = 400;
    throw err;
  }
  // No stock left: value is zero whatever the correction, so keep the
  // corrected opening cost as the seed average for future stock-in.
  const avgCost = quantity > 0 ? round4(Math.max(0, value) / quantity) : round4(newOpeningCost);
  await saveStock(connection, stock.id, quantity, avgCost);
  return { quantity, avgCost };
}

// Set an absolute quantity (product opening-stock edit). Increases come
// in at the given rate; decreases leave at the current average.
export async function setStockQuantity(connection, { businessId, branchId, productId, quantity, inRate }) {
  const target = num(quantity);
  const { stock } = await lockStock(connection, { businessId, branchId, productId });
  const oldQty = num(stock.quantity);
  const oldAvg = num(stock.avg_cost);
  let avg = oldAvg;
  if (target > oldQty) {
    avg = averageAfterIn(oldQty, oldAvg, target - oldQty, inRate);
  } else if (target <= 0) {
    avg = oldAvg;
  }
  await saveStock(connection, stock.id, target, avg);
  return { quantity: target, avgCost: round4(avg) };
}

export async function readStockCost(connection, { branchId, productId }) {
  const [rows] = await connection.execute(
    "SELECT quantity, avg_cost, last_purchase_rate FROM product_stocks WHERE branch_id = ? AND product_id = ?",
    [branchId, productId]
  );
  return rows[0] || null;
}

// last_purchase_rate = landed rate of the latest active purchase line
// for this product in this branch (by purchase date, then order id).
export async function refreshLastPurchaseRate(connection, { branchId, productId }) {
  const [rows] = await connection.execute(
    `SELECT COALESCE(poi.landed_unit_cost, poi.unit_cost) AS rate
     FROM purchase_order_items poi
     JOIN purchase_orders po ON po.id = poi.purchase_order_id
     WHERE poi.product_id = ? AND po.branch_id = ?
       AND COALESCE(po.is_deleted, 0) = 0
     ORDER BY po.purchase_date DESC, po.id DESC, poi.id DESC
     LIMIT 1`,
    [productId, branchId]
  );
  const rate = rows.length ? round4(rows[0].rate) : null;
  await connection.execute(
    "UPDATE product_stocks SET last_purchase_rate = ? WHERE branch_id = ? AND product_id = ?",
    [rate, branchId, productId]
  );
  return rate;
}

// Aggregate purchase/return lines by product: quantity + total value at
// each line's rate, so duplicate lines at different rates stay exact.
export function aggregateByProduct(lines) {
  const map = new Map();
  for (const line of lines) {
    const pid = Number(line.productId);
    const qty = num(line.quantity);
    if (!pid || qty <= 0) continue;
    const cur = map.get(pid) || { productId: pid, quantity: 0, value: 0 };
    cur.quantity += qty;
    cur.value += qty * num(line.rate);
    map.set(pid, cur);
  }
  for (const entry of map.values()) {
    entry.rate = entry.quantity > 0 ? round4(entry.value / entry.quantity) : 0;
  }
  return [...map.values()];
}

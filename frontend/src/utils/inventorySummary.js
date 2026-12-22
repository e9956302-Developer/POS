// Inventory summary figures for the Inventory Valuation report.
//
// Total cost valuation covers ALL stock on hand. The projected retail /
// unrealized margin projection covers only stock that has a retail price
// (avg_price > 0): handsets carry no stored retail price (their sale price
// is only recorded when a unit is sold), so including their cost against
// accessory-only retail would produce a false loss. Unpriced stock is
// excluded from BOTH sides of the projection and reported separately so
// the cards can label their basis plainly.
export function summarizeInventory(rows = []) {
  let totalUnits = 0;
  let totalCostVal = 0;
  let totalRetailVal = 0;
  let projectedCostVal = 0;
  let excludedUnits = 0;
  let excludedCostVal = 0;
  const brandMap = {};

  for (const item of rows) {
    const qty = Number(item.total_units || item.in_stock_count || item.quantity || 0);
    const cost = Number(item.avg_cost || item.cost_price || 0);
    const price = Number(item.avg_price || item.selling_price || 0);
    const stockValue = Number(item.stock_value ?? qty * cost);

    totalUnits += qty;
    totalCostVal += stockValue;

    if (price > 0) {
      totalRetailVal += qty * price;
      projectedCostVal += stockValue;
    } else {
      excludedUnits += qty;
      excludedCostVal += stockValue;
    }

    const brand = item.company || item.brand || "Other";
    brandMap[brand] = (brandMap[brand] || 0) + qty;
  }

  const brandChartData = Object.entries(brandMap)
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);

  return {
    totalUnits,
    totalCostVal,
    totalRetailVal,
    projectedCostVal,
    projectedProfit: totalRetailVal - projectedCostVal,
    excludedUnits,
    excludedCostVal,
    brandChartData
  };
}

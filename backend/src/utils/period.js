// Shared report-period resolution (extracted from reports.js so the sales
// list can honour the same `period` values as the report endpoints).
export function formatLocalDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function resolvePeriod(period = "this_month", customStart, customEnd) {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-indexed

  if (period === "custom") {
    const s = customStart || formatLocalDate(new Date(year, month, 1));
    const e = customEnd || formatLocalDate(now);
    return {
      key: "custom",
      label: `Custom Period (${s} to ${e})`,
      startDate: s,
      endDate: e
    };
  }

  if (period === "this_month") {
    const start = new Date(year, month, 1);
    const end = new Date(year, month + 1, 0);
    return {
      key: "this_month",
      label: start.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      startDate: formatLocalDate(start),
      endDate: formatLocalDate(end)
    };
  }

  if (period === "last_month") {
    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month, 0);
    return {
      key: "last_month",
      label: start.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      startDate: formatLocalDate(start),
      endDate: formatLocalDate(end)
    };
  }

  if (period === "this_quarter") {
    const qIndex = Math.floor(month / 3);
    const startMonth = qIndex * 3;
    const start = new Date(year, startMonth, 1);
    const end = new Date(year, startMonth + 3, 0);
    return {
      key: "this_quarter",
      label: `Q${qIndex + 1} ${year} (${start.toLocaleDateString("en-US", { month: "short" })} - ${end.toLocaleDateString("en-US", { month: "short" })})`,
      startDate: formatLocalDate(start),
      endDate: formatLocalDate(end)
    };
  }

  if (period === "last_quarter") {
    let qIndex = Math.floor(month / 3) - 1;
    let qYear = year;
    if (qIndex < 0) {
      qIndex = 3;
      qYear -= 1;
    }
    const startMonth = qIndex * 3;
    const start = new Date(qYear, startMonth, 1);
    const end = new Date(qYear, startMonth + 3, 0);
    return {
      key: "last_quarter",
      label: `Q${qIndex + 1} ${qYear} (${start.toLocaleDateString("en-US", { month: "short" })} - ${end.toLocaleDateString("en-US", { month: "short" })})`,
      startDate: formatLocalDate(start),
      endDate: formatLocalDate(end)
    };
  }

  if (period === "this_year") {
    const start = new Date(year, 0, 1);
    const end = new Date(year, 11, 31);
    return {
      key: "this_year",
      label: `Full Year ${year}`,
      startDate: formatLocalDate(start),
      endDate: formatLocalDate(end)
    };
  }

  // Fallback: this month
  const start = new Date(year, month, 1);
  const end = new Date(year, month + 1, 0);
  return {
    key: "this_month",
    label: start.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
    startDate: formatLocalDate(start),
    endDate: formatLocalDate(end)
  };
}

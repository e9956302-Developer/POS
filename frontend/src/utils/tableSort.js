// Shared table sorting (owner-approved Batch 0, 27 Dec 2026).
// Header click cycles ascending -> descending -> default order.
// Sorting always runs over the full filtered set before pagination.

export const EMPTY_SORT = Object.freeze({ key: null, direction: null });

export function nextSortState(current, key) {
  if (!key) return { ...EMPTY_SORT };
  if (!current || current.key !== key || !current.direction) {
    return { key, direction: "asc" };
  }
  if (current.direction === "asc") return { key, direction: "desc" };
  return { ...EMPTY_SORT };
}

function isEmptyValue(value) {
  if (Array.isArray(value)) return value.every((part) => isEmptyValue(part));
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "") ||
    (typeof value === "number" && !Number.isFinite(value));
}

function numericValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^(PKR|Rs\.?)\s*/i, "").replace(/,/g, "");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateValue(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  // Only recognise ISO-like dates/datetimes, never free text or phone/CNIC.
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+-]+Z?)?$/.test(text)) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? time : null;
}

export function compareSortValues(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) {
    const leftParts = Array.isArray(left) ? left : [left];
    const rightParts = Array.isArray(right) ? right : [right];
    const length = Math.max(leftParts.length, rightParts.length);
    for (let i = 0; i < length; i += 1) {
      const compared = compareSortValues(leftParts[i], rightParts[i]);
      if (compared !== 0) return compared;
    }
    return 0;
  }
  const leftEmpty = isEmptyValue(left);
  const rightEmpty = isEmptyValue(right);
  if (leftEmpty && rightEmpty) return 0;
  // Empty values stay last in both directions; sortRows handles this
  // before applying direction, so this branch is only a safe default.
  if (leftEmpty) return 1;
  if (rightEmpty) return -1;

  const leftDate = dateValue(left);
  const rightDate = dateValue(right);
  if (leftDate !== null && rightDate !== null) return leftDate - rightDate;

  const leftNumber = numericValue(left);
  const rightNumber = numericValue(right);
  if (leftNumber !== null && rightNumber !== null) return leftNumber - rightNumber;

  if (typeof left === "boolean" && typeof right === "boolean") {
    return Number(left) - Number(right);
  }

  return String(left).localeCompare(String(right), undefined, {
    numeric: true,
    sensitivity: "base"
  });
}

function resolveAccessor(accessors, key) {
  const accessor = accessors?.[key];
  if (typeof accessor === "function") return accessor;
  if (typeof accessor === "string") return (row) => row?.[accessor];
  return (row) => row?.[key];
}

export function sortRows(rows = [], sort = EMPTY_SORT, accessors = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!sort?.key || !sort?.direction) return [...list];
  const accessor = resolveAccessor(accessors, sort.key);
  const direction = sort.direction === "desc" ? -1 : 1;
  return list
    .map((row, index) => ({ row, index, value: accessor(row) }))
    .sort((a, b) => {
      const aEmpty = isEmptyValue(a.value);
      const bEmpty = isEmptyValue(b.value);
      if (aEmpty && bEmpty) return a.index - b.index;
      if (aEmpty) return 1;
      if (bEmpty) return -1;
      const compared = compareSortValues(a.value, b.value);
      return compared === 0 ? a.index - b.index : compared * direction;
    })
    .map(({ row }) => row);
}

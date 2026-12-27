import { useCallback, useMemo, useState } from "react";
import { EMPTY_SORT, nextSortState, sortRows } from "../utils/tableSort.js";

// useTableSort(rows, accessors, onSortChange)
// accessors: { sortKey: (row) => underlyingValue | "field_name" }
// Returns the full filtered set sorted (before pagination slicing),
// the current sort state, and the header toggle handler. The optional
// onSortChange callback runs on every toggle (pages reset to page 1).
export function useTableSort(rows, accessors = {}, onSortChange = null) {
  const [sort, setSort] = useState(EMPTY_SORT);

  const sortedRows = useMemo(
    () => sortRows(rows, sort, accessors),
    [rows, sort, accessors]
  );

  const toggleSort = useCallback((key) => {
    setSort((current) => nextSortState(current, key));
    if (onSortChange) onSortChange();
  }, [onSortChange]);

  const clearSort = useCallback(() => setSort(EMPTY_SORT), []);

  return { sortedRows, sort, toggleSort, clearSort };
}

export function sortIndicator(sort, sortKey) {
  if (!sort || sort.key !== sortKey || !sort.direction) return "⇅";
  return sort.direction === "asc" ? "↑" : "↓";
}

// Sortable table header cell. The label is a real button, so Enter and
// Space work natively; aria-sort sits on the <th> per WAI-ARIA.
export function SortableTh({
  label,
  sortKey,
  sort,
  onSort,
  align = "left",
  style,
  className = ""
}) {
  const active = Boolean(sort && sort.key === sortKey && sort.direction);
  const direction = active ? sort.direction : null;
  const nextLabel = !active
    ? "ascending"
    : direction === "asc"
      ? "descending"
      : "default order";
  return (
    <th
      className={`sortable-th ${className}`.trim()}
      aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined}
      style={{ textAlign: align, ...style }}
    >
      <button
        type="button"
        className={`sortable-th-button${active ? " is-active" : ""}`}
        style={{ justifyContent: align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start" }}
        onClick={() => onSort && onSort(sortKey)}
        aria-label={`Sort by ${label}, currently ${active ? direction : "default order"}; activate for ${nextLabel}`}
        title={`Sort by ${label}`}
      >
        <span>{label}</span>
        <span className="sortable-th-arrow" aria-hidden="true">{sortIndicator(sort, sortKey)}</span>
      </button>
    </th>
  );
}

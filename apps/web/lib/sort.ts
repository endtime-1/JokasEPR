// How table columns sort. Numbers sort as numbers (9 before 10), dates as dates, words alphabetically
// (with "Pen 2" before "Pen 10"), and empty cells always go last, whichever way the column is sorted.

const NUMBER = /^-?\d+(\.\d+)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

export function isBlank(value: unknown): boolean {
  return value == null || (typeof value === "string" && value.trim() === "");
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && NUMBER.test(value.trim())) return Number(value);
  return null;
}

function asDate(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" && ISO_DATE.test(value)) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

/** Ascending order of two non-empty values. */
export function compareValues(a: unknown, b: unknown): number {
  const na = asNumber(a);
  const nb = asNumber(b);
  if (na !== null && nb !== null) return na - nb;
  const da = asDate(a);
  const db = asDate(b);
  if (da !== null && db !== null) return da - db;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** A sorted copy of the rows by one key. Empty cells go last in either direction. */
export function sortRows<T extends Record<string, unknown>>(rows: T[], key: string, direction: "asc" | "desc"): T[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((x, y) => {
    const bx = isBlank(x[key]);
    const by = isBlank(y[key]);
    if (bx || by) return bx === by ? 0 : bx ? 1 : -1;
    return sign * compareValues(x[key], y[key]);
  });
}

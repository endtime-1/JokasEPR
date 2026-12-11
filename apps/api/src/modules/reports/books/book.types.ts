// A report book is a set of sheets, each a set of tables. The screen and the
// Excel download are both drawn from this, so they can never disagree.

export type ColumnFormat = "text" | "int" | "num" | "money" | "pct";
export type Column = { label: string; format: ColumnFormat; total?: boolean };
export type Cell = string | number | null;
export type Table = { title?: string; note?: string; columns: Column[]; rows: Cell[][] };
export type Finding = { level: "OK" | "WATCH" | "INFO"; title: string; detail: string };
export type Sheet = { key: string; name: string; title: string; findings?: Finding[]; tables: Table[] };
export type Book = {
  module: string;
  title: string;
  period: { from: string; to: string };
  scope: string;
  generatedAt: string;
  /** Set on a download that holds only what was searched for. */
  filter?: string;
  sheets: Sheet[];
};

/** What the person is looking at: one sheet, searched and sorted as on screen. */
export type View = { sheet?: string; search?: string; sort?: string };

// The same matching and ordering as the Reports page, so the file holds the rows that are on screen.
export function viewOf(book: Book, view: View): Book {
  if (!view.sheet) return book;
  const sheet = book.sheets.find((s) => s.key === view.sheet);
  if (!sheet) return { ...book, sheets: [] };
  const typed = view.search?.trim() ?? "";
  const wanted = typed.toLowerCase();
  const sorts = new Map((view.sort ?? "").split(",").filter(Boolean).map((part) => {
    const [table, column, way] = part.split(":");
    return [Number(table), { column: Number(column), down: way === "down" }] as const;
  }));
  const tables = sheet.tables.map((table, i) => {
    let rows = wanted ? table.rows.filter((r) => r.some((v) => String(v ?? "").toLowerCase().includes(wanted))) : table.rows;
    const sort = sorts.get(i);
    if (sort) {
      rows = [...rows].sort((a, b) => {
        const x = a[sort.column], y = b[sort.column];
        const order = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""));
        return sort.down ? -order : order;
      });
    }
    return { ...table, rows };
  });
  if (!wanted) return { ...book, sheets: [{ ...sheet, tables }] };
  // The findings describe the whole sheet, and a table with no match would only be noise.
  const matched = tables.filter((t) => t.rows.length);
  return { ...book, filter: `Only rows containing "${typed}"`, sheets: [{ ...sheet, findings: undefined, tables: matched.length ? matched : tables }] };
}

export type Period = { from: string; to: string };

export const col = (label: string, format: ColumnFormat = "text", total = false): Column => ({ label, format, total });

export const num = (v: unknown): number => Number(v ?? 0);
export const round = (v: number, places = 1): number => Math.round(v * 10 ** places) / 10 ** places;
export const dayKey = (d: Date | string): string => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));
export const percent = (part: number, whole: number): number | null => (whole > 0 ? round((part / whole) * 100) : null);
export const bags = (kg: number): number => round(kg / 50, 2);

export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

// The same number of days immediately before, for "compared with last time".
export function previousPeriod(period: Period): Period {
  const length = daysBetween(period.from, period.to).length;
  const start = Date.parse(`${period.from}T00:00:00Z`);
  return { from: new Date(start - length * 86_400_000).toISOString().slice(0, 10), to: new Date(start - 86_400_000).toISOString().slice(0, 10) };
}

export function changeText(now: number, before: number, unit: string): string {
  if (before <= 0) return `There is nothing to compare with in the period before.`;
  const change = round(((now - before) / before) * 100);
  const was = new Intl.NumberFormat("en-GH", { maximumFractionDigits: 1 }).format(before);
  if (Math.abs(change) < 1) return `About the same as the period before (${was} ${unit}).`;
  return `${change > 0 ? "Up" : "Down"} ${Math.abs(change)}% on the period before (${was} ${unit}).`;
}

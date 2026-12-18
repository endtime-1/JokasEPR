// Turns a report into a spreadsheet workbook, and a workbook into what the Excel
// download needs. The layout follows the report's own Excel file.

export type BookColumn = { label: string; format: "text" | "int" | "num" | "money" | "pct"; total?: boolean };
export type BookCell = string | number | null;
export type BookSheet = {
  key: string; name: string; title: string;
  findings?: Array<{ level: "OK" | "WATCH" | "INFO"; title: string; detail: string }>;
  tables: Array<{ title?: string; note?: string; columns: BookColumn[]; rows: BookCell[][] }>;
};
export type Book = { module: string; title: string; period: { from: string; to: string }; scope: string; generatedAt: string; sheets: BookSheet[] };

type Style = Record<string, unknown>;
type CellData = { v?: string | number | boolean; t?: number; f?: string; si?: string; s?: string | Style; p?: { body?: { dataStream?: string } } };
export type SheetData = {
  id: string; name: string; rowCount: number; columnCount: number; defaultColumnWidth?: number;
  cellData: Record<number, Record<number, CellData>>;
  columnData?: Record<number, { w?: number }>;
  mergeData?: Array<{ startRow: number; startColumn: number; endRow: number; endColumn: number }>;
  freeze?: { xSplit: number; ySplit: number; startRow: number; startColumn: number };
};
export type WorkbookData = { id: string; name: string; styles: Record<string, Style | null>; sheetOrder: string[]; sheets: Record<string, SheetData> };

const GREEN = "#1f5c3a";
const PATTERN: Record<BookColumn["format"], string | undefined> = { text: undefined, int: "#,##0", num: "#,##0.0#", money: "#,##0.00", pct: '0.0"%"' };
const STYLES: Record<string, Style> = {
  title: { bl: 1, fs: 16, cl: { rgb: GREEN } },
  meta: { it: 1, fs: 9, cl: { rgb: "#6b7280" } },
  section: { bl: 1, fs: 12, cl: { rgb: GREEN } },
  note: { it: 1, fs: 9 },
  head: { bl: 1, cl: { rgb: "#ffffff" }, bg: { rgb: GREEN } },
  OK: { bg: { rgb: "#d8f0df" } },
  WATCH: { bg: { rgb: "#fdecc8" } },
  INFO: { bg: { rgb: "#e5e7eb" } },
  total: { bl: 1, bg: { rgb: "#eaf3ee" } },
};
for (const [format, pattern] of Object.entries(PATTERN)) {
  if (!pattern) continue;
  STYLES[format] = { n: { pattern } };
  STYLES[`total-${format}`] = { ...STYLES.total, n: { pattern } };
}

const letter = (n: number): string => (n >= 26 ? letter(Math.floor(n / 26) - 1) : "") + String.fromCharCode(65 + (n % 26));

/** Roughly how many cells a report puts into a workbook. */
export const cellCount = (sheets: BookSheet[]) => sheets.reduce((n, s) => n + s.tables.reduce((m, t) => m + t.columns.length * (t.rows.length + 2), 0), 0);

export function bookToWorkbook(book: Book, sheets: BookSheet[] = book.sheets): WorkbookData {
  const out: WorkbookData = { id: `report-${Date.now()}`, name: book.title, styles: { ...STYLES }, sheetOrder: [], sheets: {} };
  sheets.forEach((sheet, index) => {
    const id = `s${index}`;
    const cells: SheetData["cellData"] = {};
    const widths: number[] = [];
    let row = 0, widest = 1;
    const put = (r: number, c: number, value: BookCell, style?: string, fit = true) => {
      widest = Math.max(widest, c + 1);
      const cell: CellData = {};
      if (typeof value === "number") { cell.v = value; cell.t = 2; }
      else if (value !== null && value !== "") { cell.v = value; cell.t = 1; }
      if (style) cell.s = style;
      (cells[r] ??= {})[c] = cell;
      if (fit) widths[c] = Math.min(Math.max(widths[c] ?? 80, String(value ?? "").length * 7 + 20), 360);
    };

    put(row++, 0, sheet.title, "title", false);
    put(row++, 0, `${book.period.from} to ${book.period.to}  ·  ${book.scope}  ·  Prepared ${book.generatedAt.slice(0, 10)}`, "meta", false);
    row += 1;
    if (sheet.findings?.length) {
      ["Status", "What", "Detail"].forEach((label, c) => put(row, c, label, "head"));
      row += 1;
      for (const f of sheet.findings) {
        put(row, 0, f.level, f.level);
        put(row, 1, f.title);
        put(row, 2, f.detail);
        row += 1;
      }
      row += 1;
    }
    let freeze: SheetData["freeze"];
    for (const table of sheet.tables) {
      if (table.title) put(row++, 0, table.title, "section", false);
      if (table.note) put(row++, 0, table.note, "note", false);
      table.columns.forEach((column, c) => put(row, c, column.label, "head"));
      row += 1;
      if (sheet.tables.length === 1 && !sheet.findings && table.rows.length) freeze = { xSplit: 0, ySplit: row, startRow: row, startColumn: 0 };
      const first = row;
      for (const values of table.rows) {
        values.forEach((value, c) => {
          const format = table.columns[c]?.format ?? "text";
          put(row, c, value, typeof value === "number" && PATTERN[format] ? format : undefined);
        });
        row += 1;
      }
      if (!table.rows.length) put(row++, 0, "Nothing recorded in these dates.", "note", false);
      else if (table.columns.some((c) => c.total)) {
        table.columns.forEach((column, c) => {
          if (!column.total) { put(row, c, c === 0 ? "Total" : null, "total", false); return; }
          const sum = Math.round(table.rows.reduce((s, r) => s + (typeof r[c] === "number" ? (r[c] as number) : 0), 0) * 100) / 100;
          put(row, c, sum, PATTERN[column.format] ? `total-${column.format}` : "total");
          cells[row][c].f = `=SUM(${letter(c)}${first + 1}:${letter(c)}${row})`;
        });
        row += 1;
      }
      row += 1;
    }
    out.sheetOrder.push(id);
    out.sheets[id] = {
      id, name: sheet.name, cellData: cells,
      // Room to add rows and columns of your own without asking for it.
      rowCount: row + 100, columnCount: Math.max(widest + 8, 20), defaultColumnWidth: 88,
      columnData: Object.fromEntries(widths.map((w, c) => [c, { w: w ?? 80 }])),
      ...(freeze ? { freeze } : {}),
    };
  });
  return out;
}

const hex = (color: unknown): string | undefined => {
  const rgb = (color as { rgb?: unknown } | null | undefined)?.rgb;
  if (typeof rgb !== "string") return undefined;
  if (/^#[0-9a-f]{6}$/i.test(rgb)) return rgb;
  const parts = rgb.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  return parts ? `#${parts.slice(1, 4).map((p) => Number(p).toString(16).padStart(2, "0")).join("")}` : undefined;
};

function plainStyle(style: Style) {
  const align = ({ 1: "left", 2: "center", 3: "right" } as Record<number, string>)[style.ht as number];
  const entries = {
    b: style.bl ? true : undefined, i: style.it ? true : undefined, size: typeof style.fs === "number" ? style.fs : undefined,
    color: hex(style.cl), fill: hex(style.bg), format: (style.n as { pattern?: string } | undefined)?.pattern,
    align, wrap: style.tb === 3 ? true : undefined,
  };
  return Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== undefined));
}

/** What the Excel download needs. formulaAt writes out a formula, including one dragged down from another cell. */
export function workbookToExport(book: WorkbookData, formulaAt: (sheetId: string, row: number, column: number) => string) {
  const styles: Array<Record<string, unknown>> = [];
  const known = new Map<string, number>();
  const styleIndex = (style: CellData["s"]) => {
    const found = typeof style === "string" ? book.styles[style] : style;
    if (!found) return undefined;
    const plain = plainStyle(found);
    const key = JSON.stringify(plain);
    if (key === "{}") return undefined;
    if (!known.has(key)) known.set(key, styles.push(plain) - 1);
    return known.get(key);
  };
  const sheets = book.sheetOrder.map((id) => {
    const sheet = book.sheets[id];
    const cells: Array<{ r: number; c: number; v?: unknown; f?: string; s?: number }> = [];
    for (const [r, columns] of Object.entries(sheet.cellData ?? {})) {
      for (const [c, cell] of Object.entries(columns)) {
        if (!cell) continue;
        const formula = cell.f || cell.si ? formulaAt(id, Number(r), Number(c)) || cell.f : undefined;
        // Text with mixed formatting is kept as rich text; Excel gets the words.
        const value = cell.p?.body?.dataStream?.replace(/[\r\n]+$/, "") ?? (cell.t === 3 ? Boolean(Number(cell.v)) : cell.v);
        const s = styleIndex(cell.s);
        if ((value === undefined || value === null || value === "") && !formula && s === undefined) continue;
        cells.push({ r: Number(r), c: Number(c), v: value, ...(formula ? { f: formula } : {}), ...(s === undefined ? {} : { s }) });
      }
    }
    return {
      name: sheet.name,
      widths: Object.entries(sheet.columnData ?? {}).flatMap(([c, col]) => (col?.w ? [[Number(c), col.w]] : [])),
      merges: (sheet.mergeData ?? []).map((m) => [m.startRow, m.startColumn, m.endRow, m.endColumn]),
      freeze: { rows: sheet.freeze?.ySplit ?? 0, columns: sheet.freeze?.xSplit ?? 0 },
      cells,
    };
  });
  return { styles, sheets };
}

// Workbooks are mostly repetition, so they are compressed before they travel.
export async function pack(value: unknown): Promise<string> {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export async function unpack<T>(data: string): Promise<T> {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text()) as T;
}

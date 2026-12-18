import { BadRequestException } from "@nestjs/common";
import { gzipSync } from "zlib";
import { parseCsv } from "../../fin/fin-csv";

// Turns a person's own Excel or CSV file into the workbook the page opens. Figures,
// formulas, sheets and basic formatting come across; charts and pictures do not.

export const MAX_FILE = 5 * 1024 * 1024;
const MAX_SHEETS = 50, MAX_CELLS = 80_000, MAX_ROWS = 100_000, MAX_COLUMNS = 500, MAX_UNZIPPED = 60 * 1024 * 1024;
const MAX_DATA = 2_800_000; // the same as a save

type Style = Record<string, unknown>;
type CellData = { v?: string | number; t?: number; f?: string; s?: string };
type SheetData = {
  id: string; name: string; rowCount: number; columnCount: number; defaultColumnWidth: number;
  cellData: Record<number, Record<number, CellData>>;
  columnData: Record<number, { w: number }>;
  mergeData: Array<{ startRow: number; startColumn: number; endRow: number; endColumn: number }>;
  freeze?: { xSplit: number; ySplit: number; startRow: number; startColumn: number };
};
export type Imported = { id: string; name: string; styles: Record<string, Style>; sheetOrder: string[]; sheets: Record<string, SheetData> };

const bad = (message: string): never => { throw new BadRequestException(message); };

/** An .xlsx is a zip; this adds up what it would unpack to before anything is unpacked. */
function unzippedSize(file: Buffer): number {
  let total = 0;
  for (let at = file.indexOf("PK\x01\x02", 0, "latin1"); at >= 0 && at + 46 <= file.length; at = file.indexOf("PK\x01\x02", at + 46, "latin1")) {
    total += file.readUInt32LE(at + 24);
  }
  return total;
}

class Builder {
  readonly book: Imported = { id: `upload-${Date.now()}`, name: "", styles: {}, sheetOrder: [], sheets: {} };
  private readonly known = new Map<string, string>();
  private cells = 0;

  sheet(name: string): SheetData {
    const id = `s${this.book.sheetOrder.length}`;
    const sheet: SheetData = { id, name, rowCount: 100, columnCount: 20, defaultColumnWidth: 88, cellData: {}, columnData: {}, mergeData: [] };
    this.book.sheetOrder.push(id);
    this.book.sheets[id] = sheet;
    return sheet;
  }

  style(style: Style): string | undefined {
    const key = JSON.stringify(style);
    if (key === "{}") return undefined;
    let id = this.known.get(key);
    if (!id) {
      id = `u${this.known.size}`;
      this.known.set(key, id);
      this.book.styles[id] = style;
    }
    return id;
  }

  put(sheet: SheetData, row: number, column: number, cell: CellData) {
    if (row >= MAX_ROWS || column >= MAX_COLUMNS) bad(`A sheet may have up to ${MAX_ROWS.toLocaleString("en")} rows and ${MAX_COLUMNS} columns.`);
    if (++this.cells > MAX_CELLS) bad(`The file has more than ${MAX_CELLS.toLocaleString("en")} filled cells. Split it into smaller files.`);
    (sheet.cellData[row] ??= {})[column] = cell;
    // Room to add rows and columns of your own.
    sheet.rowCount = Math.max(sheet.rowCount, row + 101);
    sheet.columnCount = Math.max(sheet.columnCount, column + 9);
  }
}

const plainValue = (value: string | number): CellData => (typeof value === "number" ? { v: value, t: 2 } : { v: value, t: 1 });
const dateSerial = (date: Date) => (date.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;

/** A value as Excel holds it: text, number, date, yes/no, rich text, link or error. */
function valueOf(value: unknown): CellData {
  if (value === null || value === undefined || value === "") return {};
  if (typeof value === "number") return Number.isFinite(value) ? plainValue(value) : {};
  if (typeof value === "string") return plainValue(value);
  if (typeof value === "boolean") return plainValue(value ? "TRUE" : "FALSE");
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? {} : plainValue(dateSerial(value));
  const object = value as { richText?: Array<{ text?: string }>; text?: unknown; error?: string };
  if (object.richText) return plainValue(object.richText.map((part) => part.text ?? "").join(""));
  if (object.text !== undefined) return valueOf(object.text);
  return object.error ? plainValue(String(object.error)) : {};
}

const rgb = (color: unknown) => {
  const argb = (color as { argb?: unknown } | undefined)?.argb;
  return typeof argb === "string" && /^[0-9a-f]{8}$/i.test(argb) ? { rgb: `#${argb.slice(2).toLowerCase()}` } : undefined;
};

async function readXlsx(file: Buffer, builder: Builder) {
  if (unzippedSize(file) > MAX_UNZIPPED) bad("The file is too large once opened. Split it into smaller files.");
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(file as never);
  } catch {
    bad("This file could not be opened. Save it in Excel as .xlsx (without a password) and try again.");
  }
  if (!wb.worksheets.length) bad("The file has no sheets.");
  if (wb.worksheets.length > MAX_SHEETS) bad(`The file has more than ${MAX_SHEETS} sheets.`);

  for (const ws of wb.worksheets) {
    const sheet = builder.sheet(ws.name);
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      row.eachCell({ includeEmpty: false }, (cell, c) => {
        const covered = cell.isMerged && cell.master.address !== cell.address;
        const formula = covered ? undefined : cell.formula;
        const out: CellData = covered ? {} : valueOf(formula ? cell.result : cell.value);
        if (formula) out.f = `=${formula}`;

        const font = cell.font ?? {};
        const fill = cell.fill as { type?: string; pattern?: string; fgColor?: unknown } | undefined;
        const align = cell.alignment ?? {};
        const date = cell.value instanceof Date || (formula !== undefined && cell.result instanceof Date);
        const format = cell.numFmt && cell.numFmt !== "General" ? cell.numFmt : date ? "yyyy-mm-dd" : undefined;
        const colour = rgb(font.color);
        const background = fill?.type === "pattern" && fill.pattern === "solid" ? rgb(fill.fgColor) : undefined;
        const side = ({ left: 1, center: 2, right: 3 } as Record<string, number>)[align.horizontal ?? ""];
        const id = builder.style({
          ...(font.bold ? { bl: 1 } : {}), ...(font.italic ? { it: 1 } : {}), ...(font.size && font.size !== 11 ? { fs: font.size } : {}),
          ...(colour && colour.rgb !== "#000000" ? { cl: colour } : {}), ...(background ? { bg: background } : {}),
          ...(format ? { n: { pattern: format } } : {}), ...(side ? { ht: side } : {}), ...(align.wrapText ? { tb: 3 } : {}),
        });
        if (id) out.s = id;
        if (Object.keys(out).length) builder.put(sheet, r - 1, c - 1, out);
      });
    });

    (ws.columns ?? []).slice(0, MAX_COLUMNS).forEach((column, c) => {
      if (column?.width) sheet.columnData[c] = { w: Math.round(Math.min(column.width * 7, 500)) };
    });
    for (const range of ((ws.model as { merges?: string[] }).merges ?? []).slice(0, 5000)) {
      const [from, to] = range.split(":");
      const a = ws.getCell(from!), b = ws.getCell(to ?? from!);
      sheet.mergeData.push({ startRow: Number(a.row) - 1, startColumn: Number(a.col) - 1, endRow: Number(b.row) - 1, endColumn: Number(b.col) - 1 });
    }
    const view = ws.views?.[0] as { state?: string; xSplit?: number; ySplit?: number } | undefined;
    if (view?.state === "frozen") {
      const x = view.xSplit ?? 0, y = view.ySplit ?? 0;
      if (x || y) sheet.freeze = { xSplit: x, ySplit: y, startRow: y, startColumn: x };
    }
  }
}

function readCsv(file: Buffer, builder: Builder) {
  const grid = parseCsv(file.toString("utf8"));
  if (!grid.length) bad("The CSV file is empty.");
  const sheet = builder.sheet("Sheet1");
  grid.forEach((row, r) => row.forEach((text, c) => {
    if (text === "") return;
    // Plain numbers become numbers; codes such as 0244... or long account numbers stay as written.
    const number = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(text.trim());
    builder.put(sheet, r, c, plainValue(number ? Number(text) : text));
  }));
}

export async function importFile(file: Buffer, filename: string): Promise<{ name: string; data: string }> {
  const extension = filename.toLowerCase().split(".").pop();
  const zip = file.length > 4 && file.readUInt32LE(0) === 0x04034b50;
  const builder = new Builder();
  if (extension === "xlsx" && zip) await readXlsx(file, builder);
  else if (extension === "csv" && !zip) readCsv(file, builder);
  else if (extension === "xls") bad("This is the old Excel format. In Excel choose Save As, “Excel Workbook (.xlsx)”, and upload that.");
  else bad("Upload an Excel (.xlsx) or CSV (.csv) file.");

  const name = (filename.replace(/\.[^.]+$/, "").trim() || "Uploaded file").slice(0, 160);
  builder.book.name = name;
  const data = gzipSync(Buffer.from(JSON.stringify(builder.book), "utf8")).toString("base64");
  if (data.length > MAX_DATA) bad("The file is too large to keep as a workspace. Split it into smaller files.");
  return { name, data };
}

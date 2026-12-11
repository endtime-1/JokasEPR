import { BadRequestException } from "@nestjs/common";
import { gunzipSync } from "zlib";

// The page sends a plain description of the workbook: formulas already written out for
// every cell, and only the formatting Excel is given. This turns it into an .xlsx file.

type Style = { b?: boolean; i?: boolean; size?: number; color?: string; fill?: string; format?: string; align?: "left" | "center" | "right"; wrap?: boolean };
type Cell = { r: number; c: number; v?: string | number | boolean | null; f?: string; s?: number };
type Sheet = { name: string; widths?: Array<[number, number]>; merges?: Array<[number, number, number, number]>; freeze?: { rows: number; columns: number }; cells: Cell[] };
export type ExportData = { styles: Style[]; sheets: Sheet[] };

const MAX_SHEETS = 150, MAX_CELLS = 300_000, MAX_UNPACKED = 25 * 1024 * 1024;

export function unpack(data: string): ExportData {
  let parsed: ExportData;
  try {
    parsed = JSON.parse(gunzipSync(Buffer.from(data, "base64"), { maxOutputLength: MAX_UNPACKED }).toString("utf8")) as ExportData;
  } catch {
    throw new BadRequestException("The workbook could not be read.");
  }
  if (!parsed || !Array.isArray(parsed.sheets) || !parsed.sheets.length || !Array.isArray(parsed.styles)) throw new BadRequestException("The workbook could not be read.");
  if (parsed.sheets.length > MAX_SHEETS) throw new BadRequestException("The workbook has too many sheets.");
  if (parsed.sheets.reduce((n, s) => n + (Array.isArray(s?.cells) ? s.cells.length : 0), 0) > MAX_CELLS) throw new BadRequestException("The workbook is too large to download.");
  return parsed;
}

const argb = (color: unknown) => (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? { argb: `FF${color.slice(1).toUpperCase()}` } : undefined);
const within = (n: unknown, max: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < max;

export async function writeWorkspace(data: ExportData): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  const taken = new Set<string>();
  for (const sheet of data.sheets) {
    const base = String(sheet?.name ?? "Sheet").replace(/[[\]:*?/\\]/g, "-").slice(0, 31) || "Sheet";
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base.slice(0, 27)} ${n}`;
    taken.add(name.toLowerCase());
    const frozen = sheet.freeze && (sheet.freeze.rows > 0 || sheet.freeze.columns > 0);
    const ws = wb.addWorksheet(name, { views: frozen ? [{ state: "frozen", ySplit: sheet.freeze!.rows, xSplit: sheet.freeze!.columns }] : [] });

    for (const cell of sheet.cells ?? []) {
      if (!within(cell?.r, 1_048_576) || !within(cell.c, 16_384)) continue;
      const target = ws.getCell(cell.r + 1, cell.c + 1);
      const value = ["string", "number", "boolean"].includes(typeof cell.v) ? (cell.v as string | number | boolean) : null;
      // Only what the person's workbook holds as a formula becomes one; text that merely starts with "=" stays text.
      if (typeof cell.f === "string" && cell.f.startsWith("=")) target.value = { formula: cell.f.slice(1), result: value ?? undefined };
      else target.value = value;
      const style = typeof cell.s === "number" ? data.styles[cell.s] : undefined;
      if (!style) continue;
      const font = { ...(style.b ? { bold: true } : {}), ...(style.i ? { italic: true } : {}), ...(typeof style.size === "number" ? { size: style.size } : {}), ...(argb(style.color) ? { color: argb(style.color) } : {}) };
      if (Object.keys(font).length) target.font = font;
      if (argb(style.fill)) target.fill = { type: "pattern", pattern: "solid", fgColor: argb(style.fill)! };
      if (typeof style.format === "string") target.numFmt = style.format;
      if (style.align || style.wrap) target.alignment = { vertical: "top", ...(style.align ? { horizontal: style.align } : {}), ...(style.wrap ? { wrapText: true } : {}) };
    }
    for (const [column, px] of sheet.widths ?? []) if (within(column, 16_384) && px > 0) ws.getColumn(column + 1).width = Math.min(Math.max(px / 7, 4), 120);
    for (const [r1, c1, r2, c2] of sheet.merges ?? []) {
      if (![r1, r2].every((n) => within(n, 1_048_576)) || ![c1, c2].every((n) => within(n, 16_384))) continue;
      try { ws.mergeCells(r1 + 1, c1 + 1, r2 + 1, c2 + 1); } catch { /* overlapping merges are left as they are */ }
    }
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

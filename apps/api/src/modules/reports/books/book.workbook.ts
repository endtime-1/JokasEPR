import { Book, ColumnFormat } from "./book.types";

const GREEN = "FF1F5C3A", PALE = "FFEAF3EE", AMBER = "FFFDECC8", OKGREEN = "FFD8F0DF", INFOGREY = "FFE5E7EB";
const FORMATS: Record<ColumnFormat, string | undefined> = { text: undefined, int: "#,##0", num: "#,##0.0#", money: "#,##0.00", pct: '0.0"%"' };

const letter = (n: number): string => (n > 26 ? letter(Math.floor((n - 1) / 26)) : "") + String.fromCharCode(65 + ((n - 1) % 26));

export async function writeBook(book: Book, meta: { company?: string; preparedBy?: string } = {}): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = meta.preparedBy ?? "Jokas ERP";
  wb.created = new Date(book.generatedAt);

  for (const sheet of book.sheets) {
    const ws = wb.addWorksheet(sheet.name.slice(0, 31), { views: [{ showGridLines: false }] });
    const widths: number[] = [];
    const fit = (i: number, value: unknown) => { widths[i] = Math.min(Math.max(widths[i] ?? 10, String(value ?? "").length + 3), 60); };

    ws.getCell("A1").value = sheet.title;
    ws.getCell("A1").font = { size: 16, bold: true, color: { argb: GREEN } };
    ws.getCell("A2").value = [meta.company, `${book.period.from} to ${book.period.to}`, book.scope, book.filter, `Prepared ${book.generatedAt.slice(0, 10)}`].filter(Boolean).join("  ·  ");
    ws.getCell("A2").font = { size: 10, italic: true, color: { argb: "FF6B7280" } };
    let row = 4;

    const header = (labels: string[]) => {
      labels.forEach((label, i) => {
        const cell = ws.getCell(row, i + 1);
        cell.value = label;
        cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
        cell.alignment = { vertical: "middle", wrapText: true };
        fit(i, label);
      });
      row += 1;
    };

    if (sheet.findings?.length) {
      header(["Status", "What", "Detail"]);
      for (const f of sheet.findings) {
        [f.level, f.title, f.detail].forEach((value, i) => {
          const cell = ws.getCell(row, i + 1);
          cell.value = value;
          cell.alignment = { vertical: "top", wrapText: true };
          fit(i, value);
        });
        ws.getCell(row, 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: f.level === "OK" ? OKGREEN : f.level === "WATCH" ? AMBER : INFOGREY } };
        row += 1;
      }
      row += 1;
    }

    for (const table of sheet.tables) {
      if (table.title) { ws.getCell(row, 1).value = table.title; ws.getCell(row, 1).font = { size: 12, bold: true, color: { argb: GREEN } }; row += 1; }
      if (table.note) { ws.getCell(row, 1).value = table.note; ws.getCell(row, 1).font = { size: 10, italic: true }; row += 1; }
      const headerRow = row;
      header(table.columns.map((c) => c.label));
      const first = row;
      for (const values of table.rows) {
        values.forEach((value, i) => {
          // Text goes in as a value, never as a formula, whatever it starts with.
          const cell = ws.getCell(row, i + 1);
          cell.value = value;
          const format = FORMATS[table.columns[i]?.format ?? "text"];
          if (format && typeof value === "number") cell.numFmt = format;
          cell.border = { bottom: { style: "hair", color: { argb: "FFD1D5DB" } } };
          fit(i, value);
        });
        row += 1;
      }
      if (!table.rows.length) { ws.getCell(row, 1).value = book.filter ? "No row matches the search." : "Nothing recorded in these dates."; ws.getCell(row, 1).font = { italic: true }; row += 1; }
      else if (table.columns.some((c) => c.total)) {
        table.columns.forEach((c, i) => {
          const cell = ws.getCell(row, i + 1);
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: PALE } };
          cell.font = { bold: true };
          if (i === 0) cell.value = "Total";
          if (!c.total) return;
          const result = Math.round(table.rows.reduce((s, r) => s + (typeof r[i] === "number" ? (r[i] as number) : 0), 0) * 100) / 100;
          cell.value = { formula: `SUM(${letter(i + 1)}${first}:${letter(i + 1)}${row - 1})`, result };
          cell.numFmt = FORMATS[c.format] ?? "General";
        });
        row += 1;
      }
      // A sheet with one long table gets filters and a frozen header, as you would set up yourself.
      if (sheet.tables.length === 1 && !sheet.findings && table.rows.length) {
        ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: first + table.rows.length - 1, column: table.columns.length } };
        ws.views = [{ state: "frozen", ySplit: headerRow, showGridLines: false }];
      }
      row += 1;
    }

    widths.forEach((width, i) => { ws.getColumn(i + 1).width = width; });
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    ws.headerFooter = { oddFooter: "&L&A&RPage &P of &N" };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

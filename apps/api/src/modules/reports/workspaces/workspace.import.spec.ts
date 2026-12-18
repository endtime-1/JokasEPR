import { gunzipSync } from "zlib";
import ExcelJS from "exceljs";
import { Imported, importFile } from "./workspace.import";

const open = (data: string) => JSON.parse(gunzipSync(Buffer.from(data, "base64")).toString("utf8")) as Imported;

async function sample() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sales", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.getColumn(1).width = 30;
  ws.getCell("A1").value = "Item";
  ws.getCell("A1").font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F5C3A" } };
  ws.getCell("A2").value = "Layer mash";
  ws.getCell("B2").value = 12;
  ws.getCell("C2").value = { formula: "B2*2", result: 24 };
  ws.getCell("B3").value = 5;
  ws.fillFormula("C3:C4", "B3*2", [10, 0]);
  ws.getCell("D2").value = new Date(Date.UTC(2026, 11, 11));
  ws.getCell("A6").value = "Joined";
  ws.mergeCells("A6:C6");
  wb.addWorksheet("Second").getCell("A1").value = { formula: "Sales!B2+1", result: 13 };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("uploading a file into a workspace", () => {
  it("keeps sheets, figures, formulas and basic formatting", async () => {
    const { name, data } = await importFile(await sample(), "Feed sales.xlsx");
    const book = open(data);
    expect(name).toBe("Feed sales");
    expect(book.sheetOrder.map((id) => book.sheets[id]!.name)).toEqual(["Sales", "Second"]);
    const sheet = book.sheets.s0!;
    expect(sheet.cellData[1]![1]).toMatchObject({ v: 12, t: 2 });
    expect(sheet.cellData[1]![2]).toMatchObject({ v: 24, f: "=B2*2" });
    expect(sheet.cellData[3]![2]!.f).toBe("=B4*2");
    expect(book.styles[sheet.cellData[1]![3]!.s!]).toMatchObject({ n: { pattern: expect.any(String) } });
    expect(sheet.cellData[1]![3]!.v).toBe(46367);
    expect(book.styles[sheet.cellData[0]![0]!.s!]).toMatchObject({ bl: 1, cl: { rgb: "#ffffff" }, bg: { rgb: "#1f5c3a" } });
    expect(sheet.mergeData).toEqual([{ startRow: 5, startColumn: 0, endRow: 5, endColumn: 2 }]);
    expect(sheet.cellData[5]![1]?.v).toBeUndefined();
    expect(sheet.freeze).toMatchObject({ ySplit: 1 });
    expect(sheet.columnData[0]!.w).toBe(210);
    expect(book.sheets.s1!.cellData[0]![0]!.f).toBe("=Sales!B2+1");
  });

  it("reads CSV, keeping codes with a leading zero as written", async () => {
    const { data } = await importFile(Buffer.from('name,phone,amount\n"Mensah, K",0244000111,1250.50\n'), "customers.csv");
    const cells = open(data).sheets.s0!.cellData;
    expect(cells[1]![0]!.v).toBe("Mensah, K");
    expect(cells[1]![1]).toMatchObject({ v: "0244000111", t: 1 });
    expect(cells[1]![2]).toMatchObject({ v: 1250.5, t: 2 });
  });

  it("refuses what it cannot read", async () => {
    await expect(importFile(Buffer.from("old"), "book.xls")).rejects.toThrow(/old Excel format/);
    await expect(importFile(Buffer.from("not a zip"), "book.xlsx")).rejects.toThrow(/xlsx/);
    await expect(importFile(Buffer.from([0x50, 0x4b, 3, 4, 0, 0]), "broken.xlsx")).rejects.toThrow(/could not be opened/);
    await expect(importFile(Buffer.from("x"), "photo.png")).rejects.toThrow(/Upload an Excel/);
  });
});

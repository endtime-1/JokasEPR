import { ForbiddenException } from "@nestjs/common";
import { BooksService } from "./books.service";
import { writeBook } from "./book.workbook";
import { Book, previousPeriod, viewOf } from "./book.types";
import { buildPoultrySheets, PoultryData } from "./poultry.book";

const data: PoultryData = {
  batches: [{ id: "a", code: "B1", name: "Layers 1", farm: "Farm", house: "H1", birdType: "LAYERS", active: true, startDate: "2026-01-01", openingBirds: 110, liveBirds: 100 }],
  eggs: [
    { batchId: "a", date: "2026-12-01", good: 78, cracked: 1, dirty: 1, broken: 0, rejected: 0 },
    { batchId: "a", date: "2026-11-29", good: 60, cracked: 0, dirty: 0, broken: 0, rejected: 0 },
  ],
  deaths: [{ batchId: "a", date: "2026-12-01", birds: 2, culled: false, reason: "=HYPERLINK(\"x\")" }],
  feed: [{ batchId: "a", date: "2026-12-01", feed: "Layer mash", kg: 11, cost: 55 }],
  supplies: [],
};
const period = { from: "2026-12-01", to: "2026-12-02" };

const sheet = (name: string, sheets = buildPoultrySheets(data, period, "2026-12-03", false)) => sheets.find((s) => s.key === name)!;

describe("report books", () => {
  it("compares with the same number of days just before", () => {
    expect(previousPeriod(period)).toEqual({ from: "2026-11-29", to: "2026-11-30" });
  });

  it("works out laying %, feed per bird and the days with no record, from the period only", () => {
    const [row] = sheet("batches").tables[0].rows;
    const value = (label: string) => row[sheet("batches").tables[0].columns.findIndex((c) => c.label === label)];
    expect(value("Laying %")).toBe(80);
    expect(value("g a bird a day")).toBe(110);
    expect(value("Days no eggs")).toBe(1);
    expect(sheet("summary").findings!.find((f) => f.title === "Days with no egg record")?.level).toBe("WATCH");
  });

  it("keeps money out for people without finance access", () => {
    expect(sheet("feed").tables[0].columns.map((c) => c.label)).not.toContain("Cost (GHS)");
    expect(sheet("feed", buildPoultrySheets(data, period, "2026-12-03", true)).tables[0].columns.map((c) => c.label)).toContain("Cost (GHS)");
  });

  // Loading exceljs the first time takes longer than the default time limit.
  it("writes Excel with live totals, and typed text can never become a formula", async () => {
    const book: Book = { module: "poultry", title: "Poultry report", period, scope: "All branches", generatedAt: "2026-12-03T00:00:00.000Z", sheets: buildPoultrySheets(data, period, "2026-12-03", false) };
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await writeBook(book)) as never);
    const cells: unknown[] = [];
    wb.getWorksheet("Deaths")!.eachRow((r) => r.eachCell((c) => cells.push(c.value)));
    expect(cells).toContain("=HYPERLINK(\"x\")");
    expect(cells).toContainEqual(expect.objectContaining({ formula: expect.stringMatching(/^SUM\(C\d+:C\d+\)$/), result: 2 }));
  }, 60_000);

  it("keeps only the sheet, rows and order that are on screen", () => {
    const book: Book = {
      module: "sales", title: "Sales report", period, scope: "All branches", generatedAt: "2026-12-03T00:00:00.000Z",
      sheets: [
        { key: "summary", name: "Summary", title: "Summary", tables: [] },
        { key: "r-Invoice", name: "Invoices", title: "Invoices", findings: [{ level: "INFO", title: "t", detail: "d" }], tables: [{ columns: [{ label: "Customer", format: "text" }, { label: "Total", format: "money", total: true }], rows: [["Ama", 5], ["Kofi", 9], ["Amankwah", 12]] }] },
      ],
    };
    const seen = viewOf(book, { sheet: "r-Invoice", search: " ama ", sort: "0:1:down" });
    expect(seen.sheets.map((s) => s.key)).toEqual(["r-Invoice"]);
    expect(seen.sheets[0].tables[0].rows).toEqual([["Amankwah", 12], ["Ama", 5]]);
    expect(seen.sheets[0].findings).toBeUndefined();
    expect(seen.filter).toBe('Only rows containing "ama"');
    expect(viewOf(book, {})).toBe(book);
    expect(viewOf(book, { sheet: "gone" }).sheets).toEqual([]);
  });

  it("refuses a module the person cannot read, and a farm outside their own", async () => {
    const service = new BooksService({} as never, {} as never, {} as never);
    const user = { companyId: "c", hasGlobalAccess: false, permissions: ["poultry.read"], branchIds: [], farmIds: ["f1"], productionSiteIds: [] } as never;
    await expect(service.book(user, "soya", {})).rejects.toThrow(ForbiddenException);
    await expect(service.book(user, "poultry", { farmId: "f2" })).rejects.toThrow("access to this farm");
  });
});

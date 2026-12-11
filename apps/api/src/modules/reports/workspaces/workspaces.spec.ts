import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { gzipSync } from "zlib";
import { unpack, writeWorkspace } from "./workspace.workbook";
import { WorkspacesService } from "./workspaces.service";

const pack = (value: unknown) => gzipSync(Buffer.from(JSON.stringify(value))).toString("base64");
const clerk = { id: "me", companyId: "c", hasGlobalAccess: false, permissions: ["poultry.read"] } as never;

describe("report workspaces", () => {
  it("writes formulas as formulas and typed text as text", async () => {
    const data = unpack(pack({
      styles: [{ b: true, fill: "#1f5c3a", format: "#,##0" }],
      sheets: [{ name: "A/B", widths: [[0, 140]], cells: [{ r: 0, c: 0, v: 2, s: 0 }, { r: 1, c: 0, v: 3 }, { r: 2, c: 0, v: 5, f: "=SUM(A1:A2)" }, { r: 3, c: 0, v: "=HYPERLINK(\"x\")" }] }],
    }));
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await writeWorkspace(data)) as never);
    const ws = wb.getWorksheet("A-B")!;
    expect(ws.getCell("A3").value).toEqual(expect.objectContaining({ formula: "SUM(A1:A2)", result: 5 }));
    expect(ws.getCell("A4").value).toBe('=HYPERLINK("x")');
    expect(ws.getCell("A1").font?.bold).toBe(true);
    expect(ws.getCell("A1").numFmt).toBe("#,##0");
  }, 60_000);

  it("refuses something that is not a workbook", () => {
    expect(() => unpack("bm90IGd6aXA=")).toThrow("could not be read");
    expect(() => unpack(pack({ sheets: [] }))).toThrow("could not be read");
  });

  it("only ever looks up the person's own workspaces", async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const service = new WorkspacesService({ reportWorkspace: { findFirst } } as never, {} as never);
    await expect(service.get(clerk, "other")).rejects.toThrow(NotFoundException);
    expect(findFirst.mock.calls[0][0].where).toEqual({ companyId: "c", userId: "me", deletedAt: null, id: "other" });
  });

  it("stops showing a workspace once the report's permission is gone", async () => {
    const service = new WorkspacesService({ reportWorkspace: { findFirst: jest.fn().mockResolvedValue({ module: "hr", name: "n", data: "x" }) } } as never, {} as never);
    await expect(service.get(clerk, "w")).rejects.toThrow(ForbiddenException);
    await expect(service.create(clerk, { module: "hr", name: "n", data: "x" })).rejects.toThrow(ForbiddenException);
  });
});

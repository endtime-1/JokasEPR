import { ReportsService } from "./reports.service";

/** The report PDF renders on the shared design: fields, narrative, KPI tiles, tables, charts (tabulated) and timelines. The renderer uses no service state except the photo lookup. */
const render = (report: unknown) => (ReportsService.prototype as unknown as { documentPdf: (r: unknown) => Promise<Buffer> }).documentPdf.call({ resolveUploadPath: () => undefined }, report);
const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;

const report = {
  title: "Employee profile", subtitle: "Ama Serwaa", scope: { label: "Jokas Layer Farm" }, generatedAt: "2026-12-17T09:12:00.000Z",
  sections: [
    { type: "header", imageUrl: "/api/v1/uploads/employees/missing.jpg", fields: [{ label: "Name", value: "Ama Serwaa" }, { label: "Code", value: "E-0042" }, { label: "Role", value: "Farm Supervisor" }] },
    { type: "narrative", text: "Ama joined in 2023 and has led the layer houses since 2025." },
    { type: "kpis", items: [{ label: "Years of service", value: "3" }, { label: "Leave left", value: "12 days" }] },
    { type: "table", title: "Attendance", columns: [{ key: "month", label: "Month" }, { key: "days", label: "Days present" }], rows: [{ month: "Nov", days: 21 }, { month: "Dec", days: 9 }] },
    { type: "line-chart", title: "Eggs per day", xKey: "day", series: [{ key: "eggs", name: "Eggs" }], data: [{ day: "Mon", eggs: 1200 }, { day: "Tue", eggs: 1180 }] },
    { type: "timeline", title: "History", events: [{ date: "2023-03-01", label: "Joined as collector" }, { date: "2025-01-01", label: "Promoted to supervisor" }] }
  ]
};

describe("report PDF", () => {
  it("renders every kind of section, and a photo that is missing does not stop it", async () => {
    const pdf = await render(report);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages(pdf)).toBe(1);
  });

  it("renders a report with no sections, and one with hundreds of rows capped with a note", async () => {
    expect(pages(await render({ ...report, sections: [] }))).toBe(1);
    const big = { ...report, sections: [{ type: "table", title: "Everything", columns: [{ key: "a", label: "A" }, { key: "b", label: "B" }], rows: Array.from({ length: 700 }, (_, i) => ({ a: i, b: `row ${i}` })) }] };
    const pdf = await render(big);
    // 500 rows are shown, then a note that the rest are not
    expect(pages(pdf)).toBeGreaterThan(10);
    expect(pages(pdf)).toBeLessThan(25);
  });
});

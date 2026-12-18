import { buildSchedule } from "./fin-deferral-math";

describe("prepayment schedule", () => {
  it("spreads evenly, one release at each month end, and the last takes the odd pesewas", () => {
    const s = buildSchedule(100000, 3, "2026-12-15"); // 1,000.00 over 3 months
    expect(s.map((x) => x.period)).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(s.map((x) => x.entryDate)).toEqual(["2026-12-31", "2027-01-31", "2027-02-28"]);
    expect(s.map((x) => x.amount)).toEqual([33333, 33333, 33334]);
    expect(s.reduce((n, x) => n + x.amount, 0)).toBe(100000);
  });
  it("handles a leap February, year change and one month", () => {
    expect(buildSchedule(500, 1, "2028-02-01")).toEqual([{ period: "2028-02", entryDate: "2028-02-29", amount: 500 }]);
    expect(buildSchedule(1200, 12, "2026-06-01").at(-1)).toMatchObject({ period: "2027-05", entryDate: "2027-05-31" });
  });
  it("refuses nonsense", () => {
    expect(() => buildSchedule(0, 3, "2026-01-01")).toThrow();
    expect(() => buildSchedule(100, 0, "2026-01-01")).toThrow();
    expect(() => buildSchedule(100, 121, "2026-01-01")).toThrow();
  });
});

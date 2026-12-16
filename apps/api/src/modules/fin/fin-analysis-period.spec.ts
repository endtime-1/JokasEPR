import { periodLabel, resolvePeriod } from "./fin-analysis-period";

const now = new Date("2026-12-14T10:00:00Z");

describe("resolvePeriod", () => {
  it("uses the last N months ending with the current one when no dates are given", () => {
    const p = resolvePeriod({ months: 3 }, now);
    expect(periodLabel(p)).toBe("2026-10-01 to 2026-12-14");
    expect(p.keys).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(p.custom).toBe(false);
    expect(resolvePeriod(undefined, now).keys).toHaveLength(12);
  });

  it("uses exactly the dates the owner picked, and compares with the same number of days before", () => {
    const p = resolvePeriod({ from: "2026-03-10", to: "2026-04-09" }, now);
    expect(periodLabel(p)).toBe("2026-03-10 to 2026-04-09");
    expect(p.custom).toBe(true);
    expect(p.days).toBe(31);
    expect(p.keys).toEqual(["2026-03", "2026-04"]);
    expect(p.previousTo.toISOString().slice(0, 10)).toBe("2026-03-09");
    expect(p.previousFrom.toISOString().slice(0, 10)).toBe("2026-02-07");
  });

  it("fills a missing end date with today and a missing start with a year before", () => {
    expect(periodLabel(resolvePeriod({ from: "2026-12-01" }, now))).toBe("2026-12-01 to 2026-12-14");
    expect(periodLabel(resolvePeriod({ to: "2026-06-30" }, now))).toBe("2025-07-01 to 2026-06-30");
  });

  it("refuses backwards dates and periods longer than five years, and keeps at most 60 monthly points", () => {
    expect(() => resolvePeriod({ from: "2026-05-01", to: "2026-04-01" }, now)).toThrow(/after the end/);
    expect(() => resolvePeriod({ from: "2015-01-01", to: "2026-01-01" }, now)).toThrow(/at most five years/);
    const long = resolvePeriod({ from: "2021-12-15", to: "2026-12-14" }, now);
    expect(long.keys.length).toBeLessThanOrEqual(60);
    expect(long.keys[long.keys.length - 1]).toBe("2026-12");
  });
});

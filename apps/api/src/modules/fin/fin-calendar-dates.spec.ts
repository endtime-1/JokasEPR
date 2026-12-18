import { loanDueDatesBetween, monthEndsBetween, yearEndsBetween } from "./fin-calendar-dates";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("monthEndsBetween", () => {
  it("lists each month's last day inside the range, leap years included", () => {
    expect(monthEndsBetween(d("2028-01-15"), d("2028-04-02"))).toEqual(["2028-01-31", "2028-02-29", "2028-03-31"]);
    expect(monthEndsBetween(d("2027-02-01"), d("2027-02-28"))).toEqual(["2027-02-28"]);
  });
  it("crosses a year end and ignores a range with no month end", () => {
    expect(monthEndsBetween(d("2026-12-20"), d("2027-01-05"))).toEqual(["2026-12-31"]);
    expect(monthEndsBetween(d("2026-12-01"), d("2026-12-30"))).toEqual([]);
  });
});

describe("yearEndsBetween", () => {
  it("a calendar financial year ends on 31 December", () => {
    expect(yearEndsBetween(d("2026-12-01"), d("2027-01-10"), 1, 1)).toEqual(["2026-12-31"]);
  });
  it("a year that starts on 1 July ends on 30 June", () => {
    expect(yearEndsBetween(d("2027-06-01"), d("2027-07-10"), 7, 1)).toEqual(["2027-06-30"]);
  });
  it("is empty when the year end is outside the range", () => {
    expect(yearEndsBetween(d("2027-03-01"), d("2027-03-31"), 1, 1)).toEqual([]);
  });
});

describe("loanDueDatesBetween", () => {
  it("falls on the start day each month, starting one month after the start", () => {
    expect(loanDueDatesBetween(d("2027-01-15"), 12, d("2027-01-01"), d("2027-03-31"))).toEqual(["2027-02-15", "2027-03-15"]);
  });
  it("a 31st becomes the last day of a shorter month", () => {
    expect(loanDueDatesBetween(d("2027-01-31"), 6, d("2027-02-01"), d("2027-04-30"))).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
  });
  it("stops at the end of the term", () => {
    expect(loanDueDatesBetween(d("2027-01-10"), 2, d("2027-01-01"), d("2027-12-31"))).toEqual(["2027-02-10", "2027-03-10"]);
  });
  it("crosses into the next year", () => {
    expect(loanDueDatesBetween(d("2026-11-20"), 6, d("2026-12-01"), d("2027-02-28"))).toEqual(["2026-12-20", "2027-01-20", "2027-02-20"]);
  });
});

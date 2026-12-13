import { daysBetween, interestFor, splitPayment, suggestedInstalment } from "./fin-loan-math";

describe("loan maths", () => {
  it("works out daily simple interest to the pesewa", () => {
    // 10,000.00 at 24% for 30 days = 10000 x 0.24 x 30/365 = 197.26
    expect(interestFor(1_000_000, 24, 30)).toBe(19_726);
    expect(interestFor(0, 24, 30)).toBe(0);
    expect(interestFor(1_000_000, 0, 30)).toBe(0);
    expect(interestFor(1_000_000, 24, 0)).toBe(0);
  });
  it("counts days across months and years", () => {
    expect(daysBetween("2026-12-01", "2027-01-01")).toBe(31);
    expect(daysBetween("2027-01-01", "2026-12-01")).toBe(0);
  });
  it("suggests a level instalment", () => {
    expect(suggestedInstalment(1_200_000, 0, 12)).toBe(100_000);
    // 12,000 at 24% over 12 months: about 1,134.72 a month
    expect(suggestedInstalment(1_200_000, 24, 12)).toBe(113_472);
  });
  it("pays interest first, then principal, and carries unpaid interest forward", () => {
    expect(splitPayment(50_000, 19_726, 1_000_000)).toEqual({ interest: 19_726, principal: 30_274, interestCarried: 0 });
    expect(splitPayment(10_000, 19_726, 1_000_000)).toEqual({ interest: 10_000, principal: 0, interestCarried: 9_726 });
  });
});

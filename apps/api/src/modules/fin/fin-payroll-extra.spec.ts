import { computePay, employerContributions } from "./fin-payroll-math";

// Round test figures, not Ghana's: yearly first 12,000 free then 10%; employee 5%, employer 10% on basic.
const RATES = { bands: [{ width: 12000, rate: 0 }, { width: null, rate: 10 }], employeePct: 5, employerPct: 10, base: "BASIC" as const };
const plain = { basic: 200_000, allowances: 50_000, overtime: 0, deductions: 10_000 };

describe("payroll with the optional rules", () => {
  it("is unchanged when none of the new fields or rules are used", () => {
    expect(computePay(plain, RATES)).toEqual({ gross: 250_000, ssnitEmployee: 10_000, ssnitEmployer: 20_000, paye: 14_000, net: 216_000 });
    expect(computePay({ ...plain, bonus: 0, nonTaxable: 0, pension: 0 }, { ...RATES, extra: {} })).toEqual(computePay(plain, RATES));
  });
  it("pays non-taxable allowances in full: they raise gross and net but not tax", () => {
    const r = computePay({ ...plain, nonTaxable: 30_000 }, RATES);
    expect(r.gross).toBe(280_000);
    expect(r.paye).toBe(14_000);
    expect(r.net).toBe(246_000);
  });
  it("taxes a bonus as ordinary pay unless a flat rate is entered", () => {
    // +1,000 a month of ordinary pay: tax on 2,400 + 1,000 = 3,400 x 12 = 40,800: (40,800 - 12,000) x 10% = 2,880 a year = 240 a month
    expect(computePay({ ...plain, bonus: 100_000 }, RATES).paye).toBe(24_000);
  });
  it("taxes a bonus at a flat rate up to its cap, and the excess as ordinary pay", () => {
    const rates = { ...RATES, extra: { bonusRatePercent: 5, bonusCapPctOfAnnualBasic: 15 } };
    // cap = 15% of yearly basic 24,000 = 3,600; a 1,000 bonus is fully inside: flat 5% = 50, ordinary tax unchanged (140)
    expect(computePay({ ...plain, bonus: 100_000 }, rates).paye).toBe(14_000 + 5_000);
    // a 5,000 bonus: 3,600 flat at 5% = 180; 1,400 excess is ordinary pay
    const big = computePay({ ...plain, bonus: 500_000 }, rates);
    const ordinaryOnly = computePay({ ...plain, bonus: 140_000 }, RATES);
    expect(big.paye).toBe(ordinaryOnly.paye + 18_000);
  });
  it("taxes overtime at flat rates for staff at or below the limit only", () => {
    const rates = { ...RATES, extra: { overtime: { qualifyingAnnualBasicMax: 30_000, withinPct: 5, withinCapPctOfMonthlyBasic: 50, abovePct: 10 } } };
    // basic 2,000: within cap = 1,000. Overtime 1,500 = 1,000 at 5% (50) + 500 at 10% (50) = 100
    expect(computePay({ ...plain, overtime: 150_000 }, rates).paye).toBe(14_000 + 10_000);
    // above the limit the overtime is ordinary pay
    const high = { ...rates, extra: { overtime: { ...rates.extra.overtime, qualifyingAnnualBasicMax: 20_000 } } };
    expect(computePay({ ...plain, overtime: 150_000 }, high).paye).toBe(computePay({ ...plain, overtime: 150_000 }, RATES).paye);
  });
  it("takes the employee's pension from pay, and lowers tax only up to the entered cap", () => {
    const noCap = computePay({ ...plain, pension: 20_000 }, RATES);
    expect(noCap.paye).toBe(14_000);
    expect(noCap.net).toBe(216_000 - 20_000);
    const capped = computePay({ ...plain, pension: 20_000 }, { ...RATES, extra: { pensionDeductibleMaxPctOfBasic: 5 } }); // cap 100.00 of 200.00 paid in
    expect(capped.paye).toBeLessThan(14_000);
    expect(capped.net).toBe(250_000 - 10_000 - capped.paye - 20_000 - 10_000);
  });
  it("applies the bonus limit across the year: earlier bonuses use it up", () => {
    const rates = { ...RATES, extra: { bonusRatePercent: 5, bonusCapPctOfAnnualBasic: 15 } };
    // yearly limit 3,600; 3,000 already given this year leaves 600 at the flat rate, the other 400 is ordinary pay
    const second = computePay({ ...plain, bonus: 100_000, bonusYtdBefore: 300_000 }, rates);
    const split = computePay({ ...plain, bonus: 40_000 }, RATES).paye + 3_000; // 400 ordinary + 5% of 600
    expect(second.paye).toBe(split);
    // once the limit is used up the whole bonus is ordinary pay
    expect(computePay({ ...plain, bonus: 100_000, bonusYtdBefore: 360_000 }, rates).paye).toBe(computePay({ ...plain, bonus: 100_000 }, RATES).paye);
    // set to apply to each payment on its own, earlier bonuses do not count
    const each = { ...RATES, extra: { bonusRatePercent: 5, bonusCapPctOfAnnualBasic: 15, bonusCapScope: "PAYMENT" as const } };
    expect(computePay({ ...plain, bonus: 100_000, bonusYtdBefore: 360_000 }, each).paye).toBe(computePay({ ...plain, bonus: 100_000 }, rates).paye);
  });
  it("works out any named employer contributions on basic or gross pay", () => {
    const rates = { ...RATES, extra: { employerContributions: [{ name: "Tier 3", pct: 5, base: "BASIC" as const }, { name: "Provident fund", pct: 2, base: "GROSS" as const }] } };
    // basic 2,000, allowances 500, a 300 tax-free allowance: gross for the rule excludes the tax-free part
    const r = employerContributions({ ...plain, nonTaxable: 30_000 }, rates);
    expect(r.detail).toEqual([{ name: "Tier 3", amount: 10_000 }, { name: "Provident fund", amount: 5_000 }]);
    expect(r.total).toBe(15_000);
    expect(employerContributions(plain, RATES)).toEqual({ total: 0, detail: [] });
    // it is an employer cost: the employee's pay does not change
    expect(computePay(plain, rates)).toEqual(computePay(plain, RATES));
  });
});

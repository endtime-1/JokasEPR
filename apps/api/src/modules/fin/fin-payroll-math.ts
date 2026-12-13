/** Pure payroll arithmetic, in whole pesewas. Rates are data (dated, edited by the accountant), never built in. */

/** A yearly tax band: `width` cedis taxed at `rate` percent. The last band has width null (everything above). */
export type PayBand = { width: number | null; rate: number };

/**
 * Optional rules the accountant switches on by entering them. Any rule left out is simply not applied:
 *  - bonus: taxed at a flat rate, up to a share of the person's yearly basic pay (the excess is taxed as normal pay);
 *  - overtime: for staff whose yearly basic pay is at or below a limit, overtime is taxed at one flat rate up to a share
 *    of the monthly basic pay and another flat rate above it;
 *  - pension: the employee's own pension contribution lowers taxable pay up to a share of basic pay;
 *  - employer contributions: any number of named contributions the employer pays on top of pay (a provident fund, a tier-3
 *    scheme, health cover...), each a share of basic or gross pay. They are an employer cost, not taken from the employee.
 * The bonus limit applies across the tax year (the calendar year) unless the rule is set to apply to each payment on its own.
 */
export type PayExtra = {
  bonusRatePercent?: number;
  bonusCapPctOfAnnualBasic?: number;
  pensionDeductibleMaxPctOfBasic?: number;
  bonusCapScope?: "YEAR" | "PAYMENT";
  employerContributions?: { name: string; pct: number; base: "BASIC" | "GROSS" }[];
  overtime?: { qualifyingAnnualBasicMax: number; withinPct: number; withinCapPctOfMonthlyBasic: number; abovePct: number };
};
export type PayRates = { bands: PayBand[]; employeePct: number; employerPct: number; base: "BASIC" | "GROSS"; extra?: PayExtra };
/** nonTaxable: allowances that count toward gross pay but are not taxed. pension: the employee's own contribution, taken from pay. */
export type PayInput = { basic: number; allowances: number; overtime: number; deductions: number; bonus?: number; nonTaxable?: number; pension?: number; bonusYtdBefore?: number };

const pct = (amount: number, percent: number) => Math.round((amount * Math.round(percent * 1000)) / 100_000);

/** Yearly tax on yearly taxable pay (both in pesewas). */
export function annualTax(taxable: number, bands: PayBand[]): number {
  let left = Math.max(0, taxable);
  let tax = 0;
  for (const b of bands) {
    if (left <= 0) break;
    const slice = b.width === null ? left : Math.min(left, Math.round(b.width * 100));
    tax += (slice * b.rate) / 100;
    left -= slice;
  }
  return Math.round(tax);
}

export function computePay(input: PayInput, rates: PayRates) {
  const bonus = input.bonus ?? 0;
  const nonTaxable = input.nonTaxable ?? 0;
  const pension = input.pension ?? 0;
  const extra = rates.extra ?? {};
  const gross = input.basic + input.allowances + input.overtime + bonus + nonTaxable;
  const base = rates.base === "GROSS" ? gross - nonTaxable : input.basic;
  const ssnitEmployee = pct(base, rates.employeePct);
  const ssnitEmployer = pct(base, rates.employerPct);

  // Bonus: the part inside the cap is taxed at the flat rate, the rest is ordinary pay.
  let flatTax = 0;
  let ordinaryBonus = bonus;
  if (bonus > 0 && extra.bonusRatePercent !== undefined) {
    const capTotal = extra.bonusCapPctOfAnnualBasic === undefined ? bonus : pct(input.basic * 12, extra.bonusCapPctOfAnnualBasic);
    // Across the year, bonuses already given earlier in the year have used up part of the limit.
    const cap = extra.bonusCapScope === "PAYMENT" || extra.bonusCapPctOfAnnualBasic === undefined ? capTotal : Math.max(0, capTotal - (input.bonusYtdBefore ?? 0));
    const flat = Math.min(bonus, cap);
    flatTax += pct(flat, extra.bonusRatePercent);
    ordinaryBonus = bonus - flat;
  }
  // Overtime: flat rates for staff on or below the limit, ordinary pay for everyone else.
  let ordinaryOvertime = input.overtime;
  const ot = extra.overtime;
  if (input.overtime > 0 && ot && input.basic * 12 <= Math.round(ot.qualifyingAnnualBasicMax * 100)) {
    const within = Math.min(input.overtime, pct(input.basic, ot.withinCapPctOfMonthlyBasic));
    flatTax += pct(within, ot.withinPct) + pct(input.overtime - within, ot.abovePct);
    ordinaryOvertime = 0;
  }
  // Pension: only what the accountant's cap allows is taken off before tax. With no cap entered, none is.
  const pensionRelief = extra.pensionDeductibleMaxPctOfBasic === undefined ? 0 : Math.min(pension, pct(input.basic, extra.pensionDeductibleMaxPctOfBasic));

  const taxable = Math.max(0, input.basic + input.allowances + ordinaryOvertime + ordinaryBonus - ssnitEmployee - pensionRelief);
  const paye = Math.round(annualTax(taxable * 12, rates.bands) / 12) + flatTax;
  const net = gross - ssnitEmployee - paye - pension - input.deductions;
  return { gross, ssnitEmployee, ssnitEmployer, paye, net };
}

/** What the employer pays on top of pay under the named contribution rules, in total and by name. Empty when none are set. */
export function employerContributions(input: PayInput, rates: PayRates): { total: number; detail: { name: string; amount: number }[] } {
  const list = rates.extra?.employerContributions ?? [];
  const gross = input.basic + input.allowances + input.overtime + (input.bonus ?? 0) + (input.nonTaxable ?? 0);
  const detail = list.map((c) => ({ name: c.name, amount: pct(c.base === "GROSS" ? gross - (input.nonTaxable ?? 0) : input.basic, c.pct) })).filter((d) => d.amount > 0);
  return { total: detail.reduce((n, d) => n + d.amount, 0), detail };
}

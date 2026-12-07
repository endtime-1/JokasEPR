/** Pure payroll arithmetic, in whole pesewas. Rates are data (dated, edited by the accountant), never built in. */

/** A yearly tax band: `width` cedis taxed at `rate` percent. The last band has width null (everything above). */
export type PayBand = { width: number | null; rate: number };
export type PayRates = { bands: PayBand[]; employeePct: number; employerPct: number; base: "BASIC" | "GROSS" };
export type PayInput = { basic: number; allowances: number; overtime: number; deductions: number };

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
  const gross = input.basic + input.allowances + input.overtime;
  const base = rates.base === "GROSS" ? gross : input.basic;
  const ssnitEmployee = pct(base, rates.employeePct);
  const ssnitEmployer = pct(base, rates.employerPct);
  const paye = Math.round(annualTax((gross - ssnitEmployee) * 12, rates.bands) / 12);
  const net = gross - ssnitEmployee - paye - input.deductions;
  return { gross, ssnitEmployee, ssnitEmployer, paye, net };
}

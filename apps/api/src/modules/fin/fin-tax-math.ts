import { BadRequestException } from "@nestjs/common";

/**
 * Tax arithmetic in whole pesewas. Rates are percentages with up to 4 decimals (15, 2.5, 0.25).
 * Rounding is half-up to the pesewa, applied per line, so a document's tax is the sum of its
 * lines' taxes and a posted entry can always be re-derived exactly.
 */

/** A rate such as "2.5000" or 15 as thousandths-of-a-percent (2500), exact. */
export function rateToBasisPoints(rate: number | string | { toString(): string }): number {
  const s = String(rate).trim();
  if (!/^\d+(\.\d{1,4})?$/.test(s)) throw new BadRequestException("A tax rate is a number between 0 and 100 with at most 4 decimals.");
  const [w, f = ""] = s.split(".");
  const bp = Number(w) * 10_000 + Number((f + "0000").slice(0, 4));
  if (bp > 1_000_000) throw new BadRequestException("A tax rate cannot be more than 100%.");
  return bp;
}

/** Tax added on top of a net amount: net x rate, half-up to the pesewa. */
export function taxOnNet(netPesewas: number, rate: number | string | { toString(): string }): number {
  const bp = rateToBasisPoints(rate);
  return mulDivHalfUp(netPesewas, bp, 1_000_000);
}

/** Splits a tax-inclusive gross into net and tax. tax = gross x rate / (100 + rate), half-up; net = gross - tax. */
export function splitGross(grossPesewas: number, rate: number | string | { toString(): string }): { net: number; tax: number } {
  const bp = rateToBasisPoints(rate);
  const tax = mulDivHalfUp(grossPesewas, bp, 1_000_000 + bp);
  return { net: grossPesewas - tax, tax };
}

/** (value x mul) / div rounded half away from zero, exact: BigInt, so large amounts cannot lose precision. */
export function mulDivHalfUp(value: number, mul: number, div: number): number {
  const num = BigInt(value) * BigInt(mul);
  const d = BigInt(div);
  const negative = num < 0n;
  const abs = negative ? -num : num;
  const q = (2n * abs + d) / (2n * d);
  return Number(negative ? -q : q);
}

/** The rate in force on a date: the latest row whose effectiveFrom is on or before it. */
export function rateOn<T extends { effectiveFrom: Date; ratePercent: { toString(): string } }>(rates: T[], date: Date): T | null {
  let best: T | null = null;
  for (const r of rates) {
    if (r.effectiveFrom.getTime() <= date.getTime() && (!best || r.effectiveFrom.getTime() > best.effectiveFrom.getTime())) best = r;
  }
  return best;
}

// ─── composite tax: a code made of parts (for example VAT plus NHIL plus GETFund) ───────────────

export type TaxPart = { name: string; ratePercent: string; onTop: boolean };

/**
 * The single percentage a composite code charges, in basis points of a percent (1/10000 %).
 * A part with onTop = true is worked out on the net amount PLUS the parts before it (VAT charged on top of the levies);
 * otherwise it is worked out on the net amount alone. Each part is rounded to 4 decimals of a percent.
 */
export function partContributions(parts: { ratePercent: number | string; onTop?: boolean }[]): number[] {
  let accumulated = 0;
  return parts.map((p) => {
    const rate = rateToBasisPoints(p.ratePercent);
    const share = p.onTop ? Math.round((rate * (1_000_000 + accumulated)) / 1_000_000) : rate;
    accumulated += share;
    return share;
  });
}

export function effectiveBasisPoints(parts: { ratePercent: number | string; onTop?: boolean }[]): number {
  return partContributions(parts).reduce((s, x) => s + x, 0);
}

/**
 * Splits a line's total tax across its parts in proportion to what each contributes, to the pesewa:
 * the pieces always add up to exactly the tax charged (the largest remainders take the odd pesewas).
 */
export function splitTaxByParts(taxPesewas: number, parts: { ratePercent: number | string; onTop?: boolean }[]): number[] {
  const weights = partContributions(parts);
  const total = weights.reduce((s, x) => s + x, 0);
  if (total === 0 || taxPesewas === 0) return parts.map(() => 0);
  const sign = taxPesewas < 0 ? -1 : 1;
  const abs = Math.abs(taxPesewas);
  const exact = weights.map((w) => (abs * w) / total);
  const floors = exact.map(Math.floor);
  let left = abs - floors.reduce((s, x) => s + x, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    floors[o.i] += 1;
    left -= 1;
  }
  return floors.map((x) => x * sign);
}

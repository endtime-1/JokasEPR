import { BadRequestException } from "@nestjs/common";

/**
 * Currency conversion in whole pesewas (the smallest unit), with no floating point:
 * a rate is held with 8 decimals and every conversion rounds half away from zero.
 */

const SCALE = 100_000_000n;

/** A rate as a whole number of 1e-8 units. Must be above zero, with at most 8 decimals. */
export function rateScaled(rate: string | number | { toString(): string }, label = "The exchange rate"): bigint {
  const s = String(rate).trim();
  if (!/^\d+(\.\d{1,8})?$/.test(s)) throw new BadRequestException(`${label} must be a number above zero with at most 8 decimals.`);
  const [whole, frac = ""] = s.split(".");
  const scaled = BigInt(whole) * SCALE + BigInt(frac.padEnd(8, "0"));
  if (scaled <= 0n) throw new BadRequestException(`${label} must be above zero.`);
  if (scaled > 1_000_000n * SCALE) throw new BadRequestException(`${label} is too large to be right.`);
  return scaled;
}

/** The rate as text with 8 decimals, ready to store. */
export function rateText(rate: string | number | { toString(): string }): string {
  const v = rateScaled(rate);
  const whole = v / SCALE;
  const frac = (v % SCALE).toString().padStart(8, "0");
  return `${whole}.${frac}`;
}

function divRound(n: bigint, d: bigint): bigint {
  const neg = n < 0n !== d < 0n;
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  const q = (a * 2n + b) / (b * 2n);
  return neg ? -q : q;
}

/** What an amount of a foreign currency is worth in the base currency. Both in pesewas. */
export function toBase(pesewas: number, rate: string | number | { toString(): string }): number {
  return Number(divRound(BigInt(pesewas) * rateScaled(rate), SCALE));
}

/** The rate that turns `foreign` into `base` (for showing what a bank's actual rate was). Null when foreign is zero. */
export function impliedRate(basePesewas: number, foreignPesewas: number): string | null {
  if (foreignPesewas <= 0 || basePesewas <= 0) return null;
  const v = divRound(BigInt(basePesewas) * SCALE, BigInt(foreignPesewas));
  const whole = v / SCALE;
  return `${whole}.${(v % SCALE).toString().padStart(8, "0")}`;
}

/**
 * The base-currency value still sitting in the books for part of a foreign-currency invoice or bill.
 * Paying part of it clears a proportional share; paying the last of it clears whatever is left, so nothing is ever stranded by rounding.
 */
export function carryingBase(doc: { total: number; baseTotal: number }, cleared: { foreign: number; base: number }, alloc: number): number {
  if (alloc <= 0) return 0;
  if (cleared.foreign + alloc >= doc.total) return doc.baseTotal - cleared.base;
  return Number(divRound(BigInt(alloc) * BigInt(doc.baseTotal), BigInt(doc.total)));
}

/** Base-currency value of the open balance of a document, at the rate it was booked (used by reports; legacy rows with no base total are in the base currency). */
export function openBalanceInBase(doc: { total: number; baseTotal: number; balanceDue: number }): number {
  if (doc.baseTotal <= 0 || doc.total <= 0) return doc.balanceDue;
  return Number(divRound(BigInt(doc.balanceDue) * BigInt(doc.baseTotal), BigInt(doc.total)));
}

/** Any part of a document's amount (its net, its tax, what is still owed) in the base currency, at the rate the document was booked. */
export function toBaseAmount(doc: { total: number; baseTotal: number }, amount: number): number {
  return openBalanceInBase({ total: doc.total, baseTotal: doc.baseTotal, balanceDue: amount });
}

/** Realised result of a receipt: positive is a gain. `received` is the base money in, `carrying` the receivable it cleared. */
export const receiptFx = (received: number, carrying: number) => received - carrying;
/** Realised result of a supplier payment: positive is a gain. `paid` is the base money out, `carrying` the payable it cleared. */
export const paymentFx = (paid: number, carrying: number) => carrying - paid;

/** Revaluing an open foreign receivable: positive means it is now worth more (a gain). */
export function revalueReceivable(foreignOpen: number, carrying: number, closingRate: string | number): number {
  return toBase(foreignOpen, closingRate) - carrying;
}
/** Revaluing an open foreign payable: positive means we owe less than we booked (a gain). */
export function revaluePayable(foreignOpen: number, carrying: number, closingRate: string | number): number {
  return carrying - toBase(foreignOpen, closingRate);
}

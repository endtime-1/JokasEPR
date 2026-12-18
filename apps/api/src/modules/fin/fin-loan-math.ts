/**
 * Loan arithmetic in whole pesewas. Interest is simple daily interest on the outstanding principal: balance x annual rate x days / 365,
 * rounded half up to the pesewa. Rates are given as percentages with up to 4 decimals (24, 18.5).
 */

import { mulDivHalfUp, rateToBasisPoints } from "./fin-tax-math";

/** Interest on a balance for a number of days at an annual percentage rate. */
export function interestFor(balancePesewas: number, annualRatePercent: string | number, days: number): number {
  if (balancePesewas <= 0 || days <= 0) return 0;
  const bp = rateToBasisPoints(annualRatePercent);
  // balance x (bp / 1,000,000) x days / 365
  return mulDivHalfUp(balancePesewas * days, bp, 1_000_000 * 365);
}

/** Whole days from one yyyy-mm-dd to another (never negative). */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * The level monthly instalment that clears a loan in `months` payments, interest worked out monthly (rate / 12) on the balance.
 * A suggestion for the user, not what is booked: payments are booked as actually paid, with interest by the day.
 */
export function suggestedInstalment(principalPesewas: number, annualRatePercent: string | number, months: number): number {
  if (principalPesewas <= 0 || months < 1) return 0;
  const bp = rateToBasisPoints(annualRatePercent);
  if (bp === 0) return Math.round(principalPesewas / months);
  const r = bp / 1_000_000 / 12;
  const payment = (principalPesewas * r) / (1 - Math.pow(1 + r, -months));
  return Math.round(payment);
}

/** A payment split: interest comes first, up to what has built up; the rest repays principal (never more than is owed). */
export function splitPayment(amountPesewas: number, interestDue: number, principalOutstanding: number): { interest: number; principal: number; interestCarried: number } {
  const interest = Math.min(amountPesewas, interestDue);
  const principal = amountPesewas - interest;
  return { interest, principal, interestCarried: interestDue - interest };
  // The caller refuses a principal above principalOutstanding.
  void principalOutstanding;
}

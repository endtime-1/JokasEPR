// Date arithmetic for the financial calendar. Days are plain UTC dates, so a day never slides by timezone.

const DAY_MS = 86_400_000;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const lastDayOf = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const within = (d: Date, from: Date, to: Date) => d.getTime() >= from.getTime() && d.getTime() <= to.getTime();

/** The last day of every month that falls between two days (inclusive). */
export function monthEndsBetween(from: Date, to: Date): string[] {
  const out: string[] = [];
  for (let y = from.getUTCFullYear(), m = from.getUTCMonth(); utc(y, m, 1).getTime() <= to.getTime(); m += 1) {
    if (m > 11) { y += 1; m = 0; }
    const end = utc(y, m, lastDayOf(y, m));
    if (within(end, from, to)) out.push(isoDay(end));
  }
  return out;
}

/** The last day of the financial year (the day before the next one starts), when it falls in the range. */
export function yearEndsBetween(from: Date, to: Date, startMonth: number, startDay: number): string[] {
  const out: string[] = [];
  for (let y = from.getUTCFullYear() - 1; y <= to.getUTCFullYear() + 1; y += 1) {
    const day = Math.min(startDay, lastDayOf(y, startMonth - 1));
    const end = new Date(utc(y, startMonth - 1, day).getTime() - DAY_MS);
    if (within(end, from, to)) out.push(isoDay(end));
  }
  return out;
}

/**
 * Instalment days for a loan: the same day of the month as the loan started (a 31st becomes the month's last day),
 * for each month of the term, that fall in the range. The first instalment is one month after the start.
 */
export function loanDueDatesBetween(start: Date, termMonths: number, from: Date, to: Date): string[] {
  const out: string[] = [];
  for (let k = 1; k <= termMonths; k += 1) {
    const y = start.getUTCFullYear() + Math.floor((start.getUTCMonth() + k) / 12);
    const m = (start.getUTCMonth() + k) % 12;
    const due = utc(y, m, Math.min(start.getUTCDate(), lastDayOf(y, m)));
    if (due.getTime() > to.getTime()) break;
    if (due.getTime() >= from.getTime()) out.push(isoDay(due));
  }
  return out;
}

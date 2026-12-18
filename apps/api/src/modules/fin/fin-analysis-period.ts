import { BadRequestException } from "@nestjs/common";
import { dayString, parseDay } from "./fin-ledger.service";

const DAY_MS = 86_400_000;
const MAX_MONTHS = 60;

export type PeriodQuery = { from?: string; to?: string; months?: unknown };
export type Period = {
  from: Date;
  to: Date;
  /** The same number of days immediately before `from`, for "compared with the period before". */
  previousFrom: Date;
  previousTo: Date;
  /** Calendar months touched by the period, oldest first, as "YYYY-MM". At most the last 60. */
  keys: string[];
  days: number;
  /** True when the owner picked the dates; false when it came from a number of months. */
  custom: boolean;
};

const monthKey = (d: Date) => d.toISOString().slice(0, 7);

export function clampMonthsCount(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(36, Math.max(1, Math.round(n))) : 12;
}

/**
 * The period an analysis covers: either an exact From and To chosen by the owner, or "the last N months" ending with the current one.
 * A period may end in the past or today, may not start after it ends, and may span at most five years.
 */
export function resolvePeriod(q: PeriodQuery | undefined, now = new Date()): Period {
  const today = parseDay(now);
  let from: Date;
  let to: Date;
  let custom = false;
  if (q?.from || q?.to) {
    custom = true;
    to = q.to ? parseDay(q.to) : today;
    from = q.from ? parseDay(q.from) : new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 11, 1));
    if (from.getTime() > to.getTime()) throw new BadRequestException("The start date is after the end date.");
    if ((to.getTime() - from.getTime()) / DAY_MS > 366 * 5) throw new BadRequestException("Choose a period of at most five years.");
  } else {
    const months = clampMonthsCount(q?.months);
    to = today;
    from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (months - 1), 1));
  }
  const days = Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;
  const previousTo = new Date(from.getTime() - DAY_MS);
  const previousFrom = new Date(previousTo.getTime() - (days - 1) * DAY_MS);
  const keys: string[] = [];
  let cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  while (cursor.getTime() <= to.getTime()) {
    keys.push(monthKey(cursor));
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  return { from, to, previousFrom, previousTo, keys: keys.slice(-MAX_MONTHS), days, custom };
}

export const inPeriod = (d: Date, from: Date, to: Date) => d.getTime() >= from.getTime() && d.getTime() <= to.getTime();
export const periodLabel = (p: Period) => `${dayString(p.from)} to ${dayString(p.to)}`;

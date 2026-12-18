// The financial calendar's arithmetic: which days to show, what the events add up to, how cash moves day by day.
// No React in here, so it can be checked on its own.

export type Kind = "invoice-due" | "bill-due" | "invoice-recurring" | "bill-recurring" | "promise" | "payroll" | "loan" | "po-expected" | "quote-expiry" | "month-end" | "year-end";
export type CalEvent = { date: string; kind: Kind; title: string; sub: string; amount: string | null; direction: "in" | "out" | null; overdue: boolean; href: string };
export type Day = { date: string; day: number; inMonth: boolean; weekend: boolean };

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
export const addDaysTo = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

const dayOf = (d: Date, month: number): Day => ({ date: ymd(d), day: d.getDate(), inMonth: d.getMonth() === month, weekend: d.getDay() === 0 || d.getDay() === 6 });

/** Monday on or before the date. */
export function mondayOf(d: Date): Date {
  return addDaysTo(d, -((d.getDay() + 6) % 7));
}

/** The weeks of a month, Monday to Sunday, padded with the neighbouring months' days. */
export function monthGrid(year: number, month: number): Day[] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7;
  const count = new Date(year, month + 1, 0).getDate();
  const total = Math.ceil((lead + count) / 7) * 7;
  return Array.from({ length: total }, (_, i) => dayOf(new Date(year, month, 1 - lead + i), month));
}

/** The seven days (Monday to Sunday) of the week that holds the date. */
export function weekDays(anchor: Date): Day[] {
  const start = mondayOf(anchor);
  return Array.from({ length: 7 }, (_, i) => dayOf(addDaysTo(start, i), anchor.getMonth()));
}

const pesewas = (e: CalEvent) => Math.round(Number(e.amount ?? 0) * 100);
/** Money an event brings in (+) or takes out (-), in pesewas; 0 for events with no amount of their own. */
export const signed = (e: CalEvent) => (e.direction === "in" ? pesewas(e) : e.direction === "out" ? -pesewas(e) : 0);

export function summarise(events: CalEvent[]) {
  let moneyIn = 0;
  let moneyOut = 0;
  let overdueIn = 0;
  let overdueOut = 0;
  let overdueCount = 0;
  for (const e of events) {
    const p = pesewas(e);
    if (e.direction === "in") moneyIn += p;
    if (e.direction === "out") moneyOut += p;
    if (e.overdue) {
      overdueCount += 1;
      if (e.direction === "in") overdueIn += p;
      if (e.direction === "out") overdueOut += p;
    }
  }
  return { moneyIn: moneyIn / 100, moneyOut: moneyOut / 100, net: (moneyIn - moneyOut) / 100, overdueCount, overdueIn: overdueIn / 100, overdueOut: overdueOut / 100 };
}

/** For each day: money in, money out, and the running total of both so far. Shows how cash would move if everything is paid on its day. */
export function cashOutlook(days: { date: string }[], events: CalEvent[]) {
  const by = new Map<string, { inn: number; out: number }>();
  for (const e of events) {
    if (!e.direction || !e.amount) continue;
    const row = by.get(e.date) ?? { inn: 0, out: 0 };
    if (e.direction === "in") row.inn += pesewas(e);
    else row.out += pesewas(e);
    by.set(e.date, row);
  }
  let running = 0;
  return days.map((d) => {
    const row = by.get(d.date) ?? { inn: 0, out: 0 };
    running += row.inn - row.out;
    return { date: d.date, inn: row.inn / 100, out: row.out / 100, running: running / 100 };
  });
}

export function groupByDate(events: CalEvent[]): [string, CalEvent[]][] {
  const m = new Map<string, CalEvent[]>();
  for (const e of events) m.set(e.date, [...(m.get(e.date) ?? []), e]);
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

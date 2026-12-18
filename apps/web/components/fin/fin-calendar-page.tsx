"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarDays, ChevronLeft, ChevronRight, ListTodo, Rows3 } from "lucide-react";
import { Spinner } from "../ui";
import { amount, errMsg, finGet } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import { CalEvent, Day, Kind, addDaysTo, cashOutlook, groupByDate, monthGrid, parseYmd, signed, summarise, weekDays, ymd } from "./fin-calendar-model";
import { currencyCode } from "../../lib/money";

type Data = { from: string; to: string; today: string; currency: string; events: CalEvent[]; totals: { dueIn: string; dueOut: string; overdue: number } };
type View = "month" | "week" | "agenda";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_MONTHS = MONTHS.map((m) => m.slice(0, 3));
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const AGENDA_DAYS = 30;

// Each kind has a colour for its dot and for the bar on the left of its label.
const KINDS: Record<Kind, { label: string; dot: string; bar: string }> = {
  "invoice-due": { label: "Receivable due", dot: "bg-emerald-500", bar: "border-emerald-500" },
  "bill-due": { label: "Payable due", dot: "bg-red-500", bar: "border-red-500" },
  payroll: { label: "Pay day", dot: "bg-indigo-500", bar: "border-indigo-500" },
  loan: { label: "Loan instalment", dot: "bg-orange-500", bar: "border-orange-500" },
  "invoice-recurring": { label: "Recurring invoice", dot: "bg-sky-500", bar: "border-sky-500" },
  "bill-recurring": { label: "Recurring bill", dot: "bg-amber-500", bar: "border-amber-500" },
  promise: { label: "Promise to pay", dot: "bg-violet-500", bar: "border-violet-500" },
  "po-expected": { label: "Delivery expected", dot: "bg-teal-500", bar: "border-teal-500" },
  "quote-expiry": { label: "Quote expires", dot: "bg-pink-500", bar: "border-pink-500" },
  "month-end": { label: "Month-end", dot: "bg-slate-400", bar: "border-slate-400" },
  "year-end": { label: "Year-end", dot: "bg-slate-700", bar: "border-slate-700" }
};
const KIND_ORDER = Object.keys(KINDS) as Kind[];

// "Ada Farms: invoice INV-0012" -> "Ada Farms": the name is what you scan for; the rest is in the panel and the tooltip.
const shortTitle = (title: string) => (title.includes(":") ? title.slice(0, title.indexOf(":")) : title);
// Keep a document number such as INV-0012 in one piece when a title wraps onto two lines.
const keepTogether = (text: string) => text.replace(/([A-Za-z])-(\d)/g, "$1\u2011$2");
const whole = (n: number) => Math.round(n).toLocaleString("en-GH");

const niceDay = (s: string) => {
  const d = parseYmd(s);
  return `${WEEKDAYS[(d.getDay() + 6) % 7]} ${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}`;
};

export function FinCalendarPage() {
  useFinHeader("Financial calendar", "What is due and when: money in and out, pay days, loans, deliveries and period ends");
  const [view, setView] = useState<View>("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<Kind>>(new Set());
  const latest = useRef("");

  // The days on screen, and so the days to ask the server about.
  const days: Day[] = useMemo(() => {
    if (view === "month") return monthGrid(anchor.getFullYear(), anchor.getMonth());
    if (view === "week") return weekDays(anchor);
    return Array.from({ length: AGENDA_DAYS }, (_, i) => {
      const d = addDaysTo(anchor, i);
      return { date: ymd(d), day: d.getDate(), inMonth: true, weekend: d.getDay() === 0 || d.getDay() === 6 };
    });
  }, [view, anchor]);
  const from = days[0]!.date;
  const to = days[days.length - 1]!.date;

  useEffect(() => {
    const key = `${from}|${to}`;
    latest.current = key;
    setError("");
    finGet<Data>(`/calendar?from=${from}&to=${to}`)
      .then((r) => { if (latest.current === key) setData(r.data); })
      .catch((e) => { if (latest.current === key) setError(errMsg(e, "Could not load the calendar.")); });
  }, [from, to]);

  const loading = !data || data.from !== from || data.to !== to;
  const cur = data?.currency ?? currencyCode();
  const today = data?.today ?? ymd(new Date());
  const all = data && !loading ? data.events : [];
  const shown = useMemo(() => all.filter((e) => !hidden.has(e.kind)), [all, hidden]);
  const byDate = useMemo(() => new Map(groupByDate(shown)), [shown]);

  // What the headline numbers cover: the month on screen, the week on screen, or the whole list.
  const inPeriod = useMemo(
    () => (view === "month" ? shown.filter((e) => e.date.startsWith(`${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, "0")}`)) : shown),
    [shown, view, anchor]
  );
  const totals = useMemo(() => summarise(inPeriod), [inPeriod]);
  const outlook = useMemo(() => cashOutlook(days.filter((d) => view !== "month" || d.inMonth), inPeriod), [days, inPeriod, view]);
  const counts = useMemo(() => {
    const c = new Map<Kind, number>();
    for (const e of all) c.set(e.kind, (c.get(e.kind) ?? 0) + 1);
    return c;
  }, [all]);
  const comingUp = useMemo(() => shown.filter((e) => e.date >= today && e.date <= ymd(addDaysTo(parseYmd(today), 7))), [shown, today]);

  function step(by: number) {
    setPicked(null);
    setAnchor((a) => (view === "month" ? new Date(a.getFullYear(), a.getMonth() + by, 1) : addDaysTo(a, by * (view === "week" ? 7 : AGENDA_DAYS))));
  }
  function toggle(kind: Kind) {
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  }

  const title =
    view === "month"
      ? `${MONTHS[anchor.getMonth()]} ${anchor.getFullYear()}`
      : view === "week"
        ? `${niceDay(from)} – ${niceDay(to)} ${parseYmd(to).getFullYear()}`
        : `Next ${AGENDA_DAYS} days from ${niceDay(from)}`;

  const dayEvents = picked ? byDate.get(picked) ?? [] : [];

  return (
    <FinGuard permission="fin.dashboard.view">
      <div className="grid gap-5">
        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button className="app-button-secondary" onClick={() => step(-1)} aria-label="Previous"><ChevronLeft className="h-4 w-4" aria-hidden /></button>
          <h2 className="min-w-48 px-1 text-center text-lg font-bold text-ink" aria-live="polite">{title}</h2>
          <button className="app-button-secondary" onClick={() => step(1)} aria-label="Next"><ChevronRight className="h-4 w-4" aria-hidden /></button>
          <button className="app-button-secondary" onClick={() => { setAnchor(new Date()); setPicked(null); }}>Today</button>
          <label className="ml-1 flex items-center gap-1.5 text-xs text-muted">
            <span className="sr-only sm:not-sr-only">Go to</span>
            <input type="date" className="app-control h-9 py-0 text-sm" aria-label="Go to a date" onChange={(e) => { if (e.target.value) { setAnchor(parseYmd(e.target.value)); setPicked(null); } }} />
          </label>
          {loading && !error && <Spinner />}
          <div role="group" aria-label="View" className="ml-auto inline-flex overflow-hidden rounded-lg border border-line text-sm font-semibold">
            {([["month", "Month", CalendarDays], ["week", "Week", Rows3], ["agenda", "List", ListTodo]] as const).map(([v, label, Icon]) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => { setView(v); setPicked(null); }}
                className={`flex items-center gap-1.5 px-3 py-2 transition ${view === v ? "bg-brand text-white" : "bg-surface text-ink/70 hover:bg-field"}`}>
                <Icon className="h-4 w-4" aria-hidden />{label}
              </button>
            ))}
          </div>
        </div>

        {error && <ErrorNote message={error} />}

        {/* Headline numbers */}
        <section aria-label="Summary" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="app-card p-4"><p className="text-sm text-muted">Money coming in</p><p className="mt-1 text-2xl font-bold tabular-nums text-emerald-700">{cur} {amount(totals.moneyIn)}</p><p className="mt-1 text-xs text-muted">Customers who owe you, falling due</p></div>
          <div className="app-card p-4"><p className="text-sm text-muted">Money going out</p><p className="mt-1 text-2xl font-bold tabular-nums text-red-700">{cur} {amount(totals.moneyOut)}</p><p className="mt-1 text-xs text-muted">Supplier bills, payroll and loans</p></div>
          <div className="app-card p-4"><p className="text-sm text-muted">Net, if all paid on time</p><p className={`mt-1 text-2xl font-bold tabular-nums ${totals.net < 0 ? "text-red-700" : "text-ink"}`}>{totals.net < 0 ? "-" : ""}{cur} {amount(Math.abs(totals.net))}</p><p className="mt-1 text-xs text-muted">{totals.net < 0 ? "More goes out than comes in" : "More comes in than goes out"}</p></div>
          <div className={`app-card p-4 ${totals.overdueCount > 0 ? "ring-1 ring-red-300" : ""}`}><p className="text-sm text-muted">Past due</p><p className="mt-1 text-2xl font-bold tabular-nums">{totals.overdueCount}</p><p className="mt-1 text-xs text-muted">{totals.overdueCount === 0 ? "Nothing is late" : `${cur} ${amount(totals.overdueIn)} to collect, ${cur} ${amount(totals.overdueOut)} to pay`}</p></div>
        </section>

        {/* Filters: also the key to the colours */}
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show these kinds">
          {KIND_ORDER.filter((k) => counts.has(k) || hidden.has(k)).map((k) => (
            <button key={k} type="button" onClick={() => toggle(k)} aria-pressed={!hidden.has(k)}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${hidden.has(k) ? "border-line bg-field text-muted line-through" : "border-line bg-surface text-ink hover:bg-field"}`}>
              <span className={`h-2.5 w-2.5 rounded-full ${KINDS[k].dot} ${hidden.has(k) ? "opacity-40" : ""}`} aria-hidden />
              {KINDS[k].label}<span className="text-muted">{counts.get(k) ?? 0}</span>
            </button>
          ))}
          {!loading && counts.size === 0 && <p className="text-sm text-muted">Nothing is scheduled in this period.</p>}
        </div>

        <div className={`grid items-start gap-5 ${view === "agenda" ? "" : "xl:grid-cols-[minmax(0,1fr)_340px]"}`}>
          <div className="grid gap-5">
            {view === "month" && <MonthGrid days={days} byDate={byDate} today={today} picked={picked} onPick={(d) => setPicked(picked === d ? null : d)} />}
            {view === "week" && <WeekColumns days={days} byDate={byDate} today={today} cur={cur} />}
            {view === "agenda" && <Agenda events={shown} today={today} cur={cur} loading={loading} />}
            {view !== "agenda" && outlook.some((o) => o.inn > 0 || o.out > 0) && <CashChart points={outlook} cur={cur} today={today} />}
          </div>

          {/* Side panel: the list view already is the list, so it has none */}
          {view !== "agenda" && <aside className="app-card p-5 xl:sticky xl:top-4" aria-label="Details">
            {picked ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-base font-bold text-ink">{niceDay(picked)}{picked === today ? " · today" : ""}</h2>
                  <button className="text-sm font-semibold text-brand underline" onClick={() => setPicked(null)}>Close</button>
                </div>
                {dayEvents.length === 0 ? <p className="mt-3 text-sm text-muted">Nothing falls due on this day.</p> : <EventList events={dayEvents} cur={cur} />}
              </>
            ) : (
              <>
                <h2 className="text-base font-bold text-ink">Coming up</h2>
                <p className="text-xs text-muted">The next seven days. Click a day on the calendar to see just that day.</p>
                {comingUp.length === 0 ? <p className="mt-3 text-sm text-muted">{loading ? "Loading…" : "Nothing in the next seven days, in what is on screen."}</p> : (
                  <div className="mt-2 grid gap-3">
                    {groupByDate(comingUp).map(([date, list]) => (
                      <div key={date}>
                        <p className="border-b border-line pb-1 text-xs font-semibold uppercase tracking-wide text-muted">{niceDay(date)}{date === today ? " · today" : ""}</p>
                        <EventList events={list} cur={cur} />
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </aside>}
        </div>
      </div>
    </FinGuard>
  );
}

function Money({ e, cur }: { e: CalEvent; cur: string }) {
  if (!e.amount) return null;
  return <span className={`shrink-0 text-sm font-semibold tabular-nums ${e.direction === "out" ? "text-red-700" : "text-emerald-700"}`}>{e.direction === "out" ? "-" : ""}{cur} {amount(Number(e.amount))}</span>;
}

function EventList({ events, cur }: { events: CalEvent[]; cur: string }) {
  return (
    <ul className="divide-y divide-line">
      {events.map((e, i) => (
        <li key={`${e.kind}-${i}`}>
          <Link href={e.href} className="flex items-center gap-3 py-2.5 hover:text-brandDark">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${KINDS[e.kind].dot}`} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 text-sm font-semibold text-ink">{keepTogether(e.title)}</span>
              <span className="line-clamp-2 text-xs text-muted">{e.sub}{e.overdue ? <span className="font-semibold text-red-700"> · past due</span> : ""}</span>
            </span>
            <Money e={e} cur={cur} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

const MAX_CHIPS = 3;

function MonthGrid({ days, byDate, today, picked, onPick }: { days: Day[]; byDate: Map<string, CalEvent[]>; today: string; picked: string | null; onPick: (date: string) => void }) {
  return (
    <section className="app-card p-3 sm:p-4" aria-label="Calendar">
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-line bg-line text-sm">
        {WEEKDAYS.map((w, i) => <div key={w} className={`px-2 py-1.5 text-center text-xs font-semibold text-muted ${i > 4 ? "bg-field/70" : "bg-field"}`}>{w}</div>)}
        {days.map((d) => {
          const ev = byDate.get(d.date) ?? [];
          const isToday = d.date === today;
          const money = ev.reduce((n, e) => n + signed(e), 0) / 100;
          const late = ev.some((e) => e.overdue);
          return (
            <button key={d.date} type="button" onClick={() => onPick(d.date)} aria-pressed={picked === d.date} aria-label={`${niceDay(d.date)}, ${ev.length} item${ev.length === 1 ? "" : "s"}${late ? ", some past due" : ""}`}
              className={`flex min-h-[5.5rem] flex-col items-stretch gap-1 p-1.5 text-left transition hover:bg-field md:min-h-[7.5rem] ${d.weekend ? "bg-field/50" : "bg-surface"} ${d.inMonth ? "" : "opacity-45"} ${picked === d.date ? "ring-2 ring-inset ring-brand" : ""}`}>
              <span className="flex items-center justify-between">
                <span className={`grid h-6 min-w-6 place-items-center rounded-full px-1 text-xs font-semibold ${isToday ? "bg-brand text-white" : "text-ink"}`}>{d.day}</span>
                {late && <span className="h-2 w-2 rounded-full bg-red-600" title="Something here is past due" aria-hidden />}
              </span>
              {/* small screens: dots only. wide screens: readable labels */}
              <span className="flex flex-wrap gap-0.5 md:hidden">{ev.slice(0, 8).map((e, i) => <span key={i} className={`h-2 w-2 rounded-full ${KINDS[e.kind].dot}`} aria-hidden />)}</span>
              <span className="hidden min-w-0 flex-col gap-0.5 md:flex">
                {ev.slice(0, MAX_CHIPS).map((e, i) => (
                  <span key={i} className={`flex items-center justify-between gap-1 rounded-sm border-l-[3px] bg-field/80 px-1 py-px text-[11px] leading-tight text-ink ${KINDS[e.kind].bar} ${e.overdue ? "font-semibold text-red-700" : ""}`} title={`${e.title} · ${e.sub}${e.amount ? ` · ${amount(Number(e.amount))}` : ""}`}>
                    <span className="truncate">{shortTitle(e.title)}</span>
                    {e.amount && <span className={`shrink-0 tabular-nums ${e.direction === "out" ? "text-red-700" : "text-emerald-700"}`}>{e.direction === "out" ? "-" : ""}{whole(Number(e.amount))}</span>}
                  </span>
                ))}
                {ev.length > MAX_CHIPS && <span className="px-1 text-[11px] font-semibold text-muted">+{ev.length - MAX_CHIPS} more</span>}
                {ev.filter((e) => e.amount).length > 1 && <span className={`px-1 text-[11px] font-semibold tabular-nums ${money < 0 ? "text-red-700" : "text-emerald-700"}`} title="Net of the day">= {money < 0 ? "-" : ""}{whole(Math.abs(money))}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function WeekColumns({ days, byDate, today, cur }: { days: Day[]; byDate: Map<string, CalEvent[]>; today: string; cur: string }) {
  return (
    <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-7" aria-label="Week">
      {days.map((d) => {
        const ev = byDate.get(d.date) ?? [];
        return (
          <div key={d.date} className={`app-card min-h-40 p-3 ${d.weekend ? "bg-field/50" : ""} ${d.date === today ? "ring-2 ring-brand" : ""}`}>
            <p className={`text-xs font-semibold uppercase tracking-wide ${d.date === today ? "text-brand" : "text-muted"}`}>{niceDay(d.date)}{d.date === today ? " · today" : ""}</p>
            {ev.length === 0 ? <p className="mt-2 text-xs text-muted">Nothing due</p> : (
              <ul className="mt-2 grid gap-1.5">
                {ev.map((e, i) => (
                  <li key={i}>
                    <Link href={e.href} className={`block rounded-md border-l-[3px] bg-field/70 px-2 py-1.5 hover:bg-field ${KINDS[e.kind].bar}`}>
                      <span className={`block text-xs font-semibold ${e.overdue ? "text-red-700" : "text-ink"}`}>{e.title}</span>
                      <span className="block text-[11px] text-muted">{e.sub}</span>
                      {e.amount && <span className={`block text-xs font-semibold tabular-nums ${e.direction === "out" ? "text-red-700" : "text-emerald-700"}`}>{e.direction === "out" ? "-" : ""}{cur} {amount(Number(e.amount))}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}

function Agenda({ events, today, cur, loading }: { events: CalEvent[]; today: string; cur: string; loading: boolean }) {
  const groups = groupByDate(events);
  return (
    <section className="app-card p-5" aria-label="List of what is due">
      {groups.length === 0 ? <p className="text-sm text-muted">{loading ? "Loading…" : "Nothing falls due in this period."}</p> : (
        <div className="grid gap-4">
          {groups.map(([date, list]) => (
            <div key={date}>
              <p className="border-b border-line pb-1 text-xs font-semibold uppercase tracking-wide text-muted">{niceDay(date)}{date === today ? " · today" : ""}</p>
              <EventList events={list} cur={cur} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Bars up for money in, bars down for money out, and a line for the running total: how cash would move if everything is paid on its day. */
function CashChart({ points, cur, today }: { points: { date: string; inn: number; out: number; running: number }[]; cur: string; today: string }) {
  const W = 640;
  const H = 150;
  const mid = H / 2;
  const peak = Math.max(1, ...points.map((p) => Math.max(p.inn, p.out, Math.abs(p.running))));
  const scale = (mid - 14) / peak;
  const step = W / points.length;
  const x = (i: number) => i * step + step / 2;
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${(mid - p.running * scale).toFixed(1)}`).join(" ");
  const lowest = points.reduce((a, b) => (b.running < a.running ? b : a), points[0]!);
  const end = points[points.length - 1]!;
  return (
    <section className="app-card p-4" aria-label="Cash outlook">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-bold text-ink">Cash outlook</h2>
        <p className="text-xs text-muted">
          Lowest point: <b className={lowest.running < 0 ? "text-red-700" : "text-ink"}>{lowest.running < 0 ? "-" : ""}{cur} {amount(Math.abs(lowest.running))}</b> on {niceDay(lowest.date)} · End: <b className={end.running < 0 ? "text-red-700" : "text-ink"}>{end.running < 0 ? "-" : ""}{cur} {amount(Math.abs(end.running))}</b>
        </p>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 h-auto w-full" role="img" aria-label={`Money due day by day. Running total ends at ${end.running < 0 ? "minus " : ""}${amount(Math.abs(end.running))} ${cur}; lowest ${amount(Math.abs(lowest.running))} on ${lowest.date}.`}>
        <line x1="0" x2={W} y1={mid} y2={mid} className="stroke-line" strokeWidth="1" />
        {points.map((p, i) => (
          <g key={p.date}>
            <title>{`${niceDay(p.date)}: in ${amount(p.inn)}, out ${amount(p.out)}, running ${amount(p.running)}`}</title>
            {p.inn > 0 && <rect x={x(i) - step * 0.32} y={mid - p.inn * scale} width={step * 0.64} height={p.inn * scale} rx="1.5" className="fill-emerald-500/80" />}
            {p.out > 0 && <rect x={x(i) - step * 0.32} y={mid} width={step * 0.64} height={p.out * scale} rx="1.5" className="fill-red-500/80" />}
          </g>
        ))}
        {points.some((p) => p.date === today) && <line x1={x(points.findIndex((p) => p.date === today))} x2={x(points.findIndex((p) => p.date === today))} y1="4" y2={H - 4} className="stroke-brand" strokeWidth="1.25" strokeDasharray="3 3"><title>Today</title></line>}
        <path d={line} fill="none" className="stroke-ink" strokeWidth="1.75" strokeLinejoin="round" />
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-muted"><span>{niceDay(points[0]!.date)}</span><span className="flex gap-3"><span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-500" aria-hidden />In</span><span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-red-500" aria-hidden />Out</span><span className="flex items-center gap-1"><span className="h-0.5 w-3 bg-ink" aria-hidden />Running total</span><span className="flex items-center gap-1"><span className="h-3 w-0 border-l border-dashed border-brand" aria-hidden />Today</span></span><span>{niceDay(end.date)}</span></div>
    </section>
  );
}

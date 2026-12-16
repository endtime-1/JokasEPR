"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Spinner } from "../ui";
import { amount, errMsg, finGet } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type Kind = "invoice-due" | "bill-due" | "invoice-recurring" | "bill-recurring" | "promise";
type Event = { date: string; kind: Kind; title: string; sub: string; amount: string | null; direction: "in" | "out" | null; overdue: boolean; href: string };
type Data = { from: string; to: string; today: string; currency: string; events: Event[]; totals: { dueIn: string; dueOut: string; overdue: number } };

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const DOT: Record<Kind, string> = {
  "invoice-due": "bg-emerald-500",
  "bill-due": "bg-red-500",
  "invoice-recurring": "bg-sky-500",
  "bill-recurring": "bg-amber-500",
  promise: "bg-violet-500"
};
const LEGEND: { kind: Kind; label: string }[] = [
  { kind: "invoice-due", label: "Receivable due" },
  { kind: "bill-due", label: "Payable due" },
  { kind: "invoice-recurring", label: "Recurring invoice" },
  { kind: "bill-recurring", label: "Recurring bill" },
  { kind: "promise", label: "Promise to pay" }
];

export function FinCalendarPage() {
  useFinHeader("Financial calendar", "Receivables and payables falling due, recurring documents and promises to pay");
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string | null>(null);

  // The grid starts on the Monday on or before the 1st and ends on the Sunday on or after the last day.
  const days = useMemo(() => {
    const first = new Date(year, month, 1);
    const lead = (first.getDay() + 6) % 7;
    const count = new Date(year, month + 1, 0).getDate();
    const total = Math.ceil((lead + count) / 7) * 7;
    return Array.from({ length: total }, (_, i) => {
      const d = new Date(year, month, 1 - lead + i);
      return { date: ymd(d.getFullYear(), d.getMonth(), d.getDate()), day: d.getDate(), inMonth: d.getMonth() === month };
    });
  }, [year, month]);

  useEffect(() => {
    setData(null); setError("");
    finGet<Data>(`/calendar?from=${days[0].date}&to=${days[days.length - 1].date}`)
      .then((r) => setData(r.data))
      .catch((e) => setError(errMsg(e, "Could not load the calendar.")));
  }, [days]);

  const byDate = useMemo(() => {
    const m = new Map<string, Event[]>();
    for (const e of data?.events ?? []) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    return m;
  }, [data]);

  function step(by: number) {
    const d = new Date(year, month + by, 1);
    setYear(d.getFullYear()); setMonth(d.getMonth()); setPicked(null);
  }
  function goToday() { setYear(now.getFullYear()); setMonth(now.getMonth()); setPicked(null); }

  const inMonth = (data?.events ?? []).filter((e) => e.date.startsWith(`${year}-${pad(month + 1)}`));
  const agenda = picked ? byDate.get(picked) ?? [] : inMonth;
  const agendaDates = [...new Set(agenda.map((e) => e.date))];
  const cur = data?.currency ?? "GHS";
  const monthIn = inMonth.filter((e) => e.direction === "in").reduce((n, e) => n + Number(e.amount ?? 0), 0);
  const monthOut = inMonth.filter((e) => e.direction === "out").reduce((n, e) => n + Number(e.amount ?? 0), 0);

  return (
    <FinGuard permission="fin.dashboard.view">
      <div className="grid gap-5">
        <div className="flex flex-wrap items-center gap-3">
          <button className="app-button-secondary" onClick={() => step(-1)} aria-label="Previous month"><ChevronLeft className="h-4 w-4" aria-hidden /></button>
          <h2 className="min-w-44 text-center text-lg font-bold text-ink">{MONTHS[month]} {year}</h2>
          <button className="app-button-secondary" onClick={() => step(1)} aria-label="Next month"><ChevronRight className="h-4 w-4" aria-hidden /></button>
          <button className="app-button-secondary" onClick={goToday}>Today</button>
          {!data && !error && <Spinner />}
        </div>

        {error && <ErrorNote message={error} />}

        <section aria-label="Month summary" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="app-card p-4"><p className="text-sm text-muted">Receivables due this month</p><p className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">{cur} {amount(monthIn)}</p></div>
          <div className="app-card p-4"><p className="text-sm text-muted">Payables due this month</p><p className="mt-1 text-2xl font-bold text-red-700 tabular-nums">{cur} {amount(monthOut)}</p></div>
          <div className="app-card p-4"><p className="text-sm text-muted">Net cash position (due)</p><p className={`mt-1 text-2xl font-bold tabular-nums ${monthIn - monthOut < 0 ? "text-red-700" : "text-ink"}`}>{cur} {amount(monthIn - monthOut)}</p></div>
          <div className="app-card p-4"><p className="text-sm text-muted">Past due, in view</p><p className="mt-1 text-2xl font-bold tabular-nums">{data?.totals.overdue ?? 0}</p></div>
        </section>

        <section className="app-card p-4">
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            {LEGEND.map((l) => <span key={l.kind} className="flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded-full ${DOT[l.kind]}`} aria-hidden />{l.label}</span>)}
          </div>
          <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-line bg-line text-sm">
            {WEEKDAYS.map((w) => <div key={w} className="bg-field px-2 py-1.5 text-center text-xs font-semibold text-muted">{w}</div>)}
            {days.map((d) => {
              const ev = byDate.get(d.date) ?? [];
              const isToday = data ? d.date === data.today : false;
              const money = ev.reduce((n, e) => n + (e.direction === "in" ? Number(e.amount ?? 0) : e.direction === "out" ? -Number(e.amount ?? 0) : 0), 0);
              return (
                <button key={d.date} type="button" onClick={() => setPicked(picked === d.date ? null : d.date)} aria-pressed={picked === d.date} aria-label={`${d.date}, ${ev.length} item${ev.length === 1 ? "" : "s"}`}
                  className={`flex min-h-20 flex-col items-start gap-1 bg-surface p-1.5 text-left transition hover:bg-field ${d.inMonth ? "" : "opacity-45"} ${picked === d.date ? "ring-2 ring-inset ring-brand" : ""}`}>
                  <span className={`grid h-6 w-6 place-items-center rounded-full text-xs font-semibold ${isToday ? "bg-brand text-white" : "text-ink"}`}>{d.day}</span>
                  {ev.length > 0 && (
                    <>
                      <span className="flex flex-wrap gap-0.5">{ev.slice(0, 6).map((e, i) => <span key={i} className={`h-2 w-2 rounded-full ${DOT[e.kind]} ${e.overdue ? "ring-1 ring-red-700 ring-offset-1" : ""}`} aria-hidden />)}</span>
                      {money !== 0 && <span className={`hidden text-[11px] font-semibold tabular-nums md:block ${money < 0 ? "text-red-700" : "text-emerald-700"}`}>{money < 0 ? "-" : "+"}{amount(Math.abs(money))}</span>}
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        <section className="app-card p-5" aria-label="Due items">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-ink">{picked ? `Due on ${picked}` : `Due in ${MONTHS[month]}`}</h2>
            {picked && <button className="text-sm font-semibold text-brand underline" onClick={() => setPicked(null)}>Show the whole month</button>}
          </div>
          {data && agenda.length === 0 && <p className="mt-3 text-sm text-muted">Nothing falls due {picked ? "on this day" : "this month"}.</p>}
          <div className="mt-2 grid gap-4">
            {agendaDates.map((date) => (
              <div key={date}>
                <p className="border-b border-line pb-1 text-xs font-semibold uppercase tracking-wide text-muted">{date}{data && date === data.today ? " · today" : ""}</p>
                <ul className="divide-y divide-line">
                  {agenda.filter((e) => e.date === date).map((e, i) => (
                    <li key={i}>
                      <Link href={e.href} className="flex items-center gap-3 py-2.5 hover:text-brandDark">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[e.kind]}`} aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-ink">{e.title}</span>
                          <span className="block truncate text-xs text-muted">{e.sub}{e.overdue ? " · past due" : ""}</span>
                        </span>
                        {e.amount && <span className={`shrink-0 text-sm font-semibold tabular-nums ${e.direction === "out" ? "text-red-700" : "text-emerald-700"}`}>{e.direction === "out" ? "-" : ""}{cur} {amount(Number(e.amount))}</span>}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      </div>
    </FinGuard>
  );
}

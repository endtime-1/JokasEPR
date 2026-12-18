"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CircleCheck, ChevronRight, Inbox, Landmark, Receipt, ShoppingCart, Users, Wallet } from "lucide-react";
import { useAuth } from "../auth-context";
import { amount, finGet, hasFinPermission } from "./fin-api";
import { HomeSnapshots } from "./fin-home-snapshots";
import { currencyCode } from "../../lib/money";
import { CalEvent, addDaysTo, ymd } from "./fin-calendar-model";

type Pl = { revenue: number; expenses: number; profit: number };
type Dash = {
  cash: { accounts: { id: string }[]; total: number };
  receivables: { total: number; overdue: number; count: number };
  payables: { total: number; overdue: number; count: number };
  thisMonth: Pl;
  thisYear: Pl & { from: string };
  months: ({ month: string } & Pl)[];
};
type Recent = { items: { id: string; area: string; summary: string; who: string | null; at: string }[] };
type Attention = { items: { key: string; severity: "late" | "soon" | "info"; title: string; sub: string; href: string }[] };

const ACTIONS = [
  { label: "New invoice", href: "/fin/sales/invoices/new", permission: "fin.sales.create", icon: Receipt },
  { label: "Enter a bill", href: "/fin/purchases/bills/new", permission: "fin.purchases.create", icon: ShoppingCart },
  { label: "Add an expense", href: "/fin/purchases/expenses", permission: "fin.purchases.create", icon: Wallet },
  { label: "Pay suppliers", href: "/fin/purchases/payment-run", permission: "fin.purchases.post", icon: Landmark },
  { label: "Expense claim", href: "/fin/purchases/claims", permission: "fin.purchases.create", icon: Inbox },
  { label: "Run payroll", href: "/fin/payroll", permission: "fin.payroll.view", icon: Users }
];

/** "5 min ago", "3 h ago", "yesterday", or the date once it is older than a week. */
function ago(iso: string) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  if (mins < 60 * 48) return "yesterday";
  if (mins < 60 * 24 * 7) return `${Math.round(mins / 60 / 24)} days ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

const DOT = { late: "bg-red-600", soon: "bg-amber-600", info: "bg-blue-600" } as const;

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** A tiny line of the last months' profit, drawn from the real figures. */
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => `${Math.round((i / (values.length - 1)) * 72)},${Math.round(26 - ((v - lo) / span) * 24)}`).join(" ");
  return (
    <svg width="72" height="28" viewBox="0 0 72 28" aria-hidden className="shrink-0">
      <polyline points={pts} fill="none" stroke="rgb(var(--c-brand))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Chip({ tone, children }: { tone: "good" | "bad" | "plain"; children: React.ReactNode }) {
  const style = tone === "good" ? "bg-emerald-50 text-emerald-700" : tone === "bad" ? "bg-red-50 text-red-700" : "bg-field text-muted";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${style}`}>{children}</span>;
}

function Kpi({ label, value, chip, tone, note, href, spark }: { label: string; value: number; chip: string; tone: "good" | "bad" | "plain"; note: string; href: string; spark?: number[] }) {
  return (
    <Link href={href} className="app-card flex min-w-0 flex-col gap-2 p-5 transition hover:border-brandDark/40">
      <div className="flex items-center justify-between gap-2 text-sm font-medium text-muted">
        <span>{label}</span>
        {spark && <Spark values={spark} />}
      </div>
      <p className="text-[26px] font-bold leading-tight tracking-tight text-ink tabular-nums"><span className="mr-1 text-sm font-semibold text-muted">{currencyCode()}</span>{amount(value)}</p>
      <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted"><Chip tone={tone}>{chip}</Chip>{note}</p>
    </Link>
  );
}

const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleString("en-GB", { month: "short", timeZone: "UTC" });

/** What falls due in the next seven days, from the financial calendar. */
function ComingUp() {
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [cur, setCur] = useState("");
  useEffect(() => {
    const today = new Date();
    finGet<{ events: CalEvent[]; currency: string }>(`/calendar?from=${ymd(today)}&to=${ymd(addDaysTo(today, 7))}`)
      .then((r) => { setEvents(r.data.events); setCur(r.data.currency); })
      .catch(() => setEvents([]));
  }, []);
  // The month-end reminders matter on the calendar; here the money and the pay days matter.
  const shown = (events ?? []).filter((e) => e.kind !== "month-end").slice(0, 8);
  return (
    <section aria-label="Coming up" className="app-card p-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-ink">Coming up</h2>
          <p className="text-[13px] text-muted">The next seven days</p>
        </div>
        <Link href="/fin/calendar" className="text-sm font-semibold text-brand underline">Open the calendar</Link>
      </div>
      {!events ? (
        <div className="mt-4 space-y-3" aria-hidden>{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-field" />)}</div>
      ) : shown.length === 0 ? (
        <p className="mt-4 rounded-lg bg-field px-3 py-3 text-sm text-muted">Nothing falls due in the next seven days.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {shown.map((e, i) => (
            <li key={`${e.date}-${e.kind}-${i}`}>
              <Link href={e.href} className="flex items-center gap-3 py-2.5 hover:text-brandDark">
                <span className="w-20 shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-muted">{new Date(`${e.date}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-sm font-semibold text-ink">{e.title}</span>
                  <span className="block truncate text-[13px] text-muted">{e.sub}{e.overdue ? <span className="font-semibold text-red-700"> · past due</span> : ""}</span>
                </span>
                {e.amount && <span className={`shrink-0 text-sm font-semibold tabular-nums ${e.direction === "out" ? "text-red-700" : "text-emerald-700"}`}>{e.direction === "out" ? "-" : ""}{cur || currencyCode()} {amount(Number(e.amount))}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The home page: how the business stands, what needs doing, and the quick ways in. */
export function FinHome() {
  const { profile } = useAuth();
  const canReports = hasFinPermission(profile, "fin.reports.view");
  const canSettings = hasFinPermission(profile, "fin.settings.view");
  const [d, setD] = useState<Dash | null>(null);
  const [att, setAtt] = useState<Attention | null>(null);
  const [recent, setRecent] = useState<Recent | null>(null);
  const [name, setName] = useState("");

  useEffect(() => {
    if (canReports) finGet<Dash>("/reports/dashboard").then((r) => setD(r.data)).catch(() => undefined);
    finGet<Attention>("/attention").then((r) => setAtt(r.data)).catch(() => setAtt({ items: [] }));
    finGet<Recent>("/attention/recent").then((r) => setRecent(r.data)).catch(() => setRecent({ items: [] }));
    if (canSettings) finGet<{ settings: { businessName: string } }>("/settings").then((r) => setName(r.data.settings.businessName)).catch(() => undefined);
  }, [canReports, canSettings]);

  const top = useMemo(() => (d ? Math.max(1, ...d.months.flatMap((m) => [m.revenue, m.expenses])) : 1), [d]);
  const actions = ACTIONS.filter((a) => hasFinPermission(profile, a.permission));
  const prev = d && d.months.length >= 2 ? d.months[d.months.length - 2] : null;
  const change = d && prev && prev.profit !== 0 ? ((d.thisMonth.profit - prev.profit) / Math.abs(prev.profit)) * 100 : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[26px] font-bold tracking-tight text-ink">{greeting()}</h1>
        <p className="mt-1 text-muted">Financial position of {name || "your business"} as at today.</p>
      </div>

      {canReports && d && (
        <section aria-label="Key figures" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Cash & bank balances" value={d.cash.total} chip={`${d.cash.accounts.length} account${d.cash.accounts.length === 1 ? "" : "s"}`} tone="plain" note="all bank & cash accounts" href="/fin/banking" />
          <Kpi label="Accounts receivable" value={d.receivables.total} chip={d.receivables.overdue > 0 ? `${amount(d.receivables.overdue)} overdue` : "None overdue"} tone={d.receivables.overdue > 0 ? "bad" : "good"} note={d.receivables.overdue > 0 ? "past the due date" : "all within credit terms"} href="/fin/reports/aged-receivables" />
          <Kpi label="Accounts payable" value={d.payables.total} chip={d.payables.overdue > 0 ? `${amount(d.payables.overdue)} overdue` : "None overdue"} tone={d.payables.overdue > 0 ? "bad" : "good"} note={d.payables.overdue > 0 ? "past the due date" : "all within credit terms"} href="/fin/purchases" />
          <Kpi label="Net profit, month to date" value={d.thisMonth.profit} chip={change === null ? "No prior period" : `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`} tone={change === null ? "plain" : change >= 0 ? "good" : "bad"} note={change === null ? `Year to date ${amount(d.thisYear.profit)}` : "vs prior month"} href="/fin/reports/profit-loss" spark={d.months.map((m) => m.profit)} />
        </section>
      )}

      <section className="grid gap-4 xl:grid-cols-3">
        {canReports && d && (
          <article className="app-card min-w-0 p-5 xl:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-ink">Revenue and expenses</h2>
                <p className="text-[13px] text-muted">Trailing six months</p>
              </div>
              <div className="flex items-center gap-4 text-[13px] text-muted">
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-brand" aria-hidden />Revenue</span>
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-ink" aria-hidden />Expenses</span>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-6 gap-3">
              {d.months.map((m) => (
                <div key={m.month} className="min-w-0 text-center">
                  <div className="flex h-44 items-end justify-center gap-1.5 border-b border-line" role="img" aria-label={`${m.month}: revenue ${amount(m.revenue)}, expenses ${amount(m.expenses)}`}>
                    <div className="w-5 rounded-t-md bg-brand" style={{ height: `${Math.max(2, (m.revenue / top) * 100)}%` }} />
                    <div className="w-5 rounded-t-md bg-ink" style={{ height: `${Math.max(2, (m.expenses / top) * 100)}%` }} />
                  </div>
                  <p className="mt-2 text-xs text-muted">{monthName(m.month)}</p>
                </div>
              ))}
            </div>
          </article>
        )}

        <article className="app-card min-w-0 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-ink">Exceptions & pending actions</h2>
            {att && att.items.length > 0 && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">{att.items.length}</span>}
          </div>
          {!att ? (
            <div className="mt-4 space-y-3" aria-hidden>{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-field" />)}</div>
          ) : att.items.length === 0 ? (
            <p className="mt-4 flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-3 text-sm font-semibold text-emerald-800"><CircleCheck className="h-4 w-4" aria-hidden /> No exceptions. Nothing is overdue or awaiting action.</p>
          ) : (
            <ul className="mt-2 divide-y divide-line">
              {att.items.map((i) => (
                <li key={i.key}>
                  <Link href={i.href} className="flex items-center gap-3 py-3 hover:text-brandDark">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[i.severity]}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-ink">{i.title}</span>
                      <span className="block text-[13px] text-muted">{i.sub}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </article>
      </section>

      <div className="grid items-start gap-4 xl:grid-cols-2">
      <ComingUp />
      {recent && recent.items.length > 0 && (
        <section aria-label="Recent activity" className="app-card p-5">
          <h2 className="text-base font-bold text-ink">Recent transactions</h2>
          <ul className="mt-2 divide-y divide-line">
            {recent.items.map((r) => (
              <li key={r.id} className="flex items-start gap-3 py-2.5">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-ink">{r.summary}</span>
                  <span className="block text-[13px] text-muted">{r.who ?? "The system"} · {ago(r.at)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      </div>

      {canReports && <HomeSnapshots />}

      {actions.length > 0 && (
        <section aria-label="Quick actions" className="app-card p-5">
          <h2 className="mb-3 text-base font-bold text-ink">Do something</h2>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {actions.map((a) => {
              const Icon = a.icon;
              return (
                <Link key={a.href} href={a.href} className="flex flex-col gap-3 rounded-xl border border-line p-3.5 text-sm font-semibold text-ink transition hover:border-brandDark/40 hover:bg-brandTint/50">
                  <span className="grid h-9 w-9 place-items-center rounded-[10px] bg-brandTint"><Icon className="h-[18px] w-[18px] text-brandDark" aria-hidden /></span>
                  {a.label}
                </Link>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

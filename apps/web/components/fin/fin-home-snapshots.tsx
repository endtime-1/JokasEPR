"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { amount, finGet } from "./fin-api";
import { currencyCode } from "../../lib/money";

type Share = { name: string; amount: number; share: number; id?: string };
type Mix = { total: number; items: Share[] };
type Parties = { total: number; parties: number; items: Share[] };
type Ageing = { total: number; buckets: { label: string; amount: number; share: number }[] };
type Snapshots = {
  from: string; to: string;
  income: Mix; spending: Mix; customers: Parties; suppliers: Parties;
  receivablesAgeing: Ageing; payablesAgeing: Ageing;
  cash: { month: string; balance: number }[];
};

const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
const AGE_COLOUR = ["bg-emerald-500", "bg-amber-400", "bg-orange-500", "bg-red-500", "bg-red-800"];

function Card({ title, note, href, children }: { title: string; note?: string; href?: string; children: React.ReactNode }) {
  return (
    <article className="app-card min-w-0 p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-ink">{title}</h3>
          {note && <p className="text-[13px] text-muted">{note}</p>}
        </div>
        {href && <Link href={href} className="shrink-0 text-xs font-semibold text-brand underline">Open</Link>}
      </div>
      <div className="mt-3">{children}</div>
    </article>
  );
}

/** Horizontal bars: each item's share of the whole, with its amount. An item with a link opens that customer or supplier. */
function BarList({ items, empty, link }: { items: Share[]; empty: string; link?: (id: string) => string }) {
  if (items.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="grid gap-3">
      {items.map((i, k) => {
        const label = link && i.id ? <Link href={link(i.id)} className="truncate font-semibold text-ink hover:text-brandDark">{i.name}</Link> : <span className="truncate font-semibold text-ink">{i.name}</span>;
        return (
          <li key={`${i.name}-${k}`}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              {label}
              <span className="shrink-0 tabular-nums text-ink">{amount(i.amount)} <span className="text-xs text-muted">{i.share}%</span></span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-field"><div className={`h-2 rounded-full ${i.name === "Other" ? "bg-muted/50" : "bg-brand"}`} style={{ width: `${Math.max(2, i.share)}%` }} /></div>
          </li>
        );
      })}
    </ul>
  );
}

/** How old what is owed is: one stacked bar from "not yet due" to "over 90 days late", with the amount in each band. */
function AgeingBar({ a, empty }: { a: Ageing; empty: string }) {
  if (a.total <= 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <div>
      <div className="flex h-3 overflow-hidden rounded-full bg-field" role="img" aria-label="Ageing of open balances">
        {a.buckets.map((b, i) => b.amount > 0 && <div key={b.label} className={AGE_COLOUR[i]} style={{ width: `${b.share}%` }} title={`${b.label}: ${amount(b.amount)}`} />)}
      </div>
      <ul className="mt-3 grid gap-1.5 text-sm">
        {a.buckets.map((b, i) => (
          <li key={b.label} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-muted"><span className={`h-2.5 w-2.5 rounded-full ${AGE_COLOUR[i]}`} aria-hidden />{b.label}</span>
            <span className="tabular-nums text-ink">{amount(b.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The balance at the end of each month as a line with a soft fill, the latest figure beside it. */
function CashTrend({ points }: { points: { month: string; balance: number }[] }) {
  if (points.length < 2) return <p className="text-sm text-muted">Not enough history yet.</p>;
  const values = points.map((p) => p.balance);
  const lo = Math.min(...values, 0);
  const hi = Math.max(...values, 0);
  const span = hi - lo || 1;
  const W = 300;
  const H = 110;
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => 8 + (1 - (v - lo) / span) * (H - 20);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.balance).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  const first = points[0];
  const change = last.balance - first.balance;
  return (
    <div>
      <p className="text-2xl font-bold tabular-nums text-ink"><span className="mr-1 text-sm font-semibold text-muted">{currencyCode()}</span>{amount(last.balance)}</p>
      <p className={`text-[13px] ${change >= 0 ? "text-emerald-700" : "text-red-700"}`}>{change >= 0 ? "Up " : "Down "}{amount(Math.abs(change))} since {monthName(first.month)}</p>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 w-full" role="img" aria-label="Cash and bank balance at each month end">
        {lo < 0 && <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="rgb(var(--c-line))" strokeDasharray="3 3" />}
        <polygon points={`0,${H} ${line} ${W},${H}`} fill="rgb(var(--c-brand))" opacity="0.12" />
        <polyline points={line} fill="none" stroke="rgb(var(--c-brand))" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        {points.map((p, i) => <circle key={p.month} cx={x(i)} cy={y(p.balance)} r="3.5" fill="rgb(var(--c-brand))"><title>{`${p.month}: ${amount(p.balance)}`}</title></circle>)}
      </svg>
      <div className="flex justify-between text-[11px] text-muted">{points.map((p) => <span key={p.month}>{monthName(p.month)}</span>)}</div>
    </div>
  );
}

/** Snapshots on the finance home page: where the money comes from and goes, who the big customers and suppliers are, how old what is owed is, and cash over six months. */
export function HomeSnapshots() {
  const [s, setS] = useState<Snapshots | null>(null);
  useEffect(() => { finGet<Snapshots>("/reports/snapshots").then((r) => setS(r.data)).catch(() => undefined); }, []);
  if (!s) return null;
  const period = `${s.from} to ${s.to}`;
  return (
    <section aria-label="Snapshots" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold text-ink">Snapshots</h2>
        <p className="text-[13px] text-muted">Financial year to date, {period}</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card title="Cash & bank balances" note="At the end of each month" href="/fin/banking"><CashTrend points={s.cash} /></Card>
        <Card title="Revenue by account" note={`Total ${currencyCode()} ${amount(s.income.total)}`} href="/fin/reports/profit-loss"><BarList items={s.income.items} empty="No revenue booked this year yet." /></Card>
        <Card title="Expenses by account" note={`Total ${currencyCode()} ${amount(s.spending.total)}`} href="/fin/reports/profit-loss"><BarList items={s.spending.items} empty="No expenses booked this year yet." /></Card>
        <Card title="Top customers" note={`${s.customers.parties} billed, ${currencyCode()} ${amount(s.customers.total)}`} href="/fin/sales/customer-analysis"><BarList items={s.customers.items} empty="No invoices this year yet." link={(id) => `/fin/sales/customer-analysis?customer=${id}`} /></Card>
        <Card title="Top suppliers" note={`${s.suppliers.parties} billed, ${currencyCode()} ${amount(s.suppliers.total)}`} href="/fin/purchases/supplier-analysis"><BarList items={s.suppliers.items} empty="No supplier bills this year yet." link={(id) => `/fin/purchases/supplier-analysis?supplier=${id}`} /></Card>
        <div className="grid gap-4">
          <Card title="Accounts receivable ageing" note={`${currencyCode()} ${amount(s.receivablesAgeing.total)} owed to you`} href="/fin/reports/aged-receivables"><AgeingBar a={s.receivablesAgeing} empty="Nobody owes you anything." /></Card>
          <Card title="Accounts payable ageing" note={`${currencyCode()} ${amount(s.payablesAgeing.total)} owed by you`} href="/fin/purchases/payables"><AgeingBar a={s.payablesAgeing} empty="You owe no supplier anything." /></Card>
        </div>
      </div>
    </section>
  );
}

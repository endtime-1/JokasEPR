"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Spinner } from "../ui";
import { amount, errMsg, finGet } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import { LedgerPanel, PeriodPicker, Range, defaultRange } from "./fin-analysis-parts";
import { currencyCode } from "../../lib/money";

type RankRow = { contactId: string; code: string; name: string; isActive: boolean; sales: string; orders: number; share: number; owed: string; overdue: string; lastOrder: string | null; daysSinceOrder: number | null };
type Ranking = { currency: string; months: number; customers: RankRow[]; totals: { sales: string; customers: number; owed: string; overdue: string; topFiveShare: number } };
type Analysis = {
  currency: string; months: number;
  contact: { id: string; code: string; name: string; isCustomer: boolean; isSupplier: boolean; phone: string | null; email: string | null; paymentTermsDays: number; creditLimit: string | null; customerSince: string | null };
  position: { receivable: string; overdue: string; oldestDaysLate: number; depositsHeld: string; payable: string; net: string; creditUsed: number | null; ageing: { label: string; amount: string }[] };
  behaviour: { avgDaysToPay: number | null; avgDaysLate: number | null; onTimePercent: number | null; invoicesPaid: number };
  orders: { count: number; sales: string; average: string; largest: string; lastOrder: string | null; daysSinceOrder: number | null; avgGapDays: number | null; growthPercent: number | null; previousSales: string; credited: string; creditedPercent: number };
  series: { month: string; sales: string; orders: number; collected: string }[];
  topProducts: { name: string; quantity: number; revenue: string; share: number; orders: number }[];
  recent: { date: string; kind: string; ref: string; amount: string; note: string }[];
  flags: { tone: "good" | "warn" | "bad"; text: string }[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FLAG: Record<"good" | "warn" | "bad", string> = { good: "bg-emerald-50 text-emerald-800", warn: "bg-amber-50 text-amber-800", bad: "bg-red-50 text-red-700" };
const n = (s: string) => Number(s);

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "bad" | "good" }) {
  return (
    <div className="app-card p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-bold tabular-nums ${tone === "bad" ? "text-red-700" : tone === "good" ? "text-emerald-700" : "text-ink"}`}>{value}</p>
      {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
    </div>
  );
}

export function FinCustomerAnalysisPage() {
  useFinHeader("Customer analysis", "Sales, balances, payment behaviour and trends for each customer");
  const [range, setRange] = useState<Range>(defaultRange());
  const [picked, setPicked] = useState<string>("");
  const [rank, setRank] = useState<Ranking | null>(null);
  const [data, setData] = useState<Analysis | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // A link such as /fin/sales/customer-analysis?customer=<id> opens that customer straight away.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("customer");
    if (id) setPicked(id);
  }, []);

  useEffect(() => {
    setError("");
    finGet<Ranking>(`/customer-analysis?from=${range.from}&to=${range.to}`).then((r) => setRank(r.data)).catch((e) => setError(errMsg(e, "Could not load the customers.")));
  }, [range]);

  useEffect(() => {
    if (!picked) { setData(null); return; }
    setLoading(true); setError("");
    finGet<Analysis>(`/customer-analysis/${picked}?from=${range.from}&to=${range.to}`)
      .then((r) => setData(r.data))
      .catch((e) => { setData(null); setError(errMsg(e, "Could not load that customer.")); })
      .finally(() => setLoading(false));
  }, [picked, range]);

  const cur = rank?.currency ?? data?.currency ?? currencyCode();
  const top = data ? Math.max(1, ...data.series.map((m) => Math.max(n(m.sales), n(m.collected)))) : 1;
  const ageTotal = data ? Math.max(1, data.position.ageing.reduce((s, a) => s + n(a.amount), 0)) : 1;

  return (
    <FinGuard permission="fin.sales.view">
      <div className="grid gap-5">
        <div className="flex flex-wrap items-end gap-4">
          <label className="grid gap-1 text-sm font-semibold">Customer
            <select className="app-control min-w-64" value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">All customers (ranking)</option>
              {(rank?.customers ?? []).map((c) => <option key={c.contactId} value={c.contactId}>{c.name}</option>)}
            </select>
          </label>
          <PeriodPicker value={range} onChange={setRange} />
          {(loading || (!rank && !error)) && <Spinner />}
        </div>

        {error && <ErrorNote message={error} />}
        <p className="text-xs text-muted">Showing activity from {range.from} to {range.to}. Balances and ageing are as at today; the ledger at the bottom gives the balance on any date.</p>

        {!picked && rank && (
          <>
            <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="All customers">
              <Tile label={"Sales in the period"} value={`${cur} ${amount(n(rank.totals.sales))}`} note={`${rank.totals.customers} customers`} />
              <Tile label="Accounts receivable" value={`${cur} ${amount(n(rank.totals.owed))}`} />
              <Tile label="Past due" value={`${cur} ${amount(n(rank.totals.overdue))}`} tone={n(rank.totals.overdue) > 0 ? "bad" : undefined} />
              <Tile label="Top 5 customers' share of sales" value={`${rank.totals.topFiveShare}%`} note="Concentration risk" />
            </section>
            <section className="app-card overflow-x-auto p-5">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b border-line text-xs uppercase text-muted"><th className="py-2 pr-3">Customer</th><th className="pr-3 text-right">Sales</th><th className="pr-3 text-right">Share</th><th className="pr-3 text-right">Orders</th><th className="pr-3 text-right">Receivable</th><th className="pr-3 text-right">Past due</th><th>Last order</th></tr></thead>
                <tbody>
                  {rank.customers.length === 0 && <tr><td colSpan={7} className="py-4 text-muted">No customer activity in this period.</td></tr>}
                  {rank.customers.map((c) => (
                    <tr key={c.contactId} className="cursor-pointer border-b border-line/60 hover:bg-field" onClick={() => setPicked(c.contactId)}>
                      <td className="py-2.5 pr-3 font-semibold text-ink">{c.name}{!c.isActive && <span className="ml-2 text-xs font-normal text-muted">inactive</span>}</td>
                      <td className="pr-3 text-right tabular-nums">{amount(n(c.sales))}</td>
                      <td className="pr-3 text-right tabular-nums text-muted">{c.share}%</td>
                      <td className="pr-3 text-right tabular-nums">{c.orders}</td>
                      <td className="pr-3 text-right tabular-nums">{amount(n(c.owed))}</td>
                      <td className={`pr-3 text-right tabular-nums ${n(c.overdue) > 0 ? "font-semibold text-red-700" : "text-muted"}`}>{amount(n(c.overdue))}</td>
                      <td className="whitespace-nowrap text-muted">{c.lastOrder ?? "-"}{c.daysSinceOrder !== null ? ` (${c.daysSinceOrder}d ago)` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}

        {picked && data && (
          <>
            <section className="app-card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-ink">{data.contact.name}</h2>
                  <p className="text-sm text-muted">
                    {data.contact.code}{data.contact.customerSince ? ` · customer since ${data.contact.customerSince}` : ""} · terms {data.contact.paymentTermsDays ? `${data.contact.paymentTermsDays} days` : "on receipt"}
                    {data.contact.creditLimit ? ` · credit limit ${cur} ${amount(n(data.contact.creditLimit))}` : ""}
                    {data.contact.isSupplier ? " · also a supplier" : ""}
                  </p>
                  {(data.contact.phone || data.contact.email) && <p className="text-sm text-muted">{[data.contact.phone, data.contact.email].filter(Boolean).join(" · ")}</p>}
                </div>
                <div className="flex gap-3 text-sm font-semibold">
                  <Link className="text-brand underline" href="/fin/sales/statements">Statement</Link>
                  <Link className="text-brand underline" href="/fin/sales/follow-up">Collections</Link>
                  {data.contact.isSupplier && <Link className="text-brand underline" href={`/fin/purchases/supplier-analysis?supplier=${data.contact.id}`}>As a supplier</Link>}
                </div>
              </div>
              {data.flags.length > 0 && <div className="mt-3 flex flex-wrap gap-2">{data.flags.map((f, i) => <span key={i} className={`rounded-full px-3 py-1 text-xs font-semibold ${FLAG[f.tone]}`}>{f.text}</span>)}</div>}
            </section>

            <section aria-label="Position" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Tile label="They owe us (receivable)" value={`${cur} ${amount(n(data.position.receivable))}`} note={data.position.creditUsed !== null ? `${data.position.creditUsed}% of credit limit` : undefined} />
              <Tile label="Past due" value={`${cur} ${amount(n(data.position.overdue))}`} tone={n(data.position.overdue) > 0 ? "bad" : undefined} note={data.position.oldestDaysLate > 0 ? `Oldest ${data.position.oldestDaysLate} days late` : undefined} />
              <Tile label="We owe them" value={`${cur} ${amount(n(data.position.payable) + n(data.position.depositsHeld))}`} note={`Bills ${amount(n(data.position.payable))} · deposits and credit ${amount(n(data.position.depositsHeld))}`} />
              <Tile label="Net position" value={`${cur} ${amount(n(data.position.net))}`} tone={n(data.position.net) > 0 ? "good" : undefined} note="Receivable less what we owe them" />
            </section>

            <section className="grid gap-4 xl:grid-cols-3">
              <article className="app-card p-5 xl:col-span-2">
                <h2 className="text-base font-bold text-ink">Sales and collections</h2>
                <p className="text-[13px] text-muted">Invoiced and received each month in the period</p>
                <div className="mt-4 flex h-44 items-end gap-1.5 border-b border-line overflow-x-auto" role="img" aria-label="Monthly sales and collections">
                  {data.series.map((m) => (
                    <div key={m.month} className="flex min-w-6 flex-1 flex-col items-center justify-end">
                      <div className="flex h-40 w-full items-end justify-center gap-0.5" title={`${m.month}: sales ${amount(n(m.sales))}, received ${amount(n(m.collected))}`}>
                        <div className="w-2.5 rounded-t bg-brand" style={{ height: `${n(m.sales) > 0 ? Math.max(2, (n(m.sales) / top) * 100) : 0}%` }} />
                        <div className="w-2.5 rounded-t bg-ink" style={{ height: `${n(m.collected) > 0 ? Math.max(2, (n(m.collected) / top) * 100) : 0}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex gap-1.5 overflow-x-auto">{data.series.map((m) => <span key={m.month} className="min-w-6 flex-1 text-center text-[10px] text-muted">{MONTHS[Number(m.month.slice(5)) - 1]}</span>)}</div>
                <div className="mt-3 flex gap-4 text-xs text-muted">
                  <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-brand" aria-hidden />Invoiced</span>
                  <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-ink" aria-hidden />Received</span>
                </div>
              </article>
              <article className="app-card p-5">
                <h2 className="text-base font-bold text-ink">Ageing of what they owe</h2>
                <ul className="mt-3 grid gap-3">
                  {data.position.ageing.map((a, i) => (
                    <li key={a.label}>
                      <div className="flex justify-between text-sm"><span className="text-muted">{a.label}</span><span className="font-semibold tabular-nums">{amount(n(a.amount))}</span></div>
                      <div className="mt-1 h-2 rounded-full bg-field"><div className={`h-2 rounded-full ${i === 0 ? "bg-emerald-500" : i < 3 ? "bg-amber-500" : "bg-red-500"}`} style={{ width: `${(n(a.amount) / ageTotal) * 100}%` }} /></div>
                    </li>
                  ))}
                </ul>
              </article>
            </section>

            <section aria-label="Behaviour and orders" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Tile label="Average days to pay" value={data.behaviour.avgDaysToPay === null ? "-" : `${data.behaviour.avgDaysToPay} days`} note={data.behaviour.invoicesPaid ? `From ${data.behaviour.invoicesPaid} paid invoices` : "No paid invoices yet"} />
              <Tile label="Pays on time" value={data.behaviour.onTimePercent === null ? "-" : `${data.behaviour.onTimePercent}%`} note={data.behaviour.avgDaysLate === null ? undefined : data.behaviour.avgDaysLate > 0 ? `${data.behaviour.avgDaysLate} days late on average` : `${Math.abs(data.behaviour.avgDaysLate)} days early on average`} />
              <Tile label="Sales in the period" value={`${cur} ${amount(n(data.orders.sales))}`} note={`${data.orders.count} orders · average ${amount(n(data.orders.average))} · largest ${amount(n(data.orders.largest))}`} />
              <Tile label="Trend" value={data.orders.growthPercent === null ? "-" : `${data.orders.growthPercent > 0 ? "+" : ""}${data.orders.growthPercent}%`} tone={data.orders.growthPercent === null ? undefined : data.orders.growthPercent >= 0 ? "good" : "bad"} note={`vs the previous period (${cur} ${amount(n(data.orders.previousSales))})${data.orders.lastOrder ? ` · last order ${data.orders.lastOrder}` : ""}${data.orders.avgGapDays !== null ? ` · orders every ${data.orders.avgGapDays} days` : ""}`} />
            </section>

            <section className="grid gap-4 xl:grid-cols-2">
              <article className="app-card p-5">
                <h2 className="text-base font-bold text-ink">What they buy</h2>
                {data.topProducts.length === 0 ? <p className="mt-3 text-sm text-muted">No sales in this period.</p> : (
                  <table className="mt-2 w-full text-left text-sm">
                    <thead><tr className="border-b border-line text-xs uppercase text-muted"><th className="py-2 pr-3">Product or service</th><th className="pr-3 text-right">Qty</th><th className="pr-3 text-right">Revenue</th><th className="text-right">Share</th></tr></thead>
                    <tbody>{data.topProducts.map((p) => <tr key={p.name} className="border-b border-line/60"><td className="py-2 pr-3 font-semibold text-ink">{p.name}</td><td className="pr-3 text-right tabular-nums">{p.quantity}</td><td className="pr-3 text-right tabular-nums">{amount(n(p.revenue))}</td><td className="text-right tabular-nums text-muted">{p.share}%</td></tr>)}</tbody>
                  </table>
                )}
                {n(data.orders.credited) > 0 && <p className="mt-3 text-xs text-muted">Credit notes in this period: {cur} {amount(n(data.orders.credited))} ({data.orders.creditedPercent}% of sales).</p>}
              </article>
              <article className="app-card p-5">
                <h2 className="text-base font-bold text-ink">Recent activity</h2>
                <ul className="mt-2 divide-y divide-line">
                  {data.recent.map((r, i) => (
                    <li key={i} className="flex items-center gap-3 py-2 text-sm">
                      <span className="w-20 shrink-0 text-xs text-muted">{r.date}</span>
                      <span className="min-w-0 flex-1"><span className="font-semibold text-ink">{r.kind}</span> <span className="text-muted">{r.ref}</span><span className={`block text-xs ${r.note === "Overdue" ? "text-red-700" : "text-muted"}`}>{r.note}</span></span>
                      <span className="tabular-nums">{amount(n(r.amount))}</span>
                    </li>
                  ))}
                </ul>
              </article>
            </section>
            <LedgerPanel kind="customer" contactId={picked} range={range} />
          </>
        )}
      </div>
    </FinGuard>
  );
}

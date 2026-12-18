"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Spinner } from "../ui";
import { amount, errMsg, finGet } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import { LedgerPanel, PeriodPicker, Range, defaultRange } from "./fin-analysis-parts";
import { currencyCode } from "../../lib/money";

type RankRow = { contactId: string; code: string; name: string; isActive: boolean; spend: string; bills: number; share: number; owed: string; overdue: string; lastBill: string | null; daysSinceBill: number | null };
type Ranking = { currency: string; months: number; suppliers: RankRow[]; totals: { spend: string; suppliers: number; owed: string; overdue: string; topFiveShare: number } };
type Analysis = {
  currency: string; months: number;
  contact: { id: string; code: string; name: string; isCustomer: boolean; isSupplier: boolean; phone: string | null; email: string | null; paymentTermsDays: number; supplierSince: string | null };
  position: { payable: string; overdue: string; oldestDaysLate: number; receivable: string; net: string; ageing: { label: string; amount: string }[] };
  behaviour: { avgDaysToPay: number | null; avgDaysLate: number | null; onTimePercent: number | null; billsPaid: number };
  purchases: { count: number; spend: string; average: string; largest: string; lastBill: string | null; daysSinceBill: number | null; growthPercent: number | null; previousSpend: string; debited: string };
  series: { month: string; spend: string; bills: number; paid: string }[];
  topItems: { name: string; quantity: number; cost: string; share: number; bills: number; averageUnitCost: string; latestUnitCost: string | null; priceChangePercent: number | null; priceTrend: { month: string; unitCost: string }[] }[];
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

export function FinSupplierAnalysisPage() {
  useFinHeader("Supplier analysis", "Spend, balances, how we pay and price trends for each supplier");
  const [range, setRange] = useState<Range>(defaultRange());
  const [picked, setPicked] = useState("");
  const [rank, setRank] = useState<Ranking | null>(null);
  const [data, setData] = useState<Analysis | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // A link such as /fin/purchases/supplier-analysis?supplier=<id> opens that supplier straight away.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("supplier");
    if (id) setPicked(id);
  }, []);

  useEffect(() => {
    setError("");
    finGet<Ranking>(`/supplier-analysis?from=${range.from}&to=${range.to}`).then((r) => setRank(r.data)).catch((e) => setError(errMsg(e, "Could not load the suppliers.")));
  }, [range]);

  useEffect(() => {
    if (!picked) { setData(null); return; }
    setLoading(true); setError("");
    finGet<Analysis>(`/supplier-analysis/${picked}?from=${range.from}&to=${range.to}`)
      .then((r) => setData(r.data))
      .catch((e) => { setData(null); setError(errMsg(e, "Could not load that supplier.")); })
      .finally(() => setLoading(false));
  }, [picked, range]);

  const cur = rank?.currency ?? data?.currency ?? currencyCode();
  const top = data ? Math.max(1, ...data.series.map((m) => Math.max(n(m.spend), n(m.paid)))) : 1;
  const ageTotal = data ? Math.max(1, data.position.ageing.reduce((s, a) => s + n(a.amount), 0)) : 1;

  return (
    <FinGuard permission="fin.purchases.view">
      <div className="grid gap-5">
        <div className="flex flex-wrap items-end gap-4">
          <label className="grid gap-1 text-sm font-semibold">Supplier
            <select className="app-control min-w-64" value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">All suppliers (ranking)</option>
              {(rank?.suppliers ?? []).map((c) => <option key={c.contactId} value={c.contactId}>{c.name}</option>)}
            </select>
          </label>
          <PeriodPicker value={range} onChange={setRange} />
          {(loading || (!rank && !error)) && <Spinner />}
        </div>

        {error && <ErrorNote message={error} />}
        <p className="text-xs text-muted">Showing activity from {range.from} to {range.to}. Balances and ageing are as at today; the ledger at the bottom gives the balance on any date.</p>

        {!picked && rank && (
          <>
            <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="All suppliers">
              <Tile label={"Purchases in the period"} value={`${cur} ${amount(n(rank.totals.spend))}`} note={`${rank.totals.suppliers} suppliers`} />
              <Tile label="Accounts payable" value={`${cur} ${amount(n(rank.totals.owed))}`} />
              <Tile label="Past due to suppliers" value={`${cur} ${amount(n(rank.totals.overdue))}`} tone={n(rank.totals.overdue) > 0 ? "bad" : undefined} />
              <Tile label="Top 5 suppliers' share of spend" value={`${rank.totals.topFiveShare}%`} note="Dependence on a few suppliers" />
            </section>
            <section className="app-card overflow-x-auto p-5">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b border-line text-xs uppercase text-muted"><th className="py-2 pr-3">Supplier</th><th className="pr-3 text-right">Spend</th><th className="pr-3 text-right">Share</th><th className="pr-3 text-right">Bills</th><th className="pr-3 text-right">Payable</th><th className="pr-3 text-right">Past due</th><th>Last bill</th></tr></thead>
                <tbody>
                  {rank.suppliers.length === 0 && <tr><td colSpan={7} className="py-4 text-muted">No supplier activity in this period.</td></tr>}
                  {rank.suppliers.map((c) => (
                    <tr key={c.contactId} className="cursor-pointer border-b border-line/60 hover:bg-field" onClick={() => setPicked(c.contactId)}>
                      <td className="py-2.5 pr-3 font-semibold text-ink">{c.name}{!c.isActive && <span className="ml-2 text-xs font-normal text-muted">inactive</span>}</td>
                      <td className="pr-3 text-right tabular-nums">{amount(n(c.spend))}</td>
                      <td className="pr-3 text-right tabular-nums text-muted">{c.share}%</td>
                      <td className="pr-3 text-right tabular-nums">{c.bills}</td>
                      <td className="pr-3 text-right tabular-nums">{amount(n(c.owed))}</td>
                      <td className={`pr-3 text-right tabular-nums ${n(c.overdue) > 0 ? "font-semibold text-red-700" : "text-muted"}`}>{amount(n(c.overdue))}</td>
                      <td className="whitespace-nowrap text-muted">{c.lastBill ?? "-"}{c.daysSinceBill !== null ? ` (${c.daysSinceBill}d ago)` : ""}</td>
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
                    {data.contact.code}{data.contact.supplierSince ? ` · supplier since ${data.contact.supplierSince}` : ""} · terms {data.contact.paymentTermsDays ? `${data.contact.paymentTermsDays} days` : "on receipt"}
                    {data.contact.isCustomer ? " · also a customer" : ""}
                  </p>
                  {(data.contact.phone || data.contact.email) && <p className="text-sm text-muted">{[data.contact.phone, data.contact.email].filter(Boolean).join(" · ")}</p>}
                </div>
                <div className="flex gap-3 text-sm font-semibold">
                  <Link className="text-brand underline" href="/fin/purchases/payment-run">Supplier payment run</Link>
                  {data.contact.isCustomer && <Link className="text-brand underline" href={`/fin/sales/customer-analysis?customer=${data.contact.id}`}>As a customer</Link>}
                </div>
              </div>
              {data.flags.length > 0 && <div className="mt-3 flex flex-wrap gap-2">{data.flags.map((f, i) => <span key={i} className={`rounded-full px-3 py-1 text-xs font-semibold ${FLAG[f.tone]}`}>{f.text}</span>)}</div>}
            </section>

            <section aria-label="Position" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Tile label="We owe them (payable)" value={`${cur} ${amount(n(data.position.payable))}`} />
              <Tile label="Past due to them" value={`${cur} ${amount(n(data.position.overdue))}`} tone={n(data.position.overdue) > 0 ? "bad" : undefined} note={data.position.oldestDaysLate > 0 ? `Oldest ${data.position.oldestDaysLate} days late` : undefined} />
              <Tile label="They owe us (as a customer)" value={`${cur} ${amount(n(data.position.receivable))}`} />
              <Tile label="Net position" value={`${cur} ${amount(n(data.position.net))}`} note="Payable less what they owe us" />
            </section>

            <section className="grid gap-4 xl:grid-cols-3">
              <article className="app-card p-5 xl:col-span-2">
                <h2 className="text-base font-bold text-ink">Purchases and payments</h2>
                <p className="text-[13px] text-muted">Billed and paid each month in the period</p>
                <div className="mt-4 flex h-44 items-end gap-1.5 overflow-x-auto border-b border-line" role="img" aria-label="Monthly purchases and payments">
                  {data.series.map((m) => (
                    <div key={m.month} className="flex min-w-6 flex-1 flex-col items-center justify-end">
                      <div className="flex h-40 w-full items-end justify-center gap-0.5" title={`${m.month}: billed ${amount(n(m.spend))}, paid ${amount(n(m.paid))}`}>
                        <div className="w-2.5 rounded-t bg-brand" style={{ height: `${n(m.spend) > 0 ? Math.max(2, (n(m.spend) / top) * 100) : 0}%` }} />
                        <div className="w-2.5 rounded-t bg-ink" style={{ height: `${n(m.paid) > 0 ? Math.max(2, (n(m.paid) / top) * 100) : 0}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex gap-1.5 overflow-x-auto">{data.series.map((m) => <span key={m.month} className="min-w-6 flex-1 text-center text-[10px] text-muted">{MONTHS[Number(m.month.slice(5)) - 1]}</span>)}</div>
                <div className="mt-3 flex gap-4 text-xs text-muted">
                  <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-brand" aria-hidden />Billed</span>
                  <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-ink" aria-hidden />Paid</span>
                </div>
              </article>
              <article className="app-card p-5">
                <h2 className="text-base font-bold text-ink">Ageing of what we owe</h2>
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

            <section aria-label="Behaviour and purchases" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Tile label="Average days we take to pay" value={data.behaviour.avgDaysToPay === null ? "-" : `${data.behaviour.avgDaysToPay} days`} note={data.behaviour.billsPaid ? `From ${data.behaviour.billsPaid} paid bills` : "No paid bills yet"} />
              <Tile label="We pay on time" value={data.behaviour.onTimePercent === null ? "-" : `${data.behaviour.onTimePercent}%`} note={data.behaviour.avgDaysLate === null ? undefined : data.behaviour.avgDaysLate > 0 ? `${data.behaviour.avgDaysLate} days late on average` : `${Math.abs(data.behaviour.avgDaysLate)} days early on average`} />
              <Tile label="Purchases in the period" value={`${cur} ${amount(n(data.purchases.spend))}`} note={`${data.purchases.count} bills · average ${amount(n(data.purchases.average))} · largest ${amount(n(data.purchases.largest))}`} />
              <Tile label="Trend" value={data.purchases.growthPercent === null ? "-" : `${data.purchases.growthPercent > 0 ? "+" : ""}${data.purchases.growthPercent}%`} note={`vs the previous period (${cur} ${amount(n(data.purchases.previousSpend))})${data.purchases.lastBill ? ` · last bill ${data.purchases.lastBill}` : ""}`} />
            </section>

            <section className="grid gap-4 xl:grid-cols-2">
              <article className="app-card overflow-x-auto p-5">
                <h2 className="text-base font-bold text-ink">What we buy, and what we pay for it</h2>
                {data.topItems.length === 0 ? <p className="mt-3 text-sm text-muted">No purchases in this period.</p> : (
                  <table className="mt-2 w-full text-left text-sm">
                    <thead><tr className="border-b border-line text-xs uppercase text-muted"><th className="py-2 pr-3">Item</th><th className="pr-3 text-right">Qty</th><th className="pr-3 text-right">Cost</th><th className="pr-3 text-right">Avg unit cost</th><th className="text-right">Price change</th></tr></thead>
                    <tbody>{data.topItems.map((p) => (
                      <tr key={p.name} className="border-b border-line/60">
                        <td className="py-2 pr-3 font-semibold text-ink">{p.name}<span className="block text-xs font-normal text-muted">{p.share}% of spend</span></td>
                        <td className="pr-3 text-right tabular-nums">{p.quantity}</td>
                        <td className="pr-3 text-right tabular-nums">{amount(n(p.cost))}</td>
                        <td className="pr-3 text-right tabular-nums">{amount(n(p.averageUnitCost))}{p.latestUnitCost && <span className="block text-xs text-muted">latest {amount(n(p.latestUnitCost))}</span>}</td>
                        <td className={`text-right tabular-nums ${p.priceChangePercent === null ? "text-muted" : p.priceChangePercent > 0 ? "font-semibold text-red-700" : "font-semibold text-emerald-700"}`}>{p.priceChangePercent === null ? "-" : `${p.priceChangePercent > 0 ? "+" : ""}${p.priceChangePercent}%`}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                )}
                {n(data.purchases.debited) > 0 && <p className="mt-3 text-xs text-muted">Debit notes (credits from this supplier) in this period: {cur} {amount(n(data.purchases.debited))}.</p>}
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
            <LedgerPanel kind="supplier" contactId={picked} range={range} />
          </>
        )}
      </div>
    </FinGuard>
  );
}

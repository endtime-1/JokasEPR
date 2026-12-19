"use client";

import { DocumentButtons } from "./document-actions";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ArrowRightLeft, Banknote, CalendarDays, ChartBar, Egg, ListOrdered, Package, Plus, Receipt, RefreshCw, Store, Tag, Timer, Trash2, TrendingUp, Users, Warehouse as WarehouseIcon } from "lucide-react";
import { DataTable } from "./data-table";
import { ConfirmModal, Modal } from "./ui";
import { useAuth } from "./auth-context";
import { EggSalesRecordPage } from "./egg-sales-record";
import { ALL_TIME, Callout, Card, Kpi, MeterList, Period, PeriodBar, PlainWords, ghs, nf, periodLabel, periodQuery } from "./dash-kit";
import { BarChart, ChartBucket } from "./soya-charts";
import { EGG_COLORS, EggTray, LineChart, Step, Waterfall } from "./egg-sales-charts";
import { ApiEnvelope, apiFetch, getCachedFirst, hasCached, invalidateCache } from "../lib/api";
import { useApiRecovery } from "../lib/use-api-recovery";
import { currencyCode } from "../lib/money";

type Warehouse = { id: string; code?: string; name: string; branchId: string; onHandCrates: number };
type Options = { warehouses: Warehouse[]; eggsProductConfigured: boolean; piecesPerCrate: number };
type Flows = { opening: number; collected: number; bought: number; adjustedUp: number; movedIn: number; sold: number; movedOut: number; writtenOff: number; otherOut: number; closing: number };
type Totals = { count: number; crates: number; pieces: number; revenue: number; avgPrice: number | null; minPrice: number | null; maxPrice: number | null; buyers: number };
type Day = { date: string; sold: number; revenue: number; in: number; out: number; stock: number };
type SaleRow = { id: string; saleNumber: string; saleDate: string; warehouseName: string; buyerName: string | null; crates: number; pieces: number; unitPrice: number; amount: number; notes: string | null };
type Dashboard = {
  perCrate: number;
  period: { from: string | null; to: string; firstDate: string; upToNow: boolean };
  totals: Totals;
  previous: Totals | null;
  stock: { onHand: number; value: number | null; daysOfCover: number | null; last30Sold: number; agrees: boolean; movementsSay: number };
  flows: Flows;
  stores: Array<{ id: string; name: string; onHand: number; flows: Flows; sales: number; revenue: number }>;
  daily: Day[];
  buyers: Array<{ name: string; sales: number; crates: number; revenue: number; avgPrice: number; lastDate: string }>;
  prices: Array<{ price: number; crates: number; sales: number }>;
  weekdays: Array<{ day: string; crates: number; revenue: number; sales: number }>;
  withoutStockOut: number;
  register: SaleRow[];
  registerTotal: number;
};

const inputClass = "min-h-11 w-full rounded-md border border-line px-3";
const today = () => new Date().toISOString().slice(0, 10);
const shortDate = (d: string, year = false) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });

// Days up to a month, weeks up to six months, months after that.
function group(daily: Day[]): Array<{ label: string; fullLabel: string; days: Day[] }> {
  const size = daily.length <= 31 ? "day" : daily.length <= 182 ? "week" : "month";
  const out: Array<{ key: string; label: string; fullLabel: string; days: Day[] }> = [];
  daily.forEach((d, i) => {
    const key = size === "day" ? d.date : size === "week" ? String(Math.floor(i / 7)) : d.date.slice(0, 7);
    let g = out[out.length - 1];
    if (!g || g.key !== key) {
      const month = new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
      g = { key, label: size === "month" ? month : shortDate(d.date), fullLabel: size === "month" ? month : size === "week" ? `Week from ${shortDate(d.date, true)}` : shortDate(d.date, true), days: [] };
      out.push(g);
    }
    g.days.push(d);
  });
  return out;
}

const sumDays = (days: Day[], k: "sold" | "revenue" | "in" | "out") => days.reduce((s, d) => s + d[k], 0);

// "12% up on the days before" — only when a period is chosen and there is something to compare with.
function Change({ now, before }: { now: number; before: number | undefined }) {
  if (before === undefined) return null;
  if (before <= 0) return <span>No sales in the days before</span>;
  const pct = ((now - before) / before) * 100;
  return <span className={pct >= 0 ? "font-semibold text-emerald-700" : "font-semibold text-red-600"}>{pct >= 0 ? "▲" : "▼"} {nf(Math.abs(pct))}% <span className="font-normal text-ink/50">on the days before</span></span>;
}

type Tab = "overview" | "stock" | "buyers" | "register";
const TABS: Array<{ id: Tab; label: string; icon: typeof ChartBar }> = [
  { id: "overview", label: "Overview", icon: ChartBar },
  { id: "stock", label: "How eggs moved", icon: ArrowRightLeft },
  { id: "buyers", label: "Buyers & prices", icon: Users },
  { id: "register", label: "Sales register", icon: ListOrdered }
];

// Accounts allowed to see the figures get the dashboard; the egg seller keeps the simple recording page.
export function EggSalesPage() {
  const { profile, ready } = useAuth();
  if (!ready) return <p className="app-card p-10 text-center text-sm text-ink/45">Loading egg sales…</p>;
  return profile?.permissions?.includes("egg-sales.analytics") ? <EggSalesDashboard /> : <EggSalesRecordPage />;
}

function EggSalesDashboard() {
  const [period, setPeriod] = useState<Period>(ALL_TIME);
  const [tab, setTab] = useState<Tab>("overview");
  const [opts, setOpts] = useState<Options>(() => getCachedFirst<ApiEnvelope<Options>>("/egg-sales/options")?.data ?? { warehouses: [], eggsProductConfigured: true, piecesPerCrate: 30 });
  const [data, setData] = useState<Dashboard | null>(() => getCachedFirst<ApiEnvelope<Dashboard>>("/egg-sales/dashboard")?.data ?? null);
  const [loading, setLoading] = useState(!hasCached("/egg-sales/dashboard"));
  const [loadError, setLoadError] = useState("");
  const [updatedAt, setUpdatedAt] = useState(new Date());
  const [selling, setSelling] = useState(false);
  const [message, setMessage] = useState("");
  const [voidRow, setVoidRow] = useState<SaleRow | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [voidError, setVoidError] = useState("");
  const latest = useRef(0);

  const load = useCallback(() => {
    const run = ++latest.current;
    setLoading(true);
    setLoadError("");
    Promise.all([
      apiFetch<ApiEnvelope<Options>>("/egg-sales/options"),
      apiFetch<ApiEnvelope<Dashboard>>(`/egg-sales/dashboard${periodQuery(period)}`)
    ])
      .then(([o, d]) => {
        if (run !== latest.current) return;
        setOpts(o.data);
        setData(d.data);
        setUpdatedAt(new Date());
      })
      .catch((err: unknown) => { if (run === latest.current) setLoadError(err instanceof Error ? err.message : "Failed to load."); })
      .finally(() => { if (run === latest.current) setLoading(false); });
  }, [period]);
  useEffect(() => { load(); }, [load]);
  useApiRecovery(!data, load);

  function refresh() {
    invalidateCache("/egg-sales", true);
    load();
  }

  async function confirmVoid() {
    if (!voidRow) return;
    setVoiding(true);
    setVoidError("");
    try {
      await apiFetch(`/egg-sales/${voidRow.id}`, { method: "DELETE" });
      setVoidRow(null);
      refresh();
    } catch (err) {
      setVoidError(err instanceof Error ? err.message : "Failed to void sale.");
    } finally {
      setVoiding(false);
    }
  }

  const per = data?.perCrate ?? opts.piecesPerCrate ?? 30;
  const t = data?.totals;
  const f = data?.flows;
  const groups = data ? group(data.daily) : [];
  const soldBuckets: ChartBucket[] = groups.map((g) => ({ label: g.label, fullLabel: g.fullLabel, values: [sumDays(g.days, "sold")] }));
  const moneyBuckets: ChartBucket[] = groups.map((g) => ({ label: g.label, fullLabel: g.fullLabel, values: [sumDays(g.days, "revenue")] }));
  const inOutBuckets: ChartBucket[] = groups.map((g) => ({ label: g.label, fullLabel: g.fullLabel, values: [sumDays(g.days, "in"), sumDays(g.days, "out")] }));

  const lostBetween = f ? Math.max(0, f.movedOut - f.movedIn) : 0;
  const writtenOff = f ? f.writtenOff + f.otherOut : 0;
  const topBuyer = data?.buyers.find((b) => !b.name.startsWith("Walk-in"));
  const bestDay = data ? [...data.weekdays].sort((a, b) => b.crates - a.crates)[0] : null;

  const words: string[] = [];
  if (data && t && f) {
    words.push(t.count === 0 ? "No eggs were sold in this period." : `You sold ${nf(t.crates, 1)} crates (${nf(t.pieces)} eggs) for ${ghs(t.revenue)}, at ${ghs(t.avgPrice)} a crate on average.`);
    words.push(`${nf(data.stock.onHand, 1)} crates are in the egg stores now${data.stock.value !== null ? `, worth about ${ghs(data.stock.value)}` : ""}${data.stock.daysOfCover !== null ? `. At the pace of the last 30 days that lasts about ${nf(data.stock.daysOfCover)} day(s)` : ""}.`);
    if (topBuyer && t.revenue > 0) words.push(`${topBuyer.name} is the biggest buyer: ${ghs(topBuyer.revenue)}, ${nf((topBuyer.revenue / t.revenue) * 100)}% of the money.`);
    if (writtenOff > 0.01 || lostBetween > 0.01) words.push(`${nf(writtenOff, 1)} crates were written off${lostBetween > 0.01 ? ` and ${nf(lostBetween, 1)} crates sent between stores have not arrived` : ""}.`);
    if (bestDay && bestDay.crates > 0) words.push(`${bestDay.day} is the busiest selling day.`);
  }

  const steps: Step[] = f
    ? ([
        { label: "Stock at start", value: f.opening, kind: "total" },
        { label: "Collected from farm", value: f.collected, kind: "in" },
        { label: "Bought or opening", value: f.bought, kind: "in" },
        { label: "Corrected upwards", value: f.adjustedUp, kind: "in" },
        { label: "Sold", value: -f.sold, kind: "sold" },
        { label: "Written off", value: -writtenOff, kind: "out" },
        { label: "Between stores", value: f.movedIn - f.movedOut, kind: "moving" },
        { label: "Stock at end", value: f.closing, kind: "total" }
      ] as Step[]).filter((s) => s.kind === "total" || Math.abs(s.value) >= 0.01)
    : [];

  return (
    <>
      <section className="mb-6 overflow-hidden rounded-3xl border border-amber-200 bg-gradient-to-br from-amber-100 via-amber-50 to-white shadow-panel">
        <div className="flex flex-wrap items-start justify-between gap-4 px-6 pt-6">
          <div>
            <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-800"><Egg className="h-4 w-4" aria-hidden />Egg sales</p>
            <h1 className="mt-2 font-display text-[28px] font-extrabold leading-tight tracking-tight text-ink">Egg sales counter</h1>
            <p className="mt-1 max-w-lg text-sm text-ink/60">Every crate from the egg store to the buyer: what was sold, what it earned and what is left.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={refresh} disabled={loading} className="app-button-secondary">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
              {loading ? "Loading…" : `Updated ${updatedAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`}
            </button>
            <button type="button" onClick={() => { setMessage(""); setSelling(true); }} className="inline-flex min-h-11 items-center gap-2 app-button-primary"><Plus className="h-4 w-4" aria-hidden />Record sale</button>
          </div>
        </div>
        <div className="mt-5 grid gap-px border-t border-amber-200 bg-amber-200/70 sm:grid-cols-3">
          <div className="bg-white/80 px-6 py-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-ink/45">Money from eggs · {periodLabel(period)}</p>
            <p className="mt-1 font-display text-3xl font-extrabold tabular-nums text-ink">{ghs(t?.revenue)}</p>
            <p className="mt-1 text-xs"><Change now={t?.revenue ?? 0} before={data?.previous?.revenue} /></p>
          </div>
          <div className="bg-white/80 px-6 py-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-ink/45">Crates sold</p>
            <p className="mt-1 font-display text-3xl font-extrabold tabular-nums text-ink">{nf(t?.crates, 1)}</p>
            <p className="mt-1 text-xs"><Change now={t?.crates ?? 0} before={data?.previous?.crates} /></p>
          </div>
          <div className="bg-white/80 px-6 py-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-ink/45">In the egg stores now</p>
            <p className="mt-1 font-display text-3xl font-extrabold tabular-nums text-ink">{nf(data?.stock.onHand, 1)} <span className="text-base font-bold text-ink/45">crates</span></p>
            <p className="mt-1 text-xs text-ink/55">{nf((data?.stock.onHand ?? 0) * per)} eggs</p>
          </div>
        </div>
      </section>

      <PeriodBar value={period} onChange={setPeriod} />

      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}
      {message && <p className="mb-4 rounded-md bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>}
      {!loading && opts.warehouses.length === 0 && <Callout>No Egg Store warehouse is set up (or you don&apos;t have access to one). An egg sale needs a warehouse of type &quot;Egg Store&quot;.</Callout>}
      {!loading && opts.warehouses.length > 0 && !opts.eggsProductConfigured && <Callout>No &quot;Eggs&quot; product (SKU &quot;EG&quot;) exists yet. Add it under Settings → Catalog before recording a sale.</Callout>}
      {data && !data.stock.agrees && <Callout tone="red">The stock on record ({nf(data.stock.onHand, 2)} crates) differs from what the movements add up to ({nf(data.stock.movementsSay, 2)} crates). Please check the egg store.</Callout>}
      {data && data.withoutStockOut > 0 && <Callout>{data.withoutStockOut} sale(s) in this period took no eggs out of stock, so the stock may be higher than what is really there.</Callout>}
      {data && data.stock.daysOfCover !== null && data.stock.daysOfCover < 3 && <Callout>Egg stock is low: about {data.stock.daysOfCover} day(s) left at the present selling pace.</Callout>}

      <PlainWords lines={words} />

      <div className="mb-6 flex flex-wrap gap-1 rounded-2xl border border-line bg-white p-1.5 shadow-card" role="tablist">
        {TABS.map((x) => {
          const Icon = x.icon;
          return (
            <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} onClick={() => setTab(x.id)}
              className={`inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition ${tab === x.id ? "bg-brand text-white shadow-sm" : "text-ink/60 hover:bg-field hover:text-ink"}`}>
              <Icon className="h-4 w-4" aria-hidden />{x.label}
            </button>
          );
        })}
      </div>

      {!data || !t || !f ? (
        <p className="app-card p-10 text-center text-sm text-ink/45">{loading ? "Loading egg sales…" : "Nothing to show yet."}</p>
      ) : tab === "overview" ? (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi label="Average price" value={t.avgPrice === null ? "—" : ghs(t.avgPrice)} sub={t.minPrice === null ? "No sales yet" : `Lowest ${ghs(t.minPrice)} · highest ${ghs(t.maxPrice)} a crate`} icon={Tag} tone="amber" />
            <Kpi label="Sales made" value={nf(t.count)} sub={t.count ? `${ghs(t.revenue / t.count)} per sale on average` : "No sales yet"} icon={Receipt} tone="blue" />
            <Kpi label="Named buyers" value={nf(t.buyers)} sub={topBuyer ? `Top: ${topBuyer.name}` : "Add buyer names to see them here"} icon={Users} tone="violet" />
            <Kpi label="Stock lasts" value={data.stock.daysOfCover === null ? "—" : nf(data.stock.daysOfCover)} unit={data.stock.daysOfCover === null ? undefined : "days"} sub={`${nf(data.stock.last30Sold, 1)} crates sold in the last 30 days`} icon={Timer} tone={data.stock.daysOfCover !== null && data.stock.daysOfCover < 3 ? "red" : "teal"} />
          </div>
          <Card className="mb-6" title="Where every 30 eggs went" subtitle="All the eggs available in this period as one tray. A very small part still shows as one egg; the percentage is the exact share." icon={Egg}>
            <div className="p-5">
              <EggTray parts={[
                { label: "Sold", value: f.sold, color: EGG_COLORS.sold },
                { label: "Still in the store", value: f.closing, color: EGG_COLORS.store },
                { label: "Written off", value: writtenOff, color: EGG_COLORS.lost },
                { label: "Between stores, not arrived", value: lostBetween, color: EGG_COLORS.moving }
              ]} />
            </div>
          </Card>
          <div className="mb-6 grid gap-6 lg:grid-cols-2">
            <BarChart title="Crates sold" subtitle="How selling went over time" buckets={soldBuckets} series={[{ name: "Crates sold", color: EGG_COLORS.sold }]} unit="" decimals={1} emptyText="No sales in this period." />
            <BarChart title={`Money from eggs (${currencyCode()})`} subtitle="What those sales earned" buckets={moneyBuckets} series={[{ name: currencyCode(), color: EGG_COLORS.store }]} unit="" emptyText="No sales in this period." />
          </div>
        </>
      ) : tab === "stock" ? (
        <>
          <Card className="mb-6" title="Stock story, in crates" subtitle="Start with what was there, add what came in, take away what left, and you have what remains" icon={ArrowRightLeft}>
            <div className="overflow-x-auto p-4"><div className="min-w-[560px]"><Waterfall steps={steps} /></div></div>
          </Card>
          <div className="mb-6 grid gap-6 lg:grid-cols-2">
            <BarChart title="Eggs in and eggs out" subtitle="Moves between your own stores are not counted" buckets={inOutBuckets} series={[{ name: "Came in", color: EGG_COLORS.in }, { name: "Went out", color: EGG_COLORS.sold }]} mode="grouped" unit="" decimals={1} />
            <Card title="Stock left at the end of each day" subtitle="Crates, all egg stores together" icon={Package}>
              <div className="p-4"><LineChart points={data.daily.map((d) => ({ label: shortDate(d.date, true), value: d.stock }))} color={EGG_COLORS.store} decimals={0} unit=" crates" /></div>
            </Card>
          </div>
          <h3 className="mb-3 text-sm font-bold text-ink">Store by store</h3>
          <div className="mb-6 grid gap-4 lg:grid-cols-2">
            {data.stores.map((s) => {
              const rows: Array<[string, number]> = ([
                ["At the start", s.flows.opening], ["Collected from farm", s.flows.collected], ["Bought or opening", s.flows.bought], ["Corrected upwards", s.flows.adjustedUp], ["Received from another store", s.flows.movedIn],
                ["Sent to another store", -s.flows.movedOut], ["Sold", -s.flows.sold], ["Written off", -(s.flows.writtenOff + s.flows.otherOut)]
              ] as Array<[string, number]>).filter(([, v], i) => i === 0 || Math.abs(v) >= 0.01);
              return (
                <Card key={s.id} title={s.name} subtitle={s.sales ? `${nf(s.sales)} sale(s) · ${ghs(s.revenue)}` : "No sales from this store in this period"} icon={WarehouseIcon}
                  right={<span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">{nf(s.onHand, 1)} crates now</span>}>
                  <dl className="px-5 py-3 text-sm">
                    {rows.map(([label, v], i) => (
                      <div key={label} className="flex justify-between gap-3 border-b border-line/60 py-1.5">
                        <dt className="text-ink/65">{label}</dt>
                        <dd className={`font-semibold tabular-nums ${i === 0 ? "text-ink" : v < 0 ? "text-red-600" : "text-emerald-700"}`}>{i > 0 && v > 0 ? "+" : ""}{nf(v, 1)}</dd>
                      </div>
                    ))}
                    <div className="flex justify-between gap-3 pt-2.5"><dt className="font-bold text-ink">At the end</dt><dd className="font-extrabold tabular-nums text-ink">{nf(s.flows.closing, 1)} crates</dd></div>
                  </dl>
                </Card>
              );
            })}
          </div>
        </>
      ) : tab === "buyers" ? (
        <>
          <div className="mb-6 grid gap-6 lg:grid-cols-2">
            <Card title="Top buyers" subtitle="By money paid in this period" icon={Store}>
              <div className="p-5">
                {data.buyers.length === 0 ? <p className="text-sm text-ink/45">No sales in this period.</p> : (
                  <MeterList color={EGG_COLORS.sold} unit={` ${currencyCode()}`} rows={data.buyers.slice(0, 8).map((b) => ({ label: b.name, value: b.revenue, sub: `${nf(b.crates, 1)} cr`, muted: b.name.startsWith("Walk-in") }))} />
                )}
              </div>
            </Card>
            <Card title="Average price per crate" subtitle={`How the selling price changed over time (${currencyCode()})`} icon={TrendingUp}>
              <div className="p-4">
                <LineChart fromZero={false} color={EGG_COLORS.store} decimals={2} unit={` ${currencyCode()}`}
                  points={groups.filter((g) => sumDays(g.days, "sold") > 0).map((g) => ({ label: g.label, value: sumDays(g.days, "revenue") / sumDays(g.days, "sold") }))} />
              </div>
            </Card>
            <Card title="Prices charged" subtitle="Crates sold at each price" icon={Banknote}>
              <div className="p-5">
                {data.prices.length === 0 ? <p className="text-sm text-ink/45">No sales in this period.</p> : <MeterList color={EGG_COLORS.store} unit=" cr" decimals={1} rows={data.prices.map((p) => ({ label: `${ghs(p.price)} a crate`, value: p.crates, sub: `${nf(p.sales)} sale(s)` }))} />}
              </div>
            </Card>
            <Card title="Which days sell" subtitle="Crates sold on each day of the week" icon={CalendarDays}>
              <div className="p-5"><MeterList color={EGG_COLORS.sold} unit=" cr" decimals={1} rows={data.weekdays.map((w) => ({ label: w.day, value: w.crates, sub: `${nf(w.sales)} sale(s)` }))} /></div>
            </Card>
          </div>
          {data.buyers.length > 0 && (
            <Card className="mb-6" title="Buyer list" subtitle={`Up to 50 buyers, biggest first`} icon={Users}>
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-white"><tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink/45">
                    <th className="px-5 py-2">Buyer</th><th className="px-3 py-2 text-right">Sales</th><th className="px-3 py-2 text-right">Crates</th><th className="px-3 py-2 text-right">Money</th><th className="px-3 py-2 text-right">Avg price</th><th className="px-5 py-2 text-right">Last bought</th>
                  </tr></thead>
                  <tbody className="divide-y divide-line/60">
                    {data.buyers.map((b) => (
                      <tr key={b.name}><td className="px-5 py-2 font-medium text-ink">{b.name}</td><td className="px-3 py-2 text-right tabular-nums">{nf(b.sales)}</td><td className="px-3 py-2 text-right tabular-nums">{nf(b.crates, 1)}</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{ghs(b.revenue)}</td><td className="px-3 py-2 text-right tabular-nums">{ghs(b.avgPrice)}</td><td className="px-5 py-2 text-right text-ink/55">{shortDate(b.lastDate, true)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      ) : (
        <>
          {voidError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{voidError}</p>}
          {data.registerTotal > data.register.length && <p className="mb-3 text-xs text-ink/55">Showing the latest {nf(data.register.length)} of {nf(data.registerTotal)} sales. Choose a shorter period to see older ones. The totals above include all of them.</p>}
          <DataTable<SaleRow>
            rows={data.register}
            loading={loading}
            empty="No egg sales in this period."
            columns={[
              { key: "saleNumber", label: "Sale #" },
              { key: "saleDate", label: "Date", render: (r) => shortDate(r.saleDate, true) },
              { key: "buyerName", label: "Buyer", render: (r) => r.buyerName || "—" },
              { key: "warehouseName", label: "Store" },
              { key: "crates", label: "Crates", align: "right", render: (r) => nf(r.crates, 2) },
              { key: "pieces", label: "Eggs", align: "right", render: (r) => nf(r.pieces) },
              { key: "unitPrice", label: "Price / crate", align: "right", render: (r) => ghs(r.unitPrice) },
              { key: "amount", label: "Total", align: "right", render: (r) => ghs(r.amount) },
              {
                key: "actions", label: "", sortable: false, render: (r) => (
                  <span className="inline-flex items-center gap-1">
                    <DocumentButtons type="egg-sale" id={r.id} filename={`egg-sale-${r.saleNumber}.pdf`} />
                    <button type="button" onClick={() => { setVoidError(""); setVoidRow(r); }} className="rounded-lg p-1.5 text-ink/50 transition hover:bg-red-50 hover:text-red-600" title="Void sale">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </span>
                )
              }
            ]}
          />
        </>
      )}

      <Modal open={selling} onClose={() => setSelling(false)} title="Record an egg sale" size="lg">
        <SaleForm opts={opts} onSaved={(text) => { setSelling(false); setMessage(text); refresh(); }} />
      </Modal>
      <ConfirmModal
        open={!!voidRow}
        onClose={() => setVoidRow(null)}
        onConfirm={confirmVoid}
        loading={voiding}
        title="Void this egg sale?"
        message={`This will reverse ${voidRow?.saleNumber} and put ${voidRow?.crates ?? 0} crate(s) back into stock. This can't be undone.`}
        confirmLabel="Void sale"
      />
    </>
  );
}

function SaleForm({ opts, onSaved }: { opts: Options; onSaved: (message: string) => void }) {
  const [form, setForm] = useState({ warehouseId: "", buyerName: "", saleNumber: "", quantity: "", unit: "CRATES" as "PIECES" | "CRATES", unitPriceCrate: "", saleDate: today(), notes: "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const warehouse = opts.warehouses.find((w) => w.id === form.warehouseId) ?? opts.warehouses[0];
  const per = opts.piecesPerCrate || 30;
  const quantity = Number(form.quantity) || 0;
  const crates = form.unit === "CRATES" ? quantity : quantity / per;
  const pieces = form.unit === "PIECES" ? quantity : quantity * per;
  const total = crates * (Number(form.unitPriceCrate) || 0);
  const tooMany = !!warehouse && crates > warehouse.onHandCrates;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!warehouse || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await apiFetch<ApiEnvelope<{ saleNumber: string; quantityCrates: number | string }>>("/egg-sales", {
        method: "POST",
        body: JSON.stringify({
          warehouseId: warehouse.id,
          buyerName: form.buyerName || undefined,
          quantity,
          unit: form.unit,
          unitPriceCrate: Number(form.unitPriceCrate),
          saleDate: form.saleDate || undefined,
          saleNumber: form.saleNumber || undefined,
          notes: form.notes || undefined
        })
      });
      onSaved(`Sold ${Number(res.data.quantityCrates)} crate(s) — ${res.data.saleNumber}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record egg sale.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
      <label className="grid gap-1 text-sm font-semibold">Date<input required type="date" max={today()} className={inputClass} value={form.saleDate} onChange={(e) => setForm({ ...form, saleDate: e.target.value })} /></label>
      <label className="grid gap-1 text-sm font-semibold">Buyer (optional)<input className={inputClass} value={form.buyerName} onChange={(e) => setForm({ ...form, buyerName: e.target.value })} placeholder="Walk-in / customer name" /></label>
      <label className="grid gap-1 text-sm font-semibold sm:col-span-2">
        Egg store
        <select required className={inputClass} value={warehouse?.id ?? ""} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
          {opts.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} — {w.onHandCrates} crate(s) on hand</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">
        Quantity
        <span className="flex gap-2">
          <input required type="number" min={0} step="any" className={inputClass} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
          <select aria-label="Unit" className="min-h-11 rounded-md border border-line px-2" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value as "PIECES" | "CRATES" })}>
            <option value="CRATES">Crates</option>
            <option value="PIECES">Pieces</option>
          </select>
        </span>
      </label>
      <label className="grid gap-1 text-sm font-semibold">Price per crate ({currencyCode()})<input required type="number" min={0} step="0.01" className={inputClass} value={form.unitPriceCrate} onChange={(e) => setForm({ ...form, unitPriceCrate: e.target.value })} /></label>
      <label className="grid gap-1 text-sm font-semibold">Sale # (optional)<input className={inputClass} value={form.saleNumber} onChange={(e) => setForm({ ...form, saleNumber: e.target.value })} placeholder="Made for you if left blank" /></label>
      <label className="grid gap-1 text-sm font-semibold">Notes<input className={inputClass} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>

      {/* A receipt that fills in as you type, so mistakes are seen before saving. */}
      <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/60 px-4 py-3 sm:col-span-2">
        <div className="flex items-baseline justify-between gap-3 text-sm text-ink/65"><span>{nf(crates, 2)} crate(s) · {nf(pieces)} egg(s)</span><span>× {ghs(Number(form.unitPriceCrate) || 0)}</span></div>
        <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-dashed border-amber-300 pt-2"><span className="text-xs font-bold uppercase tracking-wider text-ink/50">To collect</span><span className="font-display text-3xl font-extrabold tabular-nums text-ink">{ghs(total)}</span></div>
        {warehouse && quantity > 0 && !tooMany && <p className="mt-1 text-xs text-ink/50">{nf(warehouse.onHandCrates - crates, 2)} crate(s) will remain in {warehouse.name}.</p>}
      </div>

      {tooMany && warehouse && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">Only {warehouse.onHandCrates} crate(s) on hand at {warehouse.name} — this will be rejected.</p>}
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">{error}</p>}
      <button disabled={submitting || !warehouse} className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary disabled:opacity-60 sm:col-span-2" type="submit">
        {submitting ? "Recording…" : "Record sale"}
      </button>
    </form>
  );
}

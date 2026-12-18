"use client";

import { ReactNode, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarDays, ChartBar, ChevronLeft, ChevronRight, CircleAlert, CircleCheckBig,
  Download, Droplets, Factory, FlaskConical, Package, PackageCheck, Printer, RefreshCw, ShoppingCart, Truck, Wallet, Warehouse
} from "lucide-react";
import { ApiEnvelope, apiFetch, downloadReport } from "../lib/api";
import { PageHeader } from "./ui";
import { BarChart, SOYA_COLORS, bucketize } from "./soya-charts";
import { FlowDiagram, YieldGauge, plainSummary } from "./soya-visuals";
import { currencyCode } from "../lib/money";

// 1 bag = 50 kg. 1 litre of oil = 1 kg.
const BAG_KG = 50;

type Dest = { warehouseId: string; warehouseName: string; kind: string; oilL: number; cakeKg: number; count: number };
type StockBucket = { total: number; byWarehouse: { warehouseId: string; name: string; kind: string; qty: number }[] };
type Report = {
  period: { startDate: string; endDate: string; days: number };
  expectedOilYieldPct: number;
  summary: {
    deliveries: number; deliveredKg: number; deliveredCost: number; batches: number; processedKg: number;
    oilL: number; expectedOilL: number; oilVarianceL: number; oilVariancePct: number | null; oilYieldPct: number;
    cakeKg: number; cakeYieldPct: number; wasteKg: number; wastePct: number;
    beansInStoreKg: number; oilInStoreL: number; cakeInStoreKg: number; salesAmount: number; avgDailyProcessedKg: number; daysOfBeans: number | null;
  };
  comparison: { deliveredKgChangePct: number | null; processedKgChangePct: number | null; oilChangePct: number | null; cakeChangePct: number | null; wasteChangePct: number | null; salesChangePct: number | null };
  flow: {
    oil: { producedL: number; soldL: number; soldAmount: number; toFeedRoomL: number; toOtherStoresL: number; inStoreL: number };
    cake: { producedKg: number; soldKg: number; soldAmount: number; toFeedRoomKg: number; toOtherStoresKg: number; inStoreKg: number };
  };
  sales: {
    oil: { qty: number; amount: number; avgPrice: number; count: number }; cake: { qty: number; amount: number; avgPrice: number; count: number }; totalAmount: number;
    customers: Array<{ customer: string; oilL: number; cakeKg: number; amount: number; sales: number }>;
  };
  transferDestinations: Dest[];
  stockNow: { beans: StockBucket; oil: StockBucket; cake: StockBucket };
  daily: Array<{ date: string; deliveredKg: number; processedKg: number; oilL: number; cakeKg: number; wasteKg: number; soldOilL: number; soldCakeKg: number; salesAmount: number; batches: number }>;
  deliveries: Array<{ id: string; receivedAt: string; receiptNumber: string; supplierName: string; warehouse: string; quantityKg: number; unitCost: number; totalCost: number; moisturePercent: number | null; qualityStatus: string }>;
  batches: Array<{ id: string; batchNumber: string; processingDate: string; status: string; beansUsedKg: number; oilL: number; expectedOilL: number; oilVarianceL: number; cakeKg: number; wasteKg: number }>;
  quality: { deliveries: { accepted: number; pending: number; rejected: number }; batchChecks: { passed: number; pending: number; failed: number; total: number; passRatePct: number | null } };
  costs: { beans: number; labor: number; packaging: number; overhead: number; total: number; expectedSales: number; profitMarginPct: number };
  insights: Array<{ level: "critical" | "warning" | "info" | "good"; text: string }>;
};

const fmt = (n: number | null | undefined, d = 0) => Number(n ?? 0).toLocaleString("en-GH", { minimumFractionDigits: d, maximumFractionDigits: d });
const ghs = (n: number) => `${currencyCode()} ${fmt(n, 2)}`;
const bags = (kg: number) => fmt(kg / BAG_KG, 1);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => iso(new Date(new Date(`${s}T00:00:00Z`).getTime() + n * 86400000));
const longDate = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
function weekStart(s: string) { const d = new Date(`${s}T00:00:00Z`); return addDays(s, -((d.getUTCDay() + 6) % 7)); }

type Tone = "brand" | "green" | "blue" | "amber" | "red" | "purple" | "teal" | "orange";
const TONES: Record<Tone, { card: string; icon: string; val: string }> = {
  brand: { card: "from-white border-line", icon: "bg-brand/10 text-brand", val: "text-ink" },
  green: { card: "from-emerald-50 border-emerald-200", icon: "bg-emerald-100 text-emerald-600", val: "text-emerald-700" },
  blue: { card: "from-blue-50 border-blue-200", icon: "bg-blue-100 text-blue-600", val: "text-blue-700" },
  amber: { card: "from-amber-50 border-amber-200", icon: "bg-amber-100 text-amber-600", val: "text-amber-700" },
  orange: { card: "from-orange-50 border-orange-200", icon: "bg-orange-100 text-orange-600", val: "text-orange-700" },
  red: { card: "from-red-50 border-red-200", icon: "bg-red-100 text-red-600", val: "text-red-700" },
  purple: { card: "from-purple-50 border-purple-200", icon: "bg-purple-100 text-purple-600", val: "text-purple-700" },
  teal: { card: "from-teal-50 border-teal-200", icon: "bg-teal-100 text-teal-600", val: "text-teal-700" }
};

function Delta({ pct, goodWhenUp = true }: { pct: number | null; goodWhenUp?: boolean }) {
  if (pct === null) return <span className="text-[11px] text-ink/35">no prior data</span>;
  const up = pct >= 0;
  const good = up === goodWhenUp;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-bold ${good ? "bg-emerald-100 text-emerald-700" : "bg-red-100 text-red-700"}`}>
      <Icon className="h-3 w-3" aria-hidden />{Math.abs(pct)}% vs last period
    </span>
  );
}

function Kpi({ label, value, sub, icon: Icon, tone = "brand", delta }: { label: string; value: string; sub?: string; icon: typeof ChartBar; tone?: Tone; delta?: ReactNode }) {
  const t = TONES[tone];
  return (
    <article className={`relative overflow-hidden rounded-2xl border bg-gradient-to-b ${t.card} to-white p-5 shadow-card`}>
      <span className={`grid h-10 w-10 place-items-center rounded-xl ${t.icon}`}><Icon className="h-5 w-5" aria-hidden /></span>
      <strong className={`mt-4 block font-display text-[26px] font-extrabold leading-none tabular-nums tracking-tight ${t.val}`}>{value}</strong>
      <p className="mt-2.5 text-[11px] font-semibold uppercase leading-snug tracking-wide text-ink/50">{label}</p>
      {sub && <p className="mt-1 text-xs text-ink/45">{sub}</p>}
      {delta && <div className="mt-2">{delta}</div>}
    </article>
  );
}

function Section({ title, subtitle, icon: Icon, children, right }: { title: string; subtitle?: string; icon: typeof ChartBar; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="app-card mb-6 overflow-hidden break-inside-avoid">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10 text-brand"><Icon className="h-4 w-4" aria-hidden /></span>
          <div>
            <h3 className="text-sm font-bold text-ink">{title}</h3>
            {subtitle && <p className="text-xs text-ink/50">{subtitle}</p>}
          </div>
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

const INSIGHT: Record<Report["insights"][number]["level"], { cls: string; dot: string }> = {
  critical: { cls: "border-red-200 bg-red-50 text-red-800", dot: "bg-red-500" },
  warning: { cls: "border-amber-200 bg-amber-50 text-amber-900", dot: "bg-amber-500" },
  info: { cls: "border-blue-200 bg-blue-50 text-blue-800", dot: "bg-blue-500" },
  good: { cls: "border-emerald-200 bg-emerald-50 text-emerald-800", dot: "bg-emerald-500" }
};

function Th({ children, right }: { children: ReactNode; right?: boolean }) {
  return <th className={`whitespace-nowrap px-3 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/50 ${right ? "text-right" : "text-left"}`}>{children}</th>;
}
function Td({ children, right, bold, cls = "" }: { children: ReactNode; right?: boolean; bold?: boolean; cls?: string }) {
  return <td className={`whitespace-nowrap px-3 py-2.5 text-sm tabular-nums ${right ? "text-right" : "text-left"} ${bold ? "font-bold text-ink" : "text-ink/75"} ${cls}`}>{children}</td>;
}

// A name, a bar and a figure per row, bars on one scale so they compare honestly.
function MeterList({ rows, unit, color }: { rows: Array<{ label: string; value: number; sub?: string }>; unit: string; color: string }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="space-y-3.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium text-ink/75">{r.label}</span>
            <span className="font-bold tabular-nums text-ink">{fmt(r.value, 1)}{unit}{r.sub && <span className="ml-1.5 text-xs font-normal text-ink/45">{r.sub}</span>}</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full transition-all duration-700" style={{ width: `${(r.value / max) * 100}%`, background: color }} /></div>
        </li>
      ))}
    </ul>
  );
}

function KindChip({ kind }: { kind: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${kind === "FEED_ROOM" ? "bg-orange-100 text-orange-800" : "bg-field text-ink/60"}`}>{kind === "FEED_ROOM" ? "Feed room" : "Store"}</span>;
}

export function SoyaReportsPage() {
  const [start, setStart] = useState(() => weekStart(iso(new Date())));
  const [end, setEnd] = useState(() => addDays(weekStart(iso(new Date())), 6));
  const [data, setData] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setErr("");
    apiFetch<ApiEnvelope<Report>>(`/soya-processing/reports/weekly?startDate=${start}&endDate=${end}`)
      .then((r) => setData(r.data))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "Failed to load report"))
      .finally(() => setLoading(false));
  }, [start, end]);
  useEffect(load, [load]);

  const shift = (dir: 1 | -1) => {
    const span = Math.round((new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) / 86400000) + 1;
    setStart(addDays(start, dir * span)); setEnd(addDays(end, dir * span));
  };
  const thisWeek = () => { const s = weekStart(iso(new Date())); setStart(s); setEnd(addDays(s, 6)); };
  const lastWeek = () => { const s = addDays(weekStart(iso(new Date())), -7); setStart(s); setEnd(addDays(s, 6)); };
  const thisMonth = () => { const n = new Date(); setStart(iso(new Date(Date.UTC(n.getFullYear(), n.getMonth(), 1)))); setEnd(iso(n)); };

  async function exportCsv() {
    setDownloading(true);
    try { await downloadReport(`/soya-processing/reports/weekly.csv?startDate=${start}&endDate=${end}`, `soya-report-${start}-to-${end}.csv`); }
    catch (e: unknown) { setErr(e instanceof Error ? e.message : "Download failed"); }
    finally { setDownloading(false); }
  }

  const s = data?.summary;
  const c = data?.comparison;
  const outputBuckets = data ? bucketize(data.daily.map((d) => ({ date: d.date, v: [d.oilL, d.cakeKg, d.wasteKg] })), data.period.startDate, data.period.endDate, 3) : [];
  const beansBuckets = data ? bucketize(data.daily.map((d) => ({ date: d.date, v: [d.deliveredKg, d.processedKg] })), data.period.startDate, data.period.endDate, 2) : [];
  const salesBuckets = data ? bucketize(data.daily.map((d) => ({ date: d.date, v: [d.soldOilL, d.soldCakeKg] })), data.period.startDate, data.period.endDate, 2) : [];

  return (
    <>
      <PageHeader
        kicker="Soya Processing"
        title="Weekly Production & Stock Report"
        description="Beans delivered and processed, oil and cake produced, where they went (market, feed room, stores), what is left in store, quality and cost — for any week or custom period."
        actions={
          <>
            <button onClick={load} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink/70 hover:text-ink print:hidden"><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden />Refresh</button>
            <button onClick={() => window.print()} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink/70 hover:text-ink print:hidden"><Printer className="h-4 w-4" aria-hidden />Print / PDF</button>
            <button onClick={exportCsv} disabled={downloading || !data} className="inline-flex min-h-9 items-center gap-2 app-button-primary disabled:opacity-50 print:hidden"><Download className="h-4 w-4" aria-hidden />{downloading ? "Exporting…" : "Export CSV"}</button>
          </>
        }
      />

      <div className="app-card mb-6 flex flex-wrap items-end gap-3 p-4 print:hidden">
        <div className="flex items-center gap-1">
          <button onClick={() => shift(-1)} aria-label="Previous period" className="grid h-10 w-10 place-items-center rounded-lg border border-line bg-white text-ink/60 hover:text-ink"><ChevronLeft className="h-4 w-4" /></button>
          <button onClick={() => shift(1)} aria-label="Next period" className="grid h-10 w-10 place-items-center rounded-lg border border-line bg-white text-ink/60 hover:text-ink"><ChevronRight className="h-4 w-4" /></button>
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-ink/55">From</label>
          <input type="date" value={start} max={end} onChange={(e) => e.target.value && setStart(e.target.value)} className="min-h-10 app-control" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-ink/55">To</label>
          <input type="date" value={end} min={start} onChange={(e) => e.target.value && setEnd(e.target.value)} className="min-h-10 app-control" />
        </div>
        <div className="flex flex-wrap gap-2">
          {[["This week", thisWeek], ["Last week", lastWeek], ["This month", thisMonth]].map(([label, fn]) => (
            <button key={label as string} onClick={fn as () => void} className="min-h-10 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink/65 hover:border-brand hover:text-brand">{label as string}</button>
          ))}
        </div>
        <p className="ml-auto flex items-center gap-1.5 text-sm font-semibold text-ink/60"><CalendarDays className="h-4 w-4" aria-hidden />{longDate(start)} – {longDate(end)}{data ? ` · ${data.period.days} days` : ""}</p>
      </div>

      {err && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          <CircleAlert className="h-4 w-4 shrink-0" /><span>{err}</span>
          <button onClick={() => setErr("")} className="ml-auto text-red-400 hover:text-red-600">✕</button>
        </div>
      )}
      {loading && !data && <div className="app-card p-10 text-center text-sm text-ink/50">Building report…</div>}

      {data && s && c && (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi label="Beans delivered" value={`${fmt(s.deliveredKg)} kg`} sub={`${bags(s.deliveredKg)} bags · ${s.deliveries} deliver${s.deliveries === 1 ? "y" : "ies"} · ${ghs(s.deliveredCost)}`} icon={Truck} tone="purple" delta={<Delta pct={c.deliveredKgChangePct} />} />
            <Kpi label="Beans processed" value={`${fmt(s.processedKg)} kg`} sub={`${bags(s.processedKg)} bags · ${s.batches} batch${s.batches === 1 ? "" : "es"}`} icon={Factory} tone="green" delta={<Delta pct={c.processedKgChangePct} />} />
            <Kpi label="Oil produced" value={`${fmt(s.oilL, 1)} L`} sub={`Expected ${fmt(s.expectedOilL, 1)} L at ${data.expectedOilYieldPct}% · actual ${s.oilYieldPct}%`} icon={Droplets} tone="blue" delta={<Delta pct={c.oilChangePct} />} />
            <Kpi label="Cake produced" value={`${fmt(s.cakeKg)} kg`} sub={`${bags(s.cakeKg)} bags · ${s.cakeYieldPct}% of beans`} icon={Package} tone="orange" delta={<Delta pct={c.cakeChangePct} />} />
            <Kpi label="Beans in store now" value={`${fmt(s.beansInStoreKg)} kg`} sub={`${bags(s.beansInStoreKg)} bags${s.daysOfBeans !== null ? ` · about ${fmt(s.daysOfBeans, 1)} days of processing` : ""}`} icon={Warehouse} tone="teal" />
            <Kpi label="Oil in store now" value={`${fmt(s.oilInStoreL, 1)} L`} sub="1 litre = 1 kg" icon={PackageCheck} tone="blue" />
            <Kpi label="Cake in store now" value={`${fmt(s.cakeInStoreKg)} kg`} sub={`${bags(s.cakeInStoreKg)} bags`} icon={PackageCheck} tone="orange" />
            <Kpi label="Sold to market" value={ghs(s.salesAmount)} sub={`Oil ${fmt(data.sales.oil.qty, 1)} L · Cake ${fmt(data.sales.cake.qty)} kg`} icon={ShoppingCart} tone="green" delta={<Delta pct={c.salesChangePct} />} />
          </div>

          {/* In plain words */}
          <section className="mb-6 rounded-2xl border border-brand/20 bg-gradient-to-r from-brand/5 via-white to-white p-5 shadow-card">
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-brand">In simple words · {longDate(data.period.startDate)} – {longDate(data.period.endDate)}</p>
            <ul className="space-y-1.5 text-[17px] leading-relaxed text-ink/80">
              {plainSummary({
                periodLabel: "", deliveredKg: s.deliveredKg, processedKg: s.processedKg, oilL: s.oilL, expectedOilL: s.expectedOilL, cakeKg: s.cakeKg,
                oilSoldL: data.flow.oil.soldL, oilToFeedL: data.flow.oil.toFeedRoomL, cakeSoldKg: data.flow.cake.soldKg, cakeToFeedKg: data.flow.cake.toFeedRoomKg, salesAmount: s.salesAmount
              }).map((l, i) => <li key={i} className="flex gap-2.5"><span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />{l}</li>)}
            </ul>
          </section>

          {data.insights.length > 0 && (
            <div className="mb-6 grid gap-2.5 md:grid-cols-2">
              {data.insights.map((i, idx) => (
                <div key={idx} className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium ${INSIGHT[i.level].cls}`}>
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${INSIGHT[i.level].dot}`} />{i.text}
                </div>
              ))}
            </div>
          )}

          <Section title="The journey of the beans" subtitle="From the plant to where the oil and cake ended up. The thicker the band, the more it is." icon={Factory}>
            <FlowDiagram data={{ processedKg: s.processedKg, oilL: s.oilL, cakeKg: s.cakeKg, wasteKg: s.wasteKg,
              oil: { soldL: data.flow.oil.soldL, soldAmount: data.flow.oil.soldAmount, toFeedRoomL: data.flow.oil.toFeedRoomL, toOtherStoresL: data.flow.oil.toOtherStoresL },
              cake: { soldKg: data.flow.cake.soldKg, soldAmount: data.flow.cake.soldAmount, toFeedRoomKg: data.flow.cake.toFeedRoomKg, toOtherStoresKg: data.flow.cake.toOtherStoresKg } }} />
          </Section>

          <div className="mb-6 grid gap-6 lg:grid-cols-3">
            <Section title="Is the plant giving enough oil?" subtitle="Oil from each 100 kg of beans, against the target" icon={Droplets}>
              <div className="p-5">
                <YieldGauge actualPct={s.oilYieldPct} expectedPct={data.expectedOilYieldPct} hasData={s.processedKg > 0} />
                <p className="mt-3 text-center text-sm text-ink/60">{s.processedKg > 0 ? <>Expected <b className="text-ink">{fmt(s.expectedOilL, 1)} L</b>, got <b className="text-ink">{fmt(s.oilL, 1)} L</b>.</> : "No beans processed in this period."}</p>
              </div>
            </Section>
            <div className="lg:col-span-2">
              <BarChart title="Daily output" subtitle="Oil, cake and waste produced (kg; 1 litre of oil = 1 kg)" unit=" kg" decimals={0}
                series={[{ name: "Oil", color: SOYA_COLORS.oil }, { name: "Cake", color: SOYA_COLORS.cake }, { name: "Waste", color: SOYA_COLORS.waste }]} buckets={outputBuckets} />
            </div>
          </div>

          <div className="mb-6 grid gap-6 lg:grid-cols-2">
            <BarChart title="Beans delivered vs processed" subtitle="Kg of beans received against kg put through the plant" unit=" kg" mode="grouped"
              series={[{ name: "Delivered", color: SOYA_COLORS.delivered }, { name: "Processed", color: SOYA_COLORS.processed }]} buckets={beansBuckets} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Oil — where it went" subtitle="Litres in this period; “in store” is what is on hand right now" icon={Droplets}>
              <div className="p-5">
                <MeterList color={SOYA_COLORS.oil} unit=" L" rows={[
                  { label: "Produced", value: data.flow.oil.producedL },
                  { label: "Sold to market", value: data.flow.oil.soldL, sub: ghs(data.flow.oil.soldAmount) },
                  { label: "Sent to feed room", value: data.flow.oil.toFeedRoomL },
                  { label: "Sent to other stores", value: data.flow.oil.toOtherStoresL },
                  { label: "In store now", value: data.flow.oil.inStoreL }
                ]} />
              </div>
            </Section>
            <Section title="Cake — where it went" subtitle="Kg in this period; “in store” is what is on hand right now" icon={Package}>
              <div className="p-5">
                <MeterList color={SOYA_COLORS.cake} unit=" kg" rows={[
                  { label: "Produced", value: data.flow.cake.producedKg, sub: `${bags(data.flow.cake.producedKg)} bags` },
                  { label: "Sold to market", value: data.flow.cake.soldKg, sub: ghs(data.flow.cake.soldAmount) },
                  { label: "Sent to feed room", value: data.flow.cake.toFeedRoomKg, sub: `${bags(data.flow.cake.toFeedRoomKg)} bags` },
                  { label: "Sent to other stores", value: data.flow.cake.toOtherStoresKg },
                  { label: "In store now", value: data.flow.cake.inStoreKg, sub: `${bags(data.flow.cake.inStoreKg)} bags` }
                ]} />
              </div>
            </Section>
          </div>

          <Section title="In store right now" subtitle="Beans, oil and cake on hand in each warehouse" icon={Warehouse}>
            <div className="grid gap-px bg-line md:grid-cols-3">
              {([["Beans", data.stockNow.beans, " kg", SOYA_COLORS.delivered, true], ["Oil", data.stockNow.oil, " L", SOYA_COLORS.oil, false], ["Cake", data.stockNow.cake, " kg", SOYA_COLORS.cake, true]] as const).map(([name, b, unit, color, showBags]) => (
                <div key={name} className="bg-white p-5">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-ink/45">{name}</p>
                  <p className="mt-1 text-xl font-extrabold tabular-nums text-ink">{fmt(b.total, 1)}{unit}{showBags && <span className="ml-2 text-sm font-semibold text-ink/45">{bags(b.total)} bags</span>}</p>
                  <div className="mt-3">
                    {b.byWarehouse.length === 0 ? <p className="text-xs text-ink/40">Nothing in store.</p> : <MeterList color={color} unit={unit} rows={b.byWarehouse.map((w) => ({ label: w.name, value: w.qty }))} />}
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section title="Transfers by destination" subtitle="Oil and cake moved out of the soya stores in this period" icon={Truck}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px]">
                <thead className="border-b border-line bg-field/60"><tr><Th>Warehouse</Th><Th>Type</Th><Th right>Oil (L)</Th><Th right>Cake (kg)</Th><Th right>Cake (bags)</Th><Th right>Transfers</Th></tr></thead>
                <tbody className="divide-y divide-line/70">
                  {data.transferDestinations.map((d) => (
                    <tr key={d.warehouseId}><Td bold>{d.warehouseName}</Td><td className="px-3 py-2.5"><KindChip kind={d.kind} /></td><Td right>{d.oilL > 0 ? fmt(d.oilL, 1) : "–"}</Td><Td right>{d.cakeKg > 0 ? fmt(d.cakeKg) : "–"}</Td><Td right>{d.cakeKg > 0 ? bags(d.cakeKg) : "–"}</Td><Td right>{d.count}</Td></tr>
                  ))}
                  {data.transferDestinations.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-ink/45">No transfers in this period.</td></tr>}
                </tbody>
              </table>
            </div>
          </Section>

          <div className="mb-6 grid gap-6 lg:grid-cols-2">
            <BarChart title="Sold to market" subtitle="Oil and cake sold each day (kg; 1 litre of oil = 1 kg)" unit=" kg" decimals={0}
              series={[{ name: "Oil", color: SOYA_COLORS.oil }, { name: "Cake", color: SOYA_COLORS.cake }]} buckets={salesBuckets} emptyText="No sales in this period." />
            <Section title="Sales to market" subtitle="Quantity, revenue and average price" icon={ShoppingCart}>
              <div className="grid grid-cols-2 gap-px border-b border-line bg-line">
                <div className="bg-white p-4"><p className="text-[11px] font-bold uppercase tracking-wide text-ink/45">Oil sold</p><p className="mt-1 text-lg font-extrabold text-ink">{fmt(data.sales.oil.qty, 1)} L</p><p className="text-xs text-ink/55">{ghs(data.sales.oil.amount)} · avg {ghs(data.sales.oil.avgPrice)}/L</p></div>
                <div className="bg-white p-4"><p className="text-[11px] font-bold uppercase tracking-wide text-ink/45">Cake sold</p><p className="mt-1 text-lg font-extrabold text-ink">{fmt(data.sales.cake.qty)} kg <span className="text-sm font-semibold text-ink/45">{bags(data.sales.cake.qty)} bags</span></p><p className="text-xs text-ink/55">{ghs(data.sales.cake.amount)} · avg {ghs(data.sales.cake.avgPrice)}/kg</p></div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[420px]">
                  <thead className="border-b border-line bg-field/60"><tr><Th>Customer</Th><Th right>Oil (L)</Th><Th right>Cake (kg)</Th><Th right>Amount</Th></tr></thead>
                  <tbody className="divide-y divide-line/70">
                    {data.sales.customers.map((cu) => <tr key={cu.customer}><Td bold>{cu.customer}</Td><Td right>{cu.oilL > 0 ? fmt(cu.oilL, 1) : "–"}</Td><Td right>{cu.cakeKg > 0 ? fmt(cu.cakeKg) : "–"}</Td><Td right bold>{ghs(cu.amount)}</Td></tr>)}
                    {data.sales.customers.length === 0 && <tr><td colSpan={4} className="px-4 py-8 text-center text-sm text-ink/45">No sales in this period.</td></tr>}
                  </tbody>
                </table>
              </div>
            </Section>
          </div>

          <Section title="Bean deliveries" subtitle={`${data.deliveries.length} deliver${data.deliveries.length === 1 ? "y" : "ies"} in this period`} icon={Truck}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px]">
                <thead className="border-b border-line bg-field/60"><tr><Th>Date</Th><Th>Supplier</Th><Th>Receipt</Th><Th>Warehouse</Th><Th right>Bags</Th><Th right>Kg</Th><Th right>Cost / bag</Th><Th right>Cost / kg</Th><Th right>Total cost</Th><Th right>Moisture</Th><Th>Status</Th></tr></thead>
                <tbody className="divide-y divide-line/70">
                  {data.deliveries.map((d) => (
                    <tr key={d.id}><Td>{longDate(d.receivedAt)}</Td><Td bold>{d.supplierName}</Td><Td>{d.receiptNumber}</Td><Td>{d.warehouse}</Td><Td right bold>{bags(d.quantityKg)}</Td><Td right>{fmt(d.quantityKg)}</Td><Td right>{ghs(d.unitCost * BAG_KG)}</Td><Td right>{ghs(d.unitCost)}</Td><Td right bold>{ghs(d.totalCost)}</Td><Td right>{d.moisturePercent === null ? "–" : `${fmt(d.moisturePercent, 1)}%`}</Td>
                      <td className="px-3 py-2.5"><span className="rounded-full bg-field px-2.5 py-0.5 text-[11px] font-bold text-ink/60">{d.qualityStatus}</span></td></tr>
                  ))}
                  {data.deliveries.length === 0 && <tr><td colSpan={11} className="px-4 py-10 text-center text-sm text-ink/45">No bean deliveries in this period.</td></tr>}
                </tbody>
              </table>
            </div>
          </Section>

          <Section title="Processing batches" subtitle={`${data.batches.length} batch${data.batches.length === 1 ? "" : "es"} · expected oil is ${data.expectedOilYieldPct}% of the beans used`} icon={Factory}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px]">
                <thead className="border-b border-line bg-field/60"><tr><Th>Batch</Th><Th>Date</Th><Th right>Beans used (kg)</Th><Th right>Bags</Th><Th right>Oil (L)</Th><Th right>Expected (L)</Th><Th right>Variance (L)</Th><Th right>Cake (kg)</Th><Th right>Waste (kg)</Th><Th>Status</Th></tr></thead>
                <tbody className="divide-y divide-line/70">
                  {data.batches.map((b) => (
                    <tr key={b.id}><Td bold>{b.batchNumber}</Td><Td>{longDate(b.processingDate)}</Td><Td right>{fmt(b.beansUsedKg)}</Td><Td right>{bags(b.beansUsedKg)}</Td><Td right bold>{fmt(b.oilL, 1)}</Td><Td right>{fmt(b.expectedOilL, 1)}</Td>
                      <Td right cls={b.oilVarianceL < 0 ? "text-red-600" : "text-emerald-700"}>{b.oilVarianceL > 0 ? "+" : ""}{fmt(b.oilVarianceL, 1)}</Td><Td right>{fmt(b.cakeKg)}</Td><Td right>{fmt(b.wasteKg)}</Td>
                      <td className="px-3 py-2.5"><span className="rounded-full bg-field px-2.5 py-0.5 text-[11px] font-bold text-ink/60">{b.status.replace(/_/g, " ")}</span></td></tr>
                  ))}
                  {data.batches.length === 0 && <tr><td colSpan={10} className="px-4 py-10 text-center text-sm text-ink/45">No batches in this period.</td></tr>}
                </tbody>
              </table>
            </div>
          </Section>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Production cost" subtitle="Where the money went" icon={Wallet}>
              <div className="p-5">
                {data.costs.total > 0 ? (
                  <dl className="space-y-2 text-sm">
                    {[["Beans", data.costs.beans], ["Labour", data.costs.labor], ["Packaging", data.costs.packaging], ["Overheads", data.costs.overhead]].map(([label, v]) => (
                      <div key={label as string} className="flex items-center justify-between"><dt className="text-ink/65">{label as string}</dt><dd className="font-bold tabular-nums text-ink">{ghs(v as number)} <span className="text-xs font-normal text-ink/40">({fmt(((v as number) / data.costs.total) * 100, 0)}%)</span></dd></div>
                    ))}
                    <div className="flex items-center justify-between border-t border-line pt-2"><dt className="font-bold text-ink">Total cost</dt><dd className="font-extrabold tabular-nums text-ink">{ghs(data.costs.total)}</dd></div>
                    <div className="grid grid-cols-2 gap-3 pt-3 text-center">
                      <div className="rounded-xl bg-field p-3"><p className="text-[11px] font-bold uppercase text-ink/45">Expected sales</p><p className="mt-1 font-extrabold text-ink">{ghs(data.costs.expectedSales)}</p></div>
                      <div className={`rounded-xl p-3 ${data.costs.profitMarginPct >= 0 ? "bg-emerald-50" : "bg-red-50"}`}><p className="text-[11px] font-bold uppercase text-ink/45">Margin</p><p className={`mt-1 font-extrabold ${data.costs.profitMarginPct >= 0 ? "text-emerald-700" : "text-red-700"}`}>{data.costs.profitMarginPct}%</p></div>
                    </div>
                  </dl>
                ) : <p className="py-6 text-center text-sm text-ink/45">No costing recorded for this period.</p>}
              </div>
            </Section>
            <Section title="Quality" subtitle="Bean deliveries and batch checks in this period" icon={FlaskConical}>
              <div className="space-y-4 p-5">
                <div>
                  <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink/45">Bean deliveries</p>
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="rounded-xl bg-emerald-50 p-3"><p className="text-2xl font-extrabold text-emerald-700">{data.quality.deliveries.accepted}</p><p className="text-[11px] font-bold uppercase text-ink/45">Accepted</p></div>
                    <div className="rounded-xl bg-amber-50 p-3"><p className="text-2xl font-extrabold text-amber-700">{data.quality.deliveries.pending}</p><p className="text-[11px] font-bold uppercase text-ink/45">Waiting</p></div>
                    <div className="rounded-xl bg-red-50 p-3"><p className="text-2xl font-extrabold text-red-700">{data.quality.deliveries.rejected}</p><p className="text-[11px] font-bold uppercase text-ink/45">Rejected</p></div>
                  </div>
                </div>
                <div>
                  <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink/45">Batch quality checks</p>
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="rounded-xl bg-emerald-50 p-3"><p className="text-2xl font-extrabold text-emerald-700">{data.quality.batchChecks.passed}</p><p className="text-[11px] font-bold uppercase text-ink/45">Passed</p></div>
                    <div className="rounded-xl bg-amber-50 p-3"><p className="text-2xl font-extrabold text-amber-700">{data.quality.batchChecks.pending}</p><p className="text-[11px] font-bold uppercase text-ink/45">Pending</p></div>
                    <div className="rounded-xl bg-red-50 p-3"><p className="text-2xl font-extrabold text-red-700">{data.quality.batchChecks.failed}</p><p className="text-[11px] font-bold uppercase text-ink/45">Failed</p></div>
                  </div>
                  <p className="mt-2 text-xs text-ink/50">Pass rate: {data.quality.batchChecks.passRatePct === null ? "no decided checks" : `${data.quality.batchChecks.passRatePct}%`}</p>
                </div>
              </div>
            </Section>
          </div>
        </div>
      )}
    </>
  );
}

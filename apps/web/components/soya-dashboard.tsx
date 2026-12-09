"use client";

import { ReactNode, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle, ArrowRight, ChartBar, CircleCheckBig, Droplets, Factory, FileText, Package, PackageCheck,
  RefreshCw, ShoppingCart, TrendingUp, Truck, Warehouse
} from "lucide-react";
import { ApiEnvelope, apiFetch } from "../lib/api";
import { BarChart, SOYA_COLORS, bucketize } from "./soya-charts";
import { FlowDiagram, Pictogram, Ring, YieldGauge, plainSummary } from "./soya-visuals";

// 1 bag = 50 kg. 1 litre of oil = 1 kg.
const BAG_KG = 50;

// ─── Types ────────────────────────────────────────────────────────────────────

type IntakeRow = {
  id: string; receiptNumber: string; supplierName: string; quantityKg: string | number; unitCost: string | number;
  qualityStatus: string; receivedAt: string; warehouse?: { name: string; code: string } | null;
};
type BatchRow = {
  id: string; batchNumber: string; status: string; processingDate: string; expectedOilLitres?: number;
  metrics?: { totalCost: number; expectedSalesValue: number; profitMargin: number };
  oilOutputs?: Array<{ quantityLitres: string | number }>; cakeOutputs?: Array<{ quantityKg: string | number }>; wasteRecords?: Array<{ quantityKg: string | number }>;
};
type StatRow = { status: string; count: number };
type TransferRow = { id: string; outputType: "OIL" | "CAKE"; quantity: number; status: string; transferDate: string; productName: string; fromWarehouseName: string; toWarehouseName: string };
type Dest = { warehouseId: string; warehouseName: string; kind: string; oilL: number; cakeKg: number; count: number };
type StockBucket = { total: number; byWarehouse: { warehouseId: string; name: string; kind: string; qty: number }[] };

type DashboardData = {
  beansReceivedKg: number; beansReceivedCost: number; beansProcessedKg?: number;
  activeBatches: number; oilProducedLitres: number; cakeProducedKg: number; wasteKg: number;
  oilStockValue: number; cakeStockValue: number; pendingQualityChecks: number; externalSalesValue: number; profitabilityMargin: number;
  oilYieldPct: number; cakeYieldPct: number; expectedOilYieldPct?: number; expectedOilLitres?: number; oilVarianceLitres?: number;
  recentBatches: BatchRow[]; recentIntakes: IntakeRow[];
  flow?: {
    oil: { producedL: number; soldL: number; soldAmount: number; toFeedRoomL: number; toOtherStoresL: number; inStoreL: number };
    cake: { producedKg: number; soldKg: number; soldAmount: number; toFeedRoomKg: number; toOtherStoresKg: number; inStoreKg: number };
  };
  sales?: {
    oil: { qty: number; amount: number; avgPrice: number; count: number }; cake: { qty: number; amount: number; avgPrice: number; count: number };
    totalAmount: number; topCustomers: Array<{ name: string; amount: number; oilL: number; cakeKg: number }>;
  };
  transferDestinations?: Dest[];
  stockNow?: { beans: StockBucket; oil: StockBucket; cake: StockBucket };
  lifetime?: { deliveries: number; batches: number; deliveredKg: number; processedKg: number; toProcessKg: number; oilL: number; cakeKg: number; wasteKg: number; processLossKg: number; oilYieldPct: number; cakeYieldPct: number };
  trends: {
    deliveries?: Array<{ date: string; kg: number }>;
    sales?: Array<{ date: string; oilKg: number; cakeKg: number; amountOil: number; amountCake: number }>;
    toFeedRoom?: Array<{ date: string; oilKg: number; cakeKg: number }>;
    processing: Array<{ date: string; oilLitres: number; cakeKg: number; wasteKg: number; beansKg?: number }>;
  };
  batchStats: StatRow[]; intakeStats: StatRow[];
  transfers: { byStatus: StatRow[]; pendingOilQty: number; pendingCakeQty: number; recent: TransferRow[] };
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fmt = (n: number | undefined | null, d = 0) => (n ?? 0).toLocaleString("en-GH", { minimumFractionDigits: d, maximumFractionDigits: d });
const ghs = (n: number) => `GHS ${fmt(n, 2)}`;
const bags = (kg: number) => fmt(kg / BAG_KG, 1);

type DatePreset = "today" | "7d" | "30d" | "mtd" | "qtd" | "ytd";
const PRESETS: { id: DatePreset; label: string }[] = [
  { id: "today", label: "Today" }, { id: "7d", label: "7 days" }, { id: "30d", label: "30 days" },
  { id: "mtd", label: "This month" }, { id: "qtd", label: "This quarter" }, { id: "ytd", label: "This year" }
];
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function applyPreset(preset: DatePreset): { startDate: string; endDate: string } {
  const t = new Date();
  const end = isoDay(t);
  if (preset === "today") return { startDate: end, endDate: end };
  if (preset === "7d") { const s = new Date(t); s.setDate(s.getDate() - 6); return { startDate: isoDay(s), endDate: end }; }
  if (preset === "30d") { const s = new Date(t); s.setDate(s.getDate() - 29); return { startDate: isoDay(s), endDate: end }; }
  if (preset === "mtd") return { startDate: isoDay(new Date(Date.UTC(t.getFullYear(), t.getMonth(), 1))), endDate: end };
  if (preset === "qtd") return { startDate: isoDay(new Date(Date.UTC(t.getFullYear(), Math.floor(t.getMonth() / 3) * 3, 1))), endDate: end };
  return { startDate: isoDay(new Date(Date.UTC(t.getFullYear(), 0, 1))), endDate: end };
}

function statusColor(status: string) {
  const map: Record<string, string> = {
    DRAFT: "bg-gray-100 text-gray-700", PLANNED: "bg-gray-100 text-gray-700", IN_PROGRESS: "bg-amber-100 text-amber-800", PROCESSING: "bg-amber-100 text-amber-800",
    QUALITY_HOLD: "bg-orange-100 text-orange-800", COMPLETED: "bg-emerald-100 text-emerald-800", POSTED: "bg-emerald-100 text-emerald-800", CANCELLED: "bg-red-100 text-red-700",
    PENDING: "bg-amber-100 text-amber-800", ACCEPTED: "bg-emerald-100 text-emerald-800", APPROVED: "bg-emerald-100 text-emerald-800", REJECTED: "bg-red-100 text-red-700",
    PASSED: "bg-emerald-100 text-emerald-800", FAILED: "bg-red-100 text-red-700"
  };
  return map[status] ?? "bg-gray-100 text-gray-600";
}

// ─── Building blocks ──────────────────────────────────────────────────────────

type Tone = "blue" | "orange" | "violet" | "green" | "teal" | "slate";
const TONES: Record<Tone, { wrap: string; icon: string }> = {
  blue: { wrap: "from-blue-50/80", icon: "bg-blue-100 text-blue-600" },
  orange: { wrap: "from-orange-50/80", icon: "bg-orange-100 text-orange-600" },
  violet: { wrap: "from-violet-50/80", icon: "bg-violet-100 text-violet-600" },
  green: { wrap: "from-emerald-50/80", icon: "bg-emerald-100 text-emerald-600" },
  teal: { wrap: "from-teal-50/80", icon: "bg-teal-100 text-teal-600" },
  slate: { wrap: "from-slate-50", icon: "bg-slate-100 text-slate-600" }
};

function Kpi({ label, value, unit, sub, icon: Icon, tone, href }: { label: string; value: string; unit?: string; sub?: ReactNode; icon: typeof ChartBar; tone: Tone; href?: string }) {
  const t = TONES[tone];
  const inner = (
    <article className={`group h-full rounded-2xl border border-line bg-gradient-to-br ${t.wrap} to-white p-5 shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:shadow-soft`}>
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-bold uppercase tracking-wider text-ink/50">{label}</p>
        <span className={`grid h-9 w-9 place-items-center rounded-xl ${t.icon}`}><Icon aria-hidden className="h-[18px] w-[18px]" /></span>
      </div>
      <p className="mt-3 font-display text-[30px] font-extrabold leading-none tracking-tight text-ink tabular-nums">{value}<span className="ml-1.5 text-base font-bold text-ink/45">{unit}</span></p>
      {sub && <div className="mt-2.5 text-xs leading-relaxed text-ink/55">{sub}</div>}
    </article>
  );
  return href ? <Link href={href} className="block h-full">{inner}</Link> : inner;
}

function Card({ title, subtitle, icon: Icon, right, children, className = "" }: { title: string; subtitle?: string; icon?: typeof ChartBar; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`app-card overflow-hidden ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          {Icon && <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10 text-brand"><Icon className="h-4 w-4" aria-hidden /></span>}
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

// A name, a bar and a figure per row, all bars on one scale so rows compare honestly.
function MeterList({ rows, unit, color }: { rows: Array<{ label: string; value: number; sub?: string; muted?: boolean }>; unit: string; color: string }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="space-y-3.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className={r.muted ? "text-ink/55" : "font-medium text-ink/80"}>{r.label}</span>
            <span className="font-bold tabular-nums text-ink">{fmt(r.value, 1)}{unit}{r.sub && <span className="ml-1.5 text-xs font-normal text-ink/45">{r.sub}</span>}</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full transition-all duration-700" style={{ width: `${(r.value / max) * 100}%`, background: r.muted ? "#c2c2c2" : color }} /></div>
        </li>
      ))}
    </ul>
  );
}

function AlertBanner({ pendingQC }: { pendingQC: number }) {
  if (pendingQC === 0) return null;
  return (
    <section className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 border-l-[3px] border-l-amber-500 bg-amber-50/60 px-4 py-3">
      <span className="flex items-center gap-2.5 text-sm font-semibold text-amber-900">
        <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden />
        {pendingQC} quality check{pendingQC > 1 ? "s" : ""} waiting for sign-off
      </span>
      <Link href="/soya-processing/quality-control" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100">
        Review now <ArrowRight className="h-3 w-3" />
      </Link>
    </section>
  );
}

function StatusBreakdown({ title, stats, href }: { title: string; stats: StatRow[]; href: string }) {
  const sorted = [...stats].sort((a, b) => b.count - a.count);
  const total = sorted.reduce((s, r) => s + r.count, 0);
  return (
    <Card title={title} right={<Link href={href} className="text-xs font-semibold text-brand hover:underline">View all →</Link>}>
      <div className="space-y-3 p-5">
        {sorted.map((row) => (
          <div key={row.status} className="flex items-center gap-2">
            <span className={`min-w-[96px] rounded-full px-2 py-0.5 text-center text-[11px] font-bold ${statusColor(row.status)}`}>{row.status.replace(/_/g, " ")}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-brand/50 transition-all duration-700" style={{ width: total > 0 ? `${(row.count / total) * 100}%` : "0%" }} /></div>
            <span className="w-6 text-right text-xs font-extrabold text-ink">{row.count}</span>
          </div>
        ))}
        {sorted.length === 0 && <p className="text-xs text-ink/40">Nothing in this period.</p>}
      </div>
    </Card>
  );
}

function KindChip({ kind }: { kind: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${kind === "FEED_ROOM" ? "bg-orange-100 text-orange-800" : "bg-field text-ink/60"}`}>{kind === "FEED_ROOM" ? "Feed room" : "Store"}</span>;
}

function RecentBatchCard({ batch }: { batch: BatchRow }) {
  const oilLitres = (batch.oilOutputs ?? []).reduce((s, o) => s + Number(o.quantityLitres), 0);
  const cakeKg = (batch.cakeOutputs ?? []).reduce((s, c) => s + Number(c.quantityKg), 0);
  const wasteKg = (batch.wasteRecords ?? []).reduce((s, w) => s + Number(w.quantityKg), 0);
  return (
    <Link href={`/soya-processing/batches/${batch.id}`} className="group block overflow-hidden rounded-2xl border border-line bg-white shadow-card transition-all hover:-translate-y-0.5 hover:shadow-soft">
      <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div>
          <div className="flex items-center gap-2">
            <h4 className="font-extrabold text-ink">{batch.batchNumber}</h4>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusColor(batch.status)}`}>{batch.status.replace(/_/g, " ")}</span>
          </div>
          <p className="mt-0.5 text-xs text-ink/55">{new Date(batch.processingDate).toLocaleDateString("en-GH", { day: "numeric", month: "short", year: "numeric" })}</p>
        </div>
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10"><Factory className="h-4 w-4 text-brand" aria-hidden /></span>
      </div>
      <div className="grid grid-cols-3 gap-3 p-4">
        <div><p className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Oil</p><p className="mt-0.5 font-bold text-ink">{fmt(oilLitres, 1)} L</p>{batch.expectedOilLitres !== undefined && <p className="text-[10px] text-ink/40">expected {fmt(batch.expectedOilLitres, 1)} L</p>}</div>
        <div><p className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Cake</p><p className="mt-0.5 font-bold text-ink">{fmt(cakeKg)} kg</p><p className="text-[10px] text-ink/40">{bags(cakeKg)} bags</p></div>
        <div><p className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Waste</p><p className={`mt-0.5 font-bold ${wasteKg > 50 ? "text-red-700" : "text-ink/60"}`}>{fmt(wasteKg)} kg</p></div>
      </div>
      {batch.metrics && (
        <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs">
          <span className="text-ink/45">Cost: {ghs(batch.metrics.totalCost)}</span>
          <span className={`font-bold ${batch.metrics.profitMargin > 0 ? "text-emerald-700" : "text-red-700"}`}>{batch.metrics.profitMargin}% margin</span>
        </div>
      )}
    </Link>
  );
}

function QuickActions() {
  const actions = [
    { href: "/soya-processing/intakes/create", label: "Create Delivery", icon: Truck },
    { href: "/soya-processing/batches/create", label: "New Batch", icon: Factory },
    { href: "/soya-processing/sales", label: "Record Sale", icon: ShoppingCart },
    { href: "/soya-processing/internal-transfer", label: "Transfer", icon: Package },
    { href: "/soya-processing/quality-control", label: "QC Check", icon: CircleCheckBig },
    { href: "/soya-processing/oil-stock", label: "Oil Stock", icon: Droplets },
    { href: "/soya-processing/cake-stock", label: "Cake Stock", icon: Package },
    { href: "/soya-processing/reports", label: "Weekly Report", icon: FileText }
  ];
  return (
    <section className="mb-8">
      <h3 className="mb-3 text-sm font-bold text-ink">Quick entry</h3>
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => {
          const Icon = a.icon;
          return (
            <Link key={a.href} href={a.href} className="flex items-center gap-2 rounded-xl border border-line bg-white px-4 py-2.5 text-xs font-bold text-ink/75 shadow-sm transition hover:-translate-y-0.5 hover:border-brand hover:text-brand hover:shadow">
              <Icon className="h-3.5 w-3.5" aria-hidden />{a.label}
            </Link>
          );
        })}
      </div>
    </section>
  );
}

// ─── Main dashboard ───────────────────────────────────────────────────────────

export function SoyaDashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [activePreset, setActivePreset] = useState<DatePreset | null>("30d");
  const [range, setRange] = useState(() => applyPreset("30d"));
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    const qs = new URLSearchParams({ startDate: range.startDate, endDate: range.endDate }).toString();
    apiFetch<ApiEnvelope<DashboardData>>(`/soya-processing/dashboard?${qs}`)
      .then((response) => { if (!cancelled) { setData(response.data); setLastRefresh(new Date()); } })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load soya processing data."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [range, refreshKey]);

  const periodLabel = activePreset ? PRESETS.find((p) => p.id === activePreset)?.label ?? "" : `${range.startDate} → ${range.endDate}`;
  const { startDate, endDate } = range;
  const outputBuckets = bucketize((data?.trends.processing ?? []).map((p) => ({ date: String(p.date), v: [p.oilLitres, p.cakeKg, p.wasteKg] })), startDate, endDate, 3);
  const beansBuckets = bucketize([
    ...(data?.trends.deliveries ?? []).map((d) => ({ date: d.date, v: [d.kg, 0] })),
    ...(data?.trends.processing ?? []).map((p) => ({ date: String(p.date), v: [0, p.beansKg ?? 0] }))
  ], startDate, endDate, 2);
  const salesBuckets = bucketize((data?.trends.sales ?? []).map((s) => ({ date: s.date, v: [s.oilKg, s.cakeKg] })), startDate, endDate, 2);
  const feedRoomBuckets = bucketize((data?.trends.toFeedRoom ?? []).map((t) => ({ date: t.date, v: [t.oilKg, t.cakeKg] })), startDate, endDate, 2);
  const flow = data?.flow;
  const stock = data?.stockNow;
  const periodDays = Math.max(1, Math.round((new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) / 86400000) + 1);
  const processedKg = data?.beansProcessedKg ?? 0;
  const avgDailyKg = processedKg / periodDays;
  const beansLeftKg = stock?.beans.total ?? 0;
  const daysLeft = avgDailyKg > 0 ? beansLeftKg / avgDailyKg : null;
  const daysColor = daysLeft === null ? "#8c8c8c" : daysLeft >= 7 ? "#0a8a20" : daysLeft >= 3 ? "#d28e05" : "#dc3c3d";
  const daysWord = daysLeft === null ? "Not enough processing to tell" : daysLeft >= 7 ? "Enough beans for now" : daysLeft >= 3 ? "Beans are getting low" : "Beans are almost finished";
  const summaryLines = data ? plainSummary({
    periodLabel, deliveredKg: data.beansReceivedKg, processedKg, oilL: data.oilProducedLitres, expectedOilL: data.expectedOilLitres ?? 0, cakeKg: data.cakeProducedKg,
    oilSoldL: flow?.oil.soldL ?? 0, oilToFeedL: flow?.oil.toFeedRoomL ?? 0, cakeSoldKg: flow?.cake.soldKg ?? 0, cakeToFeedKg: flow?.cake.toFeedRoomKg ?? 0, salesAmount: data.sales?.totalAmount ?? 0
  }) : [];
  const pendingTransfers = data?.transfers.byStatus.find((r) => r.status === "PENDING")?.count ?? 0;

  return (
    <>
      {/* Hero + period */}
      <div className="mb-6 overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-white via-white to-field shadow-panel">
        <div className="flex flex-wrap items-start justify-between gap-4 px-6 pb-4 pt-5">
          <div className="max-w-xl">
            <p className="app-kicker flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />Operations · Soya Processing</p>
            <h1 className="mt-2 font-display text-[28px] font-extrabold leading-tight tracking-tight text-ink">Soya Processing</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-ink/55">Beans in, oil and cake out, and where they go — market, feed room or store. Showing <b className="text-ink/75">{periodLabel}</b>.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/soya-processing/reports" className="inline-flex items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-xs font-semibold text-brand hover:bg-brand/10"><FileText className="h-3.5 w-3.5" aria-hidden />Weekly report</Link>
            <button onClick={() => setRefreshKey((k) => k + 1)} disabled={loading} className="app-button-secondary">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
              {loading ? "Loading…" : `Updated ${lastRefresh.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-line bg-white/70 px-6 py-3.5">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Period">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" onClick={() => { setActivePreset(p.id); setRange(applyPreset(p.id)); }}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${activePreset === p.id ? "bg-brand text-white shadow-sm" : "bg-field text-ink/60 hover:bg-line hover:text-ink"}`}>{p.label}</button>
            ))}
          </div>
          <div className="flex items-end gap-2">
            <label className="grid gap-1"><span className="text-[10px] font-bold uppercase tracking-wider text-ink/45">From</span>
              <input className="app-control text-sm" type="date" value={range.startDate} max={range.endDate} onChange={(e) => { if (e.target.value) { setActivePreset(null); setRange((r) => ({ ...r, startDate: e.target.value })); } }} /></label>
            <label className="grid gap-1"><span className="text-[10px] font-bold uppercase tracking-wider text-ink/45">To</span>
              <input className="app-control text-sm" type="date" value={range.endDate} min={range.startDate} onChange={(e) => { if (e.target.value) { setActivePreset(null); setRange((r) => ({ ...r, endDate: e.target.value })); } }} /></label>
          </div>
        </div>
      </div>

      {error && <div className="app-alert-warning mb-6">{error}</div>}
      {data && <AlertBanner pendingQC={data.pendingQualityChecks} />}

      <div className={loading && data ? "opacity-60 transition-opacity" : "transition-opacity"}>
        {/* In plain words */}
        <section className="mb-6 rounded-2xl border border-brand/20 bg-gradient-to-r from-brand/5 via-white to-white p-5 shadow-card">
          <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-brand"><FileText className="h-4 w-4" aria-hidden />In simple words · {periodLabel}</p>
          {summaryLines.length === 0 ? <p className="text-base text-ink/50">Loading…</p> : (
            <ul className="space-y-1.5 text-[17px] leading-relaxed text-ink/80">
              {summaryLines.map((l, i) => <li key={i} className="flex gap-2.5"><span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />{l}</li>)}
            </ul>
          )}
        </section>

        {/* Bean account: lifetime, independent of the period picker */}
        {data?.lifetime && (() => {
          const lt = data.lifetime;
          const pctOf = (n: number) => (lt.deliveredKg > 0 ? Math.min(Math.max((n / lt.deliveredKg) * 100, 0), 100) : 0);
          const onHand = stock?.beans.total ?? 0;
          const gap = Math.round((onHand - lt.toProcessKg) * 10) / 10;
          const row = (label: string, kg: number, color: string, note: string, unit = "kg") => (
            <div className="rounded-xl border border-line bg-white p-4">
              <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink/50"><span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} aria-hidden />{label}</p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-ink">{fmt(kg, unit === "L" ? 1 : 0)} <span className="text-sm font-semibold text-ink/45">{unit}</span></p>
              {unit === "kg" && <p className="text-sm font-semibold text-ink/70">{bags(kg)} bags</p>}
              <p className="mt-1 text-xs leading-snug text-ink/50">{note}</p>
            </div>
          );
          return (
            <Card className="mb-6" title="Bean account — all time" subtitle="Everything since the start. This does not change with the period picker above." icon={Warehouse}>
              <div className="p-5">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {row("Beans received", lt.deliveredKg, "#6d4cc2", `${lt.deliveries} deliver${lt.deliveries === 1 ? "y" : "ies"} in total`)}
                  {row("Beans processed", lt.processedKg, "#0a8a20", `${lt.batches} batch${lt.batches === 1 ? "" : "es"} · ${fmt(pctOf(lt.processedKg), 0)}% of what was received`)}
                  {row("Still to be processed", lt.toProcessKg, "#2f6fd6", "Received minus processed. This is stock waiting, not waste.")}
                  {row("Cake gained", lt.cakeKg, SOYA_COLORS.cake, `${lt.cakeYieldPct}% of the processed beans`)}
                </div>
                <div className="mt-4" role="img" aria-label="Received beans split into processed and still to be processed">
                  <div className="flex h-5 overflow-hidden rounded-full bg-line">
                    <div style={{ width: `${pctOf(lt.processedKg)}%`, background: "#0a8a20" }} title="Processed" />
                    <div style={{ width: `${pctOf(Math.max(lt.toProcessKg, 0))}%`, background: "#2f6fd6" }} title="Still to be processed" />
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-5 text-xs text-ink/60">
                    <span><i className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: "#0a8a20" }} />Processed {fmt(pctOf(lt.processedKg), 0)}%</span>
                    <span><i className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: "#2f6fd6" }} />Not yet processed {fmt(pctOf(Math.max(lt.toProcessKg, 0)), 0)}%</span>
                  </div>
                </div>
                <div className="mt-4 rounded-xl bg-surface-muted/60 p-4 text-sm leading-relaxed text-ink/75">
                  <p className="mb-1 font-bold text-ink">What came out of the {fmt(lt.processedKg)} kg processed</p>
                  <p>Oil <b className="text-ink">{fmt(lt.oilL, 1)} L</b> ({lt.oilYieldPct}%) · Cake <b className="text-ink">{fmt(lt.cakeKg)} kg</b> ({lt.cakeYieldPct}%) · Recorded waste <b className="text-ink">{fmt(lt.wasteKg)} kg</b> · Moisture, dust and other loss <b className="text-ink">{fmt(lt.processLossKg)} kg</b></p>
                  <p className="mt-1 text-xs text-ink/50">Only beans that went through the plant are counted here. Beans waiting in store are never counted as waste.</p>
                </div>
                {Math.abs(gap) >= 50 && (
                  <p className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-900">
                    Check the store: books say {fmt(lt.toProcessKg)} kg of beans are waiting, but the store shows {fmt(onHand)} kg ({gap > 0 ? "+" : ""}{fmt(gap)} kg difference).
                  </p>
                )}
              </div>
            </Card>
          );
        })()}

        {/* Headline numbers: kg first, bags beside it; oil in litres (1 L = 1 kg) */}
        <section className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label={`Beans delivered · ${periodLabel}`} value={fmt(data?.beansReceivedKg)} unit="kg" icon={Truck} tone="violet" href="/soya-processing/intakes"
            sub={<><b className="text-ink/75">{bags(data?.beansReceivedKg ?? 0)} bags</b> · cost {ghs(data?.beansReceivedCost ?? 0)}</>} />
          <Kpi label={`Beans processed · ${periodLabel}`} value={fmt(data?.beansProcessedKg)} unit="kg" icon={Factory} tone="green" href="/soya-processing/batches"
            sub={<><b className="text-ink/75">{bags(data?.beansProcessedKg ?? 0)} bags</b> · {data?.activeBatches ?? 0} batch{(data?.activeBatches ?? 0) === 1 ? "" : "es"}</>} />
          <Kpi label={`Oil produced · ${periodLabel}`} value={fmt(data?.oilProducedLitres, 1)} unit="L" icon={Droplets} tone="blue" href="/soya-processing/oil-stock"
            sub={<>Expected <b className="text-ink/75">{fmt(data?.expectedOilLitres, 1)} L</b> at {data?.expectedOilYieldPct ?? 12.7}% · actual {data?.oilYieldPct ?? 0}%{(data?.beansProcessedKg ?? 0) > 0 && <span className={`ml-1.5 font-bold ${(data?.oilVarianceLitres ?? 0) < 0 ? "text-red-600" : "text-emerald-700"}`}>{(data?.oilVarianceLitres ?? 0) > 0 ? "+" : ""}{fmt(data?.oilVarianceLitres, 1)} L</span>}</>} />
          <Kpi label={`Cake produced · ${periodLabel}`} value={fmt(data?.cakeProducedKg)} unit="kg" icon={Package} tone="orange" href="/soya-processing/cake-stock"
            sub={<><b className="text-ink/75">{bags(data?.cakeProducedKg ?? 0)} bags</b> · {data?.cakeYieldPct ?? 0}% of beans</>} />
        </section>

        {/* The journey of the beans */}
        <Card className="mb-6" title="The journey of the beans" subtitle="Follow the beans from the plant to where the oil and cake ended up. The thicker the band, the more it is." icon={Factory}>
          {flow && <FlowDiagram data={{ processedKg, oilL: data?.oilProducedLitres ?? 0, cakeKg: data?.cakeProducedKg ?? 0, wasteKg: data?.wasteKg ?? 0,
            oil: { soldL: flow.oil.soldL, soldAmount: flow.oil.soldAmount, toFeedRoomL: flow.oil.toFeedRoomL, toOtherStoresL: flow.oil.toOtherStoresL },
            cake: { soldKg: flow.cake.soldKg, soldAmount: flow.cake.soldAmount, toFeedRoomKg: flow.cake.toFeedRoomKg, toOtherStoresKg: flow.cake.toOtherStoresKg } }} />}
        </Card>

        {/* Plant health: dial + beans left */}
        <section className="mb-6 grid gap-4 lg:grid-cols-3">
          <Card title="Is the plant giving enough oil?" subtitle="Oil we got from each 100 kg of beans, against the target" icon={Droplets}>
            <div className="p-5">
              <YieldGauge actualPct={data?.oilYieldPct ?? 0} expectedPct={data?.expectedOilYieldPct ?? 12.7} hasData={processedKg > 0} />
              <p className="mt-3 text-center text-sm text-ink/60">{processedKg > 0 ? <>We expected <b className="text-ink">{fmt(data?.expectedOilLitres, 1)} L</b> and got <b className="text-ink">{fmt(data?.oilProducedLitres, 1)} L</b>.</> : "Process some beans to see this."}</p>
            </div>
          </Card>
          <Card title="How long will the beans last?" subtitle="Beans in store, at the pace of this period" icon={Warehouse}>
            <div className="flex flex-col items-center p-5">
              <Ring pct={daysLeft === null ? 0 : (daysLeft / 14) * 100} color={daysColor} size={150}>
                <div><p className="text-3xl font-extrabold leading-none tabular-nums text-ink">{daysLeft === null ? "–" : fmt(daysLeft, 0)}</p><p className="mt-1 text-xs font-semibold text-ink/50">{daysLeft === 1 ? "day" : "days"} left</p></div>
              </Ring>
              <span className="mt-3 rounded-full px-3 py-1 text-sm font-bold" style={{ background: `${daysColor}22`, color: daysColor === "#d28e05" ? "#8a5d00" : daysColor }}>{daysWord}</span>
              <p className="mt-2 text-center text-sm text-ink/60"><b className="text-ink">{fmt(beansLeftKg)} kg</b> ({bags(beansLeftKg)} bags) in store.{avgDailyKg > 0 && <> The plant uses about <b className="text-ink">{fmt(avgDailyKg)} kg</b> a day.</>}</p>
            </div>
          </Card>
          <Card title="Waste and cake" subtitle="What did not become oil" icon={Package}>
            <div className="space-y-4 p-5">
              <div>
                <div className="mb-1 flex items-baseline justify-between text-sm"><span className="font-medium text-ink/75">Cake from the beans</span><b className="tabular-nums text-ink">{data?.cakeYieldPct ?? 0}%</b></div>
                <div className="h-3 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.min(data?.cakeYieldPct ?? 0, 100)}%`, background: SOYA_COLORS.cake }} /></div>
              </div>
              <div>
                <div className="mb-1 flex items-baseline justify-between text-sm"><span className="font-medium text-ink/75">Waste</span><b className="tabular-nums text-ink">{fmt(data?.wasteKg)} kg</b></div>
                <div className="h-3 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full transition-all duration-700" style={{ width: `${processedKg > 0 ? Math.min(((data?.wasteKg ?? 0) / processedKg) * 100, 100) : 0}%`, background: (processedKg > 0 && (data?.wasteKg ?? 0) / processedKg > 0.03) ? "#dc3c3d" : SOYA_COLORS.waste }} /></div>
                <p className="mt-1 text-xs text-ink/50">{processedKg > 0 ? `${fmt(((data?.wasteKg ?? 0) / processedKg) * 100, 1)}% of the beans processed` : "Nothing processed yet"}</p>
              </div>
              <div className="rounded-xl bg-field p-3 text-sm text-ink/70">Sold this period: <b className="text-ink">{ghs(data?.externalSalesValue ?? 0)}</b>{(data?.profitabilityMargin ?? 0) !== 0 && <> · margin <b className="text-ink">{data?.profitabilityMargin}%</b></>}</div>
            </div>
          </Card>
        </section>

        {/* Where the output went */}
        <section className="mb-6 grid gap-4 lg:grid-cols-2">
          <Card title="Oil in numbers" subtitle={`Litres in ${periodLabel.toLowerCase()}; “in store” is on hand right now`} icon={Droplets}
            right={<Link href="/soya-processing/internal-transfer" className="text-xs font-semibold text-brand hover:underline">Transfers →</Link>}>
            <div className="p-5">
              <MeterList color={SOYA_COLORS.oil} unit=" L" rows={[
                { label: "Produced", value: flow?.oil.producedL ?? 0 },
                { label: "Sold to market", value: flow?.oil.soldL ?? 0, sub: ghs(flow?.oil.soldAmount ?? 0) },
                { label: "Sent to feed room", value: flow?.oil.toFeedRoomL ?? 0 },
                { label: "Sent to other stores", value: flow?.oil.toOtherStoresL ?? 0 },
                { label: "In store now", value: flow?.oil.inStoreL ?? 0, muted: true }
              ]} />
            </div>
          </Card>
          <Card title="Cake in numbers" subtitle={`Kg in ${periodLabel.toLowerCase()}; “in store” is on hand right now`} icon={Package}
            right={<Link href="/soya-processing/internal-transfer" className="text-xs font-semibold text-brand hover:underline">Transfers →</Link>}>
            <div className="p-5">
              <MeterList color={SOYA_COLORS.cake} unit=" kg" rows={[
                { label: "Produced", value: flow?.cake.producedKg ?? 0, sub: `${bags(flow?.cake.producedKg ?? 0)} bags` },
                { label: "Sold to market", value: flow?.cake.soldKg ?? 0, sub: ghs(flow?.cake.soldAmount ?? 0) },
                { label: "Sent to feed room", value: flow?.cake.toFeedRoomKg ?? 0, sub: `${bags(flow?.cake.toFeedRoomKg ?? 0)} bags` },
                { label: "Sent to other stores", value: flow?.cake.toOtherStoresKg ?? 0 },
                { label: "In store now", value: flow?.cake.inStoreKg ?? 0, sub: `${bags(flow?.cake.inStoreKg ?? 0)} bags`, muted: true }
              ]} />
            </div>
          </Card>
        </section>

        {/* In store right now */}
        <Card className="mb-6" title="In store right now" subtitle="What is physically on hand in each warehouse (not affected by the period)" icon={Warehouse}>
          <div className="grid gap-px bg-line md:grid-cols-3">
            {([["Beans", stock?.beans, " kg", SOYA_COLORS.delivered, true], ["Oil", stock?.oil, " L", SOYA_COLORS.oil, false], ["Cake", stock?.cake, " kg", SOYA_COLORS.cake, true]] as const).map(([name, b, unit, color, showBags]) => (
              <div key={name} className="bg-white p-5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-ink/45">{name}</p>
                <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-ink">{fmt(b?.total, 1)}<span className="ml-1 text-sm font-bold text-ink/45">{unit}</span>{showBags && <span className="ml-2 text-sm font-semibold text-ink/45">{bags(b?.total ?? 0)} bags</span>}</p>
                <div className="mt-3">
                  {b && b.total > 0 && (
                    <div className="mb-4 rounded-xl bg-field/70 p-3">
                      {name === "Oil"
                        ? <Pictogram units={b.total} unitName="litres" perIconOptions={[25, 50, 100, 200, 500, 1000]} color={color} kind="drum" />
                        : <Pictogram units={b.total / BAG_KG} unitName="bags" perIconOptions={[1, 5, 10, 20, 50, 100]} color={color} kind="bag" />}
                    </div>
                  )}
                  {!b || b.byWarehouse.length === 0 ? <p className="text-xs text-ink/40">Nothing in store.</p> : <MeterList color={color} unit={unit} rows={b.byWarehouse.map((w) => ({ label: w.name, value: w.qty }))} />}
                </div>
              </div>
            ))}
          </div>
        </Card>

        {/* Charts */}
        <section className="mb-6 grid gap-4 lg:grid-cols-2">
          <BarChart title="Daily output" subtitle="Oil, cake and waste produced (kg; 1 litre of oil = 1 kg)" unit=" kg"
            series={[{ name: "Oil", color: SOYA_COLORS.oil }, { name: "Cake", color: SOYA_COLORS.cake }, { name: "Waste", color: SOYA_COLORS.waste }]} buckets={outputBuckets} />
          <BarChart title="Beans delivered vs processed" subtitle="Kg of beans received against kg put through the plant" unit=" kg" mode="grouped"
            series={[{ name: "Delivered", color: SOYA_COLORS.delivered }, { name: "Processed", color: SOYA_COLORS.processed }]} buckets={beansBuckets} />
          <BarChart title="Sold to market" subtitle="Oil and cake sold (kg; 1 litre of oil = 1 kg)" unit=" kg" emptyText="No sales in this period."
            series={[{ name: "Oil", color: SOYA_COLORS.oil }, { name: "Cake", color: SOYA_COLORS.cake }]} buckets={salesBuckets} />
          <BarChart title="Sent to the feed room" subtitle="Oil and cake moved to the feed raw-material store (kg)" unit=" kg" emptyText="Nothing sent to the feed room in this period."
            series={[{ name: "Oil", color: SOYA_COLORS.oil }, { name: "Cake", color: SOYA_COLORS.cake }]} buckets={feedRoomBuckets} />
        </section>

        {/* Sales + transfers */}
        <section className="mb-6 grid gap-4 lg:grid-cols-2">
          <Card title="Sales to market" subtitle="Quantity, revenue and top customers" icon={ShoppingCart} right={<Link href="/soya-processing/sales" className="text-xs font-semibold text-brand hover:underline">All sales →</Link>}>
            <div className="grid grid-cols-2 gap-px border-b border-line bg-line">
              <div className="bg-white p-4"><p className="text-[11px] font-bold uppercase tracking-wide text-ink/45">Oil</p><p className="mt-1 text-lg font-extrabold tabular-nums text-ink">{fmt(data?.sales?.oil.qty, 1)} L</p><p className="text-xs text-ink/55">{ghs(data?.sales?.oil.amount ?? 0)}{(data?.sales?.oil.avgPrice ?? 0) > 0 && ` · avg ${ghs(data?.sales?.oil.avgPrice ?? 0)}/L`}</p></div>
              <div className="bg-white p-4"><p className="text-[11px] font-bold uppercase tracking-wide text-ink/45">Cake</p><p className="mt-1 text-lg font-extrabold tabular-nums text-ink">{fmt(data?.sales?.cake.qty)} kg <span className="text-sm font-semibold text-ink/45">{bags(data?.sales?.cake.qty ?? 0)} bags</span></p><p className="text-xs text-ink/55">{ghs(data?.sales?.cake.amount ?? 0)}{(data?.sales?.cake.avgPrice ?? 0) > 0 && ` · avg ${ghs(data?.sales?.cake.avgPrice ?? 0)}/kg`}</p></div>
            </div>
            <div className="p-5">
              <p className="mb-3 text-[11px] font-bold uppercase tracking-wider text-ink/45">Top customers</p>
              {(data?.sales?.topCustomers ?? []).length === 0 ? <p className="text-sm text-ink/40">No sales in this period.</p> : (
                <MeterList color={SOYA_COLORS.processed} unit="" rows={(data?.sales?.topCustomers ?? []).map((c) => ({ label: c.name, value: c.amount, sub: [c.oilL > 0 ? `${fmt(c.oilL, 1)} L` : "", c.cakeKg > 0 ? `${fmt(c.cakeKg)} kg` : ""].filter(Boolean).join(" · ") }))} />
              )}
            </div>
          </Card>
          <Card title="Transfers by destination" subtitle="Where oil and cake were moved in this period" icon={Truck}
            right={pendingTransfers > 0 ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">{pendingTransfers} pending</span> : undefined}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[420px] text-sm">
                <thead><tr className="border-b border-line bg-field/60 text-left text-[11px] font-bold uppercase tracking-wide text-ink/45"><th className="px-4 py-2.5">Warehouse</th><th className="px-4 py-2.5">Type</th><th className="px-4 py-2.5 text-right">Oil (L)</th><th className="px-4 py-2.5 text-right">Cake (kg)</th><th className="px-4 py-2.5 text-right">Bags</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {(data?.transferDestinations ?? []).map((d) => (
                    <tr key={d.warehouseId}><td className="px-4 py-2.5 font-semibold text-ink">{d.warehouseName}</td><td className="px-4 py-2.5"><KindChip kind={d.kind} /></td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{d.oilL > 0 ? fmt(d.oilL, 1) : "–"}</td><td className="px-4 py-2.5 text-right tabular-nums">{d.cakeKg > 0 ? fmt(d.cakeKg) : "–"}</td><td className="px-4 py-2.5 text-right tabular-nums text-ink/60">{d.cakeKg > 0 ? bags(d.cakeKg) : "–"}</td></tr>
                  ))}
                  {(data?.transferDestinations ?? []).length === 0 && <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-ink/40">No transfers in this period.</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        </section>

        {/* Quality + status */}
        <section className="mb-6 grid gap-4 lg:grid-cols-2">
          <StatusBreakdown title="Batch status" stats={data?.batchStats ?? []} href="/soya-processing/batches" />
          <StatusBreakdown title="Delivery quality" stats={data?.intakeStats ?? []} href="/soya-processing/delivery-analysis" />

        </section>

        {/* Recent deliveries */}
        <Card className="mb-6" title="Recent deliveries" subtitle="Latest soyabean deliveries from suppliers" icon={PackageCheck}
          right={<Link href="/soya-processing/intakes" className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">View all <ArrowRight className="h-3 w-3" /></Link>}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-sm">
              <thead><tr className="border-b border-line bg-field/60 text-left text-[11px] font-bold uppercase tracking-wide text-ink/45">
                <th className="px-4 py-2.5">Date</th><th className="px-4 py-2.5">Supplier</th><th className="px-4 py-2.5">Warehouse</th><th className="px-4 py-2.5 text-right">Bags</th><th className="px-4 py-2.5 text-right">Kg</th><th className="px-4 py-2.5 text-right">Cost / bag</th><th className="px-4 py-2.5">Status</th>
              </tr></thead>
              <tbody className="divide-y divide-line">
                {(data?.recentIntakes ?? []).length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-ink/40">No deliveries in this period.</td></tr>}
                {(data?.recentIntakes ?? []).map((row) => (
                  <tr key={row.id} className="transition hover:bg-field/50">
                    <td className="px-4 py-3 text-xs text-ink/55">{new Date(row.receivedAt).toLocaleDateString("en-GH", { day: "numeric", month: "short" })}</td>
                    <td className="px-4 py-3 font-medium">{row.supplierName}<span className="ml-2 font-mono text-[11px] text-ink/40">{row.receiptNumber}</span></td>
                    <td className="px-4 py-3 text-xs text-ink/60">{row.warehouse?.name ?? "—"}</td>
                    <td className="px-4 py-3 text-right font-bold tabular-nums">{bags(Number(row.quantityKg))}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-ink/70">{fmt(Number(row.quantityKg))}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-ink/60">{ghs(Number(row.unitCost) * BAG_KG)}</td>
                    <td className="px-4 py-3"><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusColor(row.qualityStatus)}`}>{row.qualityStatus}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <section className="mb-8">
          <div className="mb-3 flex items-center justify-between">
            <div><h3 className="text-sm font-bold text-ink">Recent processing batches</h3><p className="text-xs text-ink/40">Latest runs with oil against the {data?.expectedOilYieldPct ?? 12.7}% expectation</p></div>
            <Link href="/soya-processing/batches" className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">View all <ArrowRight className="h-3 w-3" /></Link>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {(data?.recentBatches ?? []).slice(0, 4).map((b) => <RecentBatchCard key={b.id} batch={b} />)}
            {(data?.recentBatches ?? []).length === 0 && <p className="col-span-4 text-sm text-ink/40">No batches in this period.</p>}
          </div>
        </section>

        <QuickActions />
      </div>
    </>
  );
}

"use client";

import { ReactNode, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ChartBar,
  CircleCheckBig,
  ClipboardList,
  Factory,
  FlaskConical,
  Leaf,
  Package,
  PackageCheck,
  ShoppingCart,
  Truck,
  TrendingUp,
  Warehouse,
  Zap
} from "lucide-react";
import { ApiEnvelope, apiFetch, getCachedFirst, hasCached } from "../lib/api";
import { useApiRecovery } from "../lib/use-api-recovery";
import { BarChart, ChartBucket, bucketize } from "./soya-charts";
import { Pictogram, Ring } from "./soya-visuals";
import { ALL_TIME, Card, Hero, Kpi, MeterList, Period, PeriodBar, PlainWords, QuickLinks, StatusBars, periodLabel, periodQuery } from "./dash-kit";
import { currencyCode } from "../lib/money";

// ─── Types ────────────────────────────────────────────────────────────────────

type OrderRow = {
  id: string;
  orderNumber: string;
  plannedQuantityKg: string | number;
  scheduledDate: string;
  status: string;
  marketTargetId?: string | null;
  salesOrderId?: string | null;
  formula?: { name: string; code: string };
};

type BatchRow = {
  id: string;
  batchNumber: string;
  status: string;
  producedQuantityKg: string | number;
  wastageKg: string | number;
  productionDate: string;
  productionSite?: { name: string; code: string };
  finishedProduct?: { name: string; sku: string };
  metrics?: { totalCost: number; expectedSalesValue: number; profitMargin: number };
};

type TrendPoint = { date: string; producedKg: number; wastageKg: number };
type StatRow = { status: string; count: number };

type DashboardData = {
  formulaCount: number;
  openOrders: number;
  pendingQualityChecks: number;
  totalProducedKg: number;
  producedBags?: number;
  totalFinishedKg: number;
  bag50KgCount: number;
  finishedValue: number;
  rawMaterialCost: number;
  wastageKg: number;
  productionProfitMargin: number;
  recentOrders: OrderRow[];
  recentBatches: BatchRow[];
  alerts: {
    stalledOrders: Array<{ id: string; orderNumber: string; status: string; scheduledDate: string; plannedQuantityKg: number; formula: { name: string; code: string } | null }>;
    pendingQC: number;
    systemAlerts: Array<{ id: string; title: string; message: string; severity: string; occurredAt: string }>;
  };
  trends: { production: TrendPoint[] };
  formulaStats: StatRow[];
  orderStats: StatRow[];
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number, decimals = 0) {
  return n.toLocaleString("en-GH", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtGhs(n: number) {
  return `${currencyCode()} ${fmt(n, 2)}`;
}

function buildTrend(raw: TrendPoint[], valueKey: "producedKg" | "wastageKg", days = 7) {
  const result: Array<{ label: string; value: number; date: string }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    const dateStr = d.toISOString().slice(0, 10);
    const dayBatches = raw.filter((r) => String(r.date).slice(0, 10) === dateStr);
    const value = dayBatches.reduce((s, r) => s + r[valueKey], 0);
    result.push({ label: d.toLocaleDateString("en-US", { weekday: "short" }), date: dateStr, value });
  }
  return result;
}

function statusColor(status: string) {
  const map: Record<string, string> = {
    DRAFT:       "bg-gray-100 text-gray-700",
    APPROVED:    "bg-blue-100 text-blue-800",
    IN_PROGRESS: "bg-amber-100 text-amber-800",
    COMPLETED:   "bg-emerald-100 text-emerald-800",
    CANCELLED:   "bg-red-100 text-red-700",
    POSTED:      "bg-emerald-100 text-emerald-800",
    ACTIVE:      "bg-emerald-100 text-emerald-800",
    ARCHIVED:    "bg-gray-100 text-gray-500",
    PENDING:     "bg-amber-100 text-amber-800",
    PASSED:      "bg-emerald-100 text-emerald-800",
    FAILED:      "bg-red-100 text-red-700"
  };
  return map[status] ?? "bg-gray-100 text-gray-600";
}

// ─── Sub-components ───────────────────────────────────────────────────────────


function AlertBanner({ alerts }: { alerts: DashboardData["alerts"] }) {
  const [open, setOpen] = useState(false);
  const systemAlerts = alerts.systemAlerts ?? [];
  const total = alerts.stalledOrders.length + (alerts.pendingQC > 0 ? 1 : 0) + systemAlerts.length;
  if (total === 0) return null;
  const needProduction = systemAlerts.filter((x) => /production required/i.test(x.title));
  const otherAlerts = systemAlerts.filter((x) => !/production required/i.test(x.title));
  const chips = [
    needProduction.length > 0 && `${needProduction.length} sales order${needProduction.length === 1 ? "" : "s"} need production`,
    alerts.stalledOrders.length > 0 && `${alerts.stalledOrders.length} overdue production order${alerts.stalledOrders.length === 1 ? "" : "s"}`,
    alerts.pendingQC > 0 && `${alerts.pendingQC} quality check${alerts.pendingQC === 1 ? "" : "s"} to review`,
    otherAlerts.length > 0 && `${otherAlerts.length} other alert${otherAlerts.length === 1 ? "" : "s"}`
  ].filter(Boolean) as string[];
  return (
    <section className="mb-6 overflow-hidden rounded-2xl border border-amber-200 border-l-[3px] border-l-amber-500 bg-white shadow-card">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 bg-amber-50/60 px-4 py-3 text-left transition hover:bg-amber-50">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-amber-100"><AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden /></span>
        <span className="text-sm font-bold text-amber-800">{total} thing{total === 1 ? "" : "s"} need{total === 1 ? "s" : ""} your attention</span>
        <span className="flex flex-1 flex-wrap gap-1.5">
          {chips.map((c) => <span key={c} className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">{c}</span>)}
        </span>
        <span className="text-xs font-semibold text-amber-700">{open ? "Hide ▲" : "Show details ▼"}</span>
      </button>
      {open && (
        <div className="max-h-80 divide-y divide-line overflow-y-auto">
          {systemAlerts.map((a) => (
            <div key={a.id} className="flex items-start gap-2.5 px-4 py-2.5" title={a.message}>
              <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${a.severity === "CRITICAL" ? "bg-red-500" : "bg-amber-500"}`} />
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-ink">{a.title}</p>
                <p className="line-clamp-1 text-xs text-ink/60">{a.message}</p>
              </div>
            </div>
          ))}
          {alerts.pendingQC > 0 && (
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-sm text-ink/70"><b className="text-ink">{alerts.pendingQC}</b> quality check{alerts.pendingQC > 1 ? "s" : ""} pending review</span>
              <Link href="/feed-production/quality-control" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100">Review <ArrowRight className="h-3 w-3" /></Link>
            </div>
          )}
          {alerts.stalledOrders.map((o) => (
            <div key={o.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0 truncate text-sm text-ink/70"><b className="text-ink">{o.orderNumber}</b> — overdue {o.status.toLowerCase()} order{o.formula ? ` (${o.formula.name}, ${fmt(o.plannedQuantityKg)} kg)` : ""}</span>
              <Link href="/feed-production/orders" className="flex shrink-0 items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100">View <ArrowRight className="h-3 w-3" /></Link>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function RecentBatchCard({ batch }: { batch: BatchRow }) {
  const producedKg = Number(batch.producedQuantityKg);
  const wastageKg = Number(batch.wastageKg);
  const wastagePct = producedKg > 0 ? ((wastageKg / (producedKg + wastageKg)) * 100).toFixed(1) : "0.0";
  return (
    <Link
      href={`/feed-production/batches/${batch.id}`}
      className="group block overflow-hidden rounded-2xl border border-line bg-white shadow-card transition-all hover:-translate-y-0.5 hover:shadow-soft"
    >
      <div className="border-b border-line bg-gradient-to-r from-white to-field/60 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h4 className="font-extrabold text-ink">{batch.batchNumber}</h4>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusColor(batch.status)}`}>{batch.status}</span>
            </div>
            <p className="mt-0.5 text-xs text-ink/55">
              {batch.finishedProduct?.name ?? "—"} · {batch.productionSite?.name ?? "—"}
            </p>
          </div>
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10">
            <Factory className="h-4 w-4 text-brand" aria-hidden />
          </span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 text-sm">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Produced</p>
          <p className="mt-0.5 text-xl font-extrabold text-ink">{fmt(producedKg)} kg</p>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Wastage</p>
          <p className={`mt-0.5 font-semibold ${Number(wastagePct) > 5 ? "text-red-700" : "text-ink"}`}>
            {fmt(wastageKg)} kg ({wastagePct}%)
          </p>
        </div>
        {batch.metrics && (
          <>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Total cost</p>
              <p className="mt-0.5 font-semibold text-ink">{fmtGhs(batch.metrics.totalCost)}</p>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Margin</p>
              <p className={`mt-0.5 font-semibold ${batch.metrics.profitMargin > 0 ? "text-emerald-700" : "text-red-700"}`}>
                {batch.metrics.profitMargin}%
              </p>
            </div>
          </>
        )}
      </div>
      <div className="border-t border-line px-4 py-2.5 text-xs text-ink/40">
        {new Date(batch.productionDate).toLocaleDateString("en-GH", { day: "numeric", month: "short", year: "numeric" })}
      </div>
    </Link>
  );
}

// ─── Main Dashboard ───────────────────────────────────────────────────────────

export function FeedMillDashboardPage() {
  const [data, setData] = useState<DashboardData | null>(() => getCachedFirst<ApiEnvelope<DashboardData>>("/feed-production/dashboard")?.data ?? null);
  const [loading, setLoading] = useState(!hasCached("/feed-production/dashboard"));
  const [error, setError] = useState("");
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [period, setPeriod] = useState<Period>(ALL_TIME);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch<ApiEnvelope<DashboardData>>(`/feed-production/dashboard${periodQuery(period)}`);
      setData(response.data);
      setLastRefresh(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load feed mill data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [period]);
  // The highest-traffic page in the module had no self-heal at all.
  useApiRecovery(!data, () => void load());

  const totalAlertCount = (data?.alerts.stalledOrders.length ?? 0) + ((data?.alerts.pendingQC ?? 0) > 0 ? 1 : 0) + (data?.alerts.systemAlerts.length ?? 0);
  const wastePct = (data?.totalProducedKg ?? 0) + (data?.wastageKg ?? 0) > 0 ? ((data?.wastageKg ?? 0) / ((data?.totalProducedKg ?? 0) + (data?.wastageKg ?? 0))) * 100 : 0;
  const wasteColor = wastePct <= 1.5 ? "#0a8a20" : wastePct <= 3 ? "#d28e05" : "#dc3c3d";
  const plabel = periodLabel(period);
  const dates = (data?.trends.production ?? []).map((r) => String(r.date).slice(0, 10)).sort();
  const todayIso = new Date().toISOString().slice(0, 10);
  const trendBuckets: ChartBucket[] = bucketize((data?.trends.production ?? []).map((r) => ({ date: String(r.date), v: [r.producedKg, r.wastageKg] })), period.startDate ?? dates[0] ?? todayIso, period.endDate ?? dates[dates.length - 1] ?? todayIso, 2);
  const summaryLines: ReactNode[] = data ? [
    <>{period.id === "all" ? "Since the start" : plabel}, the mill has made <b>{fmt(data.totalProducedKg)} kg</b> of feed (<b>{fmt(data.producedBags ?? 0)} bags</b>).</>,
    <>There is <b>{fmt(data.totalFinishedKg)} kg</b> of finished feed in store, worth <b>{fmtGhs(data.finishedValue)}</b>.</>,
    data.openOrders > 0 ? <><b>{data.openOrders}</b> production order{data.openOrders === 1 ? " is" : "s are"} still open.</> : <>No production orders are waiting.</>,
    wastePct > 3 ? <>Wastage is <b>{wastePct.toFixed(1)}%</b> — higher than it should be.</> : <>Wastage is only <b>{wastePct.toFixed(1)}%</b> — that is healthy.</>
  ] : [];

  return (
    <>
      <Hero kicker="Operations · Feed Mill" title="Feed Mill Operations" subtitle="Formulas, production, quality and finished feed — at a glance" loading={loading} updatedAt={lastRefresh} onRefresh={() => void load()} />

      <PeriodBar value={period} onChange={setPeriod} />

      {error && <div className="app-alert-warning mb-6">{error}</div>}

      {data && <AlertBanner alerts={data.alerts} />}

      <PlainWords lines={summaryLines} />

      <section className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label={`Produced · ${plabel}`} value={fmt(data?.totalProducedKg ?? 0)} unit="kg" sub={<><b className="text-ink/75">{fmt(data?.producedBags ?? 0)} bags</b> of 50 kg</>} icon={Factory} tone="blue" href="/feed-production/reports" />
        <Kpi label="Finished feed in store" value={fmt(data?.totalFinishedKg ?? 0)} unit="kg" sub={<><b className="text-ink/75">{fmt(data?.bag50KgCount ?? 0)} bags</b> · worth {fmtGhs(data?.finishedValue ?? 0)}</>} icon={Warehouse} tone="green" href="/feed-production/finished-feed-inventory" />
        <Kpi label="Open orders" value={String(data?.openOrders ?? 0)} sub="Draft, approved or in progress" icon={ClipboardList} tone={(data?.openOrders ?? 0) > 0 ? "amber" : "slate"} href="/feed-production/orders" />
        <Kpi label="Needs attention" value={String(totalAlertCount)} sub={totalAlertCount > 0 ? "Please look at the items above" : "All clear"} icon={AlertTriangle} tone={totalAlertCount > 0 ? "red" : "green"} />
      </section>

      <section className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Feed formulas" value={String(data?.formulaCount ?? 0)} sub="Recipes registered" icon={FlaskConical} tone="violet" href="/feed-production/formulas" />
        <Kpi label="Raw material spend" value={fmtGhs(data?.rawMaterialCost ?? 0)} sub={`Ingredient cost · ${plabel.toLowerCase()}`} icon={Package} tone="orange" />
        <Kpi label="Wastage" value={fmt(data?.wastageKg ?? 0)} unit="kg" sub={`${wastePct.toFixed(1)}% of everything made`} icon={PackageCheck} tone={wastePct > 3 ? "red" : "slate"} />
        <Kpi label="Profit margin" value={`${data?.productionProfitMargin ?? 0}%`} sub="Expected sales vs. actual cost" icon={TrendingUp} tone={(data?.productionProfitMargin ?? 0) > 10 ? "green" : (data?.productionProfitMargin ?? 0) > 0 ? "amber" : "red"} />
      </section>

      <section className="mb-6 grid gap-4 lg:grid-cols-3">
        <Card title="How much is wasted?" subtitle="Share of all feed made that was lost" icon={PackageCheck}>
          <div className="flex flex-col items-center p-5">
            <Ring pct={Math.min(wastePct * 10, 100)} color={wasteColor} size={150}>
              <div><p className="text-3xl font-extrabold leading-none tabular-nums text-ink">{wastePct.toFixed(1)}%</p><p className="mt-1 text-xs font-semibold text-ink/50">wasted</p></div>
            </Ring>
            <p className="mt-3 text-center text-sm font-semibold" style={{ color: wasteColor }}>{wastePct <= 1.5 ? "Very little is lost" : wastePct <= 3 ? "Acceptable, keep watching" : "Too high — find out why"}</p>
            <p className="mt-1 text-center text-xs text-ink/50">{fmt(data?.wastageKg ?? 0)} kg lost out of {fmt((data?.totalProducedKg ?? 0) + (data?.wastageKg ?? 0))} kg</p>
          </div>
        </Card>
        <Card title="Finished feed in store" subtitle="Each bag picture is a 50 kg bag" icon={Warehouse}>
          <div className="p-5">
            <Pictogram units={data?.bag50KgCount ?? 0} unitName="bag" perIconOptions={[1, 10, 50, 100, 500]} color="#2f9e44" kind="bag" />
            <p className="mt-3 text-center text-sm text-ink/60"><b className="text-ink">{fmt(data?.totalFinishedKg ?? 0)} kg</b> ready to sell or transfer</p>
          </div>
        </Card>
        <Card title="Money in and money out" subtitle="What ingredients cost against what finished feed is worth" icon={TrendingUp}>
          <div className="p-5">
            <MeterList color="#2f6fd6" rows={[{ label: "Ingredients bought", value: data?.rawMaterialCost ?? 0, color: "#f47230" }, { label: "Finished feed worth", value: data?.finishedValue ?? 0, color: "#2f9e44" }]} unit="" />
            <p className="mt-3 text-xs text-ink/50">Figures in {currencyCode()}. Margin is worked out from expected sales against the real cost of each batch.</p>
          </div>
        </Card>
      </section>

      <section className="mb-6">
        <BarChart title="Production and wastage" subtitle={`Kilograms of feed made and lost — ${plabel.toLowerCase()}`} unit=" kg" mode="grouped"
          series={[{ name: "Produced", color: "#2f6fd6" }, { name: "Wastage", color: "#dc3c3d" }]} buckets={trendBuckets} emptyText="No production in this period." />
      </section>

      <QuickLinks title="Quick entry" links={[
        { href: "/feed-production/formulas", label: "New Formula", icon: FlaskConical },
        { href: "/feed-production/orders/create", label: "New Order", icon: ClipboardList },
        { href: "/feed-production/quality-control", label: "QC Check", icon: CircleCheckBig },
        { href: "/feed-production/finished-feed-inventory", label: "Finished Stock", icon: Warehouse },
        { href: "/feed-production/raw-material-usage", label: "Raw Materials", icon: Package },
        { href: "/feed-production/ingredients", label: "Ingredients", icon: Leaf },
        { href: "/feed-production/internal-transfer", label: "Transfer Feed", icon: Truck },
        { href: "/feed-production/orders", label: "View Orders", icon: ShoppingCart },
        { href: "/feed-production/reports", label: "Reports", icon: ChartBar }
      ]} />

      <section className="mb-8 grid gap-4 lg:grid-cols-2">
        <StatusBars title="Formula status" stats={data?.formulaStats ?? []} href="/feed-production/formulas" colors={{ ACTIVE: "#2f9e44", DRAFT: "#9aa3ad", ARCHIVED: "#c2c2c2" }} />
        <StatusBars title="Order status" stats={data?.orderStats ?? []} href="/feed-production/orders" colors={{ COMPLETED: "#2f9e44", IN_PROGRESS: "#d28e05", APPROVED: "#2f6fd6", DRAFT: "#9aa3ad", CANCELLED: "#dc3c3d" }} />
      </section>

      {/* Recent Batches */}
      {(data?.recentBatches ?? []).length > 0 && (
        <section className="mb-8">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-ink">Recent Production Batches</h3>
              <p className="text-xs text-ink/40">{data?.recentBatches.length} most recent</p>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {(data?.recentBatches ?? []).map((batch) => (
              <RecentBatchCard key={batch.id} batch={batch} />
            ))}
          </div>
        </section>
      )}

      {/* Recent Orders Table */}
      {(data?.recentOrders ?? []).length > 0 && (
        <section className="mb-8">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-ink">Recent Production Orders</h3>
              <p className="text-xs text-ink/40">Latest scheduled and in-progress orders</p>
            </div>
            <Link href="/feed-production/orders" className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
              View all <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line bg-field/60 text-left">
                  <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Order #</th>
                  <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Formula</th>
                  <th className="px-4 py-2.5 text-right text-[11px] font-bold uppercase tracking-wide text-ink/45">Qty (kg)</th>
                  <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Scheduled</th>
                  <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(data?.recentOrders ?? []).map((order) => (
                  <tr key={order.id} className="transition hover:bg-field/50">
                    <td className="px-4 py-2.5 font-bold">
                      <span className="inline-flex items-center gap-1.5">
                        {order.orderNumber}
                        {order.marketTargetId && (
                          <span title="Opened from an approved market target" className="rounded-full bg-brand/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand">Market-led</span>
                        )}
                        {order.salesOrderId && (
                          <span title="Auto-opened for a confirmed sales order's stock shortfall" className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-600">Sales-order</span>
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-ink/70">{order.formula?.name ?? "—"}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{fmt(Number(order.plannedQuantityKg))}</td>
                    <td className="px-4 py-2.5 text-ink/60">
                      {new Date(order.scheduledDate).toLocaleDateString("en-GH", { day: "numeric", month: "short" })}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusColor(order.status)}`}>
                        {order.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Pending QC — shown only in AlertBanner above, so this duplicate section is removed */}
      {(data?.alerts.pendingQC ?? 0) > 0 && (
        <div className="mb-8 flex items-center justify-between overflow-hidden rounded-2xl border border-blue-200 border-l-[3px] border-l-blue-500 bg-blue-50/60 px-5 py-3.5 shadow-card">
          <div className="flex items-center gap-3">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-blue-100">
              <Zap className="h-4 w-4 text-blue-600" aria-hidden />
            </span>
            <span className="text-sm font-semibold text-blue-800">
              {data?.alerts.pendingQC} quality check{(data?.alerts.pendingQC ?? 0) > 1 ? "s" : ""} awaiting sign-off
            </span>
          </div>
          <Link href="/feed-production/quality-control"
            className="flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700 transition hover:bg-blue-100">
            Go to QC <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      )}
    </>
  );
}

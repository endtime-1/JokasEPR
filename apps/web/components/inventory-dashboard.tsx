"use client";

import { ReactNode, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ChartBar,
  Box,
  CircleCheckBig,
  Clock,
  Download,
  Package,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Truck,
  Warehouse,
  Zap
} from "lucide-react";
import { InventoryShell } from "./inventory-shell";
import { ApiEnvelope, apiFetch, getCachedFirst, hasCached } from "../lib/api";
import { useApiRecovery } from "../lib/use-api-recovery";
import { BarChart, bucketize } from "./soya-charts";
import { Ring } from "./soya-visuals";
import { ALL_TIME, Card, Hero, Kpi, MeterList, Period, PeriodBar, PlainWords, periodLabel, periodQuery } from "./dash-kit";
import { currencyCode } from "../lib/money";

// ─── Types ────────────────────────────────────────────────────────────────────

type LowStockRow = {
  id: string;
  sku: string;
  product: string;
  warehouse: string;
  quantityOnHand: number;
  reorderLevel: number;
};

type ExpiryRow = {
  id: string;
  daysToExpiry: number;
  expiryDate: string;
  product: { sku: string; name: string } | null;
  warehouse: { name: string } | null;
  stockBatch: { batchNumber: string; quantityRemaining: string | number } | null;
};

type MovementRow = {
  id: string;
  movementType: string;
  quantity: string | number;
  unitCost: string | number | null;
  movementDate: string;
  product: { sku: string; name: string } | null;
  warehouse: { name: string } | null;
};

type WeekMovement = { date: string; type: string };
type StatRow = { status: string; count: number };

type DashboardData = {
  skuCount: number;
  itemCount: number;
  totalQuantity: number;
  inventoryValue: number;
  lowStockCount: number;
  expiryAlertCount: number;
  pendingApprovals: number;
  transfersPendingApproval?: number;
  transfersInTransit?: number;
  transferDiscrepancies?: number;
  movementsToday: number;
  recentMovements: MovementRow[];
  lowStock: LowStockRow[];
  expiryAlerts: ExpiryRow[];
  weekMovements: WeekMovement[];
  adjustmentStats: StatRow[];
  movementsInPeriod?: number;
  movementsByType?: Array<{ type: string; count: number }>;
  chartIsLimited?: boolean;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number | undefined | null, decimals = 0) {
  return (n ?? 0).toLocaleString("en-GH", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtGhs(n: number | undefined | null) {
  return `${currencyCode()} ${fmt(n, 2)}`;
}

function movementTypeColor(type: string) {
  const map: Record<string, string> = {
    PURCHASE_RECEIPT: "bg-emerald-100 text-emerald-800",
    OPENING_BALANCE: "bg-blue-100 text-blue-800",
    PRODUCTION_OUTPUT: "bg-teal-100 text-teal-800",
    PRODUCTION_INPUT: "bg-purple-100 text-purple-800",
    ADJUSTMENT_IN: "bg-sky-100 text-sky-800",
    ADJUSTMENT_OUT: "bg-orange-100 text-orange-800",
    SALE_DISPATCH: "bg-pink-100 text-pink-800",
    TRANSFER: "bg-indigo-100 text-indigo-800",
    WASTE: "bg-red-100 text-red-800"
  };
  return map[type] ?? "bg-gray-100 text-gray-700";
}

// ─── Sub-components ───────────────────────────────────────────────────────────


function AlertBanners({ data }: { data: DashboardData }) {
  const transfersPending = data.transfersPendingApproval ?? 0;
  const transfersInTransit = data.transfersInTransit ?? 0;
  const transferDiscrepancies = data.transferDiscrepancies ?? 0;
  const hasAlerts = data.lowStockCount > 0 || data.expiryAlertCount > 0 || data.pendingApprovals > 0 || transfersPending > 0 || transfersInTransit > 0 || transferDiscrepancies > 0;
  if (!hasAlerts) return null;
  return (
    <section className="mb-6 overflow-hidden rounded-2xl border border-amber-200 border-l-[3px] border-l-amber-500 bg-white shadow-card">
      <div className="flex items-center gap-3 border-b border-amber-100 bg-amber-50/60 px-4 py-3">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-amber-100">
          <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden />
        </span>
        <span className="text-sm font-bold text-amber-800">Inventory attention required</span>
      </div>
      <div className="divide-y divide-amber-50/80">
        {data.pendingApprovals > 0 && (
          <div className="flex items-center justify-between px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              <span className="text-sm text-ink/70">
                <span className="font-bold text-ink">{data.pendingApprovals}</span> stock adjustment{data.pendingApprovals > 1 ? "s" : ""} awaiting approval
              </span>
            </div>
            <Link href="/inventory/adjustments" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-100">
              Review <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        )}
        {transferDiscrepancies > 0 && (
          <div className="flex items-center justify-between px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              <span className="text-sm text-ink/70">
                <span className="font-bold text-ink">{transferDiscrepancies}</span> transfer discrepanc{transferDiscrepancies > 1 ? "ies" : "y"} awaiting a manager's review
              </span>
            </div>
            <Link href="/inventory/transfers" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-100">
              Resolve <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        )}
        {transfersPending > 0 && (
          <div className="flex items-center justify-between px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              <span className="text-sm text-ink/70">
                <span className="font-bold text-ink">{transfersPending}</span> stock transfer{transfersPending > 1 ? "s" : ""} awaiting approval
              </span>
            </div>
            <Link href="/inventory/transfers" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-100">
              Approve <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        )}
        {transfersInTransit > 0 && (
          <div className="flex items-center justify-between px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
              <span className="text-sm text-ink/70">
                <span className="font-bold text-ink">{transfersInTransit}</span> transfer{transfersInTransit > 1 ? "s" : ""} in transit — awaiting the receiving warehouse's confirmation
              </span>
            </div>
            <Link href="/inventory/transfers" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-100">
              Receive <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        )}
        {data.lowStockCount > 0 && (
          <div className="flex items-center justify-between px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
              <span className="text-sm text-ink/70">
                <span className="font-bold text-ink">{data.lowStockCount}</span> item{data.lowStockCount > 1 ? "s" : ""} below reorder level
              </span>
            </div>
            <Link href="/inventory/low-stock" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-100">
              View low stock <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        )}
        {data.expiryAlertCount > 0 && (
          <div className="flex items-center justify-between px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              <span className="text-sm text-ink/70">
                <span className="font-bold text-ink">{data.expiryAlertCount}</span> batch{data.expiryAlertCount > 1 ? "es" : ""} expiring within 45 days
              </span>
            </div>
            <Link href="/inventory/expiry-alerts" className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-100">
              View expiry <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}

function AdjustmentStatus({ stats }: { stats: StatRow[] }) {
  const total = stats.reduce((s, r) => s + r.count, 0);
  const statusColor = (s: string) => {
    const map: Record<string, string> = {
      PENDING_APPROVAL: "bg-amber-100 text-amber-800",
      APPROVED: "bg-emerald-100 text-emerald-800",
      REJECTED: "bg-red-100 text-red-700"
    };
    return map[s] ?? "bg-gray-100 text-gray-700";
  };
  return (
    <div className="app-card p-4">
      <div className="mb-4 flex items-center justify-between">
        <h4 className="text-sm font-bold text-ink">Adjustment Status</h4>
        <Link href="/inventory/adjustments" className="text-xs font-semibold text-brand hover:underline">View all →</Link>
      </div>
      <div className="space-y-3">
        {stats.sort((a, b) => b.count - a.count).map((row) => (
          <div key={row.status} className="flex items-center gap-2">
            <span className={`min-w-[120px] rounded-full px-2 py-0.5 text-center text-[11px] font-bold ${statusColor(row.status)}`}>
              {row.status.replace(/_/g, " ")}
            </span>
            <div className="flex-1 overflow-hidden rounded-full bg-line" style={{ height: 6 }}>
              <div className="h-full rounded-full bg-brand/50 transition-all duration-700" style={{ width: total > 0 ? `${(row.count / total) * 100}%` : "0%" }} />
            </div>
            <span className="w-6 text-right text-xs font-extrabold text-ink">{row.count}</span>
          </div>
        ))}
        {stats.length === 0 && <p className="text-xs text-ink/40">No adjustments yet</p>}
      </div>
    </div>
  );
}

function LowStockTable({ rows }: { rows: LowStockRow[] }) {
  return (
    <section className="mb-8">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-ink">Low Stock Items</h3>
          <p className="text-xs text-ink/40">Products below their reorder point</p>
        </div>
        <Link href="/inventory/low-stock" className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
          View all <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-field/60 text-left">
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">SKU</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Product</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Warehouse</th>
              <th className="px-4 py-2.5 text-right text-[11px] font-bold uppercase tracking-wide text-ink/45">On Hand</th>
              <th className="px-4 py-2.5 text-right text-[11px] font-bold uppercase tracking-wide text-ink/45">Reorder At</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Level</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-ink/40">
                  All items are sufficiently stocked.
                </td>
              </tr>
            )}
            {rows.map((row) => {
              const stockPct = row.reorderLevel > 0 ? (row.quantityOnHand / row.reorderLevel) * 100 : 0;
              const urgency = stockPct < 25 ? "text-red-700" : "text-amber-700";
              const barColor = stockPct < 25 ? "bg-red-500" : "bg-amber-400";
              return (
                <tr key={row.id} className="transition hover:bg-field/50">
                  <td className="px-4 py-3 font-mono text-xs font-semibold">{row.sku}</td>
                  <td className="px-4 py-3 font-medium">{row.product}</td>
                  <td className="px-4 py-3 text-xs text-ink/60">{row.warehouse}</td>
                  <td className={`px-4 py-3 text-right text-base font-extrabold ${urgency}`}>{fmt(row.quantityOnHand)}</td>
                  <td className="px-4 py-3 text-right text-ink/55">{fmt(row.reorderLevel)}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-line">
                        <div className={`h-full rounded-full transition-all duration-700 ${barColor}`}
                          style={{ width: `${Math.min(stockPct, 100)}%` }} />
                      </div>
                      <span className={`text-[11px] font-bold ${urgency}`}>{Math.round(stockPct)}%</span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ExpiryTable({ rows }: { rows: ExpiryRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="mb-8">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-ink">Expiry Alerts</h3>
          <p className="text-xs text-ink/40">Stock batches expiring within 45 days</p>
        </div>
        <Link href="/inventory/expiry-alerts" className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
          View all <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-field/60 text-left">
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Product</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Batch</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Warehouse</th>
              <th className="px-4 py-2.5 text-right text-[11px] font-bold uppercase tracking-wide text-ink/45">Qty Remaining</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Expiry Date</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Days Left</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => {
              const urgent = row.daysToExpiry <= 7;
              const warning = row.daysToExpiry <= 14;
              return (
                <tr key={row.id} className="transition hover:bg-field/50">
                  <td className="px-4 py-3">
                    <p className="font-semibold">{row.product?.name ?? "—"}</p>
                    <p className="text-xs text-ink/50">{row.product?.sku}</p>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{row.stockBatch?.batchNumber ?? "—"}</td>
                  <td className="px-4 py-3 text-xs text-ink/60">{row.warehouse?.name ?? "—"}</td>
                  <td className="px-4 py-3 text-right font-semibold">
                    {fmt(Number(row.stockBatch?.quantityRemaining ?? 0))}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {new Date(row.expiryDate).toLocaleDateString("en-GH", { day: "numeric", month: "short", year: "numeric" })}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${urgent ? "bg-red-100 text-red-700" : warning ? "bg-orange-100 text-orange-700" : "bg-amber-100 text-amber-700"}`}>
                      {row.daysToExpiry}d
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RecentMovementsTable({ movements }: { movements: MovementRow[] }) {
  return (
    <section className="mb-8">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-ink">Recent Movements</h3>
          <p className="text-xs text-ink/40">Latest stock events across all warehouses</p>
        </div>
        <Link href="/inventory/movements" className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
          View all <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-field/60 text-left">
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Type</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Product</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Warehouse</th>
              <th className="px-4 py-2.5 text-right text-[11px] font-bold uppercase tracking-wide text-ink/45">Qty</th>
              <th className="px-4 py-2.5 text-right text-[11px] font-bold uppercase tracking-wide text-ink/45">Unit Cost</th>
              <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-ink/45">Date</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {movements.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-ink/40">No movements recorded yet.</td>
              </tr>
            )}
            {movements.map((row) => (
              <tr key={row.id} className="transition hover:bg-field/50">
                <td className="px-4 py-3">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${movementTypeColor(row.movementType)}`}>
                    {row.movementType.replace(/_/g, " ")}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <p className="text-xs font-semibold">{row.product?.name ?? "—"}</p>
                  <p className="text-[11px] text-ink/50">{row.product?.sku}</p>
                </td>
                <td className="px-4 py-3 text-xs text-ink/60">{row.warehouse?.name ?? "—"}</td>
                <td className="px-4 py-3 text-right font-semibold">{fmt(Number(row.quantity))}</td>
                <td className="px-4 py-3 text-right text-xs text-ink/55">
                  {row.unitCost ? fmtGhs(Number(row.unitCost)) : "—"}
                </td>
                <td className="px-4 py-3 text-xs text-ink/50">
                  {new Date(row.movementDate).toLocaleDateString("en-GH", { day: "numeric", month: "short" })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function QuickActions() {
  const actions = [
    { href: "/inventory/stock-in",      label: "Stock In",   icon: Package,      color: "text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100" },
    { href: "/inventory/stock-out",     label: "Stock Out",  icon: ShoppingCart, color: "text-red-700 bg-red-50 border-red-200 hover:bg-red-100" },
    { href: "/inventory/transfers",     label: "Transfer",   icon: Truck,        color: "text-indigo-700 bg-indigo-50 border-indigo-200 hover:bg-indigo-100" },
    { href: "/inventory/adjustments",   label: "Adjustment", icon: CircleCheckBig, color: "text-amber-700 bg-amber-50 border-amber-200 hover:bg-amber-100" },
    { href: "/inventory/items/create",  label: "New Item",   icon: Box,          color: "text-blue-700 bg-blue-50 border-blue-200 hover:bg-blue-100" },
    { href: "/inventory/low-stock",     label: "Low Stock",  icon: Zap,          color: "text-orange-700 bg-orange-50 border-orange-200 hover:bg-orange-100" },
    { href: "/inventory/valuation",     label: "Valuation",  icon: TrendingUp,   color: "text-purple-700 bg-purple-50 border-purple-200 hover:bg-purple-100" },
    { href: "/inventory/reports",       label: "Reports",    icon: ChartBar,    color: "text-pink-700 bg-pink-50 border-pink-200 hover:bg-pink-100" }
  ];
  return (
    <section className="mb-8">
      <div className="mb-4">
        <h3 className="text-sm font-bold text-ink">Quick Entry</h3>
        <p className="text-xs text-ink/40">Jump to any data entry screen</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => {
          const Icon = a.icon;
          return (
            <Link key={a.href} href={a.href}
              className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold shadow-sm transition hover:-translate-y-0.5 hover:shadow ${a.color}`}>
              <Icon className="h-3.5 w-3.5" aria-hidden />
              {a.label}
            </Link>
          );
        })}
      </div>
    </section>
  );
}

// ─── Main Dashboard ───────────────────────────────────────────────────────────

export function InventoryDashboardPage() {
  const [data, setData] = useState<DashboardData | null>(() => getCachedFirst<ApiEnvelope<DashboardData>>("/inventory/dashboard")?.data ?? null);
  const [loading, setLoading] = useState(!hasCached("/inventory/dashboard"));
  const [error, setError] = useState("");
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [period, setPeriod] = useState<Period>(ALL_TIME);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch<ApiEnvelope<DashboardData>>(`/inventory/dashboard${periodQuery(period)}`);
      setData(response.data);
      setLastRefresh(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load inventory data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [period]);
  // The highest-traffic page in the module had no self-heal at all.
  useApiRecovery(!data, () => void load());

  const plabel = periodLabel(period);
  const IN = new Set(["PURCHASE_RECEIPT", "OPENING_BALANCE", "PRODUCTION_OUTPUT", "ADJUSTMENT_IN"]);
  const OUT = new Set(["SALE_DISPATCH", "PRODUCTION_INPUT", "ADJUSTMENT_OUT", "WASTE"]);
  const week = data?.weekMovements ?? [];
  const dates = week.map((m) => String(m.date).slice(0, 10)).sort();
  const todayIso = new Date().toISOString().slice(0, 10);
  const cStart = period.startDate ?? dates[0] ?? todayIso;
  const cEnd = period.endDate ?? dates[dates.length - 1] ?? todayIso;
  const moveBuckets = bucketize(week.map((m) => ({ date: String(m.date), v: [IN.has(m.type) ? 1 : 0, OUT.has(m.type) ? 1 : 0, !IN.has(m.type) && !OUT.has(m.type) ? 1 : 0] })), cStart, cEnd, 3);
  const itemCount = data?.itemCount ?? 0;
  const lowCount = data?.lowStockCount ?? 0;
  const healthyPct = itemCount > 0 ? Math.round(((itemCount - lowCount) / itemCount) * 100) : 100;
  const healthColor = healthyPct >= 90 ? "#0a8a20" : healthyPct >= 70 ? "#d28e05" : "#dc3c3d";
  const typeRows = [...(data?.movementsByType ?? [])].sort((x, y) => y.count - x.count).map((r) => ({ label: r.type.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()), value: r.count, color: IN.has(r.type) ? "#2f9e44" : OUT.has(r.type) ? "#dc3c3d" : "#2f6fd6" }));
  const summaryLines: ReactNode[] = data ? [
    <>The stores hold <b>{fmt(data.totalQuantity)}</b> units across <b>{data.skuCount}</b> products, worth <b>{fmtGhs(data.inventoryValue)}</b>.</>,
    lowCount > 0 ? <><b>{lowCount}</b> item{lowCount === 1 ? " is" : "s are"} below the reorder level and need restocking.</> : <>Nothing is below its reorder level.</>,
    data.expiryAlertCount > 0 ? <><b>{data.expiryAlertCount}</b> stock batch{data.expiryAlertCount === 1 ? "" : "es"} will expire soon.</> : <>No stock is close to expiry.</>,
    <>{period.id === "all" ? "Since the start" : plabel}, <b>{fmt(data.movementsInPeriod ?? 0)}</b> stock movement{(data.movementsInPeriod ?? 0) === 1 ? " was" : "s were"} recorded.</>
  ] : [];

  return (
    <InventoryShell>
      <Hero kicker="Operations · Inventory" title="Inventory Management" subtitle="What you hold, what it is worth, what is running low — at a glance" loading={loading} updatedAt={lastRefresh} onRefresh={() => void load()} />

      <PeriodBar value={period} onChange={setPeriod} />

      {error && <div className="app-alert-warning mb-6">{error}</div>}

      {data && <AlertBanners data={data} />}

      <PlainWords lines={summaryLines} />

      <section className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Stock value" value={fmtGhs(data?.inventoryValue ?? 0)} sub="Worked out on a first-in, first-out basis" icon={TrendingUp} tone="blue" href="/inventory/valuation" />
        <Kpi label="Products held" value={String(data?.skuCount ?? 0)} sub={<><b className="text-ink/75">{itemCount}</b> product-in-store slots</>} icon={Box} tone="teal" href="/inventory/items" />
        <Kpi label="Total quantity" value={fmt(data?.totalQuantity ?? 0)} sub="All stores together" icon={Package} tone="violet" href="/inventory/items" />
        <Kpi label="Stock movements" value={fmt(data?.movementsInPeriod ?? 0)} sub={period.id === "all" ? `${data?.movementsToday ?? 0} today · all time` : plabel} icon={Download} tone="slate" href="/inventory/movements" />
      </section>

      <section className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Running low" value={String(lowCount)} sub="Below the reorder level" icon={Zap} tone={lowCount > 0 ? "amber" : "green"} href="/inventory/low-stock" />
        <Kpi label="Expiring soon" value={String(data?.expiryAlertCount ?? 0)} sub="Within 45 days" icon={Clock} tone={(data?.expiryAlertCount ?? 0) > 0 ? "red" : "green"} href="/inventory/expiry-alerts" />
        <Kpi label="Waiting for sign-off" value={String(data?.pendingApprovals ?? 0)} sub="Adjustments to approve" icon={CircleCheckBig} tone={(data?.pendingApprovals ?? 0) > 0 ? "amber" : "green"} href="/inventory/adjustments" />
        <Kpi label="Transfers on the road" value={String(data?.transfersInTransit ?? 0)} sub={`${data?.transfersPendingApproval ?? 0} waiting for approval`} icon={Truck} tone="orange" href="/inventory/transfers" />
      </section>

      <section className="mb-6 grid gap-4 lg:grid-cols-3">
        <Card title="Is stock healthy?" subtitle="Items that are not running low" icon={Warehouse}>
          <div className="flex flex-col items-center p-5">
            <Ring pct={healthyPct} color={healthColor} size={150}>
              <div><p className="text-3xl font-extrabold leading-none tabular-nums text-ink">{healthyPct}%</p><p className="mt-1 text-xs font-semibold text-ink/50">well stocked</p></div>
            </Ring>
            <p className="mt-3 text-center text-sm font-semibold" style={{ color: healthColor }}>{healthyPct >= 90 ? "Stock levels are good" : healthyPct >= 70 ? "Some items need restocking" : "Many items are running low"}</p>
            <p className="mt-1 text-center text-xs text-ink/50">{lowCount} of {itemCount} items are below their reorder level</p>
          </div>
        </Card>
        <Card title="What moved" subtitle={`Stock events by kind · ${plabel.toLowerCase()}`} icon={Download}>
          <div className="p-5">
            {typeRows.length > 0 ? <MeterList color="#2f6fd6" rows={typeRows} /> : <p className="py-6 text-center text-sm text-ink/45">No movements in this period.</p>}
            <p className="mt-3 text-xs text-ink/50"><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#2f9e44]" />Stock in <i className="ml-3 mr-1 inline-block h-2 w-2 rounded-full bg-[#dc3c3d]" />Stock out <i className="ml-3 mr-1 inline-block h-2 w-2 rounded-full bg-[#2f6fd6]" />Transfers</p>
          </div>
        </Card>
        <AdjustmentStatus stats={data?.adjustmentStats ?? []} />
      </section>

      <section className="mb-8">
        <BarChart title="Stock activity" subtitle={data?.chartIsLimited ? "Movements per day — the last 180 days (pick a period to look further back)" : `Movements per day — ${plabel.toLowerCase()}`} unit=" movements"
          series={[{ name: "Stock in", color: "#2f9e44" }, { name: "Stock out", color: "#dc3c3d" }, { name: "Transfers", color: "#2f6fd6" }]} buckets={moveBuckets} emptyText="No movements in this period." />
      </section>

      <LowStockTable rows={data?.lowStock ?? []} />
      <ExpiryTable rows={data?.expiryAlerts ?? []} />
      <RecentMovementsTable movements={data?.recentMovements ?? []} />
      <QuickActions />
    </InventoryShell>
  );
}

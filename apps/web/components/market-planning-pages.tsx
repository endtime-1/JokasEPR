"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { CircleCheckBig, CircleX, ClipboardList, Factory, PackageCheck, Pencil, Plus, RefreshCw, SendHorizontal, ShoppingCart, Trash2, TrendingUp } from "lucide-react";
import { DataTable } from "./data-table";
import { ConfirmModal, LockedNote } from "./ui";
import { ApiEnvelope, apiFetch, getCached, getCachedFirst, hasCached, invalidateCache } from "../lib/api";
import { useApiRecovery } from "../lib/use-api-recovery";
import { currencyCode } from "../lib/money";

type Option = { id: string; branchId?: string; productionSiteId?: string; code?: string; sku?: string; name: string; finishedProductId?: string; isDefault?: boolean };
type PlanningOptions = { branches: Option[]; productionSites: Option[]; warehouses: Option[]; finishedFeeds: Option[]; formulas: Option[]; rawMaterials: Option[] };
type TargetRow = { id: string; targetNumber: string; title: string; period: string; status: string; periodStart: string; periodEnd: string; targetKg?: number; itemCount?: number };
type TargetItem = { id: string; productId: string; baseQuantity: string | number; adjustmentPercent: string | number; finalTargetQuantity: string | number; bagSizeKg: string | number; targetQuantityKg: string | number; approvalStatus: string; product?: { name: string; sku: string } };
type TargetDetail = TargetRow & { branchId?: string; productionSiteId?: string; marketId?: string; rejectionReason?: string; items: TargetItem[]; productionPlans: PlanRow[]; mrps: MrpRow[]; recommendations: RecommendationRow[] };
type PlanRow = { id: string; planNumber: string; marketTargetId: string; productionSiteId: string; centralWarehouseId: string; status: string; totalPlannedKg: string | number; producedQuantityKg?: number; createdAt: string; items?: PlanItem[] };
type PlanItem = { id: string; productId: string; plannedQuantityKg: string | number; producedQuantityKg: string | number; status: string; product?: { name: string; sku: string } };
type MrpRow = { id: string; mrpNumber: string; status: string; totalRequiredKg: string | number; totalAvailableKg: string | number; totalShortageKg: string | number; centralWarehouseId: string; createdAt: string; items?: MrpItem[]; checks?: unknown[]; recommendations?: RecommendationRow[] };
type MrpItem = { id: string; rawMaterialId: string; requiredQuantityKg: string | number; availableQuantityKg: string | number; shortageQuantityKg: string | number; estimatedShortageCost: string | number; rawMaterial?: { name: string; sku: string }; finishedProduct?: { name: string; sku: string } };
type RecommendationRow = { id: string; rawMaterialId: string; recommendedQuantityKg: string | number; estimatedTotalCost: string | number; status: string; purchaseRequestId?: string; rawMaterial?: { name: string; sku: string } };
type Dashboard = {
  currentWeekTarget: TargetRow | null;
  adjustedTarget: number;
  targetKg: number;
  requiredRawMaterials: number;
  availableRawMaterials: number;
  shortageMaterials: number;
  procurementPending: number;
  productionPending: number;
  productionCompleted: number;
  finishedGoodsInventory: number;
  salesAchieved: number;
  targetAchievementPercentage: number;
  recentTargets: TargetRow[];
  recentPlans: PlanRow[];
  recentMrps: MrpRow[];
  recentRecommendations: RecommendationRow[];
};
type ReportRow = {
  marketTargetId: string;
  productionPlanId?: string;
  periodStart: string;
  periodEnd: string;
  targetKg: number;
  productionTargetKg: number;
  requiredRawMaterialKg: number;
  procuredRawMaterialKg: number;
  actualProducedKg: number;
  finishedGoodsKg: number;
  actualSalesKg: number;
  targetAchievementPct: number;
  salesAchievementPct: number;
};

const inputClass = "min-h-11 rounded-md border border-line px-3";
const today = () => new Date().toISOString().slice(0, 10);
const nextWeek = () => new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
const monthEnd = () => new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).toISOString().slice(0, 10);

function number(value: unknown) {
  return Number(value ?? 0).toLocaleString("en-GH", { maximumFractionDigits: 2 });
}

function money(value: unknown) {
  return `${currencyCode()} ${number(value)}`;
}

function useOptions() {
  const [options, setOptions] = useState<PlanningOptions>(() => getCached<ApiEnvelope<PlanningOptions>>("/market-planning/options")?.data ?? { branches: [], productionSites: [], warehouses: [], finishedFeeds: [], formulas: [], rawMaterials: [] });
  const [optionsError, setOptionsError] = useState("");
  const [_planOptKey, _setPlanOptKey] = useState(0);
  const forceAccept = useRef(false);
  useEffect(() => {
    const force = forceAccept.current;
    forceAccept.current = false;
    apiFetch<ApiEnvelope<PlanningOptions>>("/market-planning/options")
      .then((res) => {
        const fresh = res.data ?? { branches: [], productionSites: [], warehouses: [], finishedFeeds: [], formulas: [], rawMaterials: [] };
        setOptions((prev) => !force && fresh.rawMaterials.length === 0 && prev.rawMaterials.length > 0 ? prev : fresh);
      })
      .catch((err: any) => setOptionsError(err?.message ?? "Failed to load options."));
  }, [_planOptKey]);
  useEffect(() => {
    function onRecovered() { _setPlanOptKey((k) => k + 1); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, []);
  return { options, optionsError };
}

function Header({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div>
        <h2 className="text-2xl font-semibold">{title}</h2>
        <p className="text-sm text-ink/65">{subtitle}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link className="inline-flex min-h-10 items-center gap-2 rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" href="/market-planning/targets">
          Targets
        </Link>
        <Link className="inline-flex min-h-10 items-center gap-2 rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" href="/market-planning/mrp">
          MRP
        </Link>
        <Link className="inline-flex min-h-10 items-center gap-2 rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" href="/market-planning/reports/target-vs-actual">
          Reports
        </Link>
      </div>
    </div>
  );
}

function Card({ label, value, icon: Icon }: { label: string; value: React.ReactNode; icon: typeof TrendingUp }) {
  return (
    <article className="rounded-md border border-line bg-white p-4 shadow-panel">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-ink/65">{label}</p>
        <Icon className="h-4 w-4 text-brand" aria-hidden />
      </div>
      <strong className="mt-3 block text-2xl font-semibold">{value}</strong>
    </article>
  );
}

// Delete is offered at every stage. Past Submitted it also removes what the
// approval created and reverses posted production; the backend decides
// whether that's allowed (manager only, nothing sold/dispatched, no open
// purchase request) and says why if not.
const TARGET_SIMPLE_DELETE_STATUSES = ["DRAFT", "SUBMITTED"];

const REVERSAL_NOTE = "Any production already posted is reversed: raw materials go back to the store they came from and the finished feed is taken back out of stock. Blocked if any of that feed has been sold or dispatched, or a purchase request raised from it is still open.";

function targetDeleteMessage(target: { title?: string; targetNumber?: string; status?: string } | null | undefined) {
  if (!target) return "";
  const name = `"${target.title}" (${target.targetNumber})`;
  if (TARGET_SIMPLE_DELETE_STATUSES.includes(target.status ?? "")) return `This will permanently remove ${name}. This can't be undone.`;
  return `This removes ${name} together with its production plans, Feed Mill orders, MRP runs and recommendations. ${REVERSAL_NOTE}`;
}

function planDeleteMessage(plan: { planNumber?: string } | null | undefined) {
  if (!plan) return "";
  return `This removes plan "${plan.planNumber}" together with its Feed Mill orders, MRP runs and recommendations. ${REVERSAL_NOTE}`;
}

function TargetTable({ rows, loading, onDelete }: { rows: TargetRow[]; loading?: boolean; onDelete?: (row: TargetRow) => void }) {
  return (
    <DataTable<TargetRow>
      rows={rows}
      loading={loading}
      empty="No market targets found."
      columns={[
        { key: "targetNumber", label: "Target", render: (row) => <Link className="font-semibold text-brand hover:underline" href={`/market-planning/targets/${row.id}`}>{row.targetNumber}</Link> },
        { key: "title", label: "Title" },
        { key: "period", label: "Period" },
        { key: "status", label: "Status" },
        { key: "targetKg", label: "Target kg", align: "right", render: (row) => number(row.targetKg) },
        { key: "itemCount", label: "Items", render: (row) => number(row.itemCount) },
        ...(onDelete ? [{
          key: "actions", label: "", render: (row: TargetRow) => (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50"
              onClick={(e) => { e.stopPropagation(); onDelete(row); }}
              title="Delete target"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )
        }] : [])
      ]}
    />
  );
}

function PlanTable({ rows, loading, onDelete }: { rows: PlanRow[]; loading?: boolean; onDelete?: (row: PlanRow) => void }) {
  return (
    <DataTable<PlanRow>
      rows={rows}
      loading={loading}
      empty="No production plans found."
      columns={[
        { key: "planNumber", label: "Plan" },
        { key: "status", label: "Status" },
        { key: "totalPlannedKg", label: "Planned kg", align: "right", render: (row) => number(row.totalPlannedKg) },
        { key: "producedQuantityKg", label: "Produced kg", align: "right", render: (row) => number(row.producedQuantityKg) },
        { key: "createdAt", label: "Created", render: (row) => new Date(row.createdAt).toLocaleDateString() },
        ...(onDelete ? [{
          key: "actions", label: "", render: (row: PlanRow) => (
            <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50" onClick={(e) => { e.stopPropagation(); onDelete(row); }} title="Delete production plan">
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )
        }] : [])
      ]}
    />
  );
}

function MrpTable({ rows, loading, onDelete }: { rows: MrpRow[]; loading?: boolean; onDelete?: (row: MrpRow) => void }) {
  return (
    <DataTable<MrpRow>
      rows={rows}
      loading={loading}
      empty="No MRP checks found."
      columns={[
        { key: "mrpNumber", label: "MRP" },
        { key: "status", label: "Status" },
        { key: "totalRequiredKg", label: "Required kg", align: "right", render: (row) => number(row.totalRequiredKg) },
        { key: "totalAvailableKg", label: "Available kg", align: "right", render: (row) => number(row.totalAvailableKg) },
        { key: "totalShortageKg", label: "Shortage kg", align: "right", render: (row) => number(row.totalShortageKg) },
        ...(onDelete ? [{
          key: "actions", label: "", render: (row: MrpRow) => (
            <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50" onClick={(e) => { e.stopPropagation(); onDelete(row); }} title="Delete MRP run">
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )
        }] : [])
      ]}
    />
  );
}

function RecommendationTable({ rows, loading, onCancel }: { rows: RecommendationRow[]; loading?: boolean; onCancel?: (row: RecommendationRow) => void }) {
  return (
    <DataTable<RecommendationRow>
      rows={rows}
      loading={loading}
      empty="No procurement recommendations found."
      columns={[
        { key: "rawMaterialId", label: "Material", render: (row) => row.rawMaterial?.name ?? row.rawMaterialId },
        { key: "recommendedQuantityKg", label: "Quantity kg", align: "right", render: (row) => number(row.recommendedQuantityKg) },
        { key: "estimatedTotalCost", label: "Estimate", render: (row) => money(row.estimatedTotalCost) },
        { key: "status", label: "Status" },
        { key: "purchaseRequestId", label: "Purchase request", render: (row) => row.purchaseRequestId ?? "-" },
        ...(onCancel ? [{
          key: "actions", label: "", render: (row: RecommendationRow) => (
            row.status === "OPEN" ? (
              <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50" onClick={(e) => { e.stopPropagation(); onCancel(row); }} title="Cancel recommendation">
                <Trash2 className="h-3.5 w-3.5" /> Cancel
              </button>
            ) : <LockedNote reason={`${row.status.charAt(0) + row.status.slice(1).toLowerCase().replace(/_/g, " ")} recommendations can't be cancelled — only Open ones can.`} />
          )
        }] : [])
      ]}
    />
  );
}

// ── Markets — who owns which territory ─────────────────────────────────────────
// Marketer onboarding (2026-09-14): a manager creates a Market and assigns a
// marketer to it here; that marketer then only ever sees/creates plans for
// that market (enforced server-side — this page is just how a manager sets
// the assignment up).
type MarketRow = { id: string; name: string; code?: string; branchId?: string; assignedUserId?: string; isActive: boolean; customerCount?: number; assignedUser?: { id: string; fullName: string; email: string } };
type CompanyUserOption = { id: string; fullName: string; email: string; roles?: string[] };
type CustomerLite = { id: string; code: string; name: string; phone?: string | null; address?: string | null; marketId?: string | null; market?: { id: string; name: string } | null };

// Group customers under a market (its destination): see who's in it, remove
// them, or tick unassigned/other-market customers to move them in.
function MarketCustomersPanel({ market, onClose, onChanged }: { market: MarketRow; onClose: () => void; onChanged: () => void }) {
  const [members, setMembers] = useState<CustomerLite[]>([]);
  const [all, setAll] = useState<CustomerLite[]>([]);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function load() {
    Promise.all([
      apiFetch<ApiEnvelope<CustomerLite[]>>(`/market-planning/markets/${market.id}/customers`),
      apiFetch<ApiEnvelope<CustomerLite[]>>("/sales/customers")
    ])
      .then(([m, c]) => { setMembers(m.data ?? []); setAll(c.data ?? []); })
      .catch((e: any) => setError(e?.message ?? "Failed to load customers."));
  }
  useEffect(load, [market.id]);

  async function apply(body: { add?: string[]; remove?: string[] }) {
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/market-planning/markets/${market.id}/customers`, { method: "POST", body: JSON.stringify(body) });
      setPicked(new Set());
      load();
      onChanged();
    } catch (e: any) {
      setError(e?.message ?? "Failed to update customers.");
    } finally {
      setBusy(false);
    }
  }

  const candidates = all
    .filter((c) => c.marketId !== market.id)
    .filter((c) => !search || `${c.name} ${c.code}`.toLowerCase().includes(search.toLowerCase()));
  const toggle = (id: string) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  return (
    <div className="app-card mb-6 p-5">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <p className="text-sm font-bold text-ink">Customers in {market.name}</p>
          <p className="text-xs text-ink/50">{members.length} customer{members.length === 1 ? "" : "s"} grouped under this destination</p>
        </div>
        <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold text-ink/60 hover:text-ink">Close</button>
      </div>
      {error && <p className="mb-3 rounded-md bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink/50">In this market</p>
          <div className="max-h-72 divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {members.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span><span className="font-semibold text-ink">{c.name}</span> <span className="text-xs text-ink/40">{c.code}{c.phone ? ` · ${c.phone}` : ""}</span></span>
                <button disabled={busy} onClick={() => apply({ remove: [c.id] })} className="text-xs font-semibold text-red-600 hover:underline disabled:opacity-50">Remove</button>
              </div>
            ))}
            {members.length === 0 && <p className="px-3 py-6 text-center text-sm text-ink/40">No customers yet.</p>}
          </div>
        </div>
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink/50">Add customers</p>
          <input className={inputClass} placeholder="Search customers…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="mt-2 max-h-60 divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {candidates.map((c) => (
              <label key={c.id} className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-field/50">
                <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
                <span className="font-semibold text-ink">{c.name}</span>
                <span className="text-xs text-ink/40">{c.code}</span>
                {c.market && <span className="ml-auto rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">now: {c.market.name}</span>}
              </label>
            ))}
            {candidates.length === 0 && <p className="px-3 py-6 text-center text-sm text-ink/40">No customers to add.</p>}
          </div>
          <button disabled={busy || picked.size === 0} onClick={() => apply({ add: [...picked] })} className="mt-3 inline-flex min-h-10 items-center gap-2 app-button-primary disabled:opacity-50">
            <Plus className="h-4 w-4" /> Add {picked.size || ""} selected
          </button>
        </div>
      </div>
    </div>
  );
}

export function MarketsPage() {
  const [rows, setRows] = useState<MarketRow[]>(() => getCachedFirst<ApiEnvelope<MarketRow[]>>("/market-planning/markets")?.data ?? []);
  const [users, setUsers] = useState<CompanyUserOption[]>([]);
  const { options } = useOptions();
  const [loading, setLoading] = useState(!hasCached("/market-planning/markets"));
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState({ name: "", code: "", branchId: "", assignedUserId: "" });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [managingId, setManagingId] = useState<string | null>(null);

  function load() {
    setLoadError("");
    Promise.all([
      apiFetch<ApiEnvelope<MarketRow[]>>("/market-planning/markets"),
      // Sales-side accounts only — never the full user list (admins etc.).
      apiFetch<ApiEnvelope<CompanyUserOption[]>>("/market-planning/markets/assignable-marketers").catch(() => ({ data: [] as CompanyUserOption[] }))
    ])
      .then(([m, u]) => { setRows(m.data ?? []); setUsers(u.data ?? []); })
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load."))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);
  useApiRecovery(rows.length === 0, load);

  async function createMarket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setCreateError("");
    try {
      await apiFetch("/market-planning/markets", {
        method: "POST",
        body: JSON.stringify({ name: form.name, code: form.code || undefined, branchId: form.branchId || undefined, assignedUserId: form.assignedUserId || undefined })
      });
      invalidateCache("/market-planning/markets", true);
      setForm({ name: "", code: "", branchId: "", assignedUserId: "" });
      load();
    } catch (err: any) {
      setCreateError(err?.message ?? "Failed to create market.");
    } finally {
      setCreating(false);
    }
  }

  async function reassign(market: MarketRow, assignedUserId: string) {
    setSavingId(market.id);
    try {
      await apiFetch(`/market-planning/markets/${market.id}`, { method: "PATCH", body: JSON.stringify({ assignedUserId: assignedUserId || null }) });
      invalidateCache("/market-planning/markets", true);
      load();
    } catch (err: any) {
      setLoadError(err?.message ?? "Failed to reassign market.");
    } finally {
      setSavingId(null);
    }
  }

  return (
    <>
      <Header title="Markets" subtitle="Each marketer owns one market — their weekly plans are scoped to it, and only a manager can reassign it." />
      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}

      <form onSubmit={createMarket} className="app-card mb-6 grid gap-4 p-5 md:grid-cols-4">
        <p className="text-sm font-semibold text-ink md:col-span-4">New market</p>
        <label className="grid gap-1 text-sm font-semibold">Name<input required className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Kejetia Market" /></label>
        <label className="grid gap-1 text-sm font-semibold">Code<input className={inputClass} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="optional" /></label>
        <label className="grid gap-1 text-sm font-semibold">Branch<select className={inputClass} value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}><option value="">Company-wide</option>{options.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Marketer<select className={inputClass} value={form.assignedUserId} onChange={(e) => setForm({ ...form, assignedUserId: e.target.value })}><option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.fullName} ({u.email})</option>)}</select></label>
        <button disabled={creating} className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary disabled:opacity-60 md:w-fit" type="submit"><Plus className="h-4 w-4" /> {creating ? "Creating…" : "Create market"}</button>
        {createError && <p className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700 md:col-span-4">{createError}</p>}
      </form>

      {managingId && rows.find((r) => r.id === managingId) && (
        <MarketCustomersPanel market={rows.find((r) => r.id === managingId)!} onClose={() => setManagingId(null)} onChanged={() => { invalidateCache("/market-planning/markets", true); load(); }} />
      )}

      <DataTable<MarketRow>
        rows={rows}
        loading={loading}
        empty="No markets yet — create one above."
        columns={[
          { key: "name", label: "Market", render: (row) => <span className="font-semibold text-ink">{row.name}{row.code ? ` (${row.code})` : ""}</span> },
          {
            key: "assignedUserId",
            label: "Marketer",
            render: (row) => (
              <select
                className={inputClass}
                value={row.assignedUserId ?? ""}
                disabled={savingId === row.id}
                onChange={(e) => reassign(row, e.target.value)}
              >
                <option value="">Unassigned</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.fullName} ({u.email})</option>)}
              </select>
            )
          },
          {
            key: "customerCount",
            label: "Customers",
            render: (row) => (
              <button onClick={() => setManagingId(managingId === row.id ? null : row.id)} className="rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-semibold text-brand hover:border-brand">
                {row.customerCount ?? 0} · Manage
              </button>
            )
          },
          { key: "isActive", label: "Status", render: (row) => (row.isActive ? "Active" : "Inactive") }
        ]}
      />
    </>
  );
}

export function MarketTargetListPage() {
  const [rows, setRows] = useState<TargetRow[]>(() => getCachedFirst<ApiEnvelope<TargetRow[]>>("/market-planning/targets")?.data ?? []);
  const [loading, setLoading] = useState(!hasCached("/market-planning/targets"));
  const [loadError, setLoadError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<TargetRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  function load() {
    setLoadError("");
    apiFetch<ApiEnvelope<TargetRow[]>>("/market-planning/targets")
      .then((res) => { const fresh = res.data ?? []; setRows((prev) => fresh.length === 0 && prev.length > 0 ? prev : fresh); })
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load."))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);
  useApiRecovery(rows.length === 0, load);

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/market-planning/targets/${deleteTarget.id}`, { method: "DELETE" });
      invalidateCache("/market-planning/targets", true);
      setDeleteTarget(null);
      load();
    } catch (err: any) {
      setDeleteError(err?.message ?? "Failed to delete target.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Header title="Market Targets" subtitle="Weekly and monthly targets that become approved feed production plans." />
      <div className="mb-4 flex flex-wrap gap-2">
        <Link className="inline-flex min-h-11 items-center gap-2 app-button-primary" href="/market-planning/targets/create-weekly"><Plus className="h-4 w-4" /> Weekly target</Link>
        <Link className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line px-4 text-sm font-semibold hover:bg-field" href="/market-planning/targets/create-monthly"><Plus className="h-4 w-4" /> Monthly target</Link>
      </div>
      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}
      {deleteError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{deleteError}</p>}
      <TargetTable rows={rows} loading={loading} onDelete={(row) => { setDeleteError(""); setDeleteTarget(row); }} />
      <ConfirmModal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        loading={deleting}
        title="Delete market target?"
        message={targetDeleteMessage(deleteTarget)}
        confirmLabel="Delete target"
      />
    </>
  );
}

export function CreateMarketTargetPage({ period }: { period: "WEEKLY" | "MONTHLY" }) {
  const { options, optionsError } = useOptions();
  const [message, setMessage] = useState("");
  const [messageHasWarning, setMessageHasWarning] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Marketer onboarding (2026-09-14): a submit-only marketer with exactly
  // one assigned market doesn't need this — the server auto-fills it. This
  // picker exists for a manager (who can plan for any market or none) and
  // for the rarer marketer assigned to more than one.
  const [myMarkets, setMyMarkets] = useState<MarketRow[]>([]);
  const [form, setForm] = useState({
    title: period === "WEEKLY" ? "Weekly feed market target" : "Monthly feed market target",
    periodStart: today(),
    periodEnd: period === "WEEKLY" ? nextWeek() : monthEnd(),
    branchId: "",
    productionSiteId: "",
    marketId: "",
    productId: "",
    formulaId: "",
    baseQuantity: "100",
    adjustmentPercent: "10",
    bagSizeKg: "50",
    reason: "Demand forecast adjustment"
  });

  useEffect(() => {
    apiFetch<ApiEnvelope<MarketRow[]>>("/market-planning/markets/mine")
      .then((res) => setMyMarkets(res.data ?? []))
      .catch(() => setMyMarkets([]));
  }, []);

  const formulas = useMemo(() => options.formulas.filter((f) => !form.productId || f.finishedProductId === form.productId), [options.formulas, form.productId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setSubmitError("");
    try {
      const response = await apiFetch<ApiEnvelope<TargetRow>>("/market-planning/targets", {
        method: "POST",
        body: JSON.stringify({
          title: form.title,
          period,
          periodStart: form.periodStart,
          periodEnd: form.periodEnd,
          branchId: form.branchId || undefined,
          productionSiteId: form.productionSiteId || undefined,
          marketId: form.marketId || undefined,
          items: [{
            productId: form.productId || options.finishedFeeds[0]?.id,
            // Left blank, the API uses the product's default formula.
            formulaId: form.formulaId || undefined,
            baseQuantity: Number(form.baseQuantity),
            adjustmentPercent: Number(form.adjustmentPercent),
            bagSizeKg: Number(form.bagSizeKg),
            adjustmentReason: form.reason,
            demandEstimateNotes: form.reason
          }]
        })
      });
      // M-BUG follow-up (2026-08-13): createTarget now returns a warning when
      // a computed quantity looks implausibly large (likely kg typed into the
      // bags field), but nothing displayed it — the exact silence the fix
      // was meant to close, just moved here.
      setMessageHasWarning(!!response.warnings?.length);
      setMessage(
        response.warnings?.length
          ? `Created ${response.data.targetNumber} — ${response.warnings.join(" ")}`
          : `Created ${response.data.targetNumber}`
      );
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to create market target.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Header title={period === "WEEKLY" ? "Create Weekly Market Target" : "Create Monthly Market Target"} subtitle="Enter demand estimates and percentage adjustments before management approval." />
      {optionsError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{optionsError}</p>}
      <form onSubmit={submit} className="app-card grid gap-4 p-5 md:grid-cols-2">
        <label className="grid gap-1 text-sm font-semibold md:col-span-2">Title<input className={inputClass} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
        <label className="grid gap-1 text-sm font-semibold">Start date<input className={inputClass} type="date" value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} /></label>
        <label className="grid gap-1 text-sm font-semibold">End date<input className={inputClass} type="date" value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} /></label>
        <label className="grid gap-1 text-sm font-semibold">Branch<select className={inputClass} value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}><option value="">Auto</option>{options.branches.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Production site<select className={inputClass} value={form.productionSiteId} onChange={(e) => setForm({ ...form, productionSiteId: e.target.value })}><option value="">Select later</option>{options.productionSites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        {myMarkets.length > 0 && (
          <label className="grid gap-1 text-sm font-semibold">
            Market{myMarkets.length > 1 && <span className="text-red-500"> *</span>}
            <select required={myMarkets.length > 1} className={inputClass} value={form.marketId} onChange={(e) => setForm({ ...form, marketId: e.target.value })}>
              {myMarkets.length === 1 ? <option value={myMarkets[0].id}>{myMarkets[0].name}</option> : <option value="">Select your market</option>}
              {myMarkets.length > 1 && myMarkets.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
        )}
        <label className="grid gap-1 text-sm font-semibold">Feed product<select required className={inputClass} value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value, formulaId: "" })}><option value="">Select product</option>{options.finishedFeeds.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Formula<select className={inputClass} value={form.formulaId} onChange={(e) => setForm({ ...form, formulaId: e.target.value })}><option value="">Default formula</option>{formulas.map((x) => <option key={x.id} value={x.id}>{x.name}{x.isDefault ? " (default)" : ""}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Base bags<input className={inputClass} type="number" min="0" step="0.01" value={form.baseQuantity} onChange={(e) => setForm({ ...form, baseQuantity: e.target.value })} /></label>
        <label className="grid gap-1 text-sm font-semibold">Adjustment %<input className={inputClass} type="number" step="0.01" value={form.adjustmentPercent} onChange={(e) => setForm({ ...form, adjustmentPercent: e.target.value })} /></label>
        <label className="grid gap-1 text-sm font-semibold">Bag size kg<input className={inputClass} type="number" min="1" step="0.01" value={form.bagSizeKg} onChange={(e) => setForm({ ...form, bagSizeKg: e.target.value })} /></label>
        <label className="grid gap-1 text-sm font-semibold md:col-span-2">Adjustment reason<textarea className="min-h-24 rounded-md border border-line px-3 py-2" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
        <div className="flex items-center gap-3 md:col-span-2"><button disabled={submitting} className="inline-flex min-h-11 items-center gap-2 app-button-primary disabled:opacity-60" type="submit"><Plus className="h-4 w-4" /> {submitting ? "Creating…" : "Create target"}</button>{message && <span className={`text-sm font-semibold ${messageHasWarning ? "text-amber-700" : "text-emerald-700"}`}>{message}</span>}</div>
        {submitError && <p className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700 md:col-span-2">{submitError}</p>}
      </form>
    </>
  );
}

// Mirrors the backend guard exactly (market-planning.service.ts's
// updateTarget/deleteTarget): editing is DRAFT-only, delete allowed for
// DRAFT and SUBMITTED — once APPROVED, production plans/MRP/recommendations
// already depend on the target's values.
const TARGET_EDITABLE_STATUSES = ["DRAFT"];

export function MarketTargetDetailsPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { options, optionsError } = useOptions();
  const [target, setTarget] = useState<TargetDetail | null>(() => getCachedFirst<ApiEnvelope<TargetDetail>>(`/market-planning/targets/${params.id}`)?.data ?? null);
  const [approve, setApprove] = useState({ productionSiteId: "", centralWarehouseId: "", notes: "" });
  const [loadError, setLoadError] = useState("");
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({ title: "", periodStart: "", periodEnd: "", notes: "" });
  const [editError, setEditError] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deletePlanRow, setDeletePlanRow] = useState<PlanRow | null>(null);
  const [deletingPlan, setDeletingPlan] = useState(false);
  const [deletePlanError, setDeletePlanError] = useState("");
  const [approveError, setApproveError] = useState("");
  const [approving, setApproving] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectError, setRejectError] = useState("");
  const [showReject, setShowReject] = useState(false);

  async function load() {
    setLoadError("");
    const res = await apiFetch<ApiEnvelope<TargetDetail>>(`/market-planning/targets/${params.id}`);
    setTarget(res.data);
  }
  useEffect(() => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")); }, [params.id]);
  useApiRecovery(!target, () => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")); });

  async function confirmDeletePlan() {
    if (!deletePlanRow) return;
    setDeletingPlan(true);
    setDeletePlanError("");
    try {
      await apiFetch(`/market-planning/production-plans/${deletePlanRow.id}`, { method: "DELETE" });
      invalidateCache("/market-planning/production-plans", true);
      setDeletePlanRow(null);
      await load();
    } catch (err: any) {
      setDeletePlanError(err?.message ?? "Failed to delete production plan.");
    } finally {
      setDeletingPlan(false);
    }
  }

  async function submitForApproval() {
    setSubmitting(true);
    setSubmitError("");
    try {
      await apiFetch(`/market-planning/targets/${params.id}/submit`, { method: "PATCH" });
      invalidateCache("/market-planning/targets", true);
      await load();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to submit target for approval.");
    } finally {
      setSubmitting(false);
    }
  }

  async function approveTarget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setApproving(true);
    setApproveError("");
    try {
      await apiFetch(`/market-planning/targets/${params.id}/approve`, { method: "PATCH", body: JSON.stringify(approve) });
      await load();
    } catch (err) {
      setApproveError(err instanceof Error ? err.message : "Failed to approve target.");
    } finally {
      setApproving(false);
    }
  }

  async function rejectTarget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRejecting(true);
    setRejectError("");
    try {
      await apiFetch(`/market-planning/targets/${params.id}/reject`, { method: "PATCH", body: JSON.stringify({ reason: rejectReason }) });
      invalidateCache("/market-planning/targets", true);
      setShowReject(false);
      setRejectReason("");
      await load();
    } catch (err) {
      setRejectError(err instanceof Error ? err.message : "Failed to reject target.");
    } finally {
      setRejecting(false);
    }
  }

  function startEdit() {
    if (!target) return;
    setEditForm({
      title: target.title,
      periodStart: target.periodStart?.slice(0, 10) ?? "",
      periodEnd: target.periodEnd?.slice(0, 10) ?? "",
      notes: (target as unknown as { notes?: string }).notes ?? ""
    });
    setEditError("");
    setEditing(true);
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingEdit(true);
    setEditError("");
    try {
      await apiFetch(`/market-planning/targets/${params.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: editForm.title, periodStart: editForm.periodStart, periodEnd: editForm.periodEnd, notes: editForm.notes || undefined })
      });
      invalidateCache("/market-planning/targets", true);
      setEditing(false);
      await load();
    } catch (err: any) {
      setEditError(err?.message ?? "Failed to save changes.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function doDelete() {
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/market-planning/targets/${params.id}`, { method: "DELETE" });
      invalidateCache("/market-planning/targets", true);
      router.push("/market-planning/targets");
    } catch (err: any) {
      setDeleteError(err?.message ?? "Failed to delete target.");
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  const canEdit = !!target && TARGET_EDITABLE_STATUSES.includes(target.status);
  const canDelete = !!target;

  return (
    <>
      <div className="mb-1 flex flex-wrap items-start justify-between gap-3">
        <Header title={target?.targetNumber ?? "Market Target"} subtitle={target?.title ?? "Target details, production plan, MRP, recommendations, and approval trail."} />
        <div className="flex gap-2">
          {target?.status === "DRAFT" && (
            <button type="button" onClick={submitForApproval} disabled={submitting} className="inline-flex min-h-10 items-center gap-2 app-button-primary disabled:opacity-60">
              <SendHorizontal className="h-4 w-4" /> {submitting ? "Submitting…" : "Submit for approval"}
            </button>
          )}
          {canEdit && (
            <button type="button" onClick={startEdit} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-line px-3 text-sm font-semibold hover:bg-field">
              <Pencil className="h-4 w-4" /> Edit
            </button>
          )}
          {canDelete && (
            <button type="button" onClick={() => { setDeleteError(""); setConfirmDelete(true); }} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 text-sm font-semibold text-red-600 hover:bg-red-100">
              <Trash2 className="h-4 w-4" /> Delete
            </button>
          )}
        </div>
      </div>
      {!canEdit && target && (
        <p className="mb-4 text-xs text-ink/45">This target is {target.status.toLowerCase()} — editing is only available for DRAFT targets.</p>
      )}
      {(loadError || optionsError) && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError || optionsError}</p>}
      {deleteError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{deleteError}</p>}

      {editing && (
        <form onSubmit={saveEdit} className="app-card mb-6 grid gap-4 p-5 md:grid-cols-2">
          <h3 className="text-sm font-bold text-ink md:col-span-2">Edit target</h3>
          {editError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 md:col-span-2">{editError}</p>}
          <label className="grid gap-1 text-sm font-semibold md:col-span-2">Title<input required className={inputClass} value={editForm.title} onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} /></label>
          <label className="grid gap-1 text-sm font-semibold">Start date<input required className={inputClass} type="date" value={editForm.periodStart} onChange={(e) => setEditForm({ ...editForm, periodStart: e.target.value })} /></label>
          <label className="grid gap-1 text-sm font-semibold">End date<input required className={inputClass} type="date" value={editForm.periodEnd} onChange={(e) => setEditForm({ ...editForm, periodEnd: e.target.value })} /></label>
          <label className="grid gap-1 text-sm font-semibold md:col-span-2">Notes<textarea className="min-h-20 rounded-md border border-line px-3 py-2" value={editForm.notes} onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} /></label>
          <div className="flex gap-3 md:col-span-2">
            <button className="inline-flex min-h-11 items-center gap-2 app-button-primary" type="submit" disabled={savingEdit}>{savingEdit ? "Saving…" : "Save changes"}</button>
            <button type="button" className="app-button-secondary" onClick={() => setEditing(false)} disabled={savingEdit}>Cancel</button>
          </div>
        </form>
      )}

      <section className="mb-6 grid gap-4 md:grid-cols-4">
        <Card label="Status" value={target?.status ?? "-"} icon={CircleCheckBig} />
        <Card label="Target kg" value={number(target?.items?.reduce((s, i) => s + Number(i.targetQuantityKg ?? 0), 0))} icon={TrendingUp} />
        <Card label="Items" value={number(target?.items?.length)} icon={ClipboardList} />
        <Card label="Plans" value={number(target?.productionPlans?.length)} icon={Factory} />
      </section>
      {submitError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{submitError}</p>}
      {target?.status === "DRAFT" && (
        <div className="app-card mb-6 flex items-start gap-3 p-5 text-sm">
          <SendHorizontal className="mt-0.5 h-4 w-4 shrink-0 text-ink/40" />
          <p className="text-ink/70">
            This target is a <strong>draft</strong>. Review the items below, then use <strong>Submit for approval</strong> above.
            Once submitted, a manager approves it here and it becomes a feed production plan.
          </p>
        </div>
      )}
      {target?.status === "SUBMITTED" && (
        <form onSubmit={approveTarget} className="app-card mb-6 grid gap-4 p-5 md:grid-cols-3">
          <p className="text-sm font-semibold text-ink md:col-span-3">Approve this target and generate its production plan</p>
          <label className="grid gap-1 text-sm font-semibold">Production site<select required className={inputClass} value={approve.productionSiteId} onChange={(e) => setApprove({ ...approve, productionSiteId: e.target.value })}><option value="">Select</option>{options.productionSites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label className="grid gap-1 text-sm font-semibold">Central warehouse<select required className={inputClass} value={approve.centralWarehouseId} onChange={(e) => setApprove({ ...approve, centralWarehouseId: e.target.value })}><option value="">Select</option>{options.warehouses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label className="grid gap-1 text-sm font-semibold">Notes<input className={inputClass} value={approve.notes} onChange={(e) => setApprove({ ...approve, notes: e.target.value })} /></label>
          <div className="flex gap-3 md:col-span-3">
            <button disabled={approving} className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary disabled:opacity-60" type="submit"><CircleCheckBig className="h-4 w-4" /> {approving ? "Approving…" : "Approve and plan"}</button>
            <button type="button" onClick={() => { setRejectError(""); setShowReject(true); }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-red-200 bg-red-50 px-4 text-sm font-semibold text-red-600 hover:bg-red-100"><CircleX className="h-4 w-4" /> Reject</button>
          </div>
          {approveError && <p className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700 md:col-span-3">{approveError}</p>}
        </form>
      )}
      {showReject && (
        <form onSubmit={rejectTarget} className="app-card mb-6 grid gap-3 border-red-200 p-5">
          <p className="text-sm font-semibold text-ink">Reject this plan</p>
          <label className="grid gap-1 text-sm font-semibold">Reason<textarea required maxLength={240} className="min-h-20 rounded-md border border-line px-3 py-2" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Explain what needs to change before this can be resubmitted." /></label>
          <div className="flex gap-3">
            <button disabled={rejecting} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-red-600 px-4 text-sm font-semibold text-white disabled:opacity-60" type="submit">{rejecting ? "Rejecting…" : "Confirm reject"}</button>
            <button type="button" className="app-button-secondary" onClick={() => setShowReject(false)} disabled={rejecting}>Cancel</button>
          </div>
          {rejectError && <p className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{rejectError}</p>}
        </form>
      )}
      {target?.status === "REJECTED" && (
        <div className="app-card mb-6 flex items-start gap-3 border-red-200 bg-red-50 p-5 text-sm">
          <CircleX className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
          <p className="text-red-700">
            <strong>Rejected.</strong> {target.rejectionReason || "No reason was given."}
          </p>
        </div>
      )}
      <section className="grid gap-6 xl:grid-cols-2">
        <div><h3 className="mb-3 text-lg font-semibold">Target items</h3><DataTable<TargetItem> rows={target?.items ?? []} empty="No target items." columns={[{ key: "productId", label: "Product", render: (row) => row.product?.name ?? row.productId }, { key: "baseQuantity", label: "Base bags", render: (row) => number(row.baseQuantity) }, { key: "adjustmentPercent", label: "Adjustment %", align: "right", render: (row) => number(row.adjustmentPercent) }, { key: "targetQuantityKg", label: "Target kg", align: "right", render: (row) => number(row.targetQuantityKg) }, { key: "approvalStatus", label: "Status" }]} /></div>
        <div>
          <h3 className="mb-3 text-lg font-semibold">Production plans</h3>
          {deletePlanError && <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{deletePlanError}</p>}
          <PlanTable rows={target?.productionPlans ?? []} onDelete={(row) => { setDeletePlanError(""); setDeletePlanRow(row); }} />
        </div>
      </section>
      <ConfirmModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={doDelete}
        loading={deleting}
        title="Delete market target?"
        message={targetDeleteMessage(target)}
        confirmLabel="Delete target"
      />
      <ConfirmModal
        open={!!deletePlanRow}
        onClose={() => setDeletePlanRow(null)}
        onConfirm={confirmDeletePlan}
        loading={deletingPlan}
        title="Delete production plan?"
        message={planDeleteMessage(deletePlanRow)}
        confirmLabel="Delete plan"
      />
    </>
  );
}

export function TargetAdjustmentPage() {
  const params = useParams<{ id: string }>();
  const [target, setTarget] = useState<TargetDetail | null>(() => getCachedFirst<ApiEnvelope<TargetDetail>>(`/market-planning/targets/${params.id}`)?.data ?? null);
  const [itemId, setItemId] = useState("");
  const [adjustmentPercent, setAdjustmentPercent] = useState("10");
  const [reason, setReason] = useState("Demand change");
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  async function load() {
    setLoadError("");
    const res = await apiFetch<ApiEnvelope<TargetDetail>>(`/market-planning/targets/${params.id}`);
    setTarget(res.data);
  }
  useEffect(() => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")); }, [params.id]);
  useApiRecovery(!target, () => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")); });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setSubmitError("");
    try {
      await apiFetch(`/market-planning/targets/${params.id}/items/${itemId || target?.items?.[0]?.id}/adjust`, { method: "PATCH", body: JSON.stringify({ adjustmentPercent: Number(adjustmentPercent), reason }) });
      await load();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to adjust target.");
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <>
      <Header title="Target Adjustment" subtitle="Apply demand percentage changes and preserve the adjustment reason for approval and audit." />
      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}
      <form onSubmit={submit} className="app-card grid gap-4 p-5 md:grid-cols-3">
        <label className="grid gap-1 text-sm font-semibold">Target item<select required className={inputClass} value={itemId} onChange={(e) => setItemId(e.target.value)}><option value="">Select item</option>{target?.items?.map((x) => <option key={x.id} value={x.id}>{x.product?.name ?? x.productId}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Adjustment %<input className={inputClass} type="number" step="0.01" value={adjustmentPercent} onChange={(e) => setAdjustmentPercent(e.target.value)} /></label>
        <label className="grid gap-1 text-sm font-semibold">Reason<input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <button disabled={submitting} className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary disabled:opacity-60 md:w-fit" type="submit"><RefreshCw className="h-4 w-4" /> {submitting ? "Adjusting…" : "Adjust target"}</button>
        {submitError && <p className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700 md:col-span-3">{submitError}</p>}
      </form>
    </>
  );
}

export function ProductionPlanPage() {
  const [plans, setPlans] = useState<PlanRow[]>(() => getCachedFirst<ApiEnvelope<PlanRow[]>>("/market-planning/production-plans")?.data ?? []);
  const [loading, setLoading] = useState(!hasCached("/market-planning/production-plans"));
  const [planId, setPlanId] = useState("");
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [calcError, setCalcError] = useState("");
  const [calculating, setCalculating] = useState(false);
  const [deletePlan, setDeletePlan] = useState<PlanRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  function load() {
    setLoadError("");
    apiFetch<ApiEnvelope<PlanRow[]>>("/market-planning/production-plans").then((res) => setPlans(res.data ?? [])).catch((err: any) => setLoadError(err?.message ?? "Failed to load.")).finally(() => setLoading(false));
  }
  useEffect(load, []);
  useApiRecovery(plans.length === 0, load);

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCalculating(true);
    setCalcError("");
    try {
      const res = await apiFetch<ApiEnvelope<MrpRow>>(`/market-planning/production-plans/${planId}/mrp`, { method: "POST", body: JSON.stringify({}) });
      setMessage(`Created ${res.data.mrpNumber}`);
    } catch (err) {
      setCalcError(err instanceof Error ? err.message : "Failed to calculate MRP.");
    } finally {
      setCalculating(false);
    }
  }

  async function confirmDelete() {
    if (!deletePlan) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/market-planning/production-plans/${deletePlan.id}`, { method: "DELETE" });
      invalidateCache("/market-planning/production-plans", true);
      setDeletePlan(null);
      load();
    } catch (err: any) {
      setDeleteError(err?.message ?? "Failed to delete production plan.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Header title="Production Plans" subtitle="Approved market targets translated into feed mill production plans." />
      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}
      <form onSubmit={calculate} className="app-card mb-6 flex flex-wrap items-end gap-4 p-5">
        <label className="grid min-w-72 gap-1 text-sm font-semibold">Plan<select required className={inputClass} value={planId} onChange={(e) => setPlanId(e.target.value)}><option value="">Select plan</option>{plans.map((x) => <option key={x.id} value={x.id}>{x.planNumber}</option>)}</select></label>
        <button disabled={calculating} className="inline-flex min-h-11 items-center gap-2 app-button-primary disabled:opacity-60" type="submit"><PackageCheck className="h-4 w-4" /> {calculating ? "Calculating…" : "Calculate MRP"}</button>
        {message && <span className="text-sm font-semibold text-emerald-700">{message}</span>}
        {calcError && <span className="text-sm font-semibold text-red-700">{calcError}</span>}
      </form>
      {deleteError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{deleteError}</p>}
      <PlanTable rows={plans} loading={loading} onDelete={(row) => { setDeleteError(""); setDeletePlan(row); }} />
      <ConfirmModal
        open={!!deletePlan}
        onClose={() => setDeletePlan(null)}
        onConfirm={confirmDelete}
        loading={deleting}
        title="Delete production plan?"
        message={planDeleteMessage(deletePlan)}
        confirmLabel="Delete plan"
      />
    </>
  );
}

export function MaterialRequirementPlanningPage() {
  const [plans, setPlans] = useState<PlanRow[]>(() => getCachedFirst<ApiEnvelope<PlanRow[]>>("/market-planning/production-plans")?.data ?? []);
  const [mrps, setMrps] = useState<MrpRow[]>(() => getCachedFirst<ApiEnvelope<MrpRow[]>>("/market-planning/mrp")?.data ?? []);
  const [loading, setLoading] = useState(!hasCached("/market-planning/mrp"));
  const [planId, setPlanId] = useState("");
  const [loadError, setLoadError] = useState("");
  const [calcError, setCalcError] = useState("");
  const [calculating, setCalculating] = useState(false);
  const [deleteMrpRow, setDeleteMrpRow] = useState<MrpRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  function loadPlans() {
    apiFetch<ApiEnvelope<PlanRow[]>>("/market-planning/production-plans").then((res) => setPlans(res.data ?? [])).catch((err: any) => setLoadError(err?.message ?? "Failed to load."));
  }
  function loadMrps() {
    apiFetch<ApiEnvelope<MrpRow[]>>("/market-planning/mrp").then((res) => setMrps(res.data ?? [])).catch((err: any) => setLoadError(err?.message ?? "Failed to load.")).finally(() => setLoading(false));
  }
  useEffect(() => {
    loadPlans();
    loadMrps();
  }, []);
  // plans and mrps are fully independent fetches, each with its own catch —
  // the AND here meant either one alone failing (while the other happened
  // to have data, e.g. from cache) never triggered a retry.
  useApiRecovery(plans.length === 0 || mrps.length === 0, () => { loadPlans(); loadMrps(); });
  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCalculating(true);
    setCalcError("");
    try {
      await apiFetch<ApiEnvelope<MrpRow>>(`/market-planning/production-plans/${planId}/mrp`, { method: "POST", body: JSON.stringify({}) });
      invalidateCache("/market-planning/mrp", true);
      loadMrps();
    } catch (err) {
      setCalcError(err instanceof Error ? err.message : "Failed to run availability check.");
    } finally {
      setCalculating(false);
    }
  }

  async function confirmDelete() {
    if (!deleteMrpRow) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/market-planning/mrp/${deleteMrpRow.id}`, { method: "DELETE" });
      invalidateCache("/market-planning/mrp", true);
      setDeleteMrpRow(null);
      loadMrps();
    } catch (err: any) {
      setDeleteError(err?.message ?? "Failed to delete MRP run.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Header title="Material Requirement Planning" subtitle="Calculate raw material needs from active feed formulas and central inventory." />
      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}
      <form onSubmit={calculate} className="app-card mb-6 flex flex-wrap items-end gap-4 p-5">
        <label className="grid min-w-72 gap-1 text-sm font-semibold">Production plan<select required className={inputClass} value={planId} onChange={(e) => setPlanId(e.target.value)}><option value="">Select plan</option>{plans.map((x) => <option key={x.id} value={x.id}>{x.planNumber}</option>)}</select></label>
        <button disabled={calculating} className="inline-flex min-h-11 items-center gap-2 app-button-primary disabled:opacity-60" type="submit"><PackageCheck className="h-4 w-4" /> {calculating ? "Checking…" : "Run availability check"}</button>
        {calcError && <span className="text-sm font-semibold text-red-700">{calcError}</span>}
      </form>
      {deleteError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{deleteError}</p>}
      <MrpTable rows={mrps} loading={loading} onDelete={(row) => { setDeleteError(""); setDeleteMrpRow(row); }} />
      <ConfirmModal
        open={!!deleteMrpRow}
        onClose={() => setDeleteMrpRow(null)}
        onConfirm={confirmDelete}
        loading={deleting}
        title="Delete MRP run?"
        message={`This removes MRP run "${deleteMrpRow?.mrpNumber}" and its procurement recommendations. Blocked while a purchase request raised from it is still open — cancel that in Procurement first.`}
        confirmLabel="Delete MRP run"
      />
    </>
  );
}

export function InventoryAvailabilityCheckPage() {
  const [mrps, setMrps] = useState<MrpRow[]>(() => getCachedFirst<ApiEnvelope<MrpRow[]>>("/market-planning/mrp")?.data ?? []);
  const [selected, setSelected] = useState<MrpRow | null>(() => getCachedFirst<ApiEnvelope<MrpRow[]>>("/market-planning/mrp")?.data?.[0] ?? null);
  const [loading, setLoading] = useState(!hasCached("/market-planning/mrp"));
  const [loadError, setLoadError] = useState("");

  function loadMrps() {
    apiFetch<ApiEnvelope<MrpRow[]>>("/market-planning/mrp")
      .then((r) => { setMrps(r.data ?? []); if (r.data?.length) setSelected(r.data[0]); })
      .catch((e: any) => setLoadError(e?.message ?? "Failed to load MRP data."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { loadMrps(); }, []);
  useApiRecovery(mrps.length === 0, loadMrps);

  const items: MrpItem[] = (selected as any)?.items ?? [];
  const statusColor = (item: MrpItem) => {
    const shortage = Number(item.shortageQuantityKg ?? 0);
    if (shortage > 0) return "text-red-600 font-semibold";
    const avail = Number(item.availableQuantityKg ?? 0);
    const req = Number(item.requiredQuantityKg ?? 0);
    if (req > 0 && avail / req < 1.2) return "text-amber-600 font-semibold";
    return "text-emerald-600 font-semibold";
  };
  const statusLabel = (item: MrpItem) => {
    const shortage = Number(item.shortageQuantityKg ?? 0);
    if (shortage > 0) return "Shortage";
    const avail = Number(item.availableQuantityKg ?? 0);
    const req = Number(item.requiredQuantityKg ?? 0);
    if (req > 0 && avail / req < 1.2) return "Low";
    return "OK";
  };

  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-extrabold text-ink">Inventory Availability</h1>
          <p className="text-sm text-ink/55">Raw material stock vs. requirements from the latest MRP runs.</p>
        </div>
      </div>

      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}

      {mrps.length > 0 && (
        <div className="app-card mb-6 flex flex-wrap items-end gap-4 p-5">
          <label className="grid min-w-80 gap-1 text-sm font-semibold">
            MRP run
            <select className={inputClass} value={selected?.id ?? ""} onChange={(e) => setSelected(mrps.find((m) => m.id === e.target.value) ?? null)}>
              {mrps.map((m) => (
                <option key={m.id} value={m.id}>{m.mrpNumber} — {new Date(m.createdAt).toLocaleDateString("en-GH")} ({m.status})</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {selected && (
        <div className="app-card mb-6 grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
          <div><p className="text-xs text-ink/50 uppercase tracking-wide">Required</p><p className="text-xl font-extrabold text-ink">{number(selected.totalRequiredKg)} kg</p></div>
          <div><p className="text-xs text-ink/50 uppercase tracking-wide">Available</p><p className="text-xl font-extrabold text-emerald-600">{number(selected.totalAvailableKg)} kg</p></div>
          <div><p className="text-xs text-ink/50 uppercase tracking-wide">Shortage</p><p className={`text-xl font-extrabold ${Number(selected.totalShortageKg) > 0 ? "text-red-600" : "text-ink"}`}>{number(selected.totalShortageKg)} kg</p></div>
          <div><p className="text-xs text-ink/50 uppercase tracking-wide">Status</p><p className={`text-xl font-extrabold ${Number(selected.totalShortageKg) > 0 ? "text-red-600" : "text-emerald-600"}`}>{Number(selected.totalShortageKg) > 0 ? "Shortages" : "Sufficient"}</p></div>
        </div>
      )}

      <DataTable
        columns={[
          { key: "name", label: "Raw Material", render: (row) => { const r = row as unknown as MrpItem; return <span className="font-medium">{r.rawMaterial?.name ?? r.rawMaterialId}<span className="ml-2 text-xs text-ink/40">{r.rawMaterial?.sku}</span></span>; } },
          { key: "required", label: "Required (kg)", align: "right", render: (row) => number((row as unknown as MrpItem).requiredQuantityKg) },
          { key: "available", label: "Available (kg)", align: "right", render: (row) => number((row as unknown as MrpItem).availableQuantityKg) },
          { key: "shortage", label: "Shortage (kg)", align: "right", render: (row) => { const r = row as unknown as MrpItem; return <span className={Number(r.shortageQuantityKg) > 0 ? "text-red-600 font-semibold" : "text-ink/40"}>{number(r.shortageQuantityKg)}</span>; } },
          { key: "cost", label: `Est. Cost (${currencyCode()})`, align: "right", render: (row) => { const r = row as unknown as MrpItem; return Number(r.estimatedShortageCost) > 0 ? money(r.estimatedShortageCost) : "—"; } },
          { key: "status", label: "Status", render: (row) => { const r = row as unknown as MrpItem; return <span className={statusColor(r)}>{statusLabel(r)}</span>; } },
        ]}
        rows={items as unknown as Record<string, unknown>[]}
        loading={loading}
        empty={selected ? "No material items in this MRP run." : "Select an MRP run above to view availability."}
      />
    </>
  );
}

export function ProcurementRecommendationPage({ convert = false }: { convert?: boolean }) {
  const [rows, setRows] = useState<RecommendationRow[]>(() => getCachedFirst<ApiEnvelope<RecommendationRow[]>>("/market-planning/recommendations")?.data ?? []);
  const [loading, setLoading] = useState(!hasCached("/market-planning/recommendations"));
  const [mrps, setMrps] = useState<MrpRow[]>(() => getCachedFirst<ApiEnvelope<MrpRow[]>>("/market-planning/mrp")?.data ?? []);
  const [mrpId, setMrpId] = useState("");
  const [recommendationId, setRecommendationId] = useState("");
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [cancelRow, setCancelRow] = useState<RecommendationRow | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [actionError, setActionError] = useState("");
  const [acting, setActing] = useState(false);
  async function load() {
    setLoadError("");
    const res = await apiFetch<ApiEnvelope<RecommendationRow[]>>("/market-planning/recommendations");
    const fresh = res.data ?? [];
    setRows((prev) => fresh.length === 0 && prev.length > 0 ? prev : fresh);
  }
  function loadMrps() {
    apiFetch<ApiEnvelope<MrpRow[]>>("/market-planning/mrp").then((res) => setMrps(res.data ?? [])).catch(() => undefined);
  }
  useEffect(() => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")).finally(() => setLoading(false)); if (!convert) loadMrps(); }, [convert]);
  useApiRecovery(rows.length === 0, () => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")).finally(() => setLoading(false)); });
  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActing(true);
    setActionError("");
    try {
      await apiFetch(`/market-planning/mrp/${mrpId}/recommendations`, { method: "POST", body: JSON.stringify({ notes: "Generated from MRP shortage" }) });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to generate recommendations.");
    } finally {
      setActing(false);
    }
  }
  async function convertOne(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActing(true);
    setActionError("");
    try {
      await apiFetch(`/market-planning/recommendations/${recommendationId || rows[0]?.id}/convert-to-purchase-request`, { method: "POST", body: JSON.stringify({ notes: "Converted from market-led MRP" }) });
      setMessage("Converted to purchase request");
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to convert recommendation to a purchase request.");
    } finally {
      setActing(false);
    }
  }
  async function confirmCancel() {
    if (!cancelRow) return;
    setCancelling(true);
    setCancelError("");
    try {
      await apiFetch(`/market-planning/recommendations/${cancelRow.id}/cancel`, { method: "PATCH" });
      invalidateCache("/market-planning/recommendations", true);
      setCancelRow(null);
      await load();
    } catch (err: any) {
      setCancelError(err?.message ?? "Failed to cancel recommendation.");
    } finally {
      setCancelling(false);
    }
  }
  return (
    <>
      <Header title={convert ? "Convert Recommendation" : "Procurement Recommendations"} subtitle="Turn raw material shortages into purchase requests linked to the originating market target and MRP." />
      {loadError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>}
      {convert ? (
        <form onSubmit={convertOne} className="app-card mb-6 flex flex-wrap items-end gap-4 p-5">
          <label className="grid min-w-80 gap-1 text-sm font-semibold">Recommendation<select required className={inputClass} value={recommendationId} onChange={(e) => setRecommendationId(e.target.value)}><option value="">Select recommendation</option>{rows.filter((r) => r.status === "OPEN").map((x) => <option key={x.id} value={x.id}>{x.rawMaterial?.name ?? x.rawMaterialId} - {number(x.recommendedQuantityKg)} kg</option>)}</select></label>
          <button disabled={acting} className="inline-flex min-h-11 items-center gap-2 app-button-primary disabled:opacity-60" type="submit"><ShoppingCart className="h-4 w-4" /> {acting ? "Converting…" : "Convert"}</button>
          {message && <span className="text-sm font-semibold text-emerald-700">{message}</span>}
        </form>
      ) : (
        <form onSubmit={generate} className="app-card mb-6 flex flex-wrap items-end gap-4 p-5">
          <label className="grid min-w-80 gap-1 text-sm font-semibold">MRP run<select required className={inputClass} value={mrpId} onChange={(e) => setMrpId(e.target.value)}><option value="">Select an MRP run</option>{mrps.map((m) => <option key={m.id} value={m.id}>{m.mrpNumber} — {new Date(m.createdAt).toLocaleDateString("en-GH")} · shortage {number(m.totalShortageKg)} kg</option>)}</select></label>
          <button disabled={acting} className="inline-flex min-h-11 items-center gap-2 app-button-primary disabled:opacity-60" type="submit"><ShoppingCart className="h-4 w-4" /> {acting ? "Generating…" : "Generate recommendations"}</button>
          {mrps.length === 0 && <span className="text-sm text-ink/50">No MRP runs yet — run one under Material Requirement Planning first.</span>}
        </form>
      )}
      {actionError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{actionError}</p>}
      {cancelError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{cancelError}</p>}
      <RecommendationTable rows={rows} loading={loading} onCancel={(row) => { setCancelError(""); setCancelRow(row); }} />
      <ConfirmModal
        open={!!cancelRow}
        onClose={() => setCancelRow(null)}
        onConfirm={confirmCancel}
        loading={cancelling}
        title="Cancel recommendation?"
        message={`This will cancel the recommendation for "${cancelRow?.rawMaterial?.name ?? cancelRow?.rawMaterialId}". This can't be undone.`}
        confirmLabel="Cancel recommendation"
      />
    </>
  );
}

type ExecutionRow = {
  id: string;
  planNumber: string | null;
  batchNumber: string | null;
  product?: { name?: string };
  productId: string;
  producedQuantityKg: string | number;
  status: string;
  createdAt: string;
};

export function ProductionExecutionPage() {
  const { options, optionsError } = useOptions();
  const [executions, setExecutions] = useState<ExecutionRow[]>(() => getCachedFirst<ApiEnvelope<ExecutionRow[]>>("/market-planning/executions")?.data ?? []);
  const [deleteExecution, setDeleteExecution] = useState<ExecutionRow | null>(null);
  const [deletingExecution, setDeletingExecution] = useState(false);
  const [deleteExecutionError, setDeleteExecutionError] = useState("");
  function loadExecutions() {
    apiFetch<ApiEnvelope<ExecutionRow[]>>("/market-planning/executions").then((res) => setExecutions(res.data ?? [])).catch(() => undefined);
  }
  useEffect(() => { loadExecutions(); }, []);
  async function confirmDeleteExecution() {
    if (!deleteExecution) return;
    setDeletingExecution(true);
    setDeleteExecutionError("");
    try {
      await apiFetch(`/market-planning/executions/${deleteExecution.id}`, { method: "DELETE" });
      const deletedId = deleteExecution.id;
      setDeleteExecution(null);
      setExecutions((prev) => prev.filter((row) => row.id !== deletedId));
      loadExecutions();
      loadPlans();
    } catch (err) {
      setDeleteExecutionError(err instanceof Error ? err.message : "Delete failed.");
      setDeleteExecution(null);
    } finally {
      setDeletingExecution(false);
    }
  }
  const [plans, setPlans] = useState<PlanRow[]>(() => getCachedFirst<ApiEnvelope<PlanRow[]>>("/market-planning/production-plans")?.data ?? []);
  const [plan, setPlan] = useState<PlanRow | null>(null);
  const [form, setForm] = useState({ planId: "", productionPlanItemId: "", rawMaterialWarehouseId: "", finishedGoodsWarehouseId: "", producedQuantityKg: "", wastageKg: "0" });
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  function loadPlans() {
    apiFetch<ApiEnvelope<PlanRow[]>>("/market-planning/production-plans").then((res) => setPlans(res.data ?? [])).catch((err: any) => setLoadError(err?.message ?? "Failed to load."));
  }
  useEffect(() => { loadPlans(); }, []);
  useApiRecovery(plans.length === 0, loadPlans);
  // Remaining kg to produce for a plan item = planned − already produced.
  function remainingKg(item: PlanItem) {
    return Math.max(0, Number(item.plannedQuantityKg ?? 0) - Number(item.producedQuantityKg ?? 0));
  }
  // Picking a plan item auto-fills Produced kg with what's left on that item —
  // still editable for a partial run.
  function selectPlanItem(itemId: string, planItems?: PlanItem[]) {
    const item = (planItems ?? plan?.items)?.find((x) => x.id === itemId);
    setForm((f) => ({ ...f, productionPlanItemId: itemId, producedQuantityKg: item ? String(remainingKg(item)) : "" }));
  }
  async function selectPlan(planId: string) {
    setForm((f) => ({ ...f, planId, productionPlanItemId: "", producedQuantityKg: "" }));
    if (!planId) return setPlan(null);
    const res = await apiFetch<ApiEnvelope<PlanRow>>(`/market-planning/production-plans/${planId}`);
    setPlan(res.data);
    // If the plan has exactly one item, select it and fill the quantity now.
    if (res.data.items?.length === 1) selectPlanItem(res.data.items[0].id, res.data.items);
  }
  const selectedItem = plan?.items?.find((x) => x.id === form.productionPlanItemId) ?? null;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setSubmitError("");
    setMessage("");
    try {
      // planId is UI-only (drives the plan-item dropdown) — CreateProductionExecutionDto
      // doesn't declare it, and forbidNonWhitelisted:true 400s the whole request if it's
      // included. Only send the fields the backend actually expects.
      const { planId, ...payload } = form;
      await apiFetch("/market-planning/executions", { method: "POST", body: JSON.stringify({ ...payload, producedQuantityKg: Number(form.producedQuantityKg), wastageKg: Number(form.wastageKg) }) });
      setMessage("Production execution posted to inventory");
      loadExecutions();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to post production execution.");
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <>
      <Header title="Production Execution" subtitle="Consume raw materials from central inventory and post finished feed back into finished goods inventory." />
      {(loadError || optionsError) && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{loadError || optionsError}</p>}
      <form onSubmit={submit} className="app-card grid gap-4 p-5 md:grid-cols-2">
        <label className="grid gap-1 text-sm font-semibold">Production plan<select required className={inputClass} value={form.planId} onChange={(e) => selectPlan(e.target.value)}><option value="">Select plan</option>{plans.map((x) => <option key={x.id} value={x.id}>{x.planNumber}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Plan item<select required className={inputClass} value={form.productionPlanItemId} onChange={(e) => selectPlanItem(e.target.value)}><option value="">Select item</option>{plan?.items?.map((x) => <option key={x.id} value={x.id}>{x.product?.name ?? x.productId} - {number(x.plannedQuantityKg)} kg</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Raw material warehouse<select required className={inputClass} value={form.rawMaterialWarehouseId} onChange={(e) => setForm({ ...form, rawMaterialWarehouseId: e.target.value })}><option value="">Select warehouse</option>{options.warehouses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Finished goods warehouse<select required className={inputClass} value={form.finishedGoodsWarehouseId} onChange={(e) => setForm({ ...form, finishedGoodsWarehouseId: e.target.value })}><option value="">Select warehouse</option>{options.warehouses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="grid gap-1 text-sm font-semibold">Produced kg<input required className={inputClass} type="number" min="0" step="0.01" value={form.producedQuantityKg} onChange={(e) => setForm({ ...form, producedQuantityKg: e.target.value })} placeholder="Select a plan item" />
          {selectedItem && (
            <span className="text-xs font-normal text-ink/50">
              Planned {number(selectedItem.plannedQuantityKg)} kg · already produced {number(selectedItem.producedQuantityKg)} kg · {number(remainingKg(selectedItem))} kg left — edit for a partial run
            </span>
          )}
        </label>
        <label className="grid gap-1 text-sm font-semibold">Wastage kg<input className={inputClass} type="number" min="0" step="0.01" value={form.wastageKg} onChange={(e) => setForm({ ...form, wastageKg: e.target.value })} /></label>
        <div className="flex items-center gap-3 md:col-span-2"><button disabled={submitting} className="inline-flex min-h-11 items-center gap-2 app-button-primary disabled:opacity-60" type="submit"><Factory className="h-4 w-4" /> {submitting ? "Posting…" : "Post execution"}</button>{message && <span className="text-sm font-semibold text-emerald-700">{message}</span>}</div>
        {submitError && <p className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700 md:col-span-2">{submitError}</p>}
      </form>

      <h3 className="mb-3 mt-8 text-sm font-bold text-ink">Posted executions</h3>
      {deleteExecutionError && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{deleteExecutionError}</p>}
      <DataTable<ExecutionRow>
        rows={executions}
        empty="No production executions posted yet."
        columns={[
          { key: "batchNumber", label: "Batch", render: (row) => row.batchNumber ?? "-" },
          { key: "planNumber", label: "Plan", render: (row) => row.planNumber ?? "-" },
          { key: "product", label: "Product", render: (row) => row.product?.name ?? row.productId },
          { key: "producedQuantityKg", label: "Produced kg", align: "right", render: (row) => number(row.producedQuantityKg) },
          { key: "createdAt", label: "Posted", render: (row) => new Date(row.createdAt).toLocaleDateString() },
          { key: "status", label: "Status" },
          {
            key: "actions", label: "", render: (row) => (
              <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50" onClick={() => { setDeleteExecutionError(""); setDeleteExecution(row); }} title="Delete execution and reverse its stock">
                <Trash2 className="h-3.5 w-3.5" /> Delete
              </button>
            )
          }
        ]}
      />
      <ConfirmModal
        open={!!deleteExecution}
        onClose={() => setDeleteExecution(null)}
        onConfirm={confirmDeleteExecution}
        loading={deletingExecution}
        title="Delete production execution?"
        message={`Batch ${deleteExecution?.batchNumber ?? ""} (${number(deleteExecution?.producedQuantityKg ?? 0)} kg) will be reversed: its raw materials go back to the store they came from and the finished feed is taken back out of stock. The plan's progress goes back down so the run can be posted again. Blocked if any of this feed has been sold or dispatched.`}
        confirmLabel="Delete execution"
      />
    </>
  );
}

export function TargetVsActualReportPage({ demandOnly = false }: { demandOnly?: boolean }) {
  const [rows, setRows] = useState<ReportRow[]>(() => getCachedFirst<ApiEnvelope<ReportRow[]>>(demandOnly ? "/market-planning/reports/demand-vs-sales" : "/market-planning/reports/target-vs-actual")?.data ?? []);
  function loadReport() {
    apiFetch<ApiEnvelope<ReportRow[]>>(demandOnly ? "/market-planning/reports/demand-vs-sales" : "/market-planning/reports/target-vs-actual")
      .then((res) => setRows(res.data ?? []))
      .catch(() => undefined);
  }
  useEffect(() => { loadReport(); }, [demandOnly]);
  useApiRecovery(rows.length === 0, loadReport);
  return (
    <>
      <Header title={demandOnly ? "Market Demand vs Sales" : "Target vs Actual Report"} subtitle="Compare market targets, production targets, required materials, procurement, actual production, finished goods, and sales." />
      <DataTable<ReportRow>
        rows={rows}
        empty="No report rows found."
        columns={[
          { key: "periodStart", label: "Start", render: (row) => new Date(row.periodStart).toLocaleDateString() },
          { key: "periodEnd", label: "End", render: (row) => new Date(row.periodEnd).toLocaleDateString() },
          { key: "targetKg", label: "Target kg", align: "right", render: (row) => number(row.targetKg) },
          { key: "actualProducedKg", label: "Produced kg", align: "right", render: (row) => number(row.actualProducedKg) },
          { key: "actualSalesKg", label: "Sales kg", align: "right", render: (row) => number(row.actualSalesKg) },
          { key: "targetAchievementPct", label: "Production %", align: "right", render: (row) => `${number(row.targetAchievementPct)}%` },
          { key: "salesAchievementPct", label: "Sales %", align: "right", render: (row) => `${number(row.salesAchievementPct)}%` }
        ]}
      />
    </>
  );
}

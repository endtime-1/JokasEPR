"use client";

// The owner's one control at the top of the dashboard: where to look and when.
import Link from "next/link";
import { useState } from "react";
import { RefreshCw, SlidersHorizontal } from "lucide-react";

type Item = { id: string; code?: string; name: string; branchId?: string; farmId?: string | null };
export type OwnerFilterOptions = { branches?: Item[]; farms?: Item[]; warehouses?: Item[]; productionSites?: Item[]; flockBatches?: Item[] };
export type OwnerFilterValues = { branchId: string; farmId: string; flockBatchId: string; warehouseId: string; productionSiteId: string; startDate: string; endDate: string; day: string };

const PRESETS = [["today", "Today"], ["7d", "7 days"], ["30d", "30 days"], ["mtd", "This month"], ["qtd", "This quarter"], ["ytd", "This year"]] as const;
export type PresetId = (typeof PRESETS)[number][0];

function Pick({ label, value, items, onChange }: { label: string; value: string; items: Item[]; onChange: (value: string) => void }) {
  return (
    <label className="grid gap-1">
      <span className="text-[10px] font-bold uppercase tracking-wider text-ink/45">{label}</span>
      <select className="app-control text-sm font-medium" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        {items.map((item) => <option key={item.id} value={item.id}>{item.code ? `${item.code} – ${item.name}` : item.name}</option>)}
      </select>
    </label>
  );
}

export function OwnerFilterBar({ filters, options, today, activePreset, loading, updated, onChange, onPreset, onDay, onDates, onRefresh }: {
  filters: OwnerFilterValues;
  options: OwnerFilterOptions | null;
  today: string;
  activePreset: string | null;
  loading: boolean;
  updated: string | null;
  onChange: (change: Partial<OwnerFilterValues>) => void;
  onPreset: (preset: PresetId) => void;
  onDay: (day: string) => void;
  onDates: (change: Partial<OwnerFilterValues>) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const inBranch = (items: Item[] = []) => (filters.branchId ? items.filter((i) => i.branchId === filters.branchId) : items);
  const batches = inBranch(options?.flockBatches).filter((b) => !filters.farmId || b.farmId === filters.farmId);
  const named = (items: Item[] | undefined, id: string) => items?.find((i) => i.id === id)?.name;
  const summary = [
    named(options?.branches, filters.branchId) ?? "All branches",
    named(options?.flockBatches, filters.flockBatchId),
    `${filters.startDate} to ${filters.endDate}`
  ].filter(Boolean).join(" · ");

  return (
    <div className="app-card mb-6 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-field">
          <SlidersHorizontal aria-hidden className="h-4 w-4 shrink-0 text-brand" />
          <span className="text-sm font-bold text-ink">Filter</span>
          <span className="truncate text-xs font-semibold text-ink/55">{summary}</span>
          <span className="ml-auto shrink-0 text-xs font-normal text-ink/40">{open ? "Close" : "Open"}</span>
        </button>
        {updated && <span className="text-[11px] text-ink/40">Updated {updated}</span>}
        <button type="button" onClick={onRefresh} disabled={loading} className="flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink/70 hover:text-ink disabled:opacity-50">
          <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>
      {open && (
        <div className="space-y-4 border-t border-line p-5">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <Pick label="Branch" value={filters.branchId} items={options?.branches ?? []}
              onChange={(branchId) => onChange({ branchId, farmId: "", flockBatchId: "", warehouseId: "", productionSiteId: "" })} />
            <Pick label="Farm" value={filters.farmId} items={inBranch(options?.farms)} onChange={(farmId) => onChange({ farmId, flockBatchId: "" })} />
            <Pick label="Poultry batch" value={filters.flockBatchId} items={batches} onChange={(flockBatchId) => onChange({ flockBatchId })} />
            <Pick label="Production site" value={filters.productionSiteId} items={inBranch(options?.productionSites)} onChange={(productionSiteId) => onChange({ productionSiteId })} />
            <Pick label="Warehouse" value={filters.warehouseId} items={inBranch(options?.warehouses)} onChange={(warehouseId) => onChange({ warehouseId })} />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map(([id, label]) => (
                <button key={id} type="button" onClick={() => onPreset(id)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold transition ${activePreset === id ? "bg-brand text-white shadow-sm" : "bg-field text-ink/60 hover:bg-line hover:text-ink"}`}>
                  {label}
                </button>
              ))}
            </div>
            <label className="grid gap-1 text-[10px] font-bold uppercase tracking-wider text-ink/45">From
              <input type="date" className="app-control text-sm" value={filters.startDate} onChange={(e) => onDates({ startDate: e.target.value })} />
            </label>
            <label className="grid gap-1 text-[10px] font-bold uppercase tracking-wider text-ink/45">To
              <input type="date" className="app-control text-sm" value={filters.endDate} onChange={(e) => onDates({ endDate: e.target.value })} />
            </label>
            <label className="grid gap-1 text-[10px] font-bold uppercase tracking-wider text-ink/45">Day shown as &quot;today&quot;
              <input type="date" className="app-control text-sm" value={filters.day} max={today} onChange={(e) => e.target.value && onDay(e.target.value)} />
            </label>
          </div>
          <div className="flex flex-wrap gap-3 text-xs font-semibold text-brand">
            <Link href="/dashboard/poultry" className="hover:underline">Poultry Executive</Link>
            <Link href="/reports/books" className="hover:underline">Reports</Link>
          </div>
        </div>
      )}
    </div>
  );
}

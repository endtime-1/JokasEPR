"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Check, CheckCheck, ChevronDown, ChevronUp, Download, Home, Pencil, Plus, Trash2, X } from "lucide-react";
import { DataTable } from "./data-table";
import { FormField } from "./form-field";
import { ApiEnvelope, apiFetch, downloadReport, downloadRowsAsCsv, getCached, getCachedFirst, hasCached } from "../lib/api";
import { formatCell } from "../lib/format";
import { useAuth } from "./auth-context";
import { ConfirmModal, EmptyState, StatusBadge } from "./ui";
import { HouseEntryGrid } from "./poultry-house-entry";
import { HOUSE_ENTRY_TYPES, type HouseEntryType } from "../lib/poultry-house-entry";
import { currencyCode } from "../lib/money";

// Eggs are physically collected and counted in crates on the farm, not
// individual pieces — 1 crate = 30 eggs. Mirrors the mobile Egg Collection
// screen's own constant.
const EGGS_PER_CRATE = 30;

// totalEggs/goodEggs (and the other egg quality-grade counts) are always
// raw piece counts, never crates — spelled out on both record tables since
// that's where historical data actually gets reviewed, not just on the
// add-record forms.
const EGG_PIECE_COLUMN_LABELS: Record<string, string> = {
  totalEggs: "Total Eggs (pieces)", goodEggs: "Good (pieces)", crackedEggs: "Cracked (pieces)",
  dirtyEggs: "Dirty (pieces)", brokenEggs: "Broken (pieces)", rejectedEggs: "Rejected (pieces)"
};

type Option = {
  id: string;
  code?: string;
  sku?: string;
  name: string;
  farmId?: string;
  poultryHouseId?: string;
  type?: string;
};

// The store a poultry record should draw from / deposit into, for the flock's
// own farm: feed consumption → the farm's Feed Store, egg collection → its
// Egg Store. Only ever picks a warehouse that actually belongs to that farm —
// a store on another farm or at head office is never auto-selected. Falls
// through progressively: exact store type on the farm → any store type that
// fits → any warehouse on the farm → (last resort) the first warehouse.
function defaultWarehouse(purpose: "feed" | "eggs" | "other", farmId: string | undefined, options: PoultryOptions): string {
  const all = options.warehouses;
  const onFarm = (w: Option) => !!farmId && w.farmId === farmId;
  const first = (...cands: (Option | undefined)[]) => cands.find(Boolean)?.id ?? "";

  // A warehouse whose name clearly says "feed"/"egg", used only when there's
  // exactly one — an unambiguous fallback for a farm that has no store
  // properly linked to it yet.
  const soleNamed = (re: RegExp) => {
    const hits = all.filter((w) => re.test(w.name));
    return hits.length === 1 ? hits[0] : undefined;
  };

  if (purpose === "feed") {
    return first(
      options.feedWarehouses.find((w) => w.farmId === farmId),
      all.find((w) => w.type === "FEED_STORE" && onFarm(w)),
      all.find((w) => w.type === "FARM_STORE" && onFarm(w)),
      all.find((w) => /\bfeed\b/i.test(w.name) && onFarm(w)),
      all.find(onFarm),
      soleNamed(/\bfeed\b/i),
      all[0]
    );
  }
  if (purpose === "eggs") {
    return first(
      options.eggWarehouses.find((w) => w.farmId === farmId),
      all.find((w) => w.type === "EGG_STORE" && onFarm(w)),
      // an egg store is often set up as a plain Farm Store on the farm
      all.find((w) => w.type === "FARM_STORE" && onFarm(w)),
      all.find((w) => /\begg/i.test(w.name) && onFarm(w)),
      soleNamed(/\begg/i),
      all.find(onFarm),
      all[0]
    );
  }
  return first(all.find((w) => w.type === "FARM_STORE" && onFarm(w)), all.find(onFarm), all[0]);
}

type PenOption = {
  id: string;
  code: string;
  name?: string;
  penNumber: number;
  poultryHouseId: string;
  farmId: string;
  capacity?: number;
};

type BatchAllocation = { flockBatchId: string; poultryHouseId: string; penId: string };

type PoultryOptions = {
  farms: Option[];
  houses: Option[];
  pens: PenOption[];
  batches: (Option & { birdType: string })[];
  warehouses: Option[];
  products: Option[];
  feedWarehouses: Option[];
  feedProducts: Option[];
  eggWarehouses: Option[];
  allocations: BatchAllocation[];
};

const EMPTY_POULTRY_OPTIONS: PoultryOptions = {
  farms: [], houses: [], pens: [], batches: [], warehouses: [], products: [], feedWarehouses: [], feedProducts: [], eggWarehouses: [], allocations: []
};

// A batch's birds live in specific pens/houses (BatchPenAllocation). These
// narrow the House/Pen pickers to just those — and the reverse, House → the
// batches kept in it. A batch with no allocations yet (freshly created, or
// legacy data) falls back to "all", so nothing gets locked out.
function housesForBatch(options: PoultryOptions, batchId: string): Option[] {
  if (!batchId) return options.houses;
  const houseIds = new Set(options.allocations.filter((a) => a.flockBatchId === batchId).map((a) => a.poultryHouseId));
  const batch = options.batches.find((b) => b.id === batchId);
  if (batch?.poultryHouseId) houseIds.add(batch.poultryHouseId);
  if (houseIds.size === 0) return options.houses;
  return options.houses.filter((h) => houseIds.has(h.id));
}
function pensForBatch(options: PoultryOptions, batchId: string, houseId?: string): PenOption[] {
  if (!batchId && !houseId) return [];
  const scoped = houseId ? options.pens.filter((p) => p.poultryHouseId === houseId) : options.pens;
  if (!batchId) return scoped;
  const penIds = new Set(options.allocations.filter((a) => a.flockBatchId === batchId).map((a) => a.penId));
  if (penIds.size === 0) return scoped;
  return scoped.filter((p) => penIds.has(p.id));
}
function batchesForHouse(options: PoultryOptions, houseId: string) {
  if (!houseId) return options.batches;
  const batchIds = new Set(options.allocations.filter((a) => a.poultryHouseId === houseId).map((a) => a.flockBatchId));
  for (const b of options.batches) if (b.poultryHouseId === houseId) batchIds.add(b.id);
  if (batchIds.size === 0) return options.batches;
  return options.batches.filter((b) => batchIds.has(b.id));
}

type BatchRow = {
  id: string;
  code: string;
  name: string;
  birdType: string;
  status: string;
  openingBirdCount: number;
  currentLiveBirds: number;
  mortalityRate: number;
  eggProductionPercent: number;
  feedConversionRatio: number;
  costPerBird: number;
  profitability: number;
  farm: { name: string; code: string };
  poultryHouse?: { name: string; code: string } | null;
};

type PenAllocation = { penId: string; birdCount: number; notes?: string };

const inputClass = "min-h-11 rounded-md border border-line px-3";

function usePoultryOptions() {
  const [options, setOptions] = useState<PoultryOptions>(() =>
    getCached<ApiEnvelope<PoultryOptions>>("/poultry/options")?.data ?? EMPTY_POULTRY_OPTIONS
  );
  const [optionsError, setOptionsError] = useState("");
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsKey, setOptionsKey] = useState(0);
  // When true, the next fetch accepts an empty result even if we have existing data.
  // Only set by explicit user-triggered refreshOptions() so normal navigation and
  // api:recovered re-fetches never overwrite good cached data with a transient empty response.
  const forceAccept = useRef(false);

  useEffect(() => {
    const force = forceAccept.current;
    forceAccept.current = false;
    setOptionsError("");
    setOptionsLoading(true);
    apiFetch<ApiEnvelope<PoultryOptions>>("/poultry/options")
      .then((response) => {
        const fresh = response.data ?? EMPTY_POULTRY_OPTIONS;
        setOptions((prev) =>
          // Guard: if the server returned empty batches but we already have batches in
          // state, keep the existing data unless the user explicitly triggered a refresh.
          // This prevents the "appears then goes" flash caused by a stale server-side
          // LookupCache entry (from a cold-start DB warmup) overwriting good cached data.
          !force && fresh.batches.length === 0 && prev.batches.length > 0 ? prev : fresh
        );
      })
      .catch((err) => setOptionsError(err?.message ?? "Failed to load dropdown options. Refresh the page."))
      .finally(() => setOptionsLoading(false));
  }, [optionsKey]);

  // On API recovery, re-fetch options so stale dropdowns self-heal.
  useEffect(() => {
    function onRecovered() { setOptionsKey((k) => k + 1); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, []);

  // Explicit user-triggered refresh: force-accept the server response even if empty.
  const refreshOptions = () => { forceAccept.current = true; setOptionsKey((k) => k + 1); };
  return { options, optionsError, optionsLoading, refreshOptions };
}

function PageHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-6">
      <h2 className="text-2xl font-semibold">{title}</h2>
      <p className="text-sm text-ink/65">{subtitle}</p>
    </div>
  );
}


export function FarmPoultryOverviewPage() {
  const { options } = usePoultryOptions();
  const [farmId, setFarmId] = useState("");
  const selectedFarmId = farmId || options.farms[0]?.id || "";
  const [overview, setOverview] = useState<Record<string, number> | null>(() =>
    selectedFarmId ? getCachedFirst<ApiEnvelope<Record<string, number>>>(`/poultry/farms/${selectedFarmId}/overview`)?.data ?? null : null
  );
  const [loadError, setLoadError] = useState("");

  function loadOverview() {
    if (!selectedFarmId) return;
    setLoadError("");
    apiFetch<ApiEnvelope<Record<string, number>>>(`/poultry/farms/${selectedFarmId}/overview`)
      .then((response) => setOverview(response.data))
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load overview."));
  }

  useEffect(() => { loadOverview(); }, [selectedFarmId]);

  // Same "disappearing content" self-heal every other data page in this
  // file already has — see app-shell.tsx's onApiUnavailable comment.
  useEffect(() => {
    function onRecovered() { if (!overview) loadOverview(); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, [overview, selectedFarmId]);

  return (
    <>
      <PageHeader title="Farm Poultry Overview" subtitle="Farm-level poultry operating totals for assigned farms." />
      {loadError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{loadError}</p>}
      <FormField label="Farm">
        <select className={inputClass} value={selectedFarmId} onChange={(event) => setFarmId(event.target.value)}>
          {options.farms.map((farm) => (
            <option key={farm.id} value={farm.id}>
              {farm.code} - {farm.name}
            </option>
          ))}
        </select>
      </FormField>
      <section className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        {Object.entries(overview ?? {}).map(([key, value]) => (
          <article key={key} className="rounded-md border border-line bg-white p-4 shadow-panel">
            <p className="text-sm capitalize text-ink/65">{key.replace(/([A-Z])/g, " $1")}</p>
            <strong className="mt-3 block text-2xl font-semibold">{Number(value).toLocaleString()}</strong>
          </article>
        ))}
      </section>
    </>
  );
}

// ─── Houses ───────────────────────────────────────────────────────────────────

type HouseRow = { id: string; code: string; name: string; capacity?: number; farm: Option; pens?: PenOption[] };

const HOUSES_CACHE = "jokas_poultry_houses";

export function PoultryHousesPage({ create = false }: { create?: boolean }) {
  const { options, optionsError, refreshOptions } = usePoultryOptions();
  const [rows, setRows] = useState<HouseRow[]>(() => {
    const cached = getCachedFirst<ApiEnvelope<HouseRow[]>>("/poultry/houses");
    if (Array.isArray(cached?.data) && cached.data.length > 0) return cached.data;
    try {
      const stored = JSON.parse(sessionStorage.getItem(HOUSES_CACHE) ?? "null");
      if (Array.isArray(stored) && stored.length > 0) return stored;
    } catch { /* noop */ }
    return [];
  });
  const [loading, setLoading] = useState(!hasCached("/poultry/houses"));
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState({ farmId: "", name: "", code: "", capacity: "", defaultPenCount: "5" });
  const [expandedHouseId, setExpandedHouseId] = useState<string | null>(null);
  const [addPenHouseId, setAddPenHouseId] = useState<string | null>(null);
  const [editHouse, setEditHouse] = useState<HouseRow | null>(null);
  const [editHouseForm, setEditHouseForm] = useState({ name: "", code: "", capacity: "" });
  const [editPen, setEditPen] = useState<PenOption | null>(null);
  const [editPenForm, setEditPenForm] = useState({ name: "", capacity: "" });
  const [submitMsg, setSubmitMsg] = useState("");
  const [confirmHouse, setConfirmHouse] = useState<HouseRow | null>(null);
  const [confirmingHouse, setConfirmingHouse] = useState(false);
  const [confirmPen, setConfirmPen] = useState<PenOption | null>(null);
  const [confirmingPen, setConfirmingPen] = useState(false);
  const loadingRef = useRef(false);

  async function load() {
    setLoadError("");
    const response = await apiFetch<ApiEnvelope<HouseRow[]>>("/poultry/houses");
    const data = response.data;
    if (!Array.isArray(data)) return;
    setRows((prev) => data.length === 0 && prev.length > 0 ? prev : data);
    if (data.length > 0) {
      try { sessionStorage.setItem(HOUSES_CACHE, JSON.stringify(data)); } catch { /* noop */ }
    }
  }

  function loadHouses() {
    if (loadingRef.current) return;
    loadingRef.current = true;
    load()
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load houses."))
      .finally(() => { setLoading(false); loadingRef.current = false; });
  }

  useEffect(() => { loadHouses(); }, []);

  useEffect(() => {
    function onRecovered() { if (rows.length === 0) loadHouses(); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, [rows.length]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitMsg("");
    try {
      await apiFetch("/poultry/houses", {
        method: "POST",
        body: JSON.stringify({
          farmId: form.farmId || options.farms[0]?.id,
          name: form.name,
          code: form.code,
          capacity: Number(form.capacity || 0) || undefined,
          defaultPenCount: Number(form.defaultPenCount || 5)
        })
      });
      setForm({ farmId: "", name: "", code: "", capacity: "", defaultPenCount: "5" });
      await load();
      refreshOptions();
      setSubmitMsg("House created successfully.");
    } catch (err: any) {
      setSubmitMsg(err?.message ?? "Failed to create house.");
    }
  }

  async function addPen(houseId: string, penData: { name?: string; capacity?: number }) {
    await apiFetch(`/poultry/houses/${houseId}/pens`, { method: "POST", body: JSON.stringify(penData) });
    setAddPenHouseId(null);
    await load();
    refreshOptions();
  }

  function startEditHouse(house: HouseRow) {
    setEditHouse(house);
    setEditHouseForm({ name: house.name, code: house.code, capacity: house.capacity ? String(house.capacity) : "" });
  }

  async function saveHouse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editHouse) return;
    try {
      await apiFetch(`/poultry/houses/${editHouse.id}`, {
        method: "PATCH",
        // Empty means "clear the cap" here (an edit form reflects the
        // current state of the field), so it must send null, not undefined
        // — undefined tells the backend "leave capacity as it was."
        body: JSON.stringify({ name: editHouseForm.name || undefined, code: editHouseForm.code || undefined, capacity: editHouseForm.capacity ? Number(editHouseForm.capacity) : null })
      });
      setEditHouse(null);
      await load();
      refreshOptions();
    } catch (err: any) {
      setSubmitMsg(err?.message ?? "Failed to update house.");
    }
  }

  async function confirmDeleteHouse() {
    if (!confirmHouse) return;
    setConfirmingHouse(true);
    try {
      await apiFetch(`/poultry/houses/${confirmHouse.id}`, { method: "DELETE" });
      setRows((prev) => prev.filter((h) => h.id !== confirmHouse.id));
      load().catch(() => undefined);
      refreshOptions();
      setConfirmHouse(null);
    } catch (err: any) {
      setSubmitMsg(err?.message ?? "Failed to delete house.");
    } finally {
      setConfirmingHouse(false);
    }
  }

  function startEditPen(pen: PenOption) {
    setEditPen(pen);
    setEditPenForm({ name: pen.name ?? "", capacity: pen.capacity ? String(pen.capacity) : "" });
  }

  async function savePen(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editPen) return;
    try {
      await apiFetch(`/poultry/pens/${editPen.id}`, {
        method: "PATCH",
        // See saveHouse's comment — empty means "clear the cap," so it
        // must send null, not undefined.
        body: JSON.stringify({ name: editPenForm.name || undefined, capacity: editPenForm.capacity ? Number(editPenForm.capacity) : null })
      });
      setEditPen(null);
      await load();
      refreshOptions();
    } catch (err: any) {
      setSubmitMsg(err?.message ?? "Failed to update pen.");
    }
  }

  async function confirmDeletePen() {
    if (!confirmPen) return;
    setConfirmingPen(true);
    try {
      await apiFetch(`/poultry/pens/${confirmPen.id}`, { method: "DELETE" });
      await load();
      refreshOptions();
      setConfirmPen(null);
    } catch (err: any) {
      setSubmitMsg(err?.message ?? "Failed to delete pen.");
    } finally {
      setConfirmingPen(false);
    }
  }

  return (
    <>
      <PageHeader title={create ? "Create Poultry House" : "Poultry Houses"} subtitle="Manage poultry houses by farm. Each house auto-creates 5 pens." />
      {optionsError && <p className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{optionsError}</p>}
      {submitMsg && <p className="mb-4 rounded-md border border-green-200 bg-green-50 px-4 py-2 text-sm text-green-800">{submitMsg}</p>}
      {create ? (
        <PoultryHouseForm options={options} form={form} setForm={setForm} submit={submit} />
      ) : (
        <div className="mb-4">
          <Link className="inline-flex min-h-11 items-center gap-2 app-button-primary" href="/poultry/houses/create">
            <Plus aria-hidden className="h-4 w-4" /> Create house
          </Link>
        </div>
      )}
      <div className="space-y-3">
        {loading && rows.length === 0
          ? [1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-md border border-line bg-white" />)
          : loadError
          ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <span>{loadError}</span>
              <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={loadHouses}>Retry</button>
            </div>
          )
          : !loading && rows.length === 0 && (
            <div className="rounded-md border border-line bg-white">
              <EmptyState
                icon={Home}
                title="No poultry houses found"
                action={<Link className="font-semibold text-brand hover:underline" href="/poultry/houses/create">Create one →</Link>}
              />
            </div>
          )
        }
        {rows.map((house) => {
          const housePens = house.pens && house.pens.length > 0 ? house.pens : options.pens.filter((p) => p.poultryHouseId === house.id);
          const pens = housePens;
          const isExpanded = expandedHouseId === house.id;
          return (
            <div key={house.id} className="rounded-md border border-line bg-white shadow-panel">
              <div className="flex items-center justify-between p-4">
                <div>
                  <span className="font-semibold">{house.code} — {house.name}</span>
                  <span className="ml-3 text-sm text-ink/65">{house.farm?.name} · {pens.length} pens{house.capacity ? ` · cap ${house.capacity.toLocaleString()}` : ""}</span>
                </div>
                <div className="flex gap-2">
                  <button className="rounded border border-line px-3 py-1.5 text-xs font-medium" onClick={() => setExpandedHouseId(isExpanded ? null : house.id)}>
                    {isExpanded ? "Hide pens" : "Show pens"}
                  </button>
                  <button className="rounded border border-brand px-3 py-1.5 text-xs font-medium text-brand" onClick={() => setAddPenHouseId(house.id)}>
                    + Add pen
                  </button>
                  <button className="rounded border border-line p-1.5 text-ink/50 hover:border-brand hover:text-brand" title="Edit house" onClick={() => startEditHouse(house)}>
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button className="rounded border border-line p-1.5 text-ink/50 hover:border-red-400 hover:text-red-500" title="Delete house" onClick={() => setConfirmHouse(house)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {editHouse?.id === house.id && (
                <form onSubmit={saveHouse} className="border-t border-line bg-amber-50 px-4 py-3">
                  <p className="mb-2 text-xs font-semibold text-amber-700">Edit house</p>
                  <div className="flex flex-wrap gap-2">
                    <input className={inputClass + " flex-1"} placeholder="Name" value={editHouseForm.name} onChange={(e) => setEditHouseForm({ ...editHouseForm, name: e.target.value })} />
                    <input className={inputClass + " w-28"} placeholder="Code" value={editHouseForm.code} onChange={(e) => setEditHouseForm({ ...editHouseForm, code: e.target.value })} />
                    <input className={inputClass + " w-28"} type="number" placeholder="Capacity" value={editHouseForm.capacity} onChange={(e) => setEditHouseForm({ ...editHouseForm, capacity: e.target.value })} />
                    <button type="submit" className="min-h-11 app-button-primary">Save</button>
                    <button type="button" className="min-h-11 rounded-md border border-line px-4 text-sm" onClick={() => setEditHouse(null)}>Cancel</button>
                  </div>
                  <p className="mt-1 text-[11px] text-amber-700/70">Leave Capacity blank to remove the cap entirely.</p>
                </form>
              )}

              {isExpanded && (
                <div className="border-t border-line px-4 pb-4">
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
                    {pens.map((pen) => (
                      <div key={pen.id} className="group relative rounded border border-line p-2 text-center text-sm">
                        <div className="font-semibold">{pen.code}</div>
                        {pen.name && <div className="text-xs text-ink/60">{pen.name}</div>}
                        {pen.capacity && <div className="text-xs text-ink/60">cap {pen.capacity}</div>}
                        <div className="mt-1 flex justify-center gap-1 opacity-0 group-hover:opacity-100">
                          <button type="button" title="Edit pen" onClick={() => startEditPen(pen)} className="rounded p-0.5 text-ink/40 hover:bg-brand/10 hover:text-brand"><Pencil className="h-3 w-3" /></button>
                          <button type="button" title="Delete pen" onClick={() => setConfirmPen(pen)} className="rounded p-0.5 text-ink/40 hover:bg-red-50 hover:text-red-500"><Trash2 className="h-3 w-3" /></button>
                        </div>
                      </div>
                    ))}
                  </div>
                  {editPen && pens.some((p) => p.id === editPen.id) && (
                    <form onSubmit={savePen} className="mt-3 rounded border border-amber-200 bg-amber-50 p-2">
                      <div className="flex gap-2">
                        <span className="self-center text-xs font-semibold text-amber-700">{editPen.code}</span>
                        <input className={inputClass + " flex-1"} placeholder="Name (optional)" value={editPenForm.name} onChange={(e) => setEditPenForm({ ...editPenForm, name: e.target.value })} />
                        <input className={inputClass + " w-28"} type="number" placeholder="Capacity" value={editPenForm.capacity} onChange={(e) => setEditPenForm({ ...editPenForm, capacity: e.target.value })} />
                        <button type="submit" className="min-h-11 app-button-primary">Save</button>
                        <button type="button" className="min-h-11 rounded-md border border-line px-3 text-sm" onClick={() => setEditPen(null)}>Cancel</button>
                      </div>
                      <p className="mt-1 text-[11px] text-amber-700/70">Leave Capacity blank to remove the cap entirely.</p>
                    </form>
                  )}
                  {addPenHouseId === house.id && (
                    <AddPenForm houseId={house.id} onSave={addPen} onCancel={() => setAddPenHouseId(null)} />
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <ConfirmModal
        open={!!confirmHouse}
        onClose={() => setConfirmHouse(null)}
        onConfirm={confirmDeleteHouse}
        title="Delete house?"
        message={confirmHouse ? `Delete house "${confirmHouse.name}"? This cannot be undone.` : ""}
        confirmLabel="Delete"
        variant="danger"
        loading={confirmingHouse}
      />
      <ConfirmModal
        open={!!confirmPen}
        onClose={() => setConfirmPen(null)}
        onConfirm={confirmDeletePen}
        title="Delete pen?"
        message={confirmPen ? `Delete pen "${confirmPen.code}"?` : ""}
        confirmLabel="Delete"
        variant="danger"
        loading={confirmingPen}
      />
    </>
  );
}

function AddPenForm({ houseId, onSave, onCancel }: { houseId: string; onSave: (id: string, data: { name?: string; capacity?: number }) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [capacity, setCapacity] = useState("");
  return (
    <form className="mt-4 flex gap-3 rounded border border-line bg-ink/5 p-3" onSubmit={(e) => { e.preventDefault(); onSave(houseId, { name: name || undefined, capacity: Number(capacity) || undefined }); }}>
      <input className={inputClass + " flex-1"} placeholder="Pen name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
      <input className={inputClass + " w-28"} type="number" placeholder="Capacity" value={capacity} onChange={(e) => setCapacity(e.target.value)} />
      <button type="submit" className="min-h-11 app-button-primary">Add</button>
      <button type="button" className="min-h-11 rounded-md border border-line px-4 text-sm" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function PoultryHouseForm({ options, form, setForm, submit }: {
  options: PoultryOptions;
  form: { farmId: string; name: string; code: string; capacity: string; defaultPenCount: string };
  setForm: (f: typeof form) => void;
  submit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form onSubmit={submit} className="mb-6 grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-4">
      <FormField label="Farm">
        <select className={inputClass} value={form.farmId || options.farms[0]?.id || ""} onChange={(event) => setForm({ ...form, farmId: event.target.value })}>
          {options.farms.map((farm) => (
            <option key={farm.id} value={farm.id}>
              {farm.code} - {farm.name}
            </option>
          ))}
        </select>
      </FormField>
      <FormField label="House name">
        <input name="name" className={inputClass} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
      </FormField>
      <FormField label="Code">
        <input name="code" className={inputClass} value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} required />
      </FormField>
      <FormField label="Capacity">
        <input name="capacity" className={inputClass} type="number" value={form.capacity} onChange={(event) => setForm({ ...form, capacity: event.target.value })} />
      </FormField>
      <FormField label="Default pens (auto-created)">
        <input name="defaultPenCount" className={inputClass} type="number" min="1" max="20" value={form.defaultPenCount} onChange={(event) => setForm({ ...form, defaultPenCount: event.target.value })} />
      </FormField>
      <button className="min-h-11 app-button-primary md:col-span-4">Save poultry house</button>
    </form>
  );
}

// ─── Batches ──────────────────────────────────────────────────────────────────

const BATCHES_CACHE = "jokas_poultry_batches";

export function FlockBatchesPage({ create = false }: { create?: boolean }) {
  const { options, optionsError, refreshOptions } = usePoultryOptions();
  const [rows, setRows] = useState<BatchRow[]>(() => {
    const cached = getCachedFirst<ApiEnvelope<BatchRow[]>>("/poultry/batches");
    if (Array.isArray(cached?.data) && cached.data.length > 0) return cached.data;
    try {
      const stored = JSON.parse(sessionStorage.getItem(BATCHES_CACHE) ?? "null");
      if (Array.isArray(stored) && stored.length > 0) return stored;
    } catch { /* noop */ }
    return [];
  });
  const [loading, setLoading] = useState(!hasCached("/poultry/batches"));
  const [loadError, setLoadError] = useState("");
  const [editBatch, setEditBatch] = useState<BatchRow | null>(null);
  const [editForm, setEditForm] = useState({ code: "", name: "", birdType: "LAYERS", expectedCloseDate: "", notes: "" });
  const [editMsg, setEditMsg] = useState("");
  const [confirmBatch, setConfirmBatch] = useState<BatchRow | null>(null);
  const [confirmingBatch, setConfirmingBatch] = useState(false);
  const loadingRef = useRef(false);

  async function load() {
    setLoadError("");
    const response = await apiFetch<ApiEnvelope<BatchRow[]>>("/poultry/batches");
    const data = response.data;
    if (!Array.isArray(data)) return;
    setRows((prev) => data.length === 0 && prev.length > 0 ? prev : data);
    if (data.length > 0) {
      try { sessionStorage.setItem(BATCHES_CACHE, JSON.stringify(data)); } catch { /* noop */ }
    }
  }

  function loadBatches() {
    if (loadingRef.current) return;
    loadingRef.current = true;
    load()
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load batches."))
      .finally(() => { setLoading(false); loadingRef.current = false; });
  }

  useEffect(() => { loadBatches(); }, []);

  useEffect(() => {
    function onRecovered() { if (rows.length === 0) loadBatches(); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, [rows.length]);

  function startEdit(batch: BatchRow) {
    setEditBatch(batch);
    setEditForm({ code: batch.code, name: batch.name, birdType: batch.birdType, expectedCloseDate: "", notes: "" });
    setEditMsg("");
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editBatch) return;
    setEditMsg("");
    try {
      await apiFetch(`/poultry/batches/${editBatch.id}`, {
        method: "PATCH",
        body: JSON.stringify({ code: editForm.code || undefined, name: editForm.name || undefined, birdType: editForm.birdType || undefined, expectedCloseDate: editForm.expectedCloseDate || undefined, notes: editForm.notes || undefined })
      });
      setEditBatch(null);
      await load();
    } catch (err: any) {
      setEditMsg(err?.message ?? "Failed to update batch.");
    }
  }

  async function confirmDeleteBatch() {
    if (!confirmBatch) return;
    setConfirmingBatch(true);
    try {
      await apiFetch(`/poultry/batches/${confirmBatch.id}`, { method: "DELETE" });
      setRows((prev) => prev.filter((b) => b.id !== confirmBatch.id));
      load().catch(() => undefined);
      setConfirmBatch(null);
    } catch (err: any) {
      setEditMsg(err?.message ?? "Failed to delete batch.");
    } finally {
      setConfirmingBatch(false);
    }
  }

  return (
    <>
      <PageHeader title={create ? "Create Flock Batch" : "Flock Batches"} subtitle="Register and monitor flock batches distributed across houses and pens." />
      {optionsError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          <span>{optionsError}</span>
          <button type="button" className="shrink-0 rounded-md border border-amber-300 bg-white px-3 py-1 text-xs font-semibold" onClick={refreshOptions}>Retry</button>
        </div>
      )}
      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold" onClick={loadBatches}>Retry</button>
        </div>
      )}
      {editMsg && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{editMsg}</p>}
      {create ? (
        <FlockBatchForm options={options} onSaved={load} />
      ) : (
        <Link className="mb-4 inline-flex min-h-11 items-center gap-2 app-button-primary" href="/poultry/batches/create">
          <Plus aria-hidden className="h-4 w-4" /> Create batch
        </Link>
      )}
      {editBatch && (
        <form onSubmit={saveEdit} className="mb-4 grid gap-3 rounded-md border border-amber-200 bg-amber-50 p-4 shadow-panel sm:grid-cols-2 md:grid-cols-4">
          <div className="md:col-span-4 flex items-center justify-between">
            <p className="text-sm font-semibold text-amber-700">Edit batch — {editBatch.code}</p>
            <button type="button" onClick={() => setEditBatch(null)}><X className="h-4 w-4 text-amber-600" /></button>
          </div>
          <FormField label="Name"><input className={inputClass} value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} /></FormField>
          <FormField label="Code"><input className={inputClass} value={editForm.code} onChange={(e) => setEditForm({ ...editForm, code: e.target.value })} /></FormField>
          <FormField label="Bird type">
            <select className={inputClass} value={editForm.birdType} onChange={(e) => setEditForm({ ...editForm, birdType: e.target.value })}>
              {["LAYERS", "BROILERS", "COCKERELS", "BREEDERS", "CHICKS"].map((t) => <option key={t}>{t}</option>)}
            </select>
          </FormField>
          <FormField label="Expected close"><input className={inputClass} type="date" value={editForm.expectedCloseDate} onChange={(e) => setEditForm({ ...editForm, expectedCloseDate: e.target.value })} /></FormField>
          <FormField label="Notes"><input className={inputClass + " md:col-span-4"} value={editForm.notes} onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} /></FormField>
          <div className="md:col-span-4 flex gap-2">
            <button type="submit" className="min-h-11 app-button-primary">Save changes</button>
            <button type="button" className="min-h-11 rounded-md border border-line px-4 text-sm" onClick={() => setEditBatch(null)}>Cancel</button>
          </div>
        </form>
      )}
      <BatchTable rows={rows} loading={loading} onEdit={startEdit} onDelete={setConfirmBatch} />
      <ConfirmModal
        open={!!confirmBatch}
        onClose={() => setConfirmBatch(null)}
        onConfirm={confirmDeleteBatch}
        title="Delete batch?"
        message={confirmBatch ? `Delete batch "${confirmBatch.name}"? This will remove the batch and all its records.` : ""}
        confirmLabel="Delete"
        variant="danger"
        loading={confirmingBatch}
      />
    </>
  );
}

function FlockBatchForm({ options, onSaved }: { options: PoultryOptions; onSaved: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState({
    code: "",
    name: "",
    birdType: "LAYERS",
    openingBirdCount: "",
    startDate: new Date().toISOString().slice(0, 10),
    expectedCloseDate: "",
    notes: ""
  });
  const [allocations, setAllocations] = useState<PenAllocation[]>([]);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const totalAllocated = allocations.reduce((sum, a) => sum + (Number(a.birdCount) || 0), 0);
  const openingCount = Number(form.openingBirdCount) || 0;
  const remaining = openingCount - totalAllocated;

  function togglePen(pen: PenOption) {
    const exists = allocations.find((a) => a.penId === pen.id);
    if (exists) {
      setAllocations(allocations.filter((a) => a.penId !== pen.id));
    } else {
      setAllocations([...allocations, { penId: pen.id, birdCount: 0 }]);
    }
  }

  function updateAllocation(penId: string, birdCount: number) {
    setAllocations(allocations.map((a) => (a.penId === penId ? { ...a, birdCount } : a)));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError("");
    if (openingCount === 0) { setError("Opening bird count must be greater than 0."); return; }
    if (allocations.length === 0) { setError("Select at least one pen to allocate birds."); return; }
    if (totalAllocated !== openingCount) { setError(`Allocated ${totalAllocated} birds but opening count is ${openingCount}. They must match.`); return; }
    setSubmitting(true);
    try {
      await apiFetch("/poultry/batches", {
        method: "POST",
        body: JSON.stringify({
          code: form.code,
          name: form.name,
          birdType: form.birdType,
          openingBirdCount: openingCount,
          startDate: form.startDate,
          expectedCloseDate: form.expectedCloseDate || undefined,
          notes: form.notes || undefined,
          penAllocations: allocations
        })
      });
      onSaved();
      setForm({ code: "", name: "", birdType: "LAYERS", openingBirdCount: "", startDate: new Date().toISOString().slice(0, 10), expectedCloseDate: "", notes: "" });
      setAllocations([]);
      setError("");
      router.push("/poultry/batches");
    } catch (err: any) {
      setError(err?.message ?? "Failed to create batch.");
    } finally {
      setSubmitting(false);
    }
  }

  const pensByHouse = useMemo(() => {
    const map = new Map<string, { house: Option; pens: PenOption[] }>();
    for (const pen of options.pens) {
      const house = options.houses.find((h) => h.id === pen.poultryHouseId);
      if (!house) continue;
      if (!map.has(house.id)) map.set(house.id, { house, pens: [] });
      map.get(house.id)!.pens.push(pen);
    }
    return [...map.values()];
  }, [options.pens, options.houses]);

  return (
    <form onSubmit={submit} className="mb-6 space-y-4">
      {error && <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      <div className="grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-3">
        <FormField label="Batch name">
          <input name="name" className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        </FormField>
        <FormField label="Code">
          <input name="code" className={inputClass} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} required />
        </FormField>
        <FormField label="Bird type">
          <select name="birdType" className={inputClass} value={form.birdType} onChange={(e) => setForm({ ...form, birdType: e.target.value })}>
            {["LAYERS", "BROILERS", "COCKERELS", "BREEDERS", "CHICKS"].map((type) => <option key={type}>{type}</option>)}
          </select>
        </FormField>
        <FormField label="Opening bird count">
          <input name="openingBirdCount" className={inputClass} type="number" min="1" value={form.openingBirdCount} onChange={(e) => setForm({ ...form, openingBirdCount: e.target.value })} required />
        </FormField>
        <FormField label="Start date">
          <input name="startDate" className={inputClass} type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} required />
        </FormField>
        <FormField label="Expected close date">
          <input name="expectedCloseDate" className={inputClass} type="date" value={form.expectedCloseDate} onChange={(e) => setForm({ ...form, expectedCloseDate: e.target.value })} />
        </FormField>
        <div className="md:col-span-3">
          <FormField label="Notes">
            <input name="notes" className={inputClass + " w-full"} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </FormField>
        </div>
      </div>

      <div className="rounded-md border border-line bg-white p-4 shadow-panel">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-semibold">Pen Allocation</h3>
          <span className={`text-sm font-medium ${remaining === 0 ? "text-green-600" : remaining < 0 ? "text-red-600" : "text-amber-600"}`}>
            {remaining === 0 ? "Fully allocated" : remaining > 0 ? `${remaining} birds remaining` : `Over-allocated by ${Math.abs(remaining)}`}
          </span>
        </div>
        {pensByHouse.length === 0 && (
          <p className="text-sm text-ink/65">
            No pens available. <Link className="font-semibold text-brand hover:underline" href="/poultry/houses/create">Create a poultry house first →</Link>
          </p>
        )}
        {pensByHouse.map(({ house, pens }) => (
          <div key={house.id} className="mb-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink/60">{house.code} — {house.name}</p>
            <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
              {pens.map((pen) => {
                const alloc = allocations.find((a) => a.penId === pen.id);
                return (
                  <div key={pen.id} className={`rounded border p-2 ${alloc ? "border-brand bg-brand/5" : "border-line"}`}>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={!!alloc} onChange={() => togglePen(pen)} />
                      <span className="text-sm font-medium">{pen.code}{pen.name ? ` — ${pen.name}` : ""}</span>
                    </label>
                    {alloc && (
                      <input
                        className="mt-1 w-full rounded border border-line px-2 py-1 text-sm"
                        type="number"
                        min="0"
                        placeholder="Birds"
                        value={alloc.birdCount || ""}
                        onChange={(e) => updateAllocation(pen.id, Number(e.target.value))}
                      />
                    )}
                    {pen.capacity && <p className="mt-1 text-xs text-ink/50">cap {pen.capacity}</p>}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <button type="submit" disabled={submitting} className="min-h-11 app-button-primary disabled:opacity-60">
        {submitting ? "Creating…" : "Create flock batch"}
      </button>
    </form>
  );
}

function BatchTable({ rows, loading, onEdit, onDelete }: { rows: BatchRow[]; loading?: boolean; onEdit?: (row: BatchRow) => void; onDelete?: (row: BatchRow) => void }) {
  return (
    <DataTable
      rows={rows}
      loading={loading}
      empty="No flock batches found"
      columns={[
        { key: "code", label: "Batch", render: (row) => <Link className="font-semibold text-brand" href={`/poultry/batches/${row.id}`}>{row.code}</Link> },
        { key: "farm", label: "Farm", render: (row) => row.farm?.name ?? "-" },
        { key: "house", label: "House", render: (row) => row.poultryHouse?.name ?? "Multi-house" },
        { key: "birds", label: "Live birds", render: (row) => row.currentLiveBirds.toLocaleString() },
        { key: "mortality", label: "Mortality %", align: "right", render: (row) => `${row.mortalityRate}%` },
        { key: "egg", label: "Egg %", align: "right", render: (row) => `${row.eggProductionPercent}%` },
        { key: "fcr", label: "FCR", render: (row) => row.feedConversionRatio || "-" },
        { key: "profit", label: "Profitability", render: (row) => `${currencyCode()} ${row.profitability.toLocaleString()}` },
        { key: "status", label: "Status", render: (row) => <StatusBadge status={row.status} /> },
        {
          key: "_actions", label: "",
          render: (row) => (
            <div className="flex gap-1">
              {onEdit && <button type="button" title="Edit batch" onClick={() => onEdit(row)} className="rounded p-1 text-ink/40 hover:bg-brand/10 hover:text-brand"><Pencil className="h-3.5 w-3.5" /></button>}
              {onDelete && <button type="button" title="Delete batch" onClick={() => onDelete(row)} className="rounded p-1 text-ink/40 hover:bg-red-50 hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}
            </div>
          )
        }
      ]}
    />
  );
}

// ─── Batch Detail ─────────────────────────────────────────────────────────────

type BatchDetail = {
  id: string; code: string; name: string; birdType: string; status: string;
  openingBirdCount: number; startDate: string; expectedCloseDate?: string; notes?: string;
  farm?: { name: string }; poultryHouse?: { name: string } | null;
  penAllocations?: Array<{ birdCount: number; pen: { code: string; name?: string; poultryHouse?: { name: string } } }>;
  poultryTransferRecords?: Array<{ id: string; birdCount: number; transferDate: string; toPenId: string | null; toPoultryHouseId: string; status: string; toPoultryHouse?: { name: string; code: string } | null; toPen?: { code: string; name?: string } | null }>;
  metrics?: { currentLiveBirds: number; mortalityRate: number; eggProductionPercent: number; feedConversionRatio: number; costPerBird: number; profitability: number };
};

export function FlockBatchDetailsPage() {
  const params = useParams<{ id: string }>();
  const { options, optionsError } = usePoultryOptions();
  const [batch, setBatch] = useState<BatchDetail | null>(() => getCachedFirst<ApiEnvelope<BatchDetail>>(`/poultry/batches/${params?.id}`)?.data ?? null);
  const [batchError, setBatchError] = useState("");
  const [tab, setTab] = useState<"overview" | "pens" | "records" | "ledger">("overview");
  const [statusForm, setStatusForm] = useState({ status: "", notes: "" });
  const [statusMsg, setStatusMsg] = useState("");
  const [pendingPens, setPendingPens] = useState<Record<string, string>>({});
  const [pendingErr, setPendingErr] = useState<Record<string, string>>({});

  function reloadBatch() {
    if (!params?.id) { setBatchError("Batch ID is missing. Please go back and try again."); return; }
    setBatchError("");
    apiFetch<ApiEnvelope<BatchDetail>>(`/poultry/batches/${params.id}`)
      .then((response) => {
        if (response?.data) setBatch(response.data);
        else setBatchError("Batch data not found. Please go back and try again.");
      })
      .catch((err: any) => setBatchError(err?.message ?? "Failed to load batch. Please refresh."));
  }

  useEffect(() => { reloadBatch(); }, [params?.id]);

  // Same "disappearing content" self-heal every other data page in this
  // file already has — see app-shell.tsx's onApiUnavailable comment.
  useEffect(() => {
    function onRecovered() { if (!batch) reloadBatch(); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, [batch]);

  async function assignPen(transferId: string) {
    const penId = pendingPens[transferId];
    if (!penId) return;
    try {
      await apiFetch(`/poultry/transfers/${transferId}/allocate-pen`, { method: "PATCH", body: JSON.stringify({ penId }) });
      setPendingPens((p) => { const n = { ...p }; delete n[transferId]; return n; });
      setPendingErr((p) => { const n = { ...p }; delete n[transferId]; return n; });
      reloadBatch();
    } catch (err: any) {
      setPendingErr((p) => ({ ...p, [transferId]: err?.message ?? "Failed to assign pen." }));
    }
  }

  async function updateStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatusMsg("");
    try {
      await apiFetch(`/poultry/batches/${params.id}/status`, { method: "PATCH", body: JSON.stringify({ status: statusForm.status, notes: statusForm.notes || undefined }) });
      setStatusMsg("Status updated.");
      const response = await apiFetch<ApiEnvelope<BatchDetail>>(`/poultry/batches/${params.id}`);
      setBatch(response.data);
    } catch (err: any) {
      setStatusMsg(err?.message ?? "Failed to update status.");
    }
  }

  const metricKeys = ["currentLiveBirds", "mortalityRate", "eggProductionPercent", "feedConversionRatio", "costPerBird", "profitability"] as const;

  return (
    <>
      <PageHeader title={batch?.name ?? "Flock Batch"} subtitle={batch ? `${batch.code} · ${batch.birdType} · ${batch.farm?.name ?? ""}` : batchError ? "Failed to load" : "Loading…"} />
      {optionsError && <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{optionsError}</div>}
      {batchError && !batch && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p className="font-medium">{batchError}</p>
          <button className="mt-2 rounded-md bg-red-100 px-3 py-1.5 text-xs font-semibold hover:bg-red-200" onClick={reloadBatch}>Retry</button>
        </div>
      )}
      {!batch && !batchError && (
        <div className="flex flex-col items-center justify-center py-20 text-ink/50">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand/20 border-t-brand mb-4" />
          <p className="text-sm">Loading batch data…</p>
        </div>
      )}
      {batch && (
        <>
          <div className="mb-6 flex gap-2">
            <StatusBadge status={batch.status} />
          </div>

          {batch.metrics && (
            <section className="mb-6 grid gap-4 md:grid-cols-2 xl:grid-cols-6">
              {metricKeys.map((key) => (
                <article key={key} className="rounded-md border border-line bg-white p-4 shadow-panel">
                  <p className="text-sm capitalize text-ink/65">{key.replace(/([A-Z])/g, " $1")}</p>
                  <strong className="mt-3 block text-2xl font-semibold">{String(batch.metrics![key] ?? "—")}</strong>
                </article>
              ))}
            </section>
          )}

          <div className="mb-4 flex gap-1 border-b border-line">
            {(["overview", "pens", "records", "ledger"] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={`px-4 py-2 text-sm font-medium capitalize ${tab === t ? "border-b-2 border-brand text-brand" : "text-ink/60"}`}>
                {t}
              </button>
            ))}
          </div>

          {tab === "overview" && (
            <div className="space-y-4">
              <div className="grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-2">
                <div><span className="text-xs text-ink/50">Opening birds</span><p className="font-semibold">{batch.openingBirdCount.toLocaleString()}</p></div>
                <div><span className="text-xs text-ink/50">Start date</span><p className="font-semibold">{batch.startDate?.slice(0, 10)}</p></div>
                {batch.expectedCloseDate && <div><span className="text-xs text-ink/50">Expected close</span><p className="font-semibold">{batch.expectedCloseDate.slice(0, 10)}</p></div>}
                {batch.notes && <div className="md:col-span-2"><span className="text-xs text-ink/50">Notes</span><p>{batch.notes}</p></div>}
              </div>

              <div className="rounded-md border border-line bg-white p-4 shadow-panel">
                <h3 className="mb-3 font-semibold">Update Batch Status</h3>
                {statusMsg && <p className="mb-2 text-sm text-green-600">{statusMsg}</p>}
                <form onSubmit={updateStatus} className="flex gap-3">
                  <select className={inputClass} value={statusForm.status} onChange={(e) => setStatusForm({ ...statusForm, status: e.target.value })} required>
                    <option value="">Select status…</option>
                    {(batch.status === "PLANNED" ? ["ACTIVE", "CULLED"] :
                      batch.status === "ACTIVE" ? ["TRANSFERRED", "CLOSED", "SOLD", "CULLED"] :
                      batch.status === "TRANSFERRED" ? ["CLOSED", "SOLD", "CULLED"] :
                      batch.status === "CLOSED" ? ["SOLD"] : []).map((s) => <option key={s}>{s}</option>)}
                  </select>
                  <input className={inputClass + " flex-1"} placeholder="Notes (optional)" value={statusForm.notes} onChange={(e) => setStatusForm({ ...statusForm, notes: e.target.value })} />
                  <button type="submit" className="min-h-11 app-button-primary">Update</button>
                </form>
              </div>

              <RecountCard batchId={batch.id} options={options} onDone={reloadBatch} />
            </div>
          )}

          {tab === "pens" && (
            <div className="space-y-4">
              <div className="rounded-md border border-line bg-white p-4 shadow-panel">
                <h3 className="mb-3 font-semibold">Pen Allocations</h3>
                {(batch.penAllocations ?? []).length === 0 && <p className="text-sm text-ink/65">No pen allocations recorded.</p>}
                <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                  {(batch.penAllocations ?? []).map((alloc, i) => (
                    <div key={i} className="rounded border border-line p-3">
                      <p className="font-semibold">{alloc.pen?.code}{alloc.pen?.name ? ` — ${alloc.pen.name}` : ""}</p>
                      {alloc.pen?.poultryHouse && <p className="text-xs text-ink/60">{alloc.pen.poultryHouse.name}</p>}
                      <p className="mt-2 text-lg font-bold">{alloc.birdCount.toLocaleString()} <span className="text-sm font-normal text-ink/60">birds</span></p>
                    </div>
                  ))}
                </div>
              </div>

              {(batch.poultryTransferRecords ?? []).filter((t) => !t.toPenId && t.status !== "CANCELLED").length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-4 shadow-panel">
                  <h3 className="mb-1 font-semibold text-amber-800">Pending Pen Assignments</h3>
                  <p className="mb-3 text-xs text-amber-700">These transfers arrived at a house without a specific pen. Assign a pen to complete the allocation.</p>
                  <div className="space-y-3">
                    {(batch.poultryTransferRecords ?? []).filter((t) => !t.toPenId && t.status !== "CANCELLED").map((t) => {
                      const housePens = options.pens.filter((p) => p.poultryHouseId === t.toPoultryHouseId);
                      return (
                        <div key={t.id} className="flex flex-wrap items-center gap-3 rounded border border-amber-200 bg-white p-3">
                          <div className="flex-1">
                            <p className="text-sm font-semibold">{t.toPoultryHouse?.name ?? t.toPoultryHouseId}</p>
                            <p className="text-xs text-ink/60">{t.birdCount.toLocaleString()} birds · {t.transferDate?.slice(0, 10)}</p>
                            {pendingErr[t.id] && <p className="mt-1 text-xs text-red-600">{pendingErr[t.id]}</p>}
                          </div>
                          <select
                            className={inputClass + " text-sm"}
                            value={pendingPens[t.id] ?? ""}
                            onChange={(e) => setPendingPens((p) => ({ ...p, [t.id]: e.target.value }))}
                          >
                            <option value="">Select pen…</option>
                            {housePens.map((p) => <option key={p.id} value={p.id}>{p.code}{p.name ? ` — ${p.name}` : ""}</option>)}
                          </select>
                          <button
                            onClick={() => assignPen(t.id)}
                            disabled={!pendingPens[t.id]}
                            className="min-h-9 app-button-primary disabled:opacity-40"
                          >
                            Assign
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "records" && batch && (
            <BatchRecordsTab batchId={batch.id} options={options} />
          )}

          {tab === "ledger" && batch && (
            <BatchLedgerTab batchId={batch.id} options={options} />
          )}
        </>
      )}
    </>
  );
}

// ─── Batch Ledger Tab ─────────────────────────────────────────────────────────
// The day-by-day / week-by-week opening→closing running record the farm keeps
// in its Excel "Room" sheets, rebuilt from the discrete records the system
// stores. Scope = whole batch, one house, or one pen.

type LedgerDayRow = {
  date: string; ageWeeks: number; opening: number; mortality: number; culls: number;
  transferIn: number; transferOut: number; adjustment: number; closing: number;
  cumulativeDeaths: number; cumulativeMortalityPct: number; eggs: number;
  layPct: number | null; feedKg: number; feedBags: number; feedPerBirdG: number | null;
  medications: string[]; weightKg: number | null;
};
// A weekly row; a monthly row (4 weeks = 1 month) is the same shape plus month/fromWeek/toWeek.
type LedgerWeekRow = {
  week: number; fromDate: string; toDate: string; opening: number; mortality: number;
  culls: number; transferIn: number; transferOut: number; adjustment: number; closing: number;
  cumulativeDeaths: number; cumulativeMortalityPct: number; eggs: number; avgLayPct: number | null;
  feedKg: number; feedBags: number; feedPerBirdG: number | null; medications: string[];
  actualWeightKg: number | null; targetWeightKg: number | null;
  month?: number; fromWeek?: number; toWeek?: number;
};
type LedgerGranularity = "daily" | "weekly" | "monthly";
type LedgerResponse = {
  scope: "batch" | "house" | "pen";
  scopeId: string | null;
  scopeLabel: string;
  opening: number;
  granularity: LedgerGranularity;
  rows: LedgerDayRow[] | LedgerWeekRow[];
};

const n0 = (v: number) => v.toLocaleString("en-GH", { maximumFractionDigits: 0 });
const transferCell = (row: { transferIn: number; transferOut: number; adjustment: number }) => {
  const net = row.transferIn - row.transferOut + row.adjustment;
  if (net === 0) return "";
  return net > 0 ? `+${n0(net)}` : n0(net);
};

// Actual weight against the breed target. Needs both figures; negative = under target.
function weightVariance(actual: number | null | undefined, target: number | null | undefined) {
  if (actual == null || target == null || target === 0) return null;
  const kg = Math.round((actual - target) * 1000) / 1000;
  return { kg, pct: Math.round((kg / target) * 1000) / 10 };
}

function VarianceCell({ variance, suffix }: { variance: number | undefined; suffix: string }) {
  if (variance === undefined) return <td />;
  const tone = variance < 0 ? "text-red-600" : variance > 0 ? "text-emerald-700" : "text-ink/50";
  return <td className={`text-right ${tone}`}>{variance > 0 ? "+" : ""}{variance}{suffix}</td>;
}

// Treatments running in the period. Truncated to keep rows one line tall; the full list is in the tooltip.
function MedicationCell({ meds }: { meds: string[] }) {
  const text = (meds ?? []).join(", ");
  return (
    <td className="max-w-[14rem] truncate text-left text-[11px]" title={text || undefined}>
      {text}
    </td>
  );
}

function BatchLedgerTab({ batchId, options }: { batchId: string; options: PoultryOptions }) {
  const [scope, setScope] = useState<"batch" | "house" | "pen">("batch");
  const [scopeId, setScopeId] = useState("");
  const [granularity, setGranularity] = useState<LedgerGranularity>("weekly");
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const houses = useMemo(() => housesForBatch(options, batchId), [options, batchId]);
  const pens = useMemo(
    () => (scope === "pen" && scopeId ? [] : pensForBatch(options, batchId, scope === "house" ? scopeId : undefined)),
    [options, batchId, scope, scopeId],
  );
  const pensForPicker = useMemo(() => pensForBatch(options, batchId), [options, batchId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ granularity });
    if (scope !== "batch" && scopeId) { params.set("scope", scope); params.set("scopeId", scopeId); }
    apiFetch<ApiEnvelope<LedgerResponse>>(`/poultry/batches/${batchId}/ledger?${params}`)
      .then((r) => { if (!cancelled) setData(r.data ?? null); })
      .catch((err: any) => { if (!cancelled) setError(err?.message ?? "Failed to load the ledger."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [batchId, scope, scopeId, granularity]);

  // Derive the table shape from the LOADED data, not the toggle — while a
  // granularity switch is refetching, `data` still holds the previous shape's
  // rows (weekly rows have no `date`), and rendering them with the other
  // renderer throws. Only show rows once the response matches the toggle.
  const inSync = !!data && data.granularity === granularity && (scope === "batch" || data.scopeId === scopeId);
  const rows = inSync ? data!.rows : [];
  const weekly = data?.granularity === "weekly";
  const monthly = data?.granularity === "monthly";
  const grouped = weekly || monthly; // weekly and monthly rows share one shape

  function downloadCsv() {
    if (!inSync || rows.length === 0) return;
    const scopeSlug = (data!.scopeLabel || "batch").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
    const name = `ledger-${scopeSlug}-${data!.granularity}-${new Date().toISOString().slice(0, 10)}.csv`;
    const cols = grouped
      ? [
          monthly ? { key: "month", label: "Month" } : { key: "week", label: "Week" },
          ...(monthly ? [{ key: "fromWeek", label: "From week" }, { key: "toWeek", label: "To week" }] : []),
          { key: "fromDate", label: "From" }, { key: "toDate", label: "To" },
          { key: "opening", label: "Opening" }, { key: "mortality", label: "Mortality", align: "right" }, { key: "culls", label: "Culls", align: "right" },
          { key: "transferIn", label: "Transfer In" }, { key: "transferOut", label: "Transfer Out" }, { key: "adjustment", label: "Recount Adj" },
          { key: "closing", label: "Closing", align: "right" }, { key: "cumulativeDeaths", label: "Cum Deaths", align: "right" }, { key: "cumulativeMortalityPct", label: "Cum Mortality %", align: "right" },
          { key: "eggs", label: "Eggs", align: "right" }, { key: "avgLayPct", label: "Avg Lay %", align: "right" }, { key: "feedKg", label: "Feed kg", align: "right" }, { key: "feedBags", label: "Feed bags" },
          { key: "feedPerBirdG", label: "Feed g/bird/day" }, { key: "medications", label: "Medication" },
          { key: "actualWeightKg", label: "Actual WT (kg)", align: "right" }, { key: "targetWeightKg", label: "Target WT (kg)", align: "right" },
          { key: "varianceKg", label: "Variance (kg)", align: "right" }, { key: "variancePct", label: "Variance %", align: "right" },
        ]
      : [
          { key: "date", label: "Date" }, { key: "ageWeeks", label: "Age (wk)" },
          { key: "opening", label: "Opening" }, { key: "mortality", label: "Mortality", align: "right" }, { key: "culls", label: "Culls", align: "right" },
          { key: "transferIn", label: "Transfer In" }, { key: "transferOut", label: "Transfer Out" }, { key: "adjustment", label: "Recount Adj" },
          { key: "closing", label: "Closing", align: "right" }, { key: "cumulativeDeaths", label: "Cum Deaths", align: "right" }, { key: "cumulativeMortalityPct", label: "Cum Mortality %", align: "right" },
          { key: "eggs", label: "Eggs", align: "right" }, { key: "layPct", label: "Lay %", align: "right" }, { key: "feedKg", label: "Feed kg", align: "right" }, { key: "feedBags", label: "Feed bags" },
          { key: "feedPerBirdG", label: "Feed g/bird/day" }, { key: "medications", label: "Medication" },
          { key: "weightKg", label: "Weight (kg)", align: "right" },
        ];
    // Medication is a list in the data; flatten it to one cell for the CSV.
    const csvRows = (rows as Array<Record<string, unknown>>).map((r) => {
      const v = grouped ? weightVariance(r.actualWeightKg as number | null, r.targetWeightKg as number | null) : null;
      return {
        ...r,
        medications: Array.isArray(r.medications) ? (r.medications as string[]).join("; ") : "",
        varianceKg: v?.kg ?? "",
        variancePct: v?.pct ?? "",
      };
    });
    downloadRowsAsCsv(name, cols, csvRows);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs">
          <span className="mb-0.5 block text-[10px] font-semibold uppercase text-ink/50">Scope</span>
          <select
            className="rounded border border-line bg-white px-2 py-1 text-xs"
            value={scope === "batch" ? "batch" : `${scope}:${scopeId}`}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "batch") { setScope("batch"); setScopeId(""); return; }
              const [s, id] = v.split(":");
              setScope(s as "house" | "pen");
              setScopeId(id);
            }}
          >
            <option value="batch">Whole batch</option>
            {houses.length > 0 && (
              <optgroup label="Houses">
                {houses.map((h) => <option key={h.id} value={`house:${h.id}`}>{h.code}{h.name ? ` — ${h.name}` : ""}</option>)}
              </optgroup>
            )}
            {pensForPicker.length > 0 && (
              <optgroup label="Pens">
                {pensForPicker.map((p) => <option key={p.id} value={`pen:${p.id}`}>{p.code}{p.name ? ` — ${p.name}` : ""}</option>)}
              </optgroup>
            )}
          </select>
        </label>

        <div className="flex rounded border border-line text-xs">
          {(["daily", "weekly", "monthly"] as const).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGranularity(g)}
              className={`px-3 py-1 capitalize ${granularity === g ? "bg-brand text-white" : "text-ink/60 hover:bg-field"}`}
            >
              {g}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={downloadCsv}
          disabled={!inSync || rows.length === 0}
          className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1 text-xs font-semibold text-ink/70 hover:bg-field disabled:opacity-40"
        >
          <Download className="h-3.5 w-3.5" /> CSV
        </button>

        {data && <span className="text-xs text-ink/50">{data.scopeLabel} · opened with {n0(data.opening)} birds</span>}
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
      )}
      {(loading || !inSync) && !error && <p className="text-xs text-ink/50">Rebuilding the ledger…</p>}

      {inSync && rows.length > 0 && (
        <div className="max-h-[70vh] overflow-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="[&>th]:sticky [&>th]:top-0 [&>th]:z-10 [&>th]:bg-field [&>th]:shadow-[0_1px_0_0_rgba(0,0,0,0.08)] [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-semibold [&>th]:uppercase [&>th]:text-[10px] [&>th]:text-ink/60">
                <th>{monthly ? "Month" : weekly ? "Week" : "Date"}</th>
                {!grouped && <th>Wk</th>}
                <th className="text-right">Opening</th>
                <th className="text-right">Mort</th>
                <th className="text-right">Cull</th>
                <th className="text-right">Transf</th>
                <th className="text-right">Closing</th>
                <th className="text-right">Cum †</th>
                <th className="text-right">% Cum †</th>
                <th className="text-right">Eggs</th>
                <th className="text-right">Lay %</th>
                <th className="text-right">Feed kg</th>
                <th className="text-right">Feed bags</th>
                <th className="text-right" title="Grams of feed per live bird per day">Feed g/bird/day</th>
                <th>Medication</th>
                <th className="text-right">Actual WT</th>
                {grouped && <th className="text-right">Target WT</th>}
                {grouped && <th className="text-right" title="Actual weight minus target weight">Var kg</th>}
                {grouped && <th className="text-right" title="Variance as a percentage of the target weight">Var %</th>}
              </tr>
            </thead>
            <tbody>
              {grouped
                ? (rows as LedgerWeekRow[]).map((r) => (
                    <tr key={monthly ? `m${r.month}` : r.week} className="border-t border-line [&>td]:px-2 [&>td]:py-1.5">
                      <td className="whitespace-nowrap">
                        {monthly ? (
                          <>Month {r.month} <span className="text-ink/40">· Wk {r.fromWeek}–{r.toWeek}</span></>
                        ) : (
                          <>Wk {r.week}</>
                        )}
                      </td>
                      <td className="text-right">{n0(r.opening)}</td>
                      <td className="text-right">{r.mortality || ""}</td>
                      <td className="text-right">{r.culls || ""}</td>
                      <td className="text-right">{transferCell(r)}</td>
                      <td className="text-right font-semibold">{n0(r.closing)}</td>
                      <td className="text-right">{r.cumulativeDeaths || ""}</td>
                      <td className="text-right">{r.cumulativeMortalityPct ? `${r.cumulativeMortalityPct}%` : ""}</td>
                      <td className="text-right">{r.eggs || ""}</td>
                      <td className="text-right">{r.avgLayPct != null ? `${r.avgLayPct}%` : ""}</td>
                      <td className="text-right">{r.feedKg || ""}</td>
                      <td className="text-right">{r.feedBags || ""}</td>
                      <td className="text-right">{r.feedPerBirdG != null ? r.feedPerBirdG : ""}</td>
                      <MedicationCell meds={r.medications} />
                      <td className="text-right">{r.actualWeightKg != null ? r.actualWeightKg : ""}</td>
                      <td className="text-right text-ink/50">{r.targetWeightKg != null ? r.targetWeightKg : ""}</td>
                      <VarianceCell variance={weightVariance(r.actualWeightKg, r.targetWeightKg)?.kg} suffix="" />
                      <VarianceCell variance={weightVariance(r.actualWeightKg, r.targetWeightKg)?.pct} suffix="%" />
                    </tr>
                  ))
                : (rows as LedgerDayRow[]).map((r) => {
                    const quiet = !r.mortality && !r.culls && !r.transferIn && !r.transferOut && !r.adjustment && !r.eggs && !r.feedKg && !r.medications?.length && r.weightKg == null;
                    return (
                      <tr key={r.date} className={`border-t border-line [&>td]:px-2 [&>td]:py-1 ${quiet ? "text-ink/40" : ""}`}>
                        <td>{r.date?.slice(5) ?? ""}</td>
                        <td className="text-right text-ink/40">{r.ageWeeks}</td>
                        <td className="text-right">{n0(r.opening)}</td>
                        <td className="text-right">{r.mortality || ""}</td>
                        <td className="text-right">{r.culls || ""}</td>
                        <td className="text-right">{transferCell(r)}</td>
                        <td className="text-right font-semibold">{n0(r.closing)}</td>
                        <td className="text-right">{r.cumulativeDeaths || ""}</td>
                        <td className="text-right">{r.cumulativeMortalityPct ? `${r.cumulativeMortalityPct}%` : ""}</td>
                        <td className="text-right">{r.eggs || ""}</td>
                        <td className="text-right">{r.layPct != null ? `${r.layPct}%` : ""}</td>
                        <td className="text-right">{r.feedKg || ""}</td>
                        <td className="text-right">{r.feedBags || ""}</td>
                        <td className="text-right">{r.feedPerBirdG != null ? r.feedPerBirdG : ""}</td>
                        <MedicationCell meds={r.medications} />
                        <td className="text-right">{r.weightKg != null ? r.weightKg : ""}</td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>
        </div>
      )}
      {inSync && rows.length === 0 && !loading && <p className="text-xs text-ink/50">Nothing to show for this scope yet.</p>}
      <p className="text-[10px] text-ink/40">† = deaths (natural mortality). Rebuilt from the batch's records; a physical recount shows in the Transf column. Feed g/bird/day = feed used ÷ live birds (weekly and monthly use total feed ÷ total bird-days). A month = 4 weeks.</p>
    </div>
  );
}

// ─── Physical recount ────────────────────────────────────────────────────────
// A head-count of the birds in the batch / a house / a pen. The system computes
// what it expected and stores the signed difference; from then on every
// live-bird figure includes it. Mirrors the farm's Excel "Recount" remark.

function RecountCard({ batchId, options, onDone }: { batchId: string; options: PoultryOptions; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"batch" | "house" | "pen">("batch");
  const [scopeId, setScopeId] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [counted, setCounted] = useState("");
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const houses = useMemo(() => housesForBatch(options, batchId), [options, batchId]);
  const pens = useMemo(() => pensForBatch(options, batchId), [options, batchId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!counted) return;
    setBusy(true);
    setMsg("");
    try {
      const body: Record<string, unknown> = { flockBatchId: batchId, recordDate: date, countedTotal: Number(counted), reason: reason || undefined };
      if (scope === "house" && scopeId) body.poultryHouseId = scopeId;
      if (scope === "pen" && scopeId) body.penId = scopeId;
      const res = await apiFetch<{ data: { delta: number; expectedTotal: number } }>("/poultry/count-adjustments", { method: "POST", body: JSON.stringify(body) });
      const d = res.data.delta;
      setMsg(`Recorded. System expected ${res.data.expectedTotal.toLocaleString()}, you counted ${Number(counted).toLocaleString()} — ${d > 0 ? `+${d}` : d}.`);
      setCounted(""); setReason("");
      onDone();
    } catch (err: any) {
      setMsg(err?.message ?? "Failed to record the recount.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-md border border-line bg-white p-4 shadow-panel">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Physical recount</h3>
        <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => setOpen((v) => !v)}>
          {open ? "Cancel" : "Record a count"}
        </button>
      </div>
      {msg && <p className="mt-2 text-sm text-ink/70">{msg}</p>}
      {open && (
        <form onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-xs">
            <span className="mb-0.5 block text-[10px] font-semibold uppercase text-ink/50">Scope</span>
            <select
              className={inputClass}
              value={scope === "batch" ? "batch" : `${scope}:${scopeId}`}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "batch") { setScope("batch"); setScopeId(""); return; }
                const [s, id] = v.split(":");
                setScope(s as "house" | "pen");
                setScopeId(id);
              }}
            >
              <option value="batch">Whole batch</option>
              {houses.length > 0 && <optgroup label="Houses">{houses.map((h) => <option key={h.id} value={`house:${h.id}`}>{h.code}{h.name ? ` — ${h.name}` : ""}</option>)}</optgroup>}
              {pens.length > 0 && <optgroup label="Pens">{pens.map((p) => <option key={p.id} value={`pen:${p.id}`}>{p.code}{p.name ? ` — ${p.name}` : ""}</option>)}</optgroup>}
            </select>
          </label>
          <label className="text-xs">
            <span className="mb-0.5 block text-[10px] font-semibold uppercase text-ink/50">Count date</span>
            <input type="date" className={inputClass} value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="text-xs">
            <span className="mb-0.5 block text-[10px] font-semibold uppercase text-ink/50">Birds counted</span>
            <input type="number" min="0" className={inputClass} value={counted} onChange={(e) => setCounted(e.target.value)} required placeholder="e.g. 1002" />
          </label>
          <label className="text-xs">
            <span className="mb-0.5 block text-[10px] font-semibold uppercase text-ink/50">Reason (optional)</span>
            <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. quarterly recount" />
          </label>
          <div className="sm:col-span-2">
            <button type="submit" disabled={busy} className="min-h-11 app-button-primary disabled:opacity-50">
              {busy ? "Saving…" : "Save recount"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ─── Batch Records Tab ────────────────────────────────────────────────────────

const BATCH_RECORD_TYPES: Array<{ type: string; label: string; cols: string[]; endpoint: string }> = [
  { type: "daily",        label: "Daily Records",      cols: ["recordDate", "openingBirdCount", "mortalityCount", "culledCount", "feedConsumedKg", "totalEggs", "notes"], endpoint: "/poultry/daily-records" },
  { type: "mortality",    label: "Mortality",          cols: ["recordDate", "birdCount", "reason"],                                           endpoint: "/poultry/mortality-records" },
  { type: "feed",         label: "Feed Consumption",   cols: ["recordDate", "quantityKg", "costAmount"],                                      endpoint: "/poultry/feed-consumption-records" },
  { type: "eggs",         label: "Egg Production",     cols: ["recordDate", "goodEggs", "crackedEggs", "dirtyEggs", "brokenEggs", "rejectedEggs"], endpoint: "/poultry/egg-production-records" },
  { type: "weights",      label: "Bird Weights",       cols: ["recordDate", "sampleSize", "averageWeightKg"],                                 endpoint: "/poultry/bird-weight-records" },
  { type: "medications",  label: "Medications",        cols: ["startDate", "medicationName", "dosage", "route"],                              endpoint: "/poultry/medication-records" },
  { type: "vaccinations", label: "Vaccinations",       cols: ["vaccinationDate", "vaccineName", "dose"],                                      endpoint: "/poultry/vaccination-records" },
  { type: "health",       label: "Health Observations",cols: ["observationDate", "severity", "observation"],                                  endpoint: "/poultry/health-observations" },
  { type: "costs",        label: "Costs",              cols: ["costDate", "costType", "amount", "description"],                               endpoint: "/poultry/costs" },
];

function BatchRecordSection({ batchId, type, label, cols, endpoint, options }: { batchId: string; type: string; label: string; cols: string[]; endpoint: string; options: PoultryOptions }) {
  const { profile } = useAuth();
  const canManage = !!profile;
  // Poultry consumes finished feed only — never raw ingredients or eggs/birds.
  const feedPickerProducts = options.feedProducts?.length ? options.feedProducts : options.products;
  const [rows, setRows] = useState<Record<string, any>[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState<Record<string, string>>({});
  // Crates is a data-entry convenience only — the real field submitted
  // ("goodEggs" for type=eggs, "totalEggs" for type=daily) is still a raw
  // piece count, unchanged. Mirrors the mobile Egg Collection screen's own
  // crate field (1 crate = 30 eggs).
  const [addCrates, setAddCrates] = useState("");
  function handleAddCratesChange(v: string, pieceField: string) {
    setAddCrates(v);
    const n = Math.max(0, Number(v) || 0);
    setAddForm((f) => ({ ...f, [pieceField]: v ? String(n * EGGS_PER_CRATE) : "" }));
  }
  const [addError, setAddError] = useState("");
  const [addWarning, setAddWarning] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [editRow, setEditRow] = useState<Record<string, any> | null>(null);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [editMsg, setEditMsg] = useState("");
  const [confirmRow, setConfirmRow] = useState<Record<string, any> | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // (2026-08-25) A batch can span more than one house/pen (multiple pen
  // allocations) — this whole section was scoped only to flockBatchId, so a
  // batch with birds in two houses showed both houses' records mixed
  // together with no way to narrow to just one. Mirrors the standalone
  // records page's own House/Pen filter.
  const [houseFilter, setHouseFilter] = useState("");
  const [penFilter, setPenFilter] = useState("");
  // Only the houses/pens this batch's birds are actually in (BatchPenAllocation).
  const housesWithPens = useMemo(() => housesForBatch(options, batchId), [options, batchId]);
  const pensInHouse = useMemo(() => {
    if (!houseFilter) return [];
    return pensForBatch(options, batchId, houseFilter);
  }, [options, batchId, houseFilter]);

  // (2026-08-27) Same out-of-order-response race as the standalone records
  // page's load(): changing houseFilter/penFilter quickly can let an older
  // request's response land after a newer one and silently overwrite it.
  const latestRequestKeyRef = useRef<string | null>(null);

  async function load() {
    setLoading(true);
    setLoadError("");
    const params = new URLSearchParams({ flockBatchId: batchId, take: "200" });
    if (houseFilter) params.set("poultryHouseId", houseFilter);
    if (penFilter) params.set("penId", penFilter);
    const queryKey = `${type}|${params}`;
    latestRequestKeyRef.current = queryKey;
    try {
      const res = await apiFetch<{ data: Record<string, any>[]; meta: any }>(`/poultry/records/${type}?${params}`);
      if (latestRequestKeyRef.current !== queryKey) return;
      if (Array.isArray(res.data)) setRows(res.data);
    } catch (err: any) {
      if (latestRequestKeyRef.current !== queryKey) return;
      setLoadError(err?.message ?? "Failed to load records.");
    } finally {
      if (latestRequestKeyRef.current === queryKey) setLoading(false);
    }
  }

  function toggle() {
    if (!open && rows.length === 0) load();
    setOpen((o) => !o);
  }

  useEffect(() => {
    if (open) load();
  }, [houseFilter, penFilter]);

  function openAdd() {
    const today = new Date().toISOString().slice(0, 10);
    const defaults: Record<string, string> = { recordDate: today, startDate: today, vaccinationDate: today, observationDate: today, costDate: today };
    for (const f of recordFields(type)) {
      if (f.defaultValue !== undefined) defaults[f.name] = String(f.defaultValue);
      else if (f.kind === "select" && f.options?.length) defaults[f.name] = f.options[0];
    }
    // If the list is currently narrowed to a house/pen, a new record
    // belongs to that same house/pen — otherwise it would land on the
    // batch's default house and vanish from the view you added it in.
    if (houseFilter) defaults.poultryHouseId = houseFilter;
    if (penFilter) defaults.penId = penFilter;
    const batchFarmId = options.batches.find((b) => b.id === batchId)?.farmId;
    if (type === "feed") {
      defaults.feedProductId = feedPickerProducts[0]?.id ?? "";
      defaults.warehouseId = defaultWarehouse("feed", batchFarmId, options);
    }
    if (type === "eggs") {
      defaults.warehouseId = defaultWarehouse("eggs", batchFarmId, options);
      // Default the egg product too — without it the record saves the count
      // but never credits the egg store.
      const eggProd = options.products.find((p) => p.sku === "EG" || /^eggs?$/i.test(p.name));
      if (eggProd) defaults.eggProductId = eggProd.id;
    }
    if (["medications", "vaccinations"].includes(type)) {
      defaults.warehouseId = defaultWarehouse("other", batchFarmId, options);
    }
    if (type === "daily") {
      defaults.feedWarehouseId = defaultWarehouse("feed", batchFarmId, options);
      defaults.eggWarehouseId = defaultWarehouse("eggs", batchFarmId, options);
      const eggProd = options.products.find((p) => p.sku === "EG" || /^eggs?$/i.test(p.name));
      if (eggProd) defaults.eggProductId = eggProd.id;
    }
    setAddForm(defaults);
    setAddCrates("");
    setAddError("");
    setAddOpen(true);
    if (!open) { load(); setOpen(true); }
  }

  async function submitAdd(event: FormEvent) {
    event.preventDefault();
    setAddLoading(true);
    setAddError("");
    setAddWarning("");
    try {
      const payload = buildRecordPayload(type, { ...addForm, flockBatchId: batchId }, options);
      const response = await apiFetch<{ warning?: string }>(endpoint, { method: "POST", body: JSON.stringify(payload) });
      if (response?.warning) setAddWarning(response.warning);
      setAddOpen(false);
      setAddForm({});
      setAddCrates("");
      await load();
    } catch (err: any) {
      setAddError(err?.message ?? "Failed to save record.");
    } finally {
      setAddLoading(false);
    }
  }

  function startEdit(row: Record<string, any>) {
    const form: Record<string, string> = {};
    for (const col of cols) form[col] = String(row[col] ?? "");
    setEditForm(form);
    setEditRow(row);
    setEditMsg("");
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editRow) return;
    setEditMsg("");
    try {
      const payload: Record<string, any> = {};
      const numericCols = ["mortalityCount", "culledCount", "feedConsumedKg", "totalEggs", "birdCount", "quantityKg", "costAmount", "goodEggs", "crackedEggs", "dirtyEggs", "brokenEggs", "rejectedEggs", "sampleSize", "averageWeightKg"];
      for (const [k, v] of Object.entries(editForm)) {
        if (cols.includes(k) && !["recordDate", "startDate", "vaccinationDate", "observationDate"].includes(k)) {
          payload[k] = numericCols.includes(k) ? Number(v) : v;
        }
      }
      await apiFetch(`/poultry/records/${type}/${editRow.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      setEditRow(null);
      await load();
    } catch (err: any) {
      setEditMsg(err?.message ?? "Failed to save correction.");
    }
  }

  async function confirmDeleteRow() {
    if (!confirmRow) return;
    setConfirmingDelete(true);
    setEditMsg("");
    try {
      await apiFetch(`/poultry/records/${type}/${confirmRow.id}`, { method: "DELETE" });
      await load();
      setConfirmRow(null);
    } catch (err: any) {
      setEditMsg(err?.message ?? "Failed to delete record.");
    } finally {
      setConfirmingDelete(false);
    }
  }

  // Daily's mortalityCount/culledCount/feedConsumedKg/totalEggs are each
  // backed by their own linked Mortality/Feed/Egg entry (see the CORRECTABLE
  // comment in PoultryService.updateRecord) — the backend silently ignores
  // corrections to them here, so showing them as editable would look like a
  // save that does nothing.
  const DAILY_LOCKED_COLS = ["mortalityCount", "culledCount", "feedConsumedKg", "totalEggs"];
  const editableCols = cols.filter((c) =>
    !["recordDate", "startDate", "vaccinationDate", "observationDate"].includes(c) &&
    !(type === "daily" && DAILY_LOCKED_COLS.includes(c))
  );

  return (
    <div className="rounded-md border border-line bg-white shadow-panel">
      <div className="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-sm font-semibold" onClick={toggle}>
        <span>{label} {rows.length > 0 && open && <span className="ml-1 text-xs font-normal text-ink/50">({rows.length})</span>}</span>
        <div className="flex items-center gap-2">
          <button type="button" onClick={(e) => { e.stopPropagation(); openAdd(); }} className="flex items-center gap-1 rounded border border-line bg-white px-2 py-0.5 text-xs font-semibold hover:bg-field">
            <Plus className="h-3 w-3" /> Add
          </button>
          {open ? <ChevronUp className="h-4 w-4 text-ink/40" /> : <ChevronDown className="h-4 w-4 text-ink/40" />}
        </div>
      </div>
      {open && (
        <div className="border-t border-line p-4">
          {housesWithPens.length > 0 && (
            <div className="mb-3 flex flex-wrap items-end gap-2">
              <div>
                <label className="mb-0.5 block text-[10px] text-ink/60">House</label>
                <select
                  className="rounded border border-line bg-white px-2 py-1 text-xs"
                  value={houseFilter}
                  onChange={(e) => { setHouseFilter(e.target.value); setPenFilter(""); }}
                >
                  <option value="">— all houses —</option>
                  {housesWithPens.map((h) => <option key={h.id} value={h.id}>{h.code} — {h.name}</option>)}
                </select>
              </div>
              {houseFilter && pensInHouse.length > 0 && (
                <div>
                  <label className="mb-0.5 block text-[10px] text-ink/60">Pen</label>
                  <select
                    className="rounded border border-line bg-white px-2 py-1 text-xs"
                    value={penFilter}
                    onChange={(e) => setPenFilter(e.target.value)}
                  >
                    <option value="">— all pens —</option>
                    {pensInHouse.map((p) => <option key={p.id} value={p.id}>{p.code}{p.name ? ` — ${p.name}` : ""}</option>)}
                  </select>
                </div>
              )}
            </div>
          )}
          {addOpen && (
            <form onSubmit={submitAdd} className="mb-4 rounded-md border border-green-200 bg-green-50 p-3">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-green-700">
                <Plus className="h-3 w-3" />Add {label}
                <button type="button" className="ml-auto" onClick={() => setAddOpen(false)}><X className="h-3.5 w-3.5" /></button>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {(type === "eggs" || type === "feed") && (
                  <>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">House <span className="text-red-500">*</span></label>
                      <select
                        required
                        className="w-full rounded border border-line bg-white px-2 py-1 text-xs"
                        value={addForm.poultryHouseId ?? ""}
                        onChange={(e) => setAddForm((f) => ({ ...f, poultryHouseId: e.target.value, penId: "" }))}
                      >
                        <option value="">— select house —</option>
                        {housesWithPens.map((h) => <option key={h.id} value={h.id}>{h.code}{h.name ? ` — ${h.name}` : ""}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Pen <span className="text-red-500">*</span></label>
                      <select
                        required
                        className="w-full rounded border border-line bg-white px-2 py-1 text-xs"
                        value={addForm.penId ?? ""}
                        onChange={(e) => setAddForm((f) => ({ ...f, penId: e.target.value }))}
                        disabled={!addForm.poultryHouseId}
                      >
                        <option value="">{addForm.poultryHouseId ? "— select pen —" : "— pick a house first —"}</option>
                        {pensForBatch(options, batchId, addForm.poultryHouseId || undefined).map((p) => (
                          <option key={p.id} value={p.id}>{p.code}{p.name ? ` — ${p.name}` : ""}</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}
                {type === "feed" && (
                  <>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Feed product</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.feedProductId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, feedProductId: e.target.value }))}>
                        <option value="">— none —</option>
                        {feedPickerProducts.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Warehouse</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.warehouseId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, warehouseId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                      </select>
                    </div>
                  </>
                )}
                {type === "mortality" && (
                  <div>
                    <label className="mb-0.5 block text-[10px] text-ink/60">Reason</label>
                    <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.isCulling ?? "false"} onChange={(e) => setAddForm((f) => ({ ...f, isCulling: e.target.value }))}>
                      <option value="false">Death</option>
                      <option value="true">Deliberate cull</option>
                    </select>
                  </div>
                )}
                {type === "eggs" && (
                  <>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">{`Crates collected (1 crate = ${EGGS_PER_CRATE} eggs, optional)`}</label>
                      <input type="number" min="0" step="1" className="w-full rounded border border-line bg-white px-2 py-1 text-xs" placeholder="e.g. 140" value={addCrates} onChange={(e) => handleAddCratesChange(e.target.value, "goodEggs")} />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Egg product (good eggs → stock)</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.eggProductId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, eggProductId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Seconds product (cracked/dirty → stock)</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.secondsProductId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, secondsProductId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Warehouse</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.warehouseId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, warehouseId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                      </select>
                    </div>
                  </>
                )}
                {type === "daily" && (
                  <>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">{`Crates of eggs collected (1 crate = ${EGGS_PER_CRATE} eggs, optional)`}</label>
                      <input type="number" min="0" step="1" className="w-full rounded border border-line bg-white px-2 py-1 text-xs" placeholder="e.g. 140" value={addCrates} onChange={(e) => handleAddCratesChange(e.target.value, "totalEggs")} />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Feed product (optional — deducts stock)</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.feedProductId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, feedProductId: e.target.value }))}>
                        <option value="">— none —</option>
                        {feedPickerProducts.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Feed warehouse</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.feedWarehouseId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, feedWarehouseId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Egg product (optional — credits stock)</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.eggProductId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, eggProductId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Egg warehouse</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.eggWarehouseId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, eggWarehouseId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                      </select>
                    </div>
                  </>
                )}
                {(type === "medications" || type === "vaccinations") && (
                  <>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">{type === "medications" ? "Medicine product (deducts stock)" : "Vaccine product (deducts stock)"}</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={(type === "medications" ? addForm.medicineProductId : addForm.vaccineProductId) ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, [type === "medications" ? "medicineProductId" : "vaccineProductId"]: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Warehouse</label>
                      <select className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.warehouseId ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, warehouseId: e.target.value }))}>
                        <option value="">— none —</option>
                        {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-ink/60">Quantity used</label>
                      <input type="number" min="0" step="0.001" className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm.quantityUsed ?? ""} onChange={(e) => setAddForm((f) => ({ ...f, quantityUsed: e.target.value }))} />
                    </div>
                  </>
                )}
                {recordFields(type).map((f) => (
                  <div key={f.name}>
                    <label className="mb-0.5 block text-[10px] text-ink/60">{f.label}</label>
                    {f.kind === "select" ? (
                      <select name={f.name} className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={addForm[f.name] ?? f.defaultValue ?? ""} onChange={(e) => setAddForm((prev) => ({ ...prev, [f.name]: e.target.value }))}>
                        {f.options?.map((o) => <option key={o}>{o}</option>)}
                      </select>
                    ) : (
                      <input name={f.name} className="w-full rounded border border-line bg-white px-2 py-1 text-xs" type={f.kind} value={addForm[f.name] ?? f.defaultValue ?? ""} onChange={(e) => setAddForm((prev) => ({ ...prev, [f.name]: e.target.value }))} required={f.required} />
                    )}
                  </div>
                ))}
              </div>
              {addError && <p className="mt-2 text-xs text-red-600">{addError}</p>}
              <button type="submit" disabled={addLoading} className="mt-2 rounded bg-brand px-3 py-1 text-xs font-semibold text-white disabled:opacity-50">
                {addLoading ? "Saving…" : "Save record"}
              </button>
            </form>
          )}
          {addWarning && (
            <div className="mb-3 flex items-start justify-between gap-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <span>{addWarning}</span>
              <button type="button" className="shrink-0 text-amber-600 hover:text-amber-800" onClick={() => setAddWarning("")}><X className="h-3.5 w-3.5" /></button>
            </div>
          )}
          {loading && <p className="text-xs text-ink/50">Loading…</p>}
          {!loading && loadError && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              <span>{loadError}</span>
              <button type="button" className="shrink-0 rounded border border-red-300 bg-white px-2 py-0.5 font-semibold hover:bg-red-100" onClick={load}>Retry</button>
            </div>
          )}
          {!loading && !loadError && rows.length === 0 && !addOpen && <p className="text-xs text-ink/50">No records yet.</p>}
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-field">
                  <tr>
                    {cols.map((c) => <th key={c} className="px-2 py-1.5 font-semibold text-ink/60 uppercase text-[10px]">{EGG_PIECE_COLUMN_LABELS[c] ?? c.replace(/([A-Z])/g, " $1")}</th>)}
                    <th className="px-2 py-1.5 w-16"></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} className="border-t border-line">
                      {cols.map((c) => <td key={c} className="px-2 py-1.5">{formatCell(c, row[c])}</td>)}
                      <td className="px-2 py-1.5">
                        <div className="flex gap-1">
                          <button type="button" title="Correct record" onClick={() => startEdit(row)} className="rounded p-1 text-ink/40 hover:bg-brand/10 hover:text-brand">
                            <Pencil className="h-3 w-3" />
                          </button>
                          {canManage && (
                            <button type="button" title="Delete record" onClick={() => setConfirmRow(row)} className="rounded p-1 text-ink/40 hover:bg-red-50 hover:text-red-600">
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {editRow && (
            <form onSubmit={saveEdit} className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-amber-700">
                <Pencil className="h-3 w-3" />Correct record
                <button type="button" className="ml-auto" onClick={() => setEditRow(null)}><X className="h-3.5 w-3.5" /></button>
              </div>
              {type === "daily" && (
                <p className="mb-2 text-[11px] text-amber-800">
                  Mortality, culled, feed, and egg numbers can't be corrected here — each is tracked by its own linked
                  entry (tagged "Daily record") on the Mortality, Feed, or Egg Production screen. Correct it there instead.
                </p>
              )}
              <div className="grid gap-2 sm:grid-cols-3">
                {editableCols.map((col) => (
                  <div key={col}>
                    <label className="mb-0.5 block text-[10px] text-ink/60">{col.replace(/([A-Z])/g, " $1")}</label>
                    <input className="w-full rounded border border-line bg-white px-2 py-1 text-xs" value={editForm[col] ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, [col]: e.target.value }))} />
                  </div>
                ))}
              </div>
              {editMsg && <p className="mt-2 text-xs text-red-600">{editMsg}</p>}
              <button type="submit" className="mt-2 rounded bg-brand px-3 py-1 text-xs font-semibold text-white">Save correction</button>
            </form>
          )}
        </div>
      )}
      <ConfirmModal
        open={!!confirmRow}
        onClose={() => setConfirmRow(null)}
        onConfirm={confirmDeleteRow}
        title="Delete record?"
        message="Delete this record? This cannot be undone."
        confirmLabel="Delete"
        variant="danger"
        loading={confirmingDelete}
      />
    </div>
  );
}

function BatchRecordsTab({ batchId, options }: { batchId: string; options: PoultryOptions }) {
  return (
    <div className="space-y-3">
      {BATCH_RECORD_TYPES.map(({ type, label, cols, endpoint }) => (
        // (2026-08-24) key was just `type` — navigating from one batch's detail
        // page to another's (client-side, no full page reload) reused the same
        // BatchRecordSection instance instead of remounting it. Its `rows` state
        // from the PREVIOUS batch stuck around, and toggle()'s own "only fetch
        // if rows is still empty" guard then actively prevented it from ever
        // re-fetching — so a section already expanded on batch A kept silently
        // showing batch A's records while the page displayed batch B. Keying on
        // batchId too forces a full remount (fresh rows/open/forms state) on
        // every batch switch.
        <BatchRecordSection key={`${batchId}-${type}`} batchId={batchId} type={type} label={label} cols={cols} endpoint={endpoint} options={options} />
      ))}
    </div>
  );
}

// ─── Records ──────────────────────────────────────────────────────────────────

function makeFormDefaults(type: string): Record<string, string> {
  const base: Record<string, string> = { flockBatchId: "", poultryHouseId: "", penId: "", recordDate: new Date().toISOString().slice(0, 10) };
  for (const field of recordFields(type)) {
    if (field.defaultValue !== undefined) {
      base[field.name] = field.defaultValue;
    } else if (field.kind === "select" && field.options?.length) {
      base[field.name] = field.options[0];
    }
  }
  return base;
}

export function PoultryRecordPage({ title, type, endpoint, health = false }: { title: string; type: string; endpoint: string; health?: boolean }) {
  const { profile } = useAuth();
  const canManage = !!profile;
  const { options, optionsError, optionsLoading, refreshOptions } = usePoultryOptions();
  const recordCacheKey = `jokas_records_${type}`;
  const [rows, setRows] = useState<Record<string, any>[]>(() => {
    const ep = `/poultry/records/${type}?take=200`;
    const cached = getCachedFirst<{ data: Record<string, any>[] }>(ep);
    if (Array.isArray(cached?.data) && cached.data.length > 0) return cached.data;
    try {
      const stored = JSON.parse(sessionStorage.getItem(recordCacheKey) ?? "null");
      if (Array.isArray(stored) && stored.length > 0) return stored;
    } catch { /* noop */ }
    return [];
  });
  const [form, setForm] = useState<Record<string, string>>(() => makeFormDefaults(type));
  // Deep-link from the dashboard "Log today" button — preselect the batch.
  useEffect(() => {
    if (type !== "daily" || typeof window === "undefined") return;
    const b = new URLSearchParams(window.location.search).get("batch");
    if (b) setForm((f) => (f.flockBatchId ? f : { ...f, flockBatchId: b }));
  }, [type]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState("");
  const [submitWarning, setSubmitWarning] = useState("");
  const [saving, setSaving] = useState(false);
  const [recordsLoading, setRecordsLoading] = useState(rows.length === 0);
  const [recordsError, setRecordsError] = useState("");
  const [confirmRow, setConfirmRow] = useState<Record<string, any> | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const { approveOne, approveAll, busy: approving, msg: approveMsg, setMsg: setApproveMsg } = useApprove(type, () => loadRecords());
  const pendingCount = rows.filter((r) => r.status === "SUBMITTED").length;
  const recordLoadingRef = useRef(false);
  // (2026-08-25) The empty-result guard below exists to survive a transient
  // backend hiccup (a "successful" response that comes back empty mid-outage)
  // without flashing the list to blank — see app-shell.tsx's onApiUnavailable
  // comment. But it can't tell that case apart from a real, correctly-empty
  // result for a NEWLY selected batch/house/pen that genuinely has zero
  // records — it was keeping the PREVIOUS filter's rows on screen instead,
  // making House/Pen (and even Flock batch) selection look like it silently
  // does nothing whenever the newly selected scope happens to have no
  // records yet. Tracks which query produced the rows currently on screen so
  // a changed query is always trusted, even when it comes back empty; only a
  // retry of the SAME query gets the anti-flicker protection.
  const lastLoadedQueryRef = useRef<string | null>(null);
  // (2026-08-27) load() is async and re-fires on every filter change; if the
  // user picks a new batch/house/pen quickly, an earlier request can still
  // be in flight when a later one starts. Without tracking which request is
  // the newest, an older response resolving AFTER a newer one would
  // overwrite the correct, just-shown data with stale (or empty) data —
  // "records disappearing" whenever filters were changed faster than the
  // network round-trip. Only the most recently STARTED request is allowed
  // to update state; any response for a superseded request is discarded.
  const latestRequestKeyRef = useRef<string | null>(null);

  async function load() {
    const params = new URLSearchParams({ take: "200" });
    if (form.flockBatchId) params.set("flockBatchId", form.flockBatchId);
    if (form.poultryHouseId) params.set("poultryHouseId", form.poultryHouseId);
    if (form.penId) params.set("penId", form.penId);
    const queryKey = `${type}|${params}`;
    latestRequestKeyRef.current = queryKey;
    const response = await apiFetch<{ data: Record<string, any>[]; meta?: any }>(`/poultry/records/${type}?${params}`);
    if (latestRequestKeyRef.current !== queryKey) return;
    const data = response.data;
    if (!Array.isArray(data)) return;
    const isSameQueryAsShown = lastLoadedQueryRef.current === queryKey;
    lastLoadedQueryRef.current = queryKey;
    setRows((prev) => data.length === 0 && prev.length > 0 && isSameQueryAsShown ? prev : data);
    if (data.length > 0) {
      try { sessionStorage.setItem(recordCacheKey, JSON.stringify(data)); } catch { /* noop */ }
    }
  }

  function loadRecords() {
    if (recordLoadingRef.current) return;
    recordLoadingRef.current = true;
    setRecordsLoading(true);
    setRecordsError("");
    load().catch((err: any) => setRecordsError(err?.message ?? "Failed to load records.")).finally(() => { recordLoadingRef.current = false; setRecordsLoading(false); });
  }

  useEffect(() => {
    loadRecords();
  }, [type, form.flockBatchId, form.poultryHouseId, form.penId]);

  // Reload records after API recovery if the table is empty (mounted during outage).
  useEffect(() => {
    function onRecovered() { if (rows.length === 0) loadRecords(); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, [rows.length]);

  // Auto-prefill opening bird count from previous day's closing count (daily records only).
  // If today's record for this batch+pen was already saved, the backend
  // returns it in full ("existing_today") — prefill every field from it, not
  // just Opening Count, so submitting here (rather than the edit-in-table
  // flow) doesn't quietly zero out mortality/culled/feed/eggs and trip the
  // "can't be reduced" guard.
  useEffect(() => {
    if (type !== "daily" || editingId || !form.flockBatchId || !form.recordDate) return;
    let cancelled = false;
    const penQuery = form.penId ? `&penId=${encodeURIComponent(form.penId)}` : "";
    apiFetch<{ data: { openingBirdCount: number; mortalityCount?: number; culledCount?: number; feedConsumedKg?: number; totalEggs?: number; notes?: string; source: string } }>(
      `/poultry/daily-records/prefill?flockBatchId=${encodeURIComponent(form.flockBatchId)}&date=${encodeURIComponent(form.recordDate)}${penQuery}`
    ).then((res) => {
      if (cancelled) return;
      const data = res?.data;
      if (data?.openingBirdCount == null) return;
      if (data.source === "existing_today") {
        setForm((prev) => ({
          ...prev,
          openingBirdCount: String(data.openingBirdCount),
          mortalityCount: String(data.mortalityCount ?? 0),
          culledCount: String(data.culledCount ?? 0),
          feedConsumedKg: String(data.feedConsumedKg ?? 0),
          totalEggs: String(data.totalEggs ?? 0),
          notes: data.notes ?? prev.notes ?? "",
        }));
      } else {
        setForm((prev) => ({ ...prev, openingBirdCount: String(data.openingBirdCount) }));
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [type, form.flockBatchId, form.recordDate, form.penId, editingId]);

  function startEdit(row: Record<string, any>) {
    const pre: Record<string, string> = { flockBatchId: row.flockBatchId ?? "", penId: row.penId ?? "", poultryHouseId: "" };
    // Restore the house filter so the pen dropdown shows the right options when editing
    if (row.penId) {
      const pen = options.pens.find((p) => p.id === row.penId);
      if (pen) pre.poultryHouseId = pen.poultryHouseId;
    }
    for (const field of recordFields(type, true)) pre[field.name] = String(row[field.name] ?? field.defaultValue ?? "");
    // "Bags" isn't a real stored field (feed records only store quantityKg)
    // — recordFields' generic row[field.name] lookup can't find it, so
    // editing a feed record left this blank instead of showing the record's
    // actual quantity. Convert back from the real value the same way the
    // create form converts forward.
    if (type === "feed" && row.quantityKg != null) pre.bags = String(Number(row.quantityKg) / 50);
    setForm(pre);
    setEditingId(row.id);
    setSubmitError("");
  }

  function cancelEdit() {
    setEditingId(null);
    // Keep the batch filter as-is (see the same reasoning in submit()) —
    // the record being edited already belonged to whichever batch was
    // selected, so there's no reason cancelling should jump the filter
    // elsewhere.
    setForm((prev) => ({ ...makeFormDefaults(type), flockBatchId: prev.flockBatchId, poultryHouseId: prev.poultryHouseId, penId: prev.penId }));
    setSubmitError("");
  }

  async function confirmDeleteRow() {
    if (!confirmRow) return;
    setConfirmingDelete(true);
    setSubmitError("");
    try {
      await apiFetch(`/poultry/records/${type}/${confirmRow.id}`, { method: "DELETE" });
      setRows((prev) => prev.filter((r) => r.id !== confirmRow.id));
      load().catch(() => undefined);
      setConfirmRow(null);
    } catch (err: any) {
      setSubmitError(err?.message ?? "Failed to delete record.");
    } finally {
      setConfirmingDelete(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSubmitError("");
    setSubmitWarning("");
    setSaving(true);
    try {
      let response: { warning?: string } | undefined;
      if (editingId) {
        const payload = buildCorrectionPayload(type, form, options);
        response = await apiFetch(`/poultry/records/${type}/${editingId}`, { method: "PATCH", body: JSON.stringify(payload) });
        setEditingId(null);
      } else {
        response = await apiFetch(endpoint, { method: "POST", body: JSON.stringify(buildRecordPayload(type, form, options)) });
      }
      if (response?.warning) setSubmitWarning(response.warning);
      // Keep the batch/house/pen selection after a successful save — entering
      // several records in a row for the same batch shouldn't require
      // re-picking it every time, and it also keeps the records list (now
      // filtered by this same field) from flipping back to "all batches"
      // and then back again on every submit.
      setForm((prev) => ({ ...makeFormDefaults(type), flockBatchId: prev.flockBatchId, poultryHouseId: prev.poultryHouseId, penId: prev.penId }));
      await load();
    } catch (err: any) {
      setSubmitError(err?.message ?? "Failed to save record.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={title} subtitle={health ? "Veterinary and health workflow entries for assigned farms." : "Operational record entry and history for assigned flock batches."} />
      {optionsError && (
        <div className="mb-4 flex items-center justify-between rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          <span>{optionsError}</span>
          <button className="ml-4 rounded border border-amber-400 px-3 py-1 text-xs font-semibold hover:bg-amber-100" onClick={refreshOptions}>Retry</button>
        </div>
      )}
      {options.batches.length === 0 && !optionsError && !optionsLoading && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          No flock batches found. <Link className="font-semibold underline" href="/poultry/batches/create">Create a batch first →</Link>
        </div>
      )}
      {editingId && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700">
          <Pencil className="h-4 w-4 shrink-0" />
          <span>Editing existing record — submit to save correction</span>
          <button type="button" className="ml-auto flex items-center gap-1 text-xs underline" onClick={cancelEdit}><X className="h-3 w-3" />Cancel</button>
        </div>
      )}
      {submitError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{submitError}</p>}
      {submitWarning && (
        <div className="mb-4 flex items-start justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          <span>{submitWarning}</span>
          <button type="button" className="shrink-0 text-amber-600 hover:text-amber-800" onClick={() => setSubmitWarning("")}><X className="h-4 w-4" /></button>
        </div>
      )}
      {recordsError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{recordsError}</p>}
      <GenericRecordForm options={options} optionsLoading={optionsLoading} form={form} setForm={setForm} submit={submit} type={type} isEditing={!!editingId} saving={saving} records={rows} endpoint={endpoint} onHouseSaved={() => { load().catch(() => undefined); }} />
      <div className="mt-6 mb-2 flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold text-ink/70">Records{rows.length ? ` (${rows.length})` : ""}</h3>
        {canManage && pendingCount > 0 && (
          <button
            type="button"
            disabled={approving}
            onClick={() => approveAll({ flockBatchId: form.flockBatchId || undefined, poultryHouseId: form.poultryHouseId || undefined, penId: form.penId || undefined })}
            className="inline-flex items-center gap-1 rounded-md border border-green-300 bg-green-50 px-2.5 py-1 text-xs font-semibold text-green-700 hover:bg-green-100 disabled:opacity-50"
          >
            <CheckCheck className="h-3.5 w-3.5" /> {approving ? "Approving…" : `Approve ${pendingCount} pending`}
          </button>
        )}
        {approveMsg && <span className="text-xs text-ink/60">{approveMsg}<button type="button" className="ml-1 underline" onClick={() => setApproveMsg("")}>dismiss</button></span>}
      </div>
      <SimpleRecordTable
        rows={rows}
        loading={recordsLoading}
        onEdit={startEdit}
        onApprove={canManage ? approveOne : undefined}
        onDelete={canManage ? setConfirmRow : undefined}
        csvFilename={`${type}-records${options.batches.find((b) => b.id === form.flockBatchId)?.code ? `-${options.batches.find((b) => b.id === form.flockBatchId)!.code}` : ""}`}
      />
      <ConfirmModal
        open={!!confirmRow}
        onClose={() => setConfirmRow(null)}
        onConfirm={confirmDeleteRow}
        title="Delete record?"
        message="Delete this record? This cannot be undone."
        confirmLabel="Delete"
        variant="danger"
        loading={confirmingDelete}
      />
    </>
  );
}

function GenericRecordForm({ options, optionsLoading = false, form, setForm, submit, type, isEditing = false, saving = false, records = [], endpoint = "", onHouseSaved }: {
  options: PoultryOptions;
  optionsLoading?: boolean;
  form: Record<string, string>;
  setForm: (form: Record<string, string>) => void;
  submit: (event: FormEvent<HTMLFormElement>) => void;
  type: string;
  isEditing?: boolean;
  saving?: boolean;
  records?: Record<string, any>[];
  endpoint?: string;
  onHouseSaved?: () => void;
}) {
  const fields = recordFields(type, isEditing);
  // Egg, Feed and Mortality: once a house is chosen (and Pen is left on "all pens"), every pen of that house is
  // shown as its own small form, so a whole house is recorded and saved in one go instead of pen after pen.
  const houseMode = HOUSE_ENTRY_TYPES.includes(type) && !isEditing && !!form.poultryHouseId && !form.penId;
  // Poultry consumes finished feed only — never raw ingredients or eggs/birds.
  const feedPickerProducts = options.feedProducts?.length ? options.feedProducts : options.products;
  // Crates is a data-entry convenience only — the real field submitted
  // ("goodEggs" for type=eggs, "totalEggs" for type=daily) is still a raw
  // piece count, unchanged. Mirrors the mobile Egg Collection screen's own
  // crate field (1 crate = 30 eggs).
  const [crates, setCrates] = useState("");
  function handleCratesChange(v: string, pieceField: string) {
    setCrates(v);
    const n = Math.max(0, Number(v) || 0);
    setForm({ ...form, [pieceField]: v ? String(n * EGGS_PER_CRATE) : "" });
  }

  // When a batch is picked, auto-select the store its farm actually uses for
  // this kind of record — feed → the farm's Feed Store, eggs → its Egg Store,
  // the daily record sets both. Skipped while editing an existing record so a
  // saved warehouse is never silently changed.
  const eggProductId = useMemo(
    () => options.products.find((p) => p.sku === "EG" || /^eggs?$/i.test(p.name))?.id ?? "",
    [options.products],
  );
  // A feed consumption without a product logs but never deducts stock, so
  // pre-pick one that fits the batch's bird type (Layer feed for LAYERS, etc.)
  // — the person can still change it.
  function defaultFeedProductId(birdType?: string): string {
    const re: Record<string, RegExp> = {
      LAYERS: /layer/i, BREEDERS: /breeder|layer/i,
      BROILERS: /broiler|finisher|grower/i, COCKERELS: /cockerel|grower/i, CHICKS: /chick|starter/i,
    };
    const pat = re[birdType ?? ""] ?? /layer/i;
    return (feedPickerProducts.find((p) => pat.test(p.name)) ?? feedPickerProducts[0])?.id ?? "";
  }
  function warehouseDefaultsForBatch(batchId: string): Record<string, string> {
    if (isEditing) return {};
    const batchOpt = options.batches.find((b) => b.id === batchId);
    const farmId = batchOpt?.farmId;
    if (type === "feed") return { warehouseId: defaultWarehouse("feed", farmId, options), feedProductId: defaultFeedProductId(batchOpt?.birdType) };
    // Eggs always go to the farm's egg store as the "Eggs" product — pick both
    // automatically so a collection can't be logged without crediting stock.
    if (type === "eggs") return { warehouseId: defaultWarehouse("eggs", farmId, options), eggProductId };
    if (type === "medications" || type === "vaccinations") return { warehouseId: defaultWarehouse("other", farmId, options) };
    if (type === "daily") return { feedWarehouseId: defaultWarehouse("feed", farmId, options), feedProductId: defaultFeedProductId(batchOpt?.birdType), eggWarehouseId: defaultWarehouse("eggs", farmId, options), eggProductId };
    return {};
  }

  // If the form loads with a batch already chosen (dashboard deep-link,
  // returning to a half-filled form) and no warehouse yet, fill it in.
  useEffect(() => {
    if (isEditing || !form.flockBatchId) return;
    const d = warehouseDefaultsForBatch(form.flockBatchId);
    const missing = Object.entries(d).some(([k, v]) => v && !form[k]);
    if (missing) setForm({ ...form, ...d });
  }, [form.flockBatchId, options.batches.length, options.warehouses.length, eggProductId, feedPickerProducts.length]);

  // Batch chosen → just its houses (BatchPenAllocation); otherwise every house
  // that has at least one pen.
  const housesWithPens = useMemo(() => {
    if (form.flockBatchId) return housesForBatch(options, form.flockBatchId);
    const houseIds = new Set(options.pens.map((p) => p.poultryHouseId));
    return options.houses.filter((h) => houseIds.has(h.id));
  }, [options, form.flockBatchId]);

  // The reverse: a house chosen with no batch yet narrows the batch list.
  const batchChoices = useMemo(
    () => (form.poultryHouseId && !form.flockBatchId ? batchesForHouse(options, form.poultryHouseId) : options.batches),
    [options, form.poultryHouseId, form.flockBatchId]
  );

  // Pens filtered to the selected house — and, if a batch is chosen, to that
  // batch's allocated pens. Empty until a house is chosen.
  const pensInHouse = useMemo(() => {
    if (!form.poultryHouseId) return [];
    return pensForBatch(options, form.flockBatchId, form.poultryHouseId);
  }, [options, form.flockBatchId, form.poultryHouseId]);

  return (
    <form onSubmit={houseMode ? (event) => event.preventDefault() : submit} className="mb-6 grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-4">
      <FormField label="Flock batch" hint="Also filters the records list below — leave unselected to see every batch">
        <select
          name="flockBatchId"
          className={`${inputClass} ${!optionsLoading && options.batches.length === 0 ? "border-amber-400 bg-amber-50" : ""}`}
          value={form.flockBatchId}
          onChange={(e) => setForm({ ...form, flockBatchId: e.target.value, poultryHouseId: "", penId: "", ...warehouseDefaultsForBatch(e.target.value) })}
          disabled={optionsLoading && options.batches.length === 0}
          required={!houseMode}
        >
          {optionsLoading && options.batches.length === 0
            ? <option value="">Loading batches…</option>
            : options.batches.length === 0
              ? <option value="">— No batches found — create one first —</option>
              : <>
                  <option value="">— select a batch —</option>
                  {batchChoices.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
                </>
          }
        </select>
      </FormField>

      <FormField label="House" hint="Also filters the records list below — leave unselected to see every house">
        <select
          name="poultryHouseId"
          className={inputClass}
          value={form.poultryHouseId}
          onChange={(e) => setForm({ ...form, poultryHouseId: e.target.value, penId: "" })}
        >
          <option value="">— select a house —</option>
          {housesWithPens.map((h) => <option key={h.id} value={h.id}>{h.code} — {h.name}</option>)}
        </select>
      </FormField>

      <FormField label="Pen (optional)" hint="Also filters the records list below to this pen">
        <select
          name="penId"
          className={inputClass}
          value={form.penId}
          onChange={(e) => setForm({ ...form, penId: e.target.value })}
          disabled={!form.poultryHouseId}
        >
          <option value="">{form.poultryHouseId ? "— all pens in house —" : "— select a house first —"}</option>
          {pensInHouse.map((pen) => <option key={pen.id} value={pen.id}>{pen.code}{pen.name ? ` — ${pen.name}` : ""}{pen.capacity ? ` (cap ${pen.capacity})` : ""}</option>)}
        </select>
      </FormField>

      {type === "feed" && !houseMode && (
        <>
          <FormField label="Feed product">
            <select name="feedProductId" className={inputClass} value={form.feedProductId ?? ""} onChange={(e) => setForm({ ...form, feedProductId: e.target.value })}>
              <option value="">— select product —</option>
              {feedPickerProducts.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
            </select>
          </FormField>
          <FormField label="Warehouse">
            <select name="warehouseId" className={inputClass} value={form.warehouseId ?? ""} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
              <option value="">— select warehouse —</option>
              {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
            </select>
          </FormField>
        </>
      )}

      {type === "mortality" && !houseMode && (
        <FormField label="Reason">
          <select name="isCulling" className={inputClass} value={form.isCulling ?? "false"} onChange={(e) => setForm({ ...form, isCulling: e.target.value })}>
            <option value="false">Death</option>
            <option value="true">Deliberate cull</option>
          </select>
        </FormField>
      )}

      {type === "daily" && isEditing && (
        <p className="md:col-span-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Today's mortality, culled, feed, and egg numbers can't be corrected from here — each one is tracked by its own
          linked entry (tagged "Daily record") on the Mortality, Feed, or Egg Production screen. Correct it there instead.
        </p>
      )}

      {type === "daily" && !isEditing && (
        <>
          <FormField label={`Crates of eggs collected (1 crate = ${EGGS_PER_CRATE} eggs, optional)`}>
            <input type="number" min="0" step="1" className={inputClass} placeholder="e.g. 140" value={crates} onChange={(e) => handleCratesChange(e.target.value, "totalEggs")} />
          </FormField>
          <FormField label="Feed product (optional — deducts stock)">
            <select name="feedProductId" className={inputClass} value={form.feedProductId ?? ""} onChange={(e) => setForm({ ...form, feedProductId: e.target.value })}>
              <option value="">— none —</option>
              {feedPickerProducts.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
            </select>
          </FormField>
          <FormField label="Feed warehouse">
            <select name="feedWarehouseId" className={inputClass} value={form.feedWarehouseId ?? ""} onChange={(e) => setForm({ ...form, feedWarehouseId: e.target.value })}>
              <option value="">— none —</option>
              {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
            </select>
          </FormField>
          <FormField label="Egg product (optional — credits stock)">
            <select name="eggProductId" className={inputClass} value={form.eggProductId ?? ""} onChange={(e) => setForm({ ...form, eggProductId: e.target.value })}>
              <option value="">— none —</option>
              {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
            </select>
          </FormField>
          <FormField label="Egg warehouse">
            <select name="eggWarehouseId" className={inputClass} value={form.eggWarehouseId ?? ""} onChange={(e) => setForm({ ...form, eggWarehouseId: e.target.value })}>
              <option value="">— none —</option>
              {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
            </select>
          </FormField>
        </>
      )}

      {type === "eggs" && !houseMode && (
        <>
          <FormField label={`Crates collected (1 crate = ${EGGS_PER_CRATE} eggs, optional)`}>
            <input type="number" min="0" step="1" className={inputClass} placeholder="e.g. 140" value={crates} onChange={(e) => handleCratesChange(e.target.value, "goodEggs")} />
          </FormField>
          {form.eggProductId && form.warehouseId ? (
            <>
              <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800">
                Good eggs are credited automatically to{" "}
                <strong>{options.warehouses.find((w) => w.id === form.warehouseId)?.name ?? "the egg store"}</strong>{" "}
                as <strong>{options.products.find((p) => p.id === form.eggProductId)?.name ?? "Eggs"}</strong>.
              </div>
              <FormField label="Seconds product (cracked/dirty → stock, optional)">
                <select name="secondsProductId" className={inputClass} value={form.secondsProductId ?? ""} onChange={(e) => setForm({ ...form, secondsProductId: e.target.value })}>
                  <option value="">— none —</option>
                  {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                </select>
              </FormField>
            </>
          ) : (
            <>
              <FormField label="Egg product (good eggs → stock)">
                <select name="eggProductId" className={inputClass} value={form.eggProductId ?? ""} onChange={(e) => setForm({ ...form, eggProductId: e.target.value })}>
                  <option value="">— none —</option>
                  {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
                </select>
              </FormField>
              <FormField label="Warehouse">
                <select name="warehouseId" className={inputClass} value={form.warehouseId ?? ""} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
                  <option value="">— none —</option>
                  {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                </select>
              </FormField>
            </>
          )}
        </>
      )}

      {(type === "medications" || type === "vaccinations") && (
        <>
          <FormField label={type === "medications" ? "Medicine product (deducts stock)" : "Vaccine product (deducts stock)"}>
            <select
              name={type === "medications" ? "medicineProductId" : "vaccineProductId"}
              className={inputClass}
              value={(type === "medications" ? form.medicineProductId : form.vaccineProductId) ?? ""}
              onChange={(e) => setForm({ ...form, [type === "medications" ? "medicineProductId" : "vaccineProductId"]: e.target.value })}
            >
              <option value="">— none —</option>
              {options.products.map((p) => <option key={p.id} value={p.id}>{p.sku ?? p.code} — {p.name}</option>)}
            </select>
          </FormField>
          <FormField label="Warehouse">
            <select name="warehouseId" className={inputClass} value={form.warehouseId ?? ""} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
              <option value="">— none —</option>
              {options.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
            </select>
          </FormField>
          <FormField label="Quantity used">
            <input type="number" min="0" step="0.001" name="quantityUsed" className={inputClass} value={form.quantityUsed ?? ""} onChange={(e) => setForm({ ...form, quantityUsed: e.target.value })} />
          </FormField>
        </>
      )}

      {fields.filter((field) => !houseMode || field.name === "recordDate").map((field) => (
        <FormField key={field.name} label={field.label}>
          {field.kind === "select" ? (
            <select name={field.name} className={inputClass} value={form[field.name] ?? field.defaultValue ?? ""} onChange={(e) => setForm({ ...form, [field.name]: e.target.value })}>
              {field.options?.map((option) => <option key={option}>{option}</option>)}
            </select>
          ) : (
            <input name={field.name} className={inputClass} type={field.kind} value={form[field.name] ?? field.defaultValue ?? ""} onChange={(e) => setForm({ ...form, [field.name]: e.target.value })} required={field.required} />
          )}
        </FormField>
      ))}

      {houseMode && (
        <div className="md:col-span-4">
          <HouseEntryGrid
            key={`${type}:${form.poultryHouseId}`}
            type={type as HouseEntryType}
            endpoint={endpoint}
            houseId={form.poultryHouseId}
            batchId={form.flockBatchId}
            recordDate={form.recordDate}
            options={options}
            defaultsForBatch={warehouseDefaultsForBatch}
            records={records}
            onSaved={onHouseSaved ?? (() => undefined)}
          />
        </div>
      )}
      <button
        type="submit"
        hidden={houseMode}
        disabled={saving}
        className={`min-h-11 rounded-md px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 md:col-span-4 ${isEditing ? "bg-amber-600" : "bg-brand"}`}
      >
        {saving ? "Saving…" : isEditing ? "Save correction" : "Submit record"}
      </button>
    </form>
  );
}

function recordFields(type: string, isEditing = false) {
  const date = { name: "recordDate", label: "Record date", kind: "date", required: true };
  // Editing a daily record only ever writes openingBirdCount/notes (see the
  // CORRECTABLE comment in PoultryService.updateRecord) — mortality/culled/
  // feed/eggs are each backed by their own linked Mortality/Feed/Egg entry,
  // so showing them here as editable would look like a save that silently
  // does nothing.
  if (type === "daily" && isEditing) {
    return [
      { name: "openingBirdCount", label: "Opening birds", kind: "number", defaultValue: "0" },
      { name: "notes", label: "Notes", kind: "text" }
    ];
  }
  const map: Record<string, Array<{ name: string; label: string; kind: string; required?: boolean; defaultValue?: string; options?: string[] }>> = {
    daily: [
      date,
      { name: "openingBirdCount", label: "Opening birds", kind: "number", defaultValue: "0" },
      { name: "mortalityCount", label: "Mortality today", kind: "number", defaultValue: "0" },
      { name: "culledCount", label: "Culled today", kind: "number", defaultValue: "0" },
      { name: "feedConsumedKg", label: "Feed consumed (kg)", kind: "number", defaultValue: "0" },
      // (2026-08-24) Explicitly labeled "pieces" — this is always a raw egg
      // count (same as goodEggs below), never crates, whether it was typed
      // in directly or filled in via the Crates helper above.
      { name: "totalEggs", label: "Total eggs (pieces)", kind: "number", defaultValue: "0" },
      { name: "notes", label: "Notes", kind: "text" }
    ],
    mortality: [date, { name: "birdCount", label: "Bird count", kind: "number", required: true }, { name: "reason", label: "Reason", kind: "text" }],
    feed: [date, { name: "bags", label: "Bags (50 kg each)", kind: "number", required: true }, { name: "costAmount", label: `Cost (${currencyCode()})`, kind: "number" }],
    eggs: [date, { name: "goodEggs", label: "Good (pieces)", kind: "number", defaultValue: "0" }, { name: "crackedEggs", label: "Cracked (pieces)", kind: "number", defaultValue: "0" }, { name: "dirtyEggs", label: "Dirty (pieces)", kind: "number", defaultValue: "0" }, { name: "brokenEggs", label: "Broken (pieces)", kind: "number", defaultValue: "0" }, { name: "rejectedEggs", label: "Rejected (pieces)", kind: "number", defaultValue: "0" }],
    weights: [date, { name: "sampleSize", label: "Sample size", kind: "number", required: true }, { name: "averageWeightKg", label: "Average kg", kind: "number", required: true }],
    medications: [{ name: "medicationName", label: "Medication", kind: "text", required: true }, { name: "dosage", label: "Dosage", kind: "text", required: true }, { name: "route", label: "Route", kind: "text" }, { name: "startDate", label: "Start date", kind: "date", required: true }],
    vaccinations: [{ name: "vaccineName", label: "Vaccine", kind: "text", required: true }, { name: "dose", label: "Dose", kind: "text", required: true }, { name: "vaccinationDate", label: "Date", kind: "date", required: true }],
    health: [{ name: "observationDate", label: "Date", kind: "date", required: true }, { name: "severity", label: "Severity", kind: "select", options: ["LOW", "MEDIUM", "HIGH", "CRITICAL"] }, { name: "observation", label: "Observation", kind: "text", required: true }, { name: "veterinarianName", label: "Vet", kind: "text" }],
    costs: [{ name: "costDate", label: "Date", kind: "date", required: true }, { name: "costType", label: "Type", kind: "select", options: ["CHICK_PURCHASE", "FEED", "MEDICATION", "VACCINATION", "LABOR", "UTILITIES", "MAINTENANCE", "OTHER"] }, { name: "amount", label: "Amount", kind: "number", required: true }, { name: "description", label: "Description", kind: "text" }]
  };
  return map[type] ?? [date];
}

function buildRecordPayload(type: string, form: Record<string, string>, options: PoultryOptions) {
  const merged: Record<string, string> = makeFormDefaults(type);
  Object.assign(merged, form);

  if (!merged.flockBatchId) throw new Error("Please select a flock batch before submitting.");
  const payload: Record<string, string | number | boolean | undefined> = {
    ...merged,
    flockBatchId: merged.flockBatchId,
    penId: merged.penId || undefined,
    // A batch can span several houses — send the chosen house so the record
    // is attributed to it, not silently to the batch's default house. The
    // API derives the house from the pen when one is given.
    poultryHouseId: merged.penId ? undefined : (merged.poultryHouseId || undefined)
  };
  const numericKeys = ["mortalityCount", "culledCount", "feedConsumedKg", "totalEggs", "birdCount", "quantityKg", "costAmount", "goodEggs", "crackedEggs", "dirtyEggs", "brokenEggs", "rejectedEggs", "sampleSize", "averageWeightKg", "amount", "openingBirdCount", "quantityUsed"];
  for (const key of Object.keys(payload)) {
    if (numericKeys.includes(key)) {
      payload[key] = Number(payload[key] || 0);
    }
  }
  if (type === "mortality") payload.isCulling = merged.isCulling === "true";

  // Strip recordDate for record types that use a different date field name
  const hasRecordDate = recordFields(type).some((f) => f.name === "recordDate");
  if (!hasRecordDate) payload.recordDate = undefined;

  // Feed: convert bags input → quantityKg (1 bag = 50 kg), wire warehouse and product
  if (type === "feed") {
    payload.quantityKg = Number(merged.bags || 0) * 50;
    payload.bags = undefined;
    payload.feedProductId = merged.feedProductId || undefined;
    payload.warehouseId = merged.warehouseId || undefined;
  }

  // Daily: feed/egg product+warehouse are optional stock links, same convention
  // as the dedicated Feed/Egg screens — an empty select must become undefined,
  // not an empty string (the backend's @IsOptional() @IsUUID() rejects "").
  if (type === "daily") {
    payload.feedProductId = merged.feedProductId || undefined;
    payload.feedWarehouseId = merged.feedWarehouseId || undefined;
    payload.eggProductId = merged.eggProductId || undefined;
    payload.eggWarehouseId = merged.eggWarehouseId || undefined;
  }

  return payload;
}

// Mirrors PoultryService.updateRecord's own CORRECTABLE map exactly — a
// correction is a narrow, per-type set of fields. buildRecordPayload above
// is CREATE-shaped: it always carries flockBatchId, recordDate (for types
// that use it), and product/warehouse fields for "eggs" — none of which
// UpdatePoultryRecordDto declares. The backend's ValidationPipe runs with
// forbidNonWhitelisted:true, so sending any of them on a PATCH correction
// was rejected outright ("property flockBatchId should not exist") — every
// "Correct record" save through this form failed, for every record type.
const CORRECTABLE_FIELDS: Record<string, string[]> = {
  daily: ["openingBirdCount", "notes"],
  mortality: ["birdCount", "reason", "notes"],
  feed: ["quantityKg", "costAmount", "notes"],
  eggs: ["goodEggs", "crackedEggs", "dirtyEggs", "brokenEggs", "rejectedEggs", "notes"],
  weights: ["sampleSize", "averageWeightKg", "notes"],
  medications: ["notes"],
  vaccinations: ["notes"],
  health: ["observation", "recommendation", "notes"],
  costs: ["amount", "description", "notes"]
};

function buildCorrectionPayload(type: string, form: Record<string, string>, options: PoultryOptions) {
  // Reuses buildRecordPayload's existing bags→quantityKg / numeric-coercion
  // logic rather than duplicating it, then keeps only what this type's
  // correction endpoint actually accepts.
  const full = buildRecordPayload(type, form, options);
  const allowed = CORRECTABLE_FIELDS[type] ?? [];
  const payload: Record<string, unknown> = {};
  for (const key of allowed) {
    if (full[key] !== undefined) payload[key] = full[key];
  }
  return payload;
}

const RECORD_DISPLAY_KEYS = new Set([
  "recordDate", "startDate", "costDate", "vaccinationDate", "observationDate", "transferDate",
  "mortalityCount", "culledCount", "feedConsumedKg", "totalEggs",
  "birdCount", "quantityKg", "costAmount",
  "goodEggs", "crackedEggs", "dirtyEggs", "brokenEggs", "rejectedEggs",
  "sampleSize", "averageWeightKg",
  "medicationName", "vaccineName", "severity", "observation", "amount", "costType",
  "status"
]);

// The columns shown for a record list, in the order they appear in the row.
function recordDisplayColumns(rows: Record<string, any>[]): { key: string; label: string }[] {
  return Object.keys(rows?.[0] ?? {})
    .filter((key) => RECORD_DISPLAY_KEYS.has(key))
    .map((key) => ({ key, label: EGG_PIECE_COLUMN_LABELS[key] ?? key.replace(/([A-Z])/g, " $1").trim() }));
}

function SimpleRecordTable({ rows, loading, onEdit, onDelete, onApprove, csvFilename }: { rows: Record<string, any>[]; loading?: boolean; onEdit?: (row: Record<string, any>) => void; onDelete?: (row: Record<string, any>) => void; onApprove?: (row: Record<string, any>) => void; csvFilename?: string }) {
  const keys = recordDisplayColumns(rows).map((c) => c.key);
  const columns = [
    ...keys.map((key) => ({ key, label: EGG_PIECE_COLUMN_LABELS[key] ?? key.replace(/([A-Z])/g, " $1"), render: (row: Record<string, any>) => formatCell(key, row[key], 80) })),
    ...((onEdit || onDelete || onApprove) ? [{ key: "_actions", label: "", render: (row: Record<string, any>) => (
      <div className="flex gap-1">
        {onApprove && row.status === "SUBMITTED" && (
          <button type="button" title="Approve record" onClick={() => onApprove(row)} className="rounded p-1 text-green-600/70 hover:bg-green-50 hover:text-green-700">
            <Check className="h-3.5 w-3.5" />
          </button>
        )}
        {onEdit && (
          <button type="button" title="Correct record" onClick={() => onEdit(row)} className="rounded p-1 text-ink/40 hover:bg-brand/10 hover:text-brand">
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
        {onDelete && (
          <button type="button" title="Delete record" onClick={() => onDelete(row)} className="rounded p-1 text-ink/40 hover:bg-red-50 hover:text-red-600">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    ) }] : [])
  ];
  return <DataTable rows={rows} loading={loading} empty="No records found" columns={columns} csvFilename={csvFilename} />;
}

function useApprove(type: string, reload: () => void) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function approveOne(row: Record<string, any>) {
    try { await apiFetch(`/poultry/records/${type}/${row.id}/approve`, { method: "PATCH" }); reload(); }
    catch (err: any) { setMsg(err?.message ?? "Failed to approve."); }
  }
  async function approveAll(query: Record<string, string | undefined>) {
    setBusy(true); setMsg("");
    try {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) if (v) p.set(k, v);
      const r = await apiFetch<{ data: { approved: number } }>(`/poultry/records/${type}/approve-all?${p}`, { method: "POST" });
      setMsg(`Approved ${r.data.approved} record${r.data.approved === 1 ? "" : "s"}.`);
      reload();
    } catch (err: any) { setMsg(err?.message ?? "Failed to approve."); }
    finally { setBusy(false); }
  }
  return { approveOne, approveAll, busy, msg, setMsg };
}

// ─── Transfers ────────────────────────────────────────────────────────────────

const TRANSFER_STATUSES = ["PENDING", "APPROVED", "COMPLETED", "CANCELLED"] as const;
const TRANSFERS_CACHE = "jokas_poultry_transfers";

type PenSelection = { penId: string; code: string; name?: string; selected: boolean; birdCount: string };

export function PoultryTransferPage() {
  const { profile } = useAuth();
  const canManage = !!profile;
  const { options, optionsError, optionsLoading, refreshOptions } = usePoultryOptions();
  const [rows, setRows] = useState<Record<string, any>[]>(() => {
    const cached = getCachedFirst<ApiEnvelope<Record<string, any>[]>>("/poultry/records/transfers");
    if (Array.isArray(cached?.data) && cached.data.length > 0) return cached.data;
    try {
      const stored = JSON.parse(sessionStorage.getItem(TRANSFERS_CACHE) ?? "null");
      if (Array.isArray(stored) && stored.length > 0) return stored;
    } catch { /* noop */ }
    return [];
  });
  const [form, setForm] = useState({ flockBatchId: "", fromHouseId: "", toFarmId: "", toPoultryHouseId: "", toPenId: "", birdCount: "", transferDate: new Date().toISOString().slice(0, 10), reason: "" });
  const [penSelections, setPenSelections] = useState<PenSelection[]>([]);
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [editRow, setEditRow] = useState<Record<string, any> | null>(null);
  const [editForm, setEditForm] = useState({ birdCount: "", reason: "", status: "" });
  const [editMsg, setEditMsg] = useState("");
  const [confirmRow, setConfirmRow] = useState<Record<string, any> | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [loadError, setLoadError] = useState("");

  const fromHouses = useMemo(() => {
    const houseIds = new Set(options.pens.map((p) => p.poultryHouseId));
    return options.houses.filter((h) => houseIds.has(h.id));
  }, [options.houses, options.pens]);
  const toHouses = useMemo(() => options.houses.filter((h) => !form.toFarmId || h.farmId === form.toFarmId), [options.houses, form.toFarmId]);
  const effectiveToHouseId = form.toPoultryHouseId || toHouses[0]?.id || "";
  // The Batch <select> below displays options.batches[0] as a fallback the
  // same way "To house" does, so the visible selection and the value
  // actually submitted must come from the same place — otherwise a batch
  // clearly shown as selected (because it's the only/first option and the
  // user never had to touch the dropdown) still submits as empty, and
  // "Please select a flock batch" fires despite one being visibly chosen.
  const effectiveFlockBatchId = form.flockBatchId || options.batches[0]?.id || "";
  const toPens = useMemo(() => options.pens.filter((p) => !effectiveToHouseId || p.poultryHouseId === effectiveToHouseId), [options.pens, effectiveToHouseId]);
  // Pens already holding a *different* active batch — a pen can only hold one
  // active batch at a time, so the API rejects a transfer into one of these.
  // Flag them here so the picker doesn't offer a dead end.
  const pensHeldByOtherBatch = useMemo(() => {
    const s = new Set<string>();
    for (const a of options.allocations) {
      if (a.flockBatchId !== effectiveFlockBatchId) s.add(a.penId);
    }
    return s;
  }, [options.allocations, effectiveFlockBatchId]);

  const selectedPens = penSelections.filter((p) => p.selected);
  const anyPenSelected = selectedPens.length > 0;

  function onFromHouseChange(houseId: string) {
    const pens = options.pens
      .filter((p) => p.poultryHouseId === houseId)
      .map((p) => ({ penId: p.id, code: p.code, name: p.name, selected: false, birdCount: "" }));
    setForm((f) => ({ ...f, fromHouseId: houseId }));
    setPenSelections(pens);
  }

  function togglePen(i: number, checked: boolean) {
    setPenSelections((prev) => prev.map((p, idx) => idx === i ? { ...p, selected: checked } : p));
  }

  function setPenBirdCount(i: number, val: string) {
    setPenSelections((prev) => prev.map((p, idx) => idx === i ? { ...p, birdCount: val } : p));
  }

  const transferLoadingRef = useRef(false);

  async function load() {
    const response = await apiFetch<ApiEnvelope<Record<string, any>[]>>("/poultry/records/transfers");
    const data = response.data;
    if (!Array.isArray(data)) return;
    setRows((prev) => data.length === 0 && prev.length > 0 ? prev : data);
    if (data.length > 0) {
      try { sessionStorage.setItem(TRANSFERS_CACHE, JSON.stringify(data)); } catch { /* noop */ }
    }
  }

  function loadTransfers() {
    if (transferLoadingRef.current) return;
    transferLoadingRef.current = true;
    setLoadError("");
    load().catch((err: any) => setLoadError(err?.message ?? "Failed to load transfers.")).finally(() => { transferLoadingRef.current = false; });
  }

  useEffect(() => { loadTransfers(); }, []);

  // Same "disappearing content" self-heal every other data page in this
  // file already has — see app-shell.tsx's onApiUnavailable comment.
  useEffect(() => {
    function onRecovered() { if (rows.length === 0) loadTransfers(); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, [rows.length]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitError("");
    if (!effectiveFlockBatchId) { setSubmitError("Please select a flock batch."); return; }
    if (!effectiveToHouseId) { setSubmitError("Please select a destination house (the destination farm has no houses to choose from)."); return; }
    if (!form.toPenId && toPens.length > 0) { setSubmitError("Please select a destination pen — this house has pens configured, so the birds need to land in one, not just the batch's total."); return; }
    const base = {
      flockBatchId: effectiveFlockBatchId,
      fromPoultryHouseId: form.fromHouseId || undefined,
      toFarmId: form.toFarmId || options.farms[0]?.id,
      toPoultryHouseId: effectiveToHouseId,
      toPenId: form.toPenId || undefined,
      transferDate: form.transferDate,
      reason: form.reason || undefined
    };
    setSubmitting(true);
    try {
      if (anyPenSelected) {
        for (const p of selectedPens) {
          await apiFetch("/poultry/transfers", { method: "POST", body: JSON.stringify({ ...base, fromPenId: p.penId, birdCount: Number(p.birdCount) }) });
        }
      } else {
        await apiFetch("/poultry/transfers", { method: "POST", body: JSON.stringify({ ...base, birdCount: Number(form.birdCount) }) });
      }
      setForm({ flockBatchId: "", fromHouseId: "", toFarmId: "", toPoultryHouseId: "", toPenId: "", birdCount: "", transferDate: new Date().toISOString().slice(0, 10), reason: "" });
      setPenSelections([]);
      refreshOptions();
      await load();
    } catch (err: any) {
      setSubmitError(err?.message ?? "Failed to create transfer.");
    } finally {
      setSubmitting(false);
    }
  }

  function startEdit(row: Record<string, any>) {
    setEditForm({ birdCount: String(row.birdCount ?? ""), reason: row.reason ?? "", status: row.status ?? "PENDING" });
    setEditRow(row);
    setEditMsg("");
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editRow) return;
    setEditMsg("");
    try {
      await apiFetch(`/poultry/records/transfers/${editRow.id}`, {
        method: "PATCH",
        body: JSON.stringify({ birdCount: Number(editForm.birdCount), reason: editForm.reason || undefined })
      });
      if (editForm.status !== editRow.status) {
        await apiFetch(`/poultry/transfers/${editRow.id}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: editForm.status })
        });
      }
      setEditRow(null);
      await load();
    } catch (err: any) {
      setEditMsg(err?.message ?? "Failed to save changes.");
    }
  }

  async function confirmDeleteRow() {
    if (!confirmRow) return;
    setConfirmingDelete(true);
    setEditMsg("");
    try {
      await apiFetch(`/poultry/records/transfers/${confirmRow.id}`, { method: "DELETE" });
      if (editRow?.id === confirmRow.id) setEditRow(null);
      setRows((prev) => prev.filter((r) => r.id !== confirmRow.id));
      load().catch(() => undefined);
      setConfirmRow(null);
    } catch (err: any) {
      setEditMsg(err?.message ?? "Failed to delete transfer.");
    } finally {
      setConfirmingDelete(false);
    }
  }

  return (
    <>
      <PageHeader title="Poultry Transfers" subtitle="Move birds between pens, houses, or farms with full transfer audit tracking." />
      {(loadError || optionsError) && <p className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{loadError || optionsError}</p>}
      <form onSubmit={submit} className="mb-6 grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-3">
        <FormField label="Batch">
          <select
            className={inputClass}
            value={effectiveFlockBatchId}
            onChange={(e) => { setForm({ ...form, flockBatchId: e.target.value, fromHouseId: "" }); setPenSelections([]); }}
            disabled={optionsLoading && options.batches.length === 0}
          >
            {optionsLoading && options.batches.length === 0
              ? <option value="">Loading batches…</option>
              : options.batches.length === 0
                ? <option value="">— No batches found —</option>
                : options.batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.code} — {batch.name}</option>)
            }
          </select>
        </FormField>
        <FormField label="From house (optional)">
          <select className={inputClass} value={form.fromHouseId} onChange={(e) => onFromHouseChange(e.target.value)}>
            <option value="">— any house —</option>
            {fromHouses.map((h) => <option key={h.id} value={h.id}>{h.code} — {h.name}</option>)}
          </select>
        </FormField>

        {/* Multi-pen selector — expands below when a house is picked */}
        {form.fromHouseId && penSelections.length > 0 && (
          <div className="md:col-span-3">
            <p className="mb-2 text-sm font-medium">From pens <span className="font-normal text-ink/50 text-xs">— check pens to transfer from, enter birds per pen; leave all unchecked to transfer from the whole house</span></p>
            <div className="grid gap-2 rounded-md border border-line bg-field p-3 sm:grid-cols-2 lg:grid-cols-3">
              {penSelections.map((pen, i) => (
                <div key={pen.penId} className="flex items-center gap-2 rounded-md border border-line bg-white px-3 py-2">
                  <input type="checkbox" id={`fpen-${pen.penId}`} checked={pen.selected} onChange={(e) => togglePen(i, e.target.checked)} className="h-4 w-4 accent-brand shrink-0" />
                  <label htmlFor={`fpen-${pen.penId}`} className="flex-1 truncate text-sm">{pen.code}{pen.name ? ` — ${pen.name}` : ""}</label>
                  {pen.selected && (
                    <input type="number" min="1" placeholder="Birds" value={pen.birdCount} onChange={(e) => setPenBirdCount(i, e.target.value)} className="w-20 rounded border border-line px-2 py-1 text-sm" required />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <FormField label="To farm">
          <select className={inputClass} value={form.toFarmId || options.farms[0]?.id || ""} onChange={(e) => setForm({ ...form, toFarmId: e.target.value, toPoultryHouseId: "", toPenId: "" })}>
            {options.farms.map((farm) => <option key={farm.id} value={farm.id}>{farm.code} - {farm.name}</option>)}
          </select>
        </FormField>
        <FormField label="To house">
          <select className={inputClass} value={effectiveToHouseId} onChange={(e) => setForm({ ...form, toPoultryHouseId: e.target.value, toPenId: "" })}>
            {toHouses.map((house) => <option key={house.id} value={house.id}>{house.code} - {house.name}</option>)}
          </select>
        </FormField>
        <FormField label={toPens.length > 0 ? "To pen" : "To pen (no pens in this house)"}>
          <select className={inputClass} value={form.toPenId} onChange={(e) => setForm({ ...form, toPenId: e.target.value })} required={toPens.length > 0}>
            <option value="">{toPens.length > 0 ? "— select a pen —" : "— no pens in this house —"}</option>
            {toPens.map((pen) => {
              const taken = pensHeldByOtherBatch.has(pen.id);
              return <option key={pen.id} value={pen.id} disabled={taken}>{pen.code}{taken ? " — occupied by another batch" : ""}</option>;
            })}
          </select>
        </FormField>
        {!anyPenSelected && (
          <FormField label="Bird count">
            <input className={inputClass} type="number" min="1" value={form.birdCount} onChange={(e) => setForm({ ...form, birdCount: e.target.value })} required />
          </FormField>
        )}
        <FormField label="Transfer date">
          <input className={inputClass} type="date" value={form.transferDate} onChange={(e) => setForm({ ...form, transferDate: e.target.value })} required />
        </FormField>
        <FormField label="Reason">
          <input className={inputClass} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        </FormField>
        {submitError && <p className="text-sm text-red-600 md:col-span-3">{submitError}</p>}
        <button disabled={submitting} className="min-h-11 app-button-primary disabled:opacity-60 md:col-span-3">
          {submitting ? "Creating…" : anyPenSelected ? `Create ${selectedPens.length} transfer${selectedPens.length > 1 ? "s" : ""}` : "Create transfer"}
        </button>
      </form>
      <SimpleRecordTable
        rows={rows}
        onEdit={canManage ? startEdit : undefined}
        onDelete={canManage ? setConfirmRow : undefined}
      />
      {editRow && (
        <form onSubmit={saveEdit} className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4 shadow-panel">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-amber-700">
            <Pencil className="h-4 w-4" />
            <span>Edit transfer</span>
            <button type="button" className="ml-auto" onClick={() => setEditRow(null)}><X className="h-4 w-4" /></button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="Bird count">
              <input className={inputClass} type="number" min="1" value={editForm.birdCount} onChange={(e) => setEditForm((f) => ({ ...f, birdCount: e.target.value }))} required />
            </FormField>
            <FormField label="Reason">
              <input className={inputClass} value={editForm.reason} onChange={(e) => setEditForm((f) => ({ ...f, reason: e.target.value }))} />
            </FormField>
            <FormField label="Status">
              <select className={inputClass} value={editForm.status} onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}>
                {TRANSFER_STATUSES.map((s) => <option key={s}>{s}</option>)}
              </select>
            </FormField>
          </div>
          {editMsg && <p className="mt-2 text-sm text-red-600">{editMsg}</p>}
          <button type="submit" className="mt-3 rounded-md bg-amber-600 px-4 py-2 text-sm font-semibold text-white">Save changes</button>
        </form>
      )}
      <ConfirmModal
        open={!!confirmRow}
        onClose={() => setConfirmRow(null)}
        onConfirm={confirmDeleteRow}
        title="Delete transfer?"
        message="Delete this transfer? This cannot be undone."
        confirmLabel="Delete"
        variant="danger"
        loading={confirmingDelete}
      />
    </>
  );
}

// ─── Feed Store (Poultry Supervisor) ─────────────────────────────────────────

type FeedStockLine = {
  warehouse: string | null;
  farm: string | null;
  product: string | null;
  onHandKg: number;
  receivedKg: number;
  consumedKg: number;
  varianceKg: number;
};
type FeedReceiptRow = Record<string, any>;

const SOURCE_LABELS: Record<string, string> = { SUPPLIER: "Supplier", FEED_MILL: "Feed mill", OTHER: "Other" };
const todayISO = () => new Date().toISOString().slice(0, 10);
// Feed is bagged in 50 kg sacks — same factor the rest of Inventory uses.
const KG_PER_BAG = 50;
const bagsFromKg = (kg: number) => {
  const b = kg / KG_PER_BAG;
  return Number.isInteger(b) ? String(b) : b.toFixed(2);
};

export function PoultryFeedStorePage() {
  const { options, optionsError, optionsLoading } = usePoultryOptions();
  const feedWarehouses = options.feedWarehouses ?? [];
  const feedProducts = options.feedProducts ?? [];

  const [farmId, setFarmId] = useState("");
  const selectedFarmId = farmId || options.farms[0]?.id || "";
  const farmStores = useMemo(
    () => feedWarehouses.filter((w) => !selectedFarmId || w.farmId === selectedFarmId),
    [feedWarehouses, selectedFarmId]
  );

  const [stock, setStock] = useState<{ lines: FeedStockLine[]; totals: Record<string, number> } | null>(null);
  const [receipts, setReceipts] = useState<FeedReceiptRow[]>([]);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);

  const [form, setForm] = useState({
    warehouseId: "", feedProductId: "", receiptDate: todayISO(), quantityKg: "", bags: "",
    sourceType: "SUPPLIER", supplierName: "", billReference: "", unitCost: "", notes: ""
  });
  // Bags <-> kg stay in sync; the submitted value is always quantityKg.
  const setBags = (v: string) => setForm((f) => ({ ...f, bags: v, quantityKg: v === "" ? "" : String(Number(v) * KG_PER_BAG) }));
  const setKg = (v: string) => setForm((f) => ({ ...f, quantityKg: v, bags: v === "" ? "" : bagsFromKg(Number(v)) }));
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitOk, setSubmitOk] = useState("");

  // Default the warehouse to the farm's (usually only) feed store.
  useEffect(() => {
    setForm((prev) => ({ ...prev, warehouseId: farmStores.find((w) => w.id === prev.warehouseId) ? prev.warehouseId : (farmStores[0]?.id ?? "") }));
  }, [farmStores]);

  function reload() {
    if (!selectedFarmId) { setLoading(false); return; }
    setLoading(true);
    setLoadError("");
    const q = `?farmId=${encodeURIComponent(selectedFarmId)}`;
    Promise.all([
      apiFetch<ApiEnvelope<{ lines: FeedStockLine[]; totals: Record<string, number> }>>(`/poultry/feed-stock${q}`),
      apiFetch<ApiEnvelope<FeedReceiptRow[]>>(`/poultry/feed-receipts${q}`),
    ])
      .then(([s, r]) => { setStock(s.data); setReceipts(Array.isArray(r.data) ? r.data : []); })
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load feed store data."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { reload(); }, [selectedFarmId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSubmitError(""); setSubmitOk(""); setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        farmId: selectedFarmId,
        warehouseId: form.warehouseId,
        feedProductId: form.feedProductId,
        receiptDate: form.receiptDate,
        quantityKg: Number(form.quantityKg),
        sourceType: form.sourceType,
      };
      if (form.sourceType === "SUPPLIER" && form.supplierName) payload.supplierName = form.supplierName;
      if (form.billReference) payload.billReference = form.billReference;
      if (form.unitCost) payload.unitCost = Number(form.unitCost);
      if (form.notes) payload.notes = form.notes;
      await apiFetch("/poultry/feed-receipts", { method: "POST", body: JSON.stringify(payload) });
      setSubmitOk("Feed receipt recorded — the feed store stock has been updated.");
      setForm((prev) => ({ ...prev, quantityKg: "", bags: "", billReference: "", unitCost: "", notes: "" }));
      reload();
    } catch (err: any) {
      setSubmitError(err?.message ?? "Failed to record the feed receipt.");
    } finally {
      setSaving(false);
    }
  }

  const stockColumns = [
    { key: "product", label: "Feed product", render: (r: FeedStockLine) => r.product ?? "—" },
    { key: "onHandKg", label: "On hand", align: "right", render: (r: FeedStockLine) => `${r.onHandKg.toLocaleString()} kg (${bagsFromKg(r.onHandKg)} bags)` },
    { key: "receivedKg", label: "Received (period)", render: (r: FeedStockLine) => `${r.receivedKg.toLocaleString()} kg` },
    { key: "consumedKg", label: "Fed to birds (period)", render: (r: FeedStockLine) => `${r.consumedKg.toLocaleString()} kg` },
    { key: "varianceKg", label: "Variance", align: "right", render: (r: FeedStockLine) => (
      <span className={Math.abs(r.varianceKg) > 0.01 ? "font-semibold text-amber-600" : "text-ink/50"}>{r.varianceKg.toLocaleString()}</span>
    ) },
  ];
  const receiptColumns = [
    { key: "receiptDate", label: "Date", render: (r: FeedReceiptRow) => formatCell("receiptDate", r.receiptDate) },
    { key: "feedProduct", label: "Feed", render: (r: FeedReceiptRow) => r.feedProduct?.name ?? "—" },
    { key: "quantityKg", label: "Qty", align: "right", render: (r: FeedReceiptRow) => `${Number(r.quantityKg).toLocaleString()} kg (${bagsFromKg(Number(r.quantityKg))} bags)` },
    { key: "sourceType", label: "Source", render: (r: FeedReceiptRow) => SOURCE_LABELS[r.sourceType] ?? r.sourceType },
    { key: "supplierName", label: "Supplier", render: (r: FeedReceiptRow) => r.supplierName ?? "—" },
    { key: "billReference", label: "Waybill / bill #", render: (r: FeedReceiptRow) => r.billReference ?? "—" },
    { key: "status", label: "Status", render: (r: FeedReceiptRow) => <StatusBadge status={r.status ?? "SUBMITTED"} /> },
  ];

  return (
    <>
      <PageHeader title="Feed Store" subtitle="Record feed arriving at the farm feed store and reconcile it against what the birds have been fed." />

      {optionsError && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{optionsError}</p>}

      <div className="mb-6 flex flex-wrap items-end gap-3">
        <label className="grid gap-1.5 text-sm font-semibold text-ink">
          <span>Farm</span>
          <select className={inputClass} value={selectedFarmId} onChange={(e) => setFarmId(e.target.value)}>
            {options.farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
      </div>

      {!optionsLoading && farmStores.length === 0 && selectedFarmId && (
        <p className="mb-6 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          This farm has no feed store yet. Create a warehouse of type <strong>FEED_STORE</strong> on this farm (Inventory → Warehouses) before recording feed receipts.
        </p>
      )}

      {/* ── Feed on hand ─────────────────────────────────────────────────── */}
      <section className="mb-8">
        <h3 className="mb-3 text-lg font-semibold">Feed on hand</h3>
        {loadError && <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p>}
        <DataTable<FeedStockLine>
          columns={stockColumns as never}
          rows={stock?.lines ?? []}
          loading={loading}
          empty="No feed stock recorded for this farm's feed store yet."
        />
        {stock && stock.lines.length > 0 && (
          <p className="mt-2 text-sm text-ink/60">
            Total on hand: <strong>{(stock.totals.onHandKg ?? 0).toLocaleString()} kg ({bagsFromKg(stock.totals.onHandKg ?? 0)} bags)</strong>
            {" · "}received: {(stock.totals.receivedKg ?? 0).toLocaleString()} kg
            {" · "}fed to birds: {(stock.totals.consumedKg ?? 0).toLocaleString()} kg
          </p>
        )}
      </section>

      {/* ── Record a receipt ────────────────────────────────────────────── */}
      <section className="mb-8">
        <h3 className="mb-3 text-lg font-semibold">Record a feed receipt</h3>
        <form onSubmit={submit} className="grid gap-4 app-card p-4 sm:grid-cols-2 lg:grid-cols-3">
          <FormField label="Feed store" required>
            <select className={inputClass} value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })} required>
              <option value="">Select…</option>
              {farmStores.map((w) => <option key={w.id} value={w.id}>{w.name}{w.code ? ` (${w.code})` : ""}</option>)}
            </select>
          </FormField>
          <FormField label="Feed product" required>
            <select className={inputClass} value={form.feedProductId} onChange={(e) => setForm({ ...form, feedProductId: e.target.value })} required>
              <option value="">Select…</option>
              {feedProducts.map((p) => <option key={p.id} value={p.id}>{p.name}{p.sku ? ` (${p.sku})` : ""}</option>)}
            </select>
          </FormField>
          <FormField label={`Bags received (${KG_PER_BAG} kg each)`} hint="Fills the kg field automatically">
            <input type="number" min={0} step="any" className={inputClass} value={form.bags} onChange={(e) => setBags(e.target.value)} placeholder="e.g. 40" />
          </FormField>
          <FormField label="Quantity received (kg)" required hint="Or type kg directly for a part-bag delivery">
            <input type="number" min={0.001} step="any" className={inputClass} value={form.quantityKg} onChange={(e) => setKg(e.target.value)} required />
          </FormField>
          <FormField label="Date received" required>
            <input type="date" className={inputClass} value={form.receiptDate} onChange={(e) => setForm({ ...form, receiptDate: e.target.value })} required />
          </FormField>
          <FormField label="Source" required>
            <select className={inputClass} value={form.sourceType} onChange={(e) => setForm({ ...form, sourceType: e.target.value })} required>
              <option value="SUPPLIER">Supplier</option>
              <option value="FEED_MILL">Feed mill</option>
              <option value="OTHER">Other</option>
            </select>
          </FormField>
          {form.sourceType === "SUPPLIER" && (
            <FormField label="Supplier name">
              <input className={inputClass} value={form.supplierName} onChange={(e) => setForm({ ...form, supplierName: e.target.value })} />
            </FormField>
          )}
          <FormField label="Waybill / delivery note #" hint="The stock bill for this delivery">
            <input className={inputClass} value={form.billReference} onChange={(e) => setForm({ ...form, billReference: e.target.value })} />
          </FormField>
          <FormField label="Unit cost (per kg)" hint="Optional">
            <input type="number" min={0} step="any" className={inputClass} value={form.unitCost} onChange={(e) => setForm({ ...form, unitCost: e.target.value })} />
          </FormField>
          <FormField label="Notes">
            <input className={inputClass} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </FormField>
          <div className="sm:col-span-2 lg:col-span-3">
            {submitError && <p className="mb-2 text-sm font-medium text-red-600">{submitError}</p>}
            {submitOk && <p className="mb-2 text-sm font-medium text-green-700">{submitOk}</p>}
            <button type="submit" disabled={saving || !selectedFarmId} className="inline-flex min-h-11 items-center gap-2 app-button-primary disabled:opacity-50">
              <Plus aria-hidden className="h-4 w-4" /> {saving ? "Saving…" : "Record receipt"}
            </button>
          </div>
        </form>
      </section>

      {/* ── Recent receipts ─────────────────────────────────────────────── */}
      <section>
        <h3 className="mb-3 text-lg font-semibold">Recent receipts</h3>
        <DataTable<FeedReceiptRow>
          columns={receiptColumns as never}
          rows={receipts}
          loading={loading}
          empty="No feed receipts recorded for this farm yet."
          searchPlaceholder="Search receipts…"
        />
      </section>
    </>
  );
}

// ─── Reports ──────────────────────────────────────────────────────────────────

export function PoultryReportsPage() {
  return (
    <>
      <PageHeader title="Poultry Reports" subtitle="Export poultry flock performance, health, production, and cost reports." />
      <button className="inline-flex min-h-11 items-center gap-2 app-button-primary" onClick={() => downloadReport("/poultry/reports/summary.csv", "poultry-summary.csv")}>
        <Download aria-hidden className="h-4 w-4" /> Download poultry summary CSV
      </button>
    </>
  );
}

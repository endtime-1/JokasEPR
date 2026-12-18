"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, Download, Pencil, Plus, Trash2, Warehouse as WarehouseIcon } from "lucide-react";
import { InventoryShell } from "./inventory-shell";
import { DataTable } from "./data-table";
import { FormField } from "./form-field";
import { ConfirmModal, Modal, StatusBadge } from "./ui";
import { formatDate } from "../lib/format";
import { ApiEnvelope, apiFetch, downloadReport, hasCached, getCached, getCachedFirst, invalidateCache } from "../lib/api";
import { useApiRecovery } from "../lib/use-api-recovery";
import { useLatestRequest } from "../lib/use-latest-request";
import { useAuth } from "./auth-context";
import { WarehouseStockLedger } from "./inventory-stock-ledger";
import { currencyCode } from "../lib/money";

type Option = {
  id: string;
  code?: string;
  sku?: string;
  name: string;
  product?: { sku: string; name: string };
  warehouse?: { code: string; name: string };
  piecesPerUnit?: number;
  uom?: { symbol?: string; name?: string };
};

type InventoryOptions = {
  warehouses: Option[];
  products: Option[];
  farms: Option[];
  productionSites: Option[];
  items: Option[];
};

const inputClass = "min-h-11 rounded-md border border-line px-3";

const EMPTY_OPTIONS: InventoryOptions = { warehouses: [], products: [], farms: [], productionSites: [], items: [] };

function useInventoryOptions() {
  const [options, setOptions] = useState<InventoryOptions>(() => getCached<ApiEnvelope<InventoryOptions>>("/inventory/options")?.data ?? EMPTY_OPTIONS);
  const [optionsError, setOptionsError] = useState("");
  const [_invOptKey, _setInvOptKey] = useState(0);
  const forceAccept = useRef(false);
  useEffect(() => {
    const force = forceAccept.current;
    forceAccept.current = false;
    apiFetch<ApiEnvelope<InventoryOptions>>("/inventory/options")
      .then((response) => {
        const fresh = response.data ?? EMPTY_OPTIONS;
        setOptions((prev) => !force && fresh.products.length === 0 && prev.products.length > 0 ? prev : fresh);
      })
      .catch((err: any) => setOptionsError(err?.message ?? "Failed to load warehouse and product options."));
  }, [_invOptKey]);
  useEffect(() => {
    function onRecovered() { _setInvOptKey((k) => k + 1); }
    window.addEventListener("api:recovered", onRecovered);
    return () => window.removeEventListener("api:recovered", onRecovered);
  }, []);
  return { options, optionsError };
}

function PageHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div>
        <h2 className="text-2xl font-semibold">{title}</h2>
        <p className="text-sm text-ink/65">{subtitle}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link className="inline-flex min-h-10 items-center rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" href="/inventory/items">Items</Link>
        <Link className="inline-flex min-h-10 items-center rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" href="/inventory/movements">Movements</Link>
        <Link className="inline-flex min-h-10 items-center rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" href="/inventory/valuation">Valuation</Link>
      </div>
    </div>
  );
}


// (2026-08-26) Every quantity display in Inventory (Items on-hand/reorder,
// Movements, Expiry alerts) hardcoded "kg" and a 50kg-bags helper for every
// product — an egg item (tracked in pieces, grouped into Crates of
// piecesPerUnit via Settings > Catalog) still showed "600 kg (12.00 bags)",
// which is meaningless for a piece-count product. Mirrors the same
// piecesPerUnit/uom logic already used on the Stock In/Out/Transfer form.
function formatQtyForProduct(val: unknown, product?: { piecesPerUnit?: number; uom?: { symbol?: string; name?: string } }): string {
  if (val == null) return "-";
  const qty = parseFloat(String(val));
  if (isNaN(qty)) return String(val);
  const piecesPerUnit = product?.piecesPerUnit ?? 1;
  if (piecesPerUnit > 1) {
    // Stock is held in the product's own unit (e.g. crates) — NOT loose
    // pieces. piecesPerUnit only converts a piece count on the way in/out;
    // the stored quantity is already in the unit.
    const unit = (product?.uom?.symbol || product?.uom?.name || "unit").toLowerCase();
    const qtyStr = Number.isInteger(qty) ? `${qty}` : qty.toFixed(2);
    const pieces = Math.round(qty * piecesPerUnit);
    return `${qtyStr} ${unit}${qty === 1 ? "" : "s"} (${pieces.toLocaleString()} pieces)`;
  }
  const unitLabel = product?.uom?.symbol || product?.uom?.name;
  if (unitLabel && unitLabel.toLowerCase() !== "kg") return `${qty} ${unitLabel}`;
  const bags = qty / 50;
  const bagsStr = Number.isInteger(bags) ? `${bags}` : bags.toFixed(2);
  return `${qty} kg (${bagsStr} bags)`;
}

export function InventoryItemsPage({ create = false }: { create?: boolean }) {
  const { options, optionsError } = useInventoryOptions();
  const [rows, setRows] = useState<Record<string, unknown>[]>(() => getCachedFirst<ApiEnvelope<Record<string, unknown>[]>>("/inventory/items")?.data ?? []);
  const [loading, setLoading] = useState(!hasCached("/inventory/items"));
  const [form, setForm] = useState({ warehouseId: "", productId: "", reorderLevel: "", openingQuantity: "" });
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [editItem, setEditItem] = useState<Record<string, unknown> | null>(null);
  const [editForm, setEditForm] = useState({ reorderLevel: "", status: "ACTIVE" });
  const [editError, setEditError] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleteItem, setDeleteItem] = useState<Record<string, unknown> | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  async function load() {
    setLoadError("");
    const response = await apiFetch<ApiEnvelope<Record<string, unknown>[]>>("/inventory/items");
    const fresh = response.data ?? [];
    setRows((prev) => fresh.length === 0 && prev.length > 0 ? prev : fresh);
  }
  useEffect(() => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")).finally(() => setLoading(false)); }, []);
  useApiRecovery(rows.length === 0, () => void load());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const warehouseId = form.warehouseId || options.warehouses[0]?.id;
    const productId = form.productId || options.products[0]?.id;
    if (!warehouseId || !productId) return;
    setSubmitting(true);
    setSubmitError("");
    try {
      await apiFetch("/inventory/items", { method: "POST", body: JSON.stringify({ warehouseId, productId, reorderLevel: Number(form.reorderLevel), openingQuantity: Number(form.openingQuantity || 0) }) });
      setForm({ ...form, reorderLevel: "", openingQuantity: "" });
      await load();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to save item.");
    } finally {
      setSubmitting(false);
    }
  }

  function startEdit(row: Record<string, unknown>) {
    setEditForm({ reorderLevel: String(row.reorderLevel ?? ""), status: String(row.status ?? "ACTIVE") });
    setEditError("");
    setEditItem(row);
  }
  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editItem) return;
    setSavingEdit(true);
    setEditError("");
    try {
      await apiFetch(`/inventory/items/${editItem.id}`, { method: "PATCH", body: JSON.stringify({ reorderLevel: Number(editForm.reorderLevel), status: editForm.status }) });
      invalidateCache("/inventory/items", true);
      setEditItem(null);
      await load();
    } catch (err: any) {
      setEditError(err?.message ?? "Failed to save changes.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function confirmDeleteItem() {
    if (!deleteItem) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/inventory/items/${deleteItem.id}`, { method: "DELETE" });
      invalidateCache("/inventory/items", true);
      setDeleteItem(null);
      await load();
    } catch (err: any) {
      setDeleteError(err?.message ?? "Failed to delete item.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <InventoryShell>
      <PageHeader title={create ? "Create Inventory Item" : "Product and Item List"} subtitle="Warehouse-specific stock balances across poultry, feed, soya, eggs, medicine, packaging, spares, equipment, and supplies." />
      {optionsError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{optionsError}</p>}
      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}
      {deleteError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{deleteError}</p>}
      {create ? (
        <form onSubmit={submit} className="mb-6 grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-4">
          <SelectField label="Warehouse" value={form.warehouseId || options.warehouses[0]?.id || ""} options={options.warehouses} onChange={(value) => setForm({ ...form, warehouseId: value })} />
          <SelectField label="Product" value={form.productId || options.products[0]?.id || ""} options={options.products} onChange={(value) => setForm({ ...form, productId: value })} />
          <FormField label="Reorder level"><input className={inputClass} type="number" value={form.reorderLevel} onChange={(event) => setForm({ ...form, reorderLevel: event.target.value })} required /></FormField>
          <FormField label="Opening quantity"><input className={inputClass} type="number" value={form.openingQuantity} onChange={(event) => setForm({ ...form, openingQuantity: event.target.value })} /></FormField>
          <button disabled={submitting} className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary disabled:opacity-60 md:col-span-4"><Plus aria-hidden className="h-4 w-4" /> {submitting ? "Saving…" : "Save item"}</button>
          {submitError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 md:col-span-4">{submitError}</p>}
        </form>
      ) : <Link className="mb-4 inline-flex min-h-11 items-center gap-2 app-button-primary" href="/inventory/items/create"><Plus aria-hidden className="h-4 w-4" /> Create item</Link>}
      {!create && rows.length >= 200 && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          Showing the first 200 inventory items. Use the table&apos;s search box to find an item outside this list.
        </div>
      )}
      <InventoryItemsTable rows={rows} loading={loading} onEdit={startEdit} onDelete={(row) => { setDeleteError(""); setDeleteItem(row); }} />
      <Modal open={!!editItem} onClose={() => setEditItem(null)} title="Edit inventory item" size="sm">
        <form onSubmit={saveEdit} className="grid gap-4">
          {editError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{editError}</p>}
          <FormField label="Reorder level"><input className={inputClass} type="number" min="0" value={editForm.reorderLevel} onChange={(event) => setEditForm({ ...editForm, reorderLevel: event.target.value })} required /></FormField>
          <FormField label="Status">
            <select className={inputClass} value={editForm.status} onChange={(event) => setEditForm({ ...editForm, status: event.target.value })}>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
              <option value="BLOCKED">Blocked</option>
            </select>
          </FormField>
          <div className="flex justify-end gap-3">
            <button type="button" className="app-button-secondary" onClick={() => setEditItem(null)} disabled={savingEdit}>Cancel</button>
            <button className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary" type="submit" disabled={savingEdit}>{savingEdit ? "Saving…" : "Save changes"}</button>
          </div>
        </form>
      </Modal>
      <ConfirmModal
        open={!!deleteItem}
        onClose={() => setDeleteItem(null)}
        onConfirm={confirmDeleteItem}
        loading={deleting}
        title="Delete inventory item?"
        message="This will permanently remove this inventory item. This can't be undone. Items with stock on hand or an active batch can't be deleted."
        confirmLabel="Delete item"
      />
    </InventoryShell>
  );
}

export function StockOperationPage({ mode }: { mode: "stock-in" | "stock-out" | "transfers" | "adjustments" }) {
  const { options, optionsError } = useInventoryOptions();
  const [form, setForm] = useState<Record<string, string>>({ warehouseId: "", fromWarehouseId: "", toWarehouseId: "", productId: "", batchNumber: "", bags: "", quantity: "", unitCost: "", reason: "", adjustmentType: "DAMAGE", adjustmentDirection: "decrease", movementType: "ADJUSTMENT_OUT", expiryDate: "", transferDate: "" });
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [adjustmentsRefresh, setAdjustmentsRefresh] = useState(0);
  const title = mode === "stock-in" ? "Stock In" : mode === "stock-out" ? "Stock Out" : mode === "transfers" ? "Stock Transfer" : "Stock Adjustment";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const productId = form.productId || options.products[0]?.id;
    const warehouseId = form.warehouseId || options.warehouses[0]?.id;
    const fromWarehouseId = form.fromWarehouseId || options.warehouses[0]?.id;
    const toWarehouseId = form.toWarehouseId || options.warehouses[1]?.id;
    if (!productId || (mode === "transfers" ? (!fromWarehouseId || !toWarehouseId) : !warehouseId)) return;
    const base = { productId, quantity: Number(form.quantity) };
    // A stock adjustment's SIGN is what decides add vs remove on the API — the
    // form only ever collects a positive magnitude, so apply the direction here.
    // approveNow lets a full-access user (CEO / SUPER_ADMIN) apply it straight
    // away; for anyone else the API keeps it PENDING_APPROVAL for a manager to
    // approve from the panel below.
    const adjustQty = (form.adjustmentDirection === "decrease" ? -1 : 1) * Math.abs(Number(form.quantity));
    const payload =
      mode === "stock-in" ? { ...base, warehouseId, batchNumber: form.batchNumber, unitCost: Number(form.unitCost), expiryDate: form.expiryDate || undefined } :
      mode === "stock-out" ? { ...base, warehouseId, movementType: form.movementType } :
      mode === "transfers" ? { ...base, fromWarehouseId, toWarehouseId, transferDate: form.transferDate || undefined } :
      { ...base, warehouseId, adjustmentType: form.adjustmentType, quantity: adjustQty, reason: form.reason, approveNow: true };
    const endpoint = mode === "transfers" ? "/inventory/transfers" : mode === "adjustments" ? "/inventory/adjustments" : `/inventory/${mode}`;
    setSubmitting(true);
    setSubmitError("");
    try {
      await apiFetch(endpoint, { method: "POST", body: JSON.stringify(payload) });
      setForm({ ...form, batchNumber: "", bags: "", quantity: "", unitCost: "", reason: "" });
      if (mode === "adjustments") { invalidateCache("/inventory/movements"); setAdjustmentsRefresh((n) => n + 1); }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : `Failed to submit ${title.toLowerCase()}.`);
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <InventoryShell>
      <PageHeader title={title} subtitle="Validated stock workflow with FIFO issue, stock balance protection, audit trail, and movement records." />
      {optionsError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{optionsError}</p>}
      <form onSubmit={submit} className="grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-4">
        {mode === "transfers" ? (
          <>
            <SelectField label="From warehouse" value={form.fromWarehouseId || options.warehouses[0]?.id || ""} options={options.warehouses} onChange={(value) => setForm({ ...form, fromWarehouseId: value })} />
            <SelectField label="To warehouse" value={form.toWarehouseId || options.warehouses[1]?.id || ""} options={options.warehouses} onChange={(value) => setForm({ ...form, toWarehouseId: value })} />
            <FormField label="Transfer date">
              <input className={inputClass} type="date" max={new Date().toISOString().slice(0, 10)} value={form.transferDate} onChange={(event) => setForm({ ...form, transferDate: event.target.value })} />
              <span className="mt-1 block text-xs text-ink/50">Leave blank for today. Set it to the day the goods actually moved.</span>
            </FormField>
          </>
        ) : <SelectField label="Warehouse" value={form.warehouseId || options.warehouses[0]?.id || ""} options={options.warehouses} onChange={(value) => setForm({ ...form, warehouseId: value })} />}
        <SelectField
          label="Product"
          value={form.productId || options.products[0]?.id || ""}
          options={options.products}
          onChange={(value) => setForm({ ...form, productId: value, bags: "", quantity: "" })}
        />
        {mode === "stock-in" ? <FormField label="Batch number"><input className={inputClass} value={form.batchNumber} onChange={(event) => setForm({ ...form, batchNumber: event.target.value })} required /></FormField> : null}
        {/* (2026-08-25) Quantity used to be hardcoded as kg with a "Bags (50kg)"
            helper for every product — selecting Eggs (tracked in Crates of 30,
            via the same piecesPerUnit set on Settings > Catalog) still showed
            "Bags (50 kg each)", which makes no sense for a piece-count product.
            Picks the right helper (or none) from the selected product's own
            piecesPerUnit/UOM instead of assuming kg. */}
        {(() => {
          const selectedProduct = options.products.find((p) => p.id === (form.productId || options.products[0]?.id));
          const piecesPerUnit = selectedProduct?.piecesPerUnit ?? 1;
          const unitLabel = selectedProduct?.uom?.symbol || selectedProduct?.uom?.name || "units";
          const isCrateLike = piecesPerUnit > 1;
          const isKg = !isCrateLike && unitLabel.toLowerCase() === "kg";
          if (isCrateLike) {
            // Eggs (and anything with piecesPerUnit > 1) are tracked in the
            // stock unit — crates — everywhere in inventory: quantityOnHand,
            // stock batches, FIFO consumption. So the quantity submitted here
            // must be CRATES, not pieces. (2026-09-08) Previously this posted
            // pieces (crates × 30), so a 10-crate transfer tried to move 300
            // crates out of the egg store.
            const crateWord = /crate/i.test(unitLabel) ? unitLabel : "crates";
            const cratesNum = Number(form.quantity);
            return (
              <FormField label={`Quantity (${crateWord})`}>
                <input
                  className={inputClass}
                  type="number"
                  min="0.001"
                  step="0.001"
                  placeholder={`Number of ${crateWord}`}
                  value={form.quantity}
                  onChange={(event) => setForm({ ...form, bags: "", quantity: event.target.value })}
                  required
                />
                {form.quantity !== "" && Number.isFinite(cratesNum) && (
                  <span className="mt-1 block text-xs text-ink/50">= {(cratesNum * piecesPerUnit).toLocaleString()} pieces ({piecesPerUnit} per {crateWord.replace(/s$/, "")})</span>
                )}
              </FormField>
            );
          }
          if (isKg) {
            return (
              <>
                {mode !== "adjustments" && (
                  <FormField label="Bags (50 kg each)">
                    <input
                      className={inputClass}
                      type="number"
                      min="0.5"
                      step="0.5"
                      placeholder="Enter bags to auto-fill kg"
                      value={form.bags}
                      onChange={(event) => {
                        const bags = event.target.value;
                        setForm({ ...form, bags, quantity: bags ? String(Number(bags) * 50) : "" });
                      }}
                    />
                  </FormField>
                )}
                <FormField label={form.bags && mode !== "adjustments" ? `Quantity kg — ${form.bags} bag${Number(form.bags) !== 1 ? "s" : ""} × 50` : "Quantity kg"}>
                  <input className={inputClass} type="number" min="0.001" step="0.001" value={form.quantity} onChange={(event) => setForm({ ...form, bags: "", quantity: event.target.value })} required />
                </FormField>
              </>
            );
          }
          return (
            <FormField label={`Quantity (${unitLabel})`}>
              <input className={inputClass} type="number" min="0.001" step="0.001" value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} required />
            </FormField>
          );
        })()}
        {mode === "stock-in" ? <FormField label="Unit cost"><input className={inputClass} type="number" min="0" step="0.01" value={form.unitCost} onChange={(event) => setForm({ ...form, unitCost: event.target.value })} required /></FormField> : null}
        {mode === "stock-in" ? <FormField label="Expiry date"><input className={inputClass} type="date" value={form.expiryDate} onChange={(event) => setForm({ ...form, expiryDate: event.target.value })} /></FormField> : null}
        {mode === "stock-out" ? <FormField label="Movement type"><select className={inputClass} value={form.movementType} onChange={(event) => setForm({ ...form, movementType: event.target.value })}><option>ADJUSTMENT_OUT</option><option>SALE_DISPATCH</option><option>PRODUCTION_INPUT</option><option>WASTE</option></select></FormField> : null}
        {mode === "adjustments" ? (
          <FormField label="Direction">
            <select className={inputClass} value={form.adjustmentDirection} onChange={(event) => setForm({ ...form, adjustmentDirection: event.target.value })}>
              <option value="decrease">Decrease — remove from stock</option>
              <option value="increase">Increase — add to stock</option>
            </select>
            <span className="mt-1 block text-xs text-ink/50">Decrease pulls the quantity out of the store (FIFO). Increase adds it back.</span>
          </FormField>
        ) : null}
        {mode === "adjustments" ? <FormField label="Adjustment type"><select className={inputClass} value={form.adjustmentType} onChange={(event) => setForm({ ...form, adjustmentType: event.target.value })}><option>DAMAGE</option><option>EXPIRY</option><option>WASTE</option><option>COUNT_CORRECTION</option><option>WRITE_OFF</option><option>FOUND_STOCK</option></select></FormField> : null}
        {mode === "adjustments" ? <FormField label="Reason"><input className={inputClass} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} required /></FormField> : null}
        <button disabled={submitting} className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary disabled:opacity-60 md:col-span-4">{submitting ? "Submitting…" : `Submit ${title.toLowerCase()}`}</button>
        {submitError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 md:col-span-4">{submitError}</p>}
      </form>
      {mode === "transfers" && <StagedTransfersPanel />}
      {mode === "adjustments" && <StockAdjustmentsPanel refreshKey={adjustmentsRefresh} />}
    </InventoryShell>
  );
}

const TRANSFER_STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700",
  PENDING_APPROVAL: "bg-amber-100 text-amber-800",
  IN_TRANSIT: "bg-sky-100 text-sky-800",
  COMPLETED: "bg-emerald-100 text-emerald-800",
  REJECTED: "bg-red-100 text-red-700",
  CANCELLED: "bg-slate-100 text-slate-500",
};

function warehouseLabel(w?: { code?: string; name?: string; branch?: { name?: string } | null }) {
  if (!w) return "-";
  const base = w.code ? `${w.name} (${w.code})` : (w.name ?? "-");
  return w.branch?.name ? `${base} · ${w.branch.name}` : base;
}

// Staged stock transfers: request → approve (stock leaves source, held in
// transit) → receive (destination confirms the actual quantity; a mismatch
// opens a discrepancy for a manager to review). Actions call the API and let
// it enforce permissions — a 403 surfaces as an inline error.
function StagedTransfersPanel() {
  const { profile } = useAuth();
  // Who acts on each stage: the source warehouse's people approve/cancel, the
  // destination warehouse's people receive. A full-access account (or one with
  // no warehouse scoping) sees every action.
  const myWarehouses = useMemo(() => new Set(profile?.warehouseIds ?? []), [profile?.warehouseIds]);
  const seesAll = !!profile?.hasGlobalAccess || myWarehouses.size === 0;
  const iSend = (row: Record<string, any>) => seesAll || myWarehouses.has(row.fromWarehouseId);
  const iReceive = (row: Record<string, any>) => seesAll || myWarehouses.has(row.toWarehouseId);
  const [transfers, setTransfers] = useState<Record<string, any>[]>([]);
  const [discrepancies, setDiscrepancies] = useState<Record<string, any>[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState("");

  function load() {
    setLoadError("");
    Promise.all([
      apiFetch<ApiEnvelope<Record<string, any>[]>>("/inventory/transfers?take=100"),
      apiFetch<ApiEnvelope<Record<string, any>[]>>("/inventory/transfer-discrepancies"),
    ])
      .then(([t, d]) => { setTransfers(t.data ?? []); setDiscrepancies(d.data ?? []); })
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load transfers."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, []);
  useApiRecovery(transfers.length === 0, load);

  async function act(id: string, run: () => Promise<unknown>) {
    setBusyId(id);
    setActionError("");
    try {
      await run();
      invalidateCache("/inventory/movements");
      load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusyId("");
    }
  }
  const approve = (row: Record<string, any>) => act(row.id, () => apiFetch(`/inventory/transfers/${row.id}/approve`, { method: "PATCH", body: JSON.stringify({}) }));
  const cancel = (row: Record<string, any>) => act(row.id, () => apiFetch(`/inventory/transfers/${row.id}/cancel`, { method: "PATCH", body: JSON.stringify({}) }));
  const reject = (row: Record<string, any>) => {
    const rejectionReason = window.prompt("Reason for rejecting this transfer?");
    if (!rejectionReason) return;
    return act(row.id, () => apiFetch(`/inventory/transfers/${row.id}/reject`, { method: "PATCH", body: JSON.stringify({ rejectionReason }) }));
  };
  const receive = (row: Record<string, any>) => {
    const dispatched = Number(row.quantity ?? 0);
    const answer = window.prompt(`Quantity actually received (dispatched: ${dispatched})`, String(dispatched));
    if (answer === null) return;
    const receivedQuantity = Number(answer);
    if (!Number.isFinite(receivedQuantity) || receivedQuantity < 0) { setActionError("Enter a valid received quantity."); return; }
    return act(row.id, () => apiFetch(`/inventory/transfers/${row.id}/receive`, { method: "PATCH", body: JSON.stringify({ receivedQuantity }) }));
  };
  const resolve = (row: Record<string, any>, resolution: string) => {
    if (!resolution) return;
    return act(row.id, () => apiFetch(`/inventory/transfer-discrepancies/${row.id}/resolve`, { method: "PATCH", body: JSON.stringify({ resolution }) }));
  };

  return (
    <div className="mt-6 space-y-6">
      {loadError && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}
      {actionError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}

      {(() => {
        const toReceive = transfers.filter((t) => String(t.status) === "IN_TRANSIT" && iReceive(t));
        if (toReceive.length === 0) return null;
        return (
          <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-4">
            <h3 className="mb-1 text-sm font-semibold text-sky-900">Incoming — awaiting your receipt ({toReceive.length})</h3>
            <p className="mb-3 text-xs text-sky-800/80">These have been dispatched and are in transit to your store. Confirm what actually arrived.</p>
            <DataTable
              rows={toReceive}
              empty="Nothing in transit to your store"
              columns={[
                { key: "transferNumber", label: "Ref", render: (row: Record<string, any>) => row.transferNumber ?? "-" },
                { key: "product", label: "Product", render: (row: Record<string, any>) => row.product ? `${row.product.sku} — ${row.product.name}` : "-" },
                { key: "quantity", label: "Sent", render: (row: Record<string, any>) => formatQtyForProduct(row.quantity, row.product) },
                { key: "route", label: "From", render: (row: Record<string, any>) => warehouseLabel(row.fromWarehouse) },
                { key: "date", label: "Transfer date", render: (row: Record<string, any>) => (row.transferDate || row.createdAt) ? new Date(row.transferDate || row.createdAt).toLocaleDateString() : "-" },
                { key: "actions", label: "", render: (row: Record<string, any>) => (
                  <button type="button" disabled={busyId === row.id} className="rounded-md border border-sky-400 bg-white px-3 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-50 disabled:opacity-50" onClick={() => receive(row)}>Confirm receipt</button>
                ) },
              ]}
            />
          </div>
        );
      })()}

      {discrepancies.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-ink">Discrepancies needing review ({discrepancies.length})</h3>
          <DataTable
            rows={discrepancies}
            empty="No discrepancies"
            columns={[
              { key: "stockTransfer", label: "Transfer", render: (row: Record<string, any>) => row.stockTransfer?.transferNumber ?? "-" },
              { key: "product", label: "Product", render: (row: Record<string, any>) => row.stockTransfer?.product ? `${row.stockTransfer.product.sku} — ${row.stockTransfer.product.name}` : "-" },
              { key: "route", label: "Route", render: (row: Record<string, any>) => `${warehouseLabel(row.stockTransfer?.fromWarehouse)} → ${warehouseLabel(row.stockTransfer?.toWarehouse)}` },
              { key: "expectedQuantity", label: "Expected", render: (row: Record<string, any>) => String(row.expectedQuantity ?? "-") },
              { key: "receivedQuantity", label: "Received", render: (row: Record<string, any>) => String(row.receivedQuantity ?? "-") },
              { key: "differenceQuantity", label: "Difference", render: (row: Record<string, any>) => { const d = Number(row.differenceQuantity); return <span className={d > 0 ? "font-semibold text-red-600" : "font-semibold text-amber-600"}>{d > 0 ? `${d} short` : `${Math.abs(d)} over`}</span>; } },
              { key: "actions", label: "Resolve as", render: (row: Record<string, any>) => (
                <select className={inputClass} defaultValue="" disabled={busyId === row.id} onChange={(e) => { resolve(row, e.target.value); e.target.value = ""; }}>
                  <option value="" disabled>Choose…</option>
                  <option value="WRITE_OFF">Write off the loss</option>
                  <option value="RECOVERED">Units recovered</option>
                  <option value="SOURCE_MISCOUNT">Source miscount</option>
                </select>
              ) },
            ]}
          />
        </div>
      )}

      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">Transfers</h3>
        <DataTable
          rows={transfers}
          loading={loading}
          empty="No transfers yet"
          columns={[
            { key: "transferDate", label: "Date", render: (row: Record<string, any>) => (row.transferDate || row.createdAt) ? new Date(row.transferDate || row.createdAt).toLocaleDateString() : "-" },
            { key: "transferNumber", label: "Ref", render: (row: Record<string, any>) => row.transferNumber ?? "-" },
            { key: "product", label: "Product", render: (row: Record<string, any>) => row.product ? <span><span className="font-semibold">{row.product.sku}</span><span className="text-ink/60"> — {row.product.name}</span></span> : "-" },
            { key: "quantity", label: "Qty", align: "right", render: (row: Record<string, any>) => formatQtyForProduct(row.quantity, row.product) },
            { key: "route", label: "Route", render: (row: Record<string, any>) => `${warehouseLabel(row.fromWarehouse)} → ${warehouseLabel(row.toWarehouse)}` },
            { key: "status", label: "Status", render: (row: Record<string, any>) => {
              const s = String(row.status ?? "");
              const disc = (row.discrepancies ?? []).some((d: Record<string, any>) => d.status === "PENDING_REVIEW");
              return (
                <span className="inline-flex items-center gap-1">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TRANSFER_STATUS_STYLES[s] ?? "bg-slate-100 text-slate-700"}`}>{s.replace(/_/g, " ").toLowerCase()}</span>
                  {disc && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">discrepancy</span>}
                </span>
              );
            } },
            { key: "actions", label: "Next step", render: (row: Record<string, any>) => {
              const s = String(row.status ?? "");
              const busy = busyId === row.id;
              const btn = "rounded-md border px-2 py-1 text-xs font-semibold disabled:opacity-50";
              if (s === "PENDING_APPROVAL") {
                if (!iSend(row)) return <span className="text-xs text-ink/45">{warehouseLabel(row.fromWarehouse)} to approve</span>;
                return (
                  <span className="flex gap-1">
                    <button type="button" disabled={busy} className={`${btn} border-emerald-300 text-emerald-700 hover:bg-emerald-50`} onClick={() => approve(row)}>Approve</button>
                    <button type="button" disabled={busy} className={`${btn} border-red-300 text-red-700 hover:bg-red-50`} onClick={() => reject(row)}>Reject</button>
                    <button type="button" disabled={busy} className={`${btn} border-slate-300 text-slate-600 hover:bg-slate-50`} onClick={() => cancel(row)}>Cancel</button>
                  </span>
                );
              }
              if (s === "IN_TRANSIT") {
                if (!iReceive(row)) return <span className="text-xs text-ink/45">{warehouseLabel(row.toWarehouse)} to receive</span>;
                return <button type="button" disabled={busy} className={`${btn} border-sky-300 text-sky-700 hover:bg-sky-50`} onClick={() => receive(row)}>Receive</button>;
              }
              return <span className="text-ink/40">—</span>;
            } },
          ]}
        />
      </div>
    </div>
  );
}

// Shows what's been submitted on the Stock Adjustment screen: a pending
// adjustment has NO stock effect until it's approved, and there was no way to
// see or approve one from the UI before. A full-access user's own submissions
// apply immediately (approveNow on the form); everyone else's wait here.
function StockAdjustmentsPanel({ refreshKey }: { refreshKey: number }) {
  const { profile } = useAuth();
  const canApprove = !!profile?.hasGlobalAccess || !!profile?.permissions?.includes("inventory.manage");
  const [rows, setRows] = useState<Record<string, any>[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState("");

  function load() {
    setLoadError("");
    apiFetch<ApiEnvelope<Record<string, any>[]>>("/inventory/adjustments?take=60")
      .then((r) => setRows(r.data ?? []))
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load adjustments."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, [refreshKey]);
  useApiRecovery(rows.length === 0, load);

  async function act(id: string, status: "APPROVED" | "REJECTED") {
    setBusyId(id);
    setActionError("");
    try {
      await apiFetch(`/inventory/adjustments/${id}/approve`, { method: "PATCH", body: JSON.stringify({ status }) });
      invalidateCache("/inventory/movements");
      load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusyId("");
    }
  }

  const pending = rows.filter((r) => r.status === "PENDING_APPROVAL");
  const recent = rows.filter((r) => r.status !== "PENDING_APPROVAL").slice(0, 15);

  const signedQty = (r: Record<string, any>) => {
    const n = Number(r.quantity);
    return <span className={n < 0 ? "font-semibold text-amber-700" : "font-semibold text-emerald-700"}>{n < 0 ? "−" : "+"}{formatQtyForProduct(Math.abs(n), r.product)}</span>;
  };
  const statusPill = (s: string) => <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TRANSFER_STATUS_STYLES[s] ?? "bg-slate-100 text-slate-700"}`}>{s.replace(/_/g, " ").toLowerCase()}</span>;

  return (
    <div className="mt-6 space-y-6">
      {loadError && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}
      {actionError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}

      <div className="rounded-md border border-line bg-white p-4 shadow-panel">
        <h3 className="mb-3 font-semibold">Pending approval ({pending.length})</h3>
        {loading && rows.length === 0 ? <p className="text-sm text-ink/50">Loading…</p> : pending.length === 0 ? (
          <p className="text-sm text-ink/60">Nothing waiting. An adjustment you submit is applied straight away when you have full access — otherwise it lands here for a manager to approve.</p>
        ) : (
          <div className="space-y-2">
            {pending.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-line p-3 text-sm">
                <span className="font-mono text-xs text-ink/55">{r.adjustmentNumber}</span>
                <span className="font-semibold">{r.product?.name}</span>
                <span className="text-ink/70">{r.warehouse?.name}</span>
                {signedQty(r)}
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">{String(r.adjustmentType).replace(/_/g, " ").toLowerCase()}</span>
                <span className="text-ink/60">{r.reason}</span>
                <span className="text-xs text-ink/45">{r.requestedByName ? `${r.requestedByName} · ` : ""}{formatDate(r.createdAt)}</span>
                {canApprove && (
                  <span className="ml-auto flex gap-1">
                    <button type="button" disabled={busyId === r.id} className="rounded-md border border-emerald-300 px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50" onClick={() => act(r.id, "APPROVED")}>Approve</button>
                    <button type="button" disabled={busyId === r.id} className="rounded-md border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50" onClick={() => act(r.id, "REJECTED")}>Reject</button>
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-md border border-line bg-white p-4 shadow-panel">
        <h3 className="mb-3 font-semibold">Recent adjustments</h3>
        {recent.length === 0 ? <p className="text-sm text-ink/60">No processed adjustments yet.</p> : (
          <div className="space-y-2">
            {recent.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-line/60 p-2 text-sm">
                <span className="font-mono text-xs text-ink/45">{r.adjustmentNumber}</span>
                <span className="font-semibold">{r.product?.name}</span>
                <span className="text-ink/70">{r.warehouse?.name}</span>
                {signedQty(r)}
                {statusPill(r.status)}
                <span className="text-ink/55">{r.reason}</span>
                <span className="ml-auto text-xs text-ink/45">{formatDate(r.approvedAt ?? r.createdAt)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function InventoryListPage({ title, endpoint, subtitle }: { title: string; endpoint: string; subtitle: string }) {
  const [rows, setRows] = useState<Record<string, unknown>[]>(() => getCachedFirst<ApiEnvelope<Record<string, unknown>[]>>(endpoint)?.data ?? []);
  const [loading, setLoading] = useState(!hasCached(endpoint));
  const [loadError, setLoadError] = useState("");
  const latestRequest = useLatestRequest();
  function load() {
    setLoadError("");
    latestRequest.start(endpoint);
    apiFetch<ApiEnvelope<Record<string, unknown>[]>>(endpoint)
      .then((response) => { if (!latestRequest.isCurrent(endpoint)) return; const fresh = response.data ?? []; setRows((prev) => fresh.length === 0 && prev.length > 0 ? prev : fresh); })
      .catch((err: any) => { if (latestRequest.isCurrent(endpoint)) setLoadError(err?.message ?? "Failed to load."); })
      .finally(() => { if (latestRequest.isCurrent(endpoint)) setLoading(false); });
  }
  useEffect(() => { load(); }, [endpoint]);
  useApiRecovery(rows.length === 0, load);
  const table =
    endpoint === "/inventory/movements" ? <MovementsTable rows={rows as Record<string, any>[]} loading={loading} /> :
    endpoint === "/inventory/expiry-alerts" ? <ExpiryAlertsTable rows={rows as Record<string, any>[]} loading={loading} /> :
    <SimpleRowsTable rows={rows} loading={loading} />;
  return (
    <InventoryShell>
      <PageHeader title={title} subtitle={subtitle} />
      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}
      {table}
    </InventoryShell>
  );
}

export function ScopedInventoryViewPage({ scope }: { scope: "farms" | "production-sites" }) {
  const { options } = useInventoryOptions();
  const [selectedId, setSelectedId] = useState("");
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const source = scope === "farms" ? options.farms : options.productionSites;
  const id = selectedId || source[0]?.id || "";
  function loadRows() {
    if (!id) return;
    setLoading(true);
    setLoadError("");
    apiFetch<ApiEnvelope<Record<string, unknown>[]>>(`/inventory/${scope}/${id}`)
      .then((response) => setRows(response.data ?? []))
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { loadRows(); }, [id, scope]);
  useApiRecovery(!!id && rows.length === 0 && !loading, loadRows);
  return (
    <InventoryShell>
      <PageHeader title={scope === "farms" ? "Farm Stock View" : "Production Site Stock View"} subtitle="Scoped inventory balances for the selected operating location." />
      <div className="mb-6 max-w-md">
        <SelectField label="Scope" value={id} options={source} onChange={setSelectedId} />
      </div>
      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={loadRows}>Retry</button>
        </div>
      )}
      <InventoryItemsTable rows={rows} loading={loading} />
    </InventoryShell>
  );
}

const WH_TYPE_LABEL: Record<string, string> = {
  GENERAL: "General", COLD_STORAGE: "Cold Storage", FARM_STORE: "Farm Store",
  FEED_STORE: "Feed Store", SOYA_STORE: "Soya Store", EGG_STORE: "Egg Store"
};
const whTypeLabel = (t?: string | null) => (t ? WH_TYPE_LABEL[t] ?? t.replace(/_/g, " ") : "—");
const ghs = (n: unknown) => `${currencyCode()} ${Number(n ?? 0).toLocaleString("en-GH", { maximumFractionDigits: 2 })}`;
const qty = (n: unknown) => Number(n ?? 0).toLocaleString("en-GH", { maximumFractionDigits: 2 });

type WarehouseOverviewRow = {
  id: string; code: string; name: string; type: string; branch: string | null;
  itemCount: number; totalQuantity: number; totalValue: number;
  todayIn: number; todayOut: number; todayMovements: number;
};

// The landing view: one card per warehouse the user can see, with live totals
// and today's in/out. Click through to the per-warehouse monitor.
export function WarehousesOverviewPage() {
  const [rows, setRows] = useState<WarehouseOverviewRow[]>(() => getCachedFirst<ApiEnvelope<WarehouseOverviewRow[]>>("/inventory/warehouses-overview")?.data ?? []);
  const [loading, setLoading] = useState(!hasCached("/inventory/warehouses-overview"));
  const [loadError, setLoadError] = useState("");

  function load() {
    setLoadError("");
    apiFetch<ApiEnvelope<WarehouseOverviewRow[]>>("/inventory/warehouses-overview")
      .then((r) => setRows(r.data ?? []))
      .catch((e: any) => setLoadError(e?.message ?? "Failed to load warehouses."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, []);
  useApiRecovery(rows.length === 0 && !loading, load);

  return (
    <InventoryShell>
      <PageHeader title="Warehouses" subtitle="Every store at a glance — what's in it, what it's worth, and what moved today. Open one to monitor it." />
      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}
      {loading ? (
        <p className="text-sm text-ink/50">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink/50">No warehouses found.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((w) => (
            <Link
              key={w.id}
              href={`/inventory/warehouses/${w.id}`}
              className="group app-card p-4 shadow-sm transition hover:border-brand/40 hover:shadow-md"
            >
              <div className="mb-3 flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <WarehouseIcon className="h-4 w-4 text-brand" />
                    <span className="font-semibold text-ink group-hover:text-brand">{w.name}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-ink/55">{w.code}{w.branch ? ` · ${w.branch}` : ""}</p>
                </div>
                <span className="shrink-0 rounded-md bg-field px-2 py-0.5 text-[11px] font-semibold text-ink/70">{whTypeLabel(w.type)}</span>
              </div>
              <div className="flex items-baseline gap-4 text-sm">
                <span><span className="font-bold text-ink">{w.itemCount}</span> <span className="text-ink/55">items</span></span>
                <span className="font-semibold text-ink">{ghs(w.totalValue)}</span>
              </div>
              <div className="mt-2 flex items-center gap-3 text-xs">
                <span className="inline-flex items-center gap-1 text-emerald-600"><ArrowDownLeft className="h-3.5 w-3.5" />{qty(w.todayIn)} in</span>
                <span className="inline-flex items-center gap-1 text-amber-600"><ArrowUpRight className="h-3.5 w-3.5" />{qty(w.todayOut)} out</span>
                <span className="text-ink/40">today</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </InventoryShell>
  );
}

type WarehouseMovement = {
  id: string; movementDate: string; movementType: string; direction: "IN" | "OUT";
  product?: { sku: string; name: string; piecesPerUnit?: number; uom?: { symbol?: string; name?: string } } | null;
  quantity: number; unitCost: number | null; counterparty: string | null;
  referenceType: string | null; notes: string | null;
};
type WarehouseDetail = {
  warehouse: { id: string; code: string; name: string; type: string; branch: string | null; farm: string | null; productionSite: string | null };
  summary: { itemCount: number; totalQuantity: number; totalValue: number };
  today: { inQty: number; outQty: number; netQty: number; movementCount: number };
  items: Record<string, any>[];
  movements: WarehouseMovement[];
};

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="app-card p-4 shadow-sm">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-ink/45">{label}</p>
      <p className="mt-1 text-xl font-bold text-ink">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-ink/55">{sub}</p>}
    </div>
  );
}

// The per-warehouse monitor: on-hand items + the movement log for this store,
// with a "today" strip so a day's collections/receipts read at a glance.
export function WarehouseDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const [range, setRange] = useState<{ startDate: string; endDate: string }>({ startDate: "", endDate: "" });
  // Only send the date params when they're actually set — an empty string
  // fails the API's @IsDateString() validation ("startDate must be a valid
  // ISO 8601 date string").
  const key = useMemo(() => {
    const p = new URLSearchParams();
    if (range.startDate) p.set("startDate", range.startDate);
    if (range.endDate) p.set("endDate", range.endDate);
    const qs = p.toString();
    return `/inventory/warehouses/${id}${qs ? `?${qs}` : ""}`;
  }, [id, range.startDate, range.endDate]);
  const [data, setData] = useState<WarehouseDetail | null>(() => getCachedFirst<ApiEnvelope<WarehouseDetail>>(`/inventory/warehouses/${id}`)?.data ?? null);
  const [loading, setLoading] = useState(!hasCached(`/inventory/warehouses/${id}`));
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState<"ledger" | "onhand" | "daily" | "activity">("ledger");

  function load() {
    setLoadError("");
    apiFetch<ApiEnvelope<WarehouseDetail>>(key)
      .then((r) => setData(r.data ?? null))
      .catch((e: any) => setLoadError(e?.message ?? "Failed to load warehouse."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, [key]);
  useApiRecovery(!data && !loading, load);

  const movementRows = useMemo(() => (data?.movements ?? []).map((m) => ({ ...m })), [data]);

  // One row per calendar day: how much came in, how much went out, and — when
  // this store only ever holds a single product (e.g. the egg store) and no
  // date filter is narrowing the log — the running balance after that day.
  const dailyRows = useMemo(() => {
    const moves = data?.movements ?? [];
    const byDay = new Map<string, { date: string; inQty: number; outQty: number; count: number; products: Set<string> }>();
    for (const m of moves) {
      const d = String(m.movementDate).slice(0, 10);
      let g = byDay.get(d);
      if (!g) { g = { date: d, inQty: 0, outQty: 0, count: 0, products: new Set() }; byDay.set(d, g); }
      if (m.direction === "IN") g.inQty += Number(m.quantity) || 0;
      else g.outQty += Number(m.quantity) || 0;
      g.count += 1;
      if (m.product?.sku) g.products.add(m.product.sku);
    }
    const rows = [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date))
      .map((g) => ({ ...g, net: g.inQty - g.outQty, productList: [...g.products].join(", "), balance: null as number | null }));
    const distinctProducts = new Set(moves.map((m) => m.product?.sku).filter(Boolean));
    const canBalance = !range.startDate && !range.endDate && distinctProducts.size <= 1 && (data?.summary.itemCount ?? 0) <= 1;
    if (canBalance && data) {
      let bal = Number(data.summary.totalQuantity) || 0;
      for (const r of rows) { r.balance = bal; bal = bal - r.net; }
    }
    return rows;
  }, [data, range.startDate, range.endDate]);
  const dailyProduct = useMemo(() => (data?.movements ?? []).find((m) => m.product)?.product ?? undefined, [data]);
  const showBalance = dailyRows.some((r) => r.balance !== null);

  return (
    <InventoryShell>
      <div className="mb-5 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <div>
          <Link href="/inventory/warehouses" className="text-xs font-semibold text-brand hover:underline">← All warehouses</Link>
          <h2 className="mt-1 text-2xl font-semibold">{data?.warehouse.name ?? "Warehouse"}</h2>
          <p className="text-sm text-ink/60">
            {whTypeLabel(data?.warehouse.type)}
            {data?.warehouse.code ? ` · ${data.warehouse.code}` : ""}
            {data?.warehouse.branch ? ` · ${data.warehouse.branch}` : ""}
            {data?.warehouse.farm ? ` · ${data.warehouse.farm}` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/inventory/adjustments" className="inline-flex min-h-10 items-center rounded-md border border-line px-3 text-sm font-semibold hover:bg-field">Adjust stock</Link>
          <Link href="/inventory/stock-out" className="inline-flex min-h-10 items-center rounded-md border border-line px-3 text-sm font-semibold hover:bg-field">Stock out</Link>
        </div>
      </div>

      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Products stored here" value={loading ? "…" : String(data?.summary.itemCount ?? 0)} sub={`${qty(data?.summary.totalQuantity)} units on hand in total`} />
        <KpiCard label="Value on hand" value={loading ? "…" : ghs(data?.summary.totalValue)} sub="at what the stock cost to buy" />
        <KpiCard label="Came in today" value={loading ? "…" : qty(data?.today.inQty)} sub={`${data?.today.movementCount ?? 0} ${(data?.today.movementCount ?? 0) === 1 ? "entry" : "entries"} logged today`} />
        <KpiCard label="Went out today" value={loading ? "…" : qty(data?.today.outQty)} sub={`${qty(data?.today.netQty)} net change today`} />
      </div>

      <div className="mb-2 flex gap-1 border-b border-line">
        {(["ledger", "onhand", "daily", "activity"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold transition ${tab === t ? "border-brand text-brand" : "border-transparent text-ink/55 hover:text-ink"}`}
          >
            {t === "ledger" ? "Product ledger" : t === "onhand" ? "What's in stock now" : t === "daily" ? "Day by day" : "Every entry"}
          </button>
        ))}
      </div>
      <p className="mb-4 text-xs text-ink/55">
        {tab === "ledger"
          ? "Pick a product on the left to see how it came in, how it went out, and the balance left after every line."
          : tab === "onhand"
          ? "The quantity of each product sitting in this store right now."
          : tab === "daily"
            ? "One line per day — how much was collected or received, how much left, and the balance left in the store after that day."
            : "The full log: every single receipt and issue, most recent first. Use the dates to narrow it."}
      </p>

      {tab === "ledger" ? (
        <WarehouseStockLedger warehouseId={id} />
      ) : tab === "onhand" ? (
        <InventoryItemsTable rows={data?.items ?? []} loading={loading} />
      ) : tab === "daily" ? (
        <>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <FormField label="From">
              <input type="date" className={inputClass} value={range.startDate} onChange={(e) => setRange((r) => ({ ...r, startDate: e.target.value }))} />
            </FormField>
            <FormField label="To">
              <input type="date" className={inputClass} value={range.endDate} onChange={(e) => setRange((r) => ({ ...r, endDate: e.target.value }))} />
            </FormField>
            {(range.startDate || range.endDate) && (
              <button type="button" className="min-h-11 rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" onClick={() => setRange({ startDate: "", endDate: "" })}>Clear</button>
            )}
          </div>
          <DataTable
            rows={dailyRows as unknown as Record<string, any>[]}
            loading={loading}
            empty="No activity in this period"
            csvFilename={`warehouse-${data?.warehouse.code ?? id}-daily`}
            columns={[
              { key: "date", label: "Day", render: (r) => formatDate(r.date) },
              { key: "inQty", label: "Came in", render: (r) => (r.inQty ? formatQtyForProduct(r.inQty, dailyProduct) : "—"), csv: (r) => r.inQty },
              { key: "outQty", label: "Went out", render: (r) => (r.outQty ? formatQtyForProduct(r.outQty, dailyProduct) : "—"), csv: (r) => r.outQty },
              { key: "net", label: "Net", render: (r) => <span className={r.net > 0 ? "text-emerald-600" : r.net < 0 ? "text-amber-600" : ""}>{r.net > 0 ? "+" : ""}{formatQtyForProduct(Math.abs(r.net), dailyProduct)}</span>, csv: (r) => r.net },
              ...(showBalance ? [{ key: "balance", label: "Balance after", align: "right" as const, render: (r: Record<string, any>) => (r.balance !== null ? formatQtyForProduct(r.balance, dailyProduct) : "—"), csv: (r: Record<string, any>) => r.balance }] : []),
              { key: "count", label: "Entries", render: (r) => String(r.count) },
              { key: "productList", label: "Products", render: (r) => r.productList || "—" },
            ]}
          />
        </>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <FormField label="From">
              <input type="date" className={inputClass} value={range.startDate} onChange={(e) => setRange((r) => ({ ...r, startDate: e.target.value }))} />
            </FormField>
            <FormField label="To">
              <input type="date" className={inputClass} value={range.endDate} onChange={(e) => setRange((r) => ({ ...r, endDate: e.target.value }))} />
            </FormField>
            {(range.startDate || range.endDate) && (
              <button type="button" className="min-h-11 rounded-md border border-line px-3 text-sm font-semibold hover:bg-field" onClick={() => setRange({ startDate: "", endDate: "" })}>Clear</button>
            )}
          </div>
          <DataTable
            rows={movementRows as Record<string, any>[]}
            loading={loading}
            empty="No movements in this period"
            csvFilename={`warehouse-${data?.warehouse.code ?? id}-activity`}
            columns={[
              { key: "movementDate", label: "Date", render: (r) => formatDate(r.movementDate) },
              { key: "direction", label: "", render: (r) => <StatusBadge status={r.direction === "IN" ? "IN_STOCK" : "OUT_OF_STOCK"} label={r.direction === "IN" ? "In" : "Out"} />, csv: (r) => r.direction },
              { key: "movementType", label: "Type", render: (r) => String(r.movementType).replace(/_/g, " ") },
              { key: "product", label: "Product", render: (r) => r.product ? <span><span className="font-semibold">{r.product.sku}</span><span className="text-ink/60"> — {r.product.name}</span></span> : "—", csv: (r) => r.product ? `${r.product.sku} — ${r.product.name}` : "" },
              { key: "quantity", label: "Qty", align: "right", render: (r) => formatQtyForProduct(r.quantity, r.product) },
              { key: "counterparty", label: "From / To", render: (r) => r.counterparty ?? "—" },
              { key: "notes", label: "Note", render: (r) => r.notes ?? "—" },
            ]}
          />
        </>
      )}
    </InventoryShell>
  );
}

type OverlapWh = { id: string; code: string; name: string; type: string; branchId: string; branchName: string; hasParent: boolean; itemCount: number; quantityOnHand: number };
type OverlapGroup = { branchId: string; branchName: string; warehouses: OverlapWh[]; duplicatedTypes: string[]; hasOverlap: boolean };

// The overlap report + the merge tool. Merge moves every stock record from a
// source warehouse into a target and retires the source; it refuses if the
// source still carries feed/soya/sales/machine records (reassign those first).
export function WarehouseCleanupPage() {
  const [groups, setGroups] = useState<OverlapGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [merge, setMerge] = useState<{ branchId: string; sourceId: string; targetId: string; reason: string } | null>(null);
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState("");
  const [mergeResult, setMergeResult] = useState("");

  function load() {
    setLoadError("");
    apiFetch<ApiEnvelope<OverlapGroup[]>>("/inventory/warehouse-overlap")
      .then((r) => setGroups(r.data ?? []))
      .catch((err: any) => setLoadError(err?.message ?? "Failed to load."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, []);

  async function runMerge() {
    if (!merge || !merge.sourceId || !merge.targetId || !merge.reason.trim()) { setMergeError("Pick a source, a target, and give a reason."); return; }
    if (merge.sourceId === merge.targetId) { setMergeError("Source and target must be different."); return; }
    setMerging(true); setMergeError(""); setMergeResult("");
    try {
      const r = await apiFetch<ApiEnvelope<{ source: string; target: string; movedItems: number; mergedItems: number; movedBatches: number; movedMovements: number }>>(
        `/inventory/warehouses/${merge.sourceId}/merge`,
        { method: "POST", body: JSON.stringify({ targetWarehouseId: merge.targetId, reason: merge.reason.trim() }) }
      );
      const d = r.data;
      setMergeResult(`Merged ${d.source} into ${d.target}: ${d.movedItems} items moved, ${d.mergedItems} combined, ${d.movedBatches} batches, ${d.movedMovements} movements re-pointed.`);
      setMerge(null);
      setLoading(true); load();
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : "Merge failed.");
    } finally {
      setMerging(false);
    }
  }

  return (
    <InventoryShell>
      <PageHeader title="Warehouse Cleanup" subtitle="Find duplicate warehouses within a branch and merge them into one." />
      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}
      {mergeResult && <p className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{mergeResult}</p>}
      {loading ? <p className="text-sm text-ink/50">Loading…</p> : groups.length === 0 ? <p className="text-sm text-ink/50">No warehouses found.</p> : (
        <div className="space-y-5">
          {groups.map((g) => (
            <div key={g.branchId} className={`rounded-md border bg-white shadow-panel ${g.hasOverlap ? "border-amber-300" : "border-line"}`}>
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <span className="text-sm font-semibold">{g.branchName || "—"}</span>
                {g.hasOverlap
                  ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">duplicate {g.duplicatedTypes.map((t) => t.replace(/_/g, " ").toLowerCase()).join(", ")}</span>
                  : <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">no overlap</span>}
              </div>
              <DataTable
                rows={g.warehouses as unknown as Record<string, unknown>[]}
                empty="No warehouses"
                columns={[
                  { key: "code", label: "Code", render: (w: Record<string, any>) => w.code },
                  { key: "name", label: "Name", render: (w: Record<string, any>) => w.name },
                  { key: "type", label: "Type", render: (w: Record<string, any>) => String(w.type).replace(/_/g, " ").toLowerCase() },
                  { key: "itemCount", label: "Items", render: (w: Record<string, any>) => w.itemCount },
                  { key: "quantityOnHand", label: "On hand", align: "right", render: (w: Record<string, any>) => Number(w.quantityOnHand).toLocaleString() },
                ]}
              />
              {g.warehouses.length > 1 && (
                <div className="border-t border-line px-4 py-3">
                  <button type="button" className="rounded-md border border-line px-3 py-1 text-xs font-semibold hover:bg-field" onClick={() => { setMerge({ branchId: g.branchId, sourceId: "", targetId: "", reason: "" }); setMergeError(""); }}>
                    Merge two of these…
                  </button>
                  {merge?.branchId === g.branchId && (
                    <div className="mt-3 grid gap-2 rounded-md border border-line bg-field p-3 md:grid-cols-[1fr_1fr_1fr_auto]">
                      <select className={inputClass} value={merge.sourceId} onChange={(e) => setMerge({ ...merge, sourceId: e.target.value })}>
                        <option value="">Merge from (retired)…</option>
                        {g.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                      </select>
                      <select className={inputClass} value={merge.targetId} onChange={(e) => setMerge({ ...merge, targetId: e.target.value })}>
                        <option value="">Into (kept)…</option>
                        {g.warehouses.filter((w) => w.id !== merge.sourceId).map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                      </select>
                      <input className={inputClass} placeholder="Reason" value={merge.reason} onChange={(e) => setMerge({ ...merge, reason: e.target.value })} />
                      <button type="button" disabled={merging} className="app-button-primary disabled:opacity-60" onClick={runMerge}>{merging ? "Merging…" : "Merge"}</button>
                    </div>
                  )}
                  {merge?.branchId === g.branchId && mergeError && <p className="mt-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{mergeError}</p>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </InventoryShell>
  );
}

export function InventoryReportsPage() {
  return (
    <InventoryShell>
      <PageHeader title="Inventory Valuation Report" subtitle="FIFO inventory valuation by warehouse, SKU, quantity, unit cost, and total value." />
      <button className="inline-flex min-h-11 items-center gap-2 app-button-primary" onClick={() => downloadReport("/inventory/reports/valuation.csv", "inventory-valuation.csv")}>
        <Download aria-hidden className="h-4 w-4" /> Download valuation CSV
      </button>
    </InventoryShell>
  );
}

type LocationRow = {
  id: string;
  code: string;
  name: string;
  barcode?: string | null;
  status: string;
  parentId?: string | null;
  warehouseId: string;
  warehouse?: { code: string; name: string };
};

export function WarehouseLocationsPage() {
  const { options, optionsError } = useInventoryOptions();
  const [rows, setRows] = useState<LocationRow[]>(() => getCachedFirst<ApiEnvelope<LocationRow[]>>("/inventory/locations")?.data ?? []);
  const [loading, setLoading] = useState(!hasCached("/inventory/locations"));
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState({ warehouseId: "", parentId: "", code: "", name: "", barcode: "" });
  const [createError, setCreateError] = useState("");
  const [editLocation, setEditLocation] = useState<LocationRow | null>(null);
  const [editForm, setEditForm] = useState({ name: "", barcode: "", status: "ACTIVE" });
  const [editError, setEditError] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleteLocation, setDeleteLocation] = useState<LocationRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  async function load() {
    setLoadError("");
    const response = await apiFetch<ApiEnvelope<LocationRow[]>>("/inventory/locations");
    const fresh = response.data ?? [];
    setRows((prev) => fresh.length === 0 && prev.length > 0 ? prev : fresh);
  }
  useEffect(() => { load().catch((err: any) => setLoadError(err?.message ?? "Failed to load.")).finally(() => setLoading(false)); }, []);
  useApiRecovery(rows.length === 0, () => void load());

  const rootLocations = rows.filter((row) => !row.parentId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError("");
    const warehouseId = form.warehouseId || options.warehouses[0]?.id;
    if (!warehouseId || !form.code || !form.name) return;
    try {
      await apiFetch("/inventory/locations", {
        method: "POST",
        body: JSON.stringify({ warehouseId, parentId: form.parentId || undefined, code: form.code, name: form.name, barcode: form.barcode || undefined })
      });
      invalidateCache("/inventory/locations", true);
      setForm({ warehouseId: form.warehouseId, parentId: "", code: "", name: "", barcode: "" });
      await load();
    } catch (err: any) {
      setCreateError(err?.message ?? "Failed to create location.");
    }
  }

  function startEdit(row: LocationRow) {
    setEditForm({ name: row.name ?? "", barcode: row.barcode ?? "", status: row.status ?? "ACTIVE" });
    setEditError("");
    setEditLocation(row);
  }
  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editLocation) return;
    setSavingEdit(true);
    setEditError("");
    try {
      await apiFetch(`/inventory/locations/${editLocation.id}`, { method: "PATCH", body: JSON.stringify({ name: editForm.name, barcode: editForm.barcode || undefined, status: editForm.status }) });
      invalidateCache("/inventory/locations", true);
      setEditLocation(null);
      await load();
    } catch (err: any) {
      setEditError(err?.message ?? "Failed to save changes.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function confirmDeleteLocation() {
    if (!deleteLocation) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/inventory/locations/${deleteLocation.id}`, { method: "DELETE" });
      invalidateCache("/inventory/locations", true);
      setDeleteLocation(null);
      await load();
    } catch (err: any) {
      setDeleteError(err?.message ?? "Failed to delete location.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <InventoryShell>
      <PageHeader title="Warehouse Locations" subtitle="Bins, shelves, and sub-areas within each warehouse for precise put-away and picking." />
      {optionsError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{optionsError}</p>}
      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-red-50" onClick={load}>Retry</button>
        </div>
      )}
      {deleteError && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{deleteError}</p>}
      <form onSubmit={submit} className="mb-6 grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-5">
        {createError && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 md:col-span-5">{createError}</p>}
        <SelectField label="Warehouse" value={form.warehouseId || options.warehouses[0]?.id || ""} options={options.warehouses} onChange={(value) => setForm({ ...form, warehouseId: value })} />
        <FormField label="Parent location">
          <select className={inputClass} value={form.parentId} onChange={(event) => setForm({ ...form, parentId: event.target.value })}>
            <option value="">None (top-level)</option>
            {rootLocations.map((loc) => <option key={loc.id} value={loc.id}>{loc.code} — {loc.name}</option>)}
          </select>
        </FormField>
        <FormField label="Code"><input className={inputClass} value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} required maxLength={40} /></FormField>
        <FormField label="Name"><input className={inputClass} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required maxLength={120} /></FormField>
        <FormField label="Barcode"><input className={inputClass} value={form.barcode} onChange={(event) => setForm({ ...form, barcode: event.target.value })} /></FormField>
        <button className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary md:col-span-5"><Plus aria-hidden className="h-4 w-4" /> Save location</button>
      </form>
      <LocationsTable rows={rows} loading={loading} onEdit={startEdit} onDelete={(row) => { setDeleteError(""); setDeleteLocation(row); }} />
      <Modal open={!!editLocation} onClose={() => setEditLocation(null)} title="Edit warehouse location" size="sm">
        <form onSubmit={saveEdit} className="grid gap-4">
          {editError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{editError}</p>}
          <FormField label="Name"><input className={inputClass} value={editForm.name} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} required maxLength={120} /></FormField>
          <FormField label="Barcode"><input className={inputClass} value={editForm.barcode} onChange={(event) => setEditForm({ ...editForm, barcode: event.target.value })} /></FormField>
          <FormField label="Status">
            <select className={inputClass} value={editForm.status} onChange={(event) => setEditForm({ ...editForm, status: event.target.value })}>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
              <option value="SUSPENDED">Suspended</option>
              <option value="ARCHIVED">Archived</option>
            </select>
          </FormField>
          <div className="flex justify-end gap-3">
            <button type="button" className="app-button-secondary" onClick={() => setEditLocation(null)} disabled={savingEdit}>Cancel</button>
            <button className="inline-flex min-h-11 items-center justify-center gap-2 app-button-primary" type="submit" disabled={savingEdit}>{savingEdit ? "Saving…" : "Save changes"}</button>
          </div>
        </form>
      </Modal>
      <ConfirmModal
        open={!!deleteLocation}
        onClose={() => setDeleteLocation(null)}
        onConfirm={confirmDeleteLocation}
        loading={deleting}
        title="Delete warehouse location?"
        message={`This will permanently remove "${deleteLocation?.name}" (${deleteLocation?.code}). Locations with child locations can't be deleted.`}
        confirmLabel="Delete location"
      />
    </InventoryShell>
  );
}

function InventoryItemsTable({ rows, loading, onEdit, onDelete }: { rows: Record<string, any>[]; loading?: boolean; onEdit?: (row: Record<string, any>) => void; onDelete?: (row: Record<string, any>) => void }) {
  return (
    <DataTable
      rows={rows}
      loading={loading}
      empty="No inventory items found" csvFilename="inventory-items"
      columns={[
        {
          key: "product", label: "Product",
          render: (row) => {
            const p = row.product;
            if (!p) return "-";
            return <span><span className="font-semibold">{p.sku}</span><span className="text-ink/60"> — {p.name}</span></span>;
          }
        },
        {
          key: "warehouse", label: "Warehouse",
          render: (row) => {
            const w = row.warehouse;
            return w ? `${w.code} — ${w.name}` : "-";
          }
        },
        { key: "farm", label: "Farm", render: (row) => row.farm?.name ?? "—" },
        { key: "quantityOnHand", label: "On hand", align: "right", render: (row) => formatQtyForProduct(row.quantityOnHand, row.product) },
        { key: "reorderLevel", label: "Reorder at", render: (row) => formatQtyForProduct(row.reorderLevel, row.product) },
        { key: "status", label: "Status", render: (row) => row.status ?? "-" },
        {
          key: "stockBatches", label: "Batches",
          render: (row) => {
            const batches: any[] = row.stockBatches ?? [];
            const active = batches.filter((b) => b.quantityRemaining > 0);
            return active.length > 0 ? `${active.length} active` : "0";
          }
        },
        ...(onEdit || onDelete ? [{
          key: "actions", label: "", sortable: false, render: (row: Record<string, any>) => (
            <div className="flex items-center gap-1">
              {onEdit && (
                <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-ink/70 hover:bg-field" onClick={(e) => { e.stopPropagation(); onEdit(row); }} title="Edit item">
                  <Pencil className="h-3.5 w-3.5" /> Edit
                </button>
              )}
              {onDelete && (
                <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50" onClick={(e) => { e.stopPropagation(); onDelete(row); }} title="Delete item">
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
              )}
            </div>
          )
        }] : [])
      ]}
    />
  );
}

function LocationsTable({ rows, loading, onEdit, onDelete }: { rows: LocationRow[]; loading?: boolean; onEdit?: (row: LocationRow) => void; onDelete?: (row: LocationRow) => void }) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (
    <DataTable<LocationRow>
      rows={rows}
      loading={loading}
      empty="No warehouse locations found"
      columns={[
        { key: "code", label: "Code" },
        { key: "name", label: "Name" },
        { key: "warehouse", label: "Warehouse", render: (row) => row.warehouse ? `${row.warehouse.code} — ${row.warehouse.name}` : "-" },
        { key: "parentId", label: "Parent", render: (row) => row.parentId ? (byId.get(row.parentId)?.name ?? row.parentId) : "—" },
        { key: "barcode", label: "Barcode", render: (row) => row.barcode ?? "-" },
        { key: "status", label: "Status" },
        ...(onEdit || onDelete ? [{
          key: "actions", label: "", sortable: false, render: (row: LocationRow) => (
            <div className="flex items-center gap-1">
              {onEdit && (
                <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-ink/70 hover:bg-field" onClick={(e) => { e.stopPropagation(); onEdit(row); }} title="Edit location">
                  <Pencil className="h-3.5 w-3.5" /> Edit
                </button>
              )}
              {onDelete && (
                <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50" onClick={(e) => { e.stopPropagation(); onDelete(row); }} title="Delete location">
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
              )}
            </div>
          )
        }] : [])
      ]}
    />
  );
}

function SelectField({ label, value, options, onChange }: { label: string; value: string; options: Option[]; onChange: (value: string) => void }) {
  return (
    <FormField label={label}>
      <select className={inputClass} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.id} value={option.id}>{option.code ?? option.sku ?? option.product?.sku ?? ""} {option.name ?? option.product?.name ?? option.warehouse?.name ?? ""}</option>)}
      </select>
    </FormField>
  );
}

function SimpleRowsTable({ rows, loading }: { rows: Record<string, unknown>[]; loading?: boolean }) {
  if (loading && rows.length === 0) {
    return (
      <div className="app-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="h-8 w-52 animate-pulse rounded-md bg-ink/6" />
          <div className="h-4 w-20 animate-pulse rounded-md bg-ink/6" />
        </div>
        <div>
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex gap-6 border-b border-line/60 px-4 py-3.5">
              <div className="h-4 animate-pulse rounded bg-ink/6" style={{ width: `${14 + (i * 11) % 12}%` }} />
              <div className="h-4 animate-pulse rounded bg-ink/6" style={{ width: `${20 + (i * 7) % 18}%` }} />
              <div className="h-4 animate-pulse rounded bg-ink/6" style={{ width: `${10 + (i * 9) % 14}%` }} />
              <div className="h-4 flex-1 animate-pulse rounded bg-ink/6" />
            </div>
          ))}
        </div>
      </div>
    );
  }
  const HIDDEN = new Set(["id", "itemId", "companyId", "branchId", "deletedAt", "updatedAt"]);
  const keys = Object.keys(rows?.[0] ?? {}).filter((key) => !HIDDEN.has(key)).slice(0, 8);
  return <DataTable rows={rows} empty="No records found" columns={keys.map((key) => ({ key, label: key.replace(/([A-Z])/g, " $1"), render: (row: Record<string, unknown>) => {
    // This generic fallback table's rows don't carry a resolvable product
    // object (e.g. lowStockRows() returns product as a plain name string),
    // so there's no unit info to key off here — falls back to the kg/bags
    // default, same as before.
    if (key === "quantityOnHand") return formatQtyForProduct(row[key]);
    return typeof row[key] === "object" && row[key] !== null ? JSON.stringify(row[key]).slice(0, 80) : String(row[key] ?? "-").slice(0, 90);
  } }))} />;
}

function MovementsTable({ rows, loading }: { rows: Record<string, any>[]; loading?: boolean }) {
  return (
    <DataTable
      rows={rows}
      loading={loading}
      empty="No stock movements found" csvFilename="stock-movements"
      columns={[
        { key: "movementDate", label: "Date", render: (row) => row.movementDate ? new Date(row.movementDate).toLocaleDateString() : "-" },
        { key: "movementType", label: "Type", render: (row) => String(row.movementType ?? "").replace(/_/g, " ") },
        {
          key: "product", label: "Product",
          render: (row) => {
            const p = row.product;
            return p ? <span><span className="font-semibold">{p.sku}</span><span className="text-ink/60"> — {p.name}</span></span> : "-";
          }
        },
        { key: "quantity", label: "Quantity", align: "right", render: (row) => formatQtyForProduct(row.quantity, row.product) },
        {
          key: "warehouse", label: "Warehouse",
          render: (row) => {
            if (row.fromWarehouse && row.toWarehouse) return `${row.fromWarehouse.name} → ${row.toWarehouse.name}`;
            return (row.warehouse ?? row.fromWarehouse ?? row.toWarehouse)?.name ?? "-";
          }
        },
        { key: "stockBatch", label: "Batch", render: (row) => row.stockBatch?.batchNumber ?? "-" },
        { key: "notes", label: "Notes", render: (row) => String(row.notes ?? "-").slice(0, 60) },
      ]}
    />
  );
}

function ExpiryAlertsTable({ rows, loading }: { rows: Record<string, any>[]; loading?: boolean }) {
  return (
    <DataTable
      rows={rows}
      loading={loading}
      empty="No expiry alerts found" csvFilename="expiry-alerts"
      columns={[
        {
          key: "product", label: "Product",
          render: (row) => {
            const p = row.product;
            return p ? <span><span className="font-semibold">{p.sku}</span><span className="text-ink/60"> — {p.name}</span></span> : "-";
          }
        },
        { key: "warehouse", label: "Warehouse", render: (row) => row.warehouse?.name ?? "-" },
        { key: "stockBatch", label: "Batch", render: (row) => row.stockBatch?.batchNumber ?? "-" },
        { key: "expiryDate", label: "Expiry", render: (row) => row.expiryDate ? new Date(row.expiryDate).toLocaleDateString() : "-" },
        {
          key: "daysToExpiry", label: "Days left",
          render: (row) => {
            const d = Number(row.daysToExpiry);
            const cls = d <= 7 ? "font-semibold text-red-600" : d <= 14 ? "font-semibold text-amber-600" : "";
            return <span className={cls}>{d}</span>;
          }
        },
        { key: "quantityRemaining", label: "Qty remaining", align: "right", render: (row) => formatQtyForProduct(row.stockBatch?.quantityRemaining, row.product) },
      ]}
    />
  );
}


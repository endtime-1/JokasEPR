"use client";

import { FormEvent, useEffect, useState } from "react";
import { Percent, Scale } from "lucide-react";
import { FormField } from "./form-field";
import { ConfirmModal } from "./ui";
import { ApiEnvelope, apiFetch, invalidateCache } from "../lib/api";

type Kind = "BEANS" | "OIL" | "CAKE";
type Row = { warehouseId: string; warehouse: string; productId: string; product: string; kind: Kind; systemQty: number; averageCost: number };
type Preview = { rows: Row[]; lastOpening: { openedOn: string; note: string | null; lines: { product: string; warehouse: string; closedQty: number; openedQty: number }[] } | null };

const inputClass = "min-h-11 rounded-md border border-line px-3";
const BAG_KG = 50;
const KIND_LABEL: Record<Kind, string> = { BEANS: "Soya beans", OIL: "Soya oil", CAKE: "Soya cake" };
const UNIT: Record<Kind, string> = { BEANS: "kg", OIL: "litres", CAKE: "kg" };
const n = (v: number, d = 2) => v.toLocaleString("en-GH", { maximumFractionDigits: d });
const today = () => new Date().toISOString().slice(0, 10);

/** Close the soya books without deleting anything, count what is really there, and start from that. Also holds the oil allocation rate. */
export function SoyaOpeningPage() {
  const [data, setData] = useState<Preview | null>(null);
  const [siteId, setSiteId] = useState("");
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [cost, setCost] = useState<Record<string, string>>({});
  const [date, setDate] = useState(today());
  const [note, setNote] = useState("");
  const [sure, setSure] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [yieldPct, setYieldPct] = useState("");
  const [moisture, setMoisture] = useState(13);
  const [yieldNote, setYieldNote] = useState("");

  const key = (r: Row) => `${r.warehouseId}:${r.productId}`;

  async function load() {
    const [p, o, s] = await Promise.all([
      apiFetch<ApiEnvelope<Preview>>("/soya-processing/opening-stock"),
      apiFetch<ApiEnvelope<{ productionSites: { id: string }[] }>>("/soya-processing/options"),
      apiFetch<ApiEnvelope<{ maxMoisturePercent: number; expectedOilYieldPct: number }>>("/soya-processing/settings")
    ]);
    setData(p.data);
    setSiteId(o.data.productionSites[0]?.id ?? "");
    setCounted(Object.fromEntries(p.data.rows.map((r) => [key(r), String(r.systemQty)])));
    setCost(Object.fromEntries(p.data.rows.filter((r) => r.kind === "BEANS").map((r) => [key(r), r.averageCost ? String(r.averageCost) : ""])));
    setYieldPct(String(s.data.expectedOilYieldPct));
    setMoisture(s.data.maxMoisturePercent);
  }
  useEffect(() => { load().catch((e: any) => setError(e?.message ?? "Could not load the soya stock.")); }, []);

  async function saveYield(e: FormEvent) {
    e.preventDefault();
    setYieldNote(""); setError("");
    try {
      await apiFetch("/soya-processing/settings", { method: "PATCH", body: JSON.stringify({ maxMoisturePercent: moisture, expectedOilYieldPct: Number(yieldPct) }) });
      invalidateCache("/soya-processing", true);
      setYieldNote(`Saved. Every processing run from now on is credited ${yieldPct}% of the beans as oil.`);
    } catch (err: any) { setError(err?.message ?? "Could not save the oil rate."); }
  }

  const rows = data?.rows ?? [];
  const filled = rows.length > 0 && rows.every((r) => counted[key(r)] !== "" && Number(counted[key(r)]) >= 0);

  async function run() {
    setBusy(true); setError(""); setDone("");
    try {
      const body = {
        openingDate: date, productionSiteId: siteId, note: note.trim() || undefined, confirm: true,
        lines: rows.map((r) => ({ warehouseId: r.warehouseId, productId: r.productId, countedQty: Number(counted[key(r)]), ...(r.kind === "BEANS" && cost[key(r)] !== "" ? { unitCost: Number(cost[key(r)]) } : {}) }))
      };
      await apiFetch("/soya-processing/opening-stock", { method: "POST", body: JSON.stringify(body) });
      invalidateCache("/soya-processing", true);
      setAsking(false); setSure(false);
      setDone(`Done. The old soya stock is closed (every record is kept) and the counted stock is open from ${date}.`);
      await load();
    } catch (err: any) { setAsking(false); setError(err?.message ?? "Could not close and open the stock."); } finally { setBusy(false); }
  }

  return (
    <>
      <div className="mb-6">
        <h2 className="text-2xl font-semibold">Close and open soya stock</h2>
        <p className="text-sm text-ink/65">Nothing is deleted. Old deliveries, batches, sales and movements stay for your records. The stock levels are set to what you count today.</p>
      </div>
      {error && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {done && <p className="mb-4 rounded-md bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{done}</p>}

      <form onSubmit={saveYield} className="mb-6 flex flex-wrap items-end gap-4 rounded-md border border-line bg-white p-4 shadow-panel">
        <div className="flex items-center gap-2 text-sm font-semibold"><Percent aria-hidden className="h-4 w-4" /> Oil from every batch</div>
        <FormField label="Oil allocated (% of beans processed)">
          <input className={inputClass} type="number" min={0.1} max={50} step="0.01" value={yieldPct} onChange={(e) => setYieldPct(e.target.value)} required />
        </FormField>
        <button className="app-button-primary inline-flex min-h-11 items-center" type="submit">Save rate</button>
        <p className="basis-full text-xs text-ink/55">When a batch is saved without a measured oil figure, the system credits this share of the beans as oil (for example 2,000 kg of beans gives {n(2000 * (Number(yieldPct) || 0) / 100)} litres). Type a figure on the batch only when you really measured it.</p>
        {yieldNote && <p className="basis-full text-sm text-emerald-700">{yieldNote}</p>}
      </form>

      {data?.lastOpening && (
        <div className="mb-6 rounded-md border border-line bg-field/50 p-4 text-sm">
          <div className="font-semibold">Last opening: {data.lastOpening.openedOn}</div>
          <ul className="mt-1 list-disc pl-5 text-ink/70">
            {data.lastOpening.lines.map((l, i) => <li key={i}>{l.product} in {l.warehouse}: {n(l.closedQty)} closed, {n(l.openedQty)} opened</li>)}
          </ul>
        </div>
      )}

      <div className="rounded-md border border-line bg-white p-4 shadow-panel">
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold"><Scale aria-hidden className="h-4 w-4" /> Count what is really in store</div>
        {!data ? <p className="text-sm text-ink/60">Loading…</p> : rows.length === 0 ? <p className="text-sm text-ink/60">No soya stock is recorded in any store.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-ink/55"><th className="py-2 pr-3 font-medium">Item</th><th className="py-2 pr-3 font-medium">Store</th><th className="py-2 pr-3 text-right font-medium">System says</th><th className="py-2 pr-3 font-medium">You counted</th><th className="py-2 font-medium">Cost per kg</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const c = Number(counted[key(r)] || 0);
                  const diff = c - r.systemQty;
                  return (
                    <tr key={key(r)} className="border-t border-line align-top">
                      <td className="py-2 pr-3"><div className="font-medium">{r.product}</div><div className="text-xs text-ink/50">{KIND_LABEL[r.kind]}</div></td>
                      <td className="py-2 pr-3">{r.warehouse}</td>
                      <td className="py-2 pr-3 text-right">{n(r.systemQty)} {UNIT[r.kind]}{r.kind === "BEANS" && <div className="text-xs text-ink/50">{n(r.systemQty / BAG_KG)} bags</div>}</td>
                      <td className="py-2 pr-3">
                        <div className="flex items-center gap-2"><input className={`${inputClass} w-36`} type="number" min={0} step="any" value={counted[key(r)] ?? ""} onChange={(e) => setCounted({ ...counted, [key(r)]: e.target.value })} aria-label={`Counted ${r.product} in ${r.warehouse}`} /><span className="text-xs text-ink/50">{UNIT[r.kind]}</span></div>
                        <div className={`mt-1 text-xs ${Math.abs(diff) < 0.0001 ? "text-ink/50" : diff < 0 ? "text-red-700" : "text-emerald-700"}`}>{Math.abs(diff) < 0.0001 ? "Same as the system" : `${diff > 0 ? "+" : ""}${n(diff)} ${UNIT[r.kind]} against the system`}{r.kind === "BEANS" && c > 0 ? ` · ${n(c / BAG_KG)} bags` : ""}</div>
                      </td>
                      <td className="py-2">{r.kind === "BEANS" ? <input className={`${inputClass} w-28`} type="number" min={0} step="any" value={cost[key(r)] ?? ""} onChange={(e) => setCost({ ...cost, [key(r)]: e.target.value })} aria-label="Cost per kg" /> : <span className="text-xs text-ink/45">kept from the old stock</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {rows.length > 0 && (
          <div className="mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-3">
            <FormField label="Opening date"><input className={inputClass} type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></FormField>
            <div className="md:col-span-2"><FormField label="Note (optional)"><input className={`${inputClass} w-full`} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Stock count after the December audit" /></FormField></div>
            <label className="flex items-start gap-2 text-sm md:col-span-3"><input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} /><span>I have counted the stock above. Close the old soya stock levels and open these counted quantities instead. Every old record is kept.</span></label>
            <button type="button" className="app-button-primary inline-flex min-h-11 items-center justify-center md:col-span-3" disabled={!sure || !filled || !siteId || busy} onClick={() => setAsking(true)}>Close the old stock and open the counted stock</button>
          </div>
        )}
      </div>

      <ConfirmModal open={asking} onClose={() => setAsking(false)} onConfirm={run} title="Close and open the soya stock?" message={`All soya beans, oil and cake levels listed above are set to the quantities you counted, from ${date}. Old records are not deleted. This cannot be undone from this page.`} confirmLabel="Yes, close and open" loading={busy} />
    </>
  );
}

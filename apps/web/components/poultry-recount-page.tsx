"use client";

// Bird recount, pen by pen: pick a house and every pen of it appears with the flock batch it holds and the count the system
// expects. Type what was counted in each pen and save once. Each pen is saved with the same endpoint as a single recount,
// so the same server rules apply, and a pen the server turns down is shown beside that pen without stopping the others.
import { useEffect, useMemo, useState } from "react";
import { CircleAlert, CircleCheckBig } from "lucide-react";
import { ApiEnvelope, apiFetch, invalidateCache } from "../lib/api";
import { FormField } from "./form-field";

type House = { id: string; code?: string; name: string; farmId: string };
type Farm = { id: string; name: string };
type Row = {
  penId: string; penCode: string; penName: string | null; batchId: string; batchCode: string; batchName: string; birdType: string;
  placed: number; expected: number; lastCount: { date: string; counted: number; delta: number } | null;
};
type Sheet = { house: { id: string; code: string; name: string }; rows: Row[] };
type Outcome = { state: "saved" | "error"; text: string };

const inputClass = "min-h-11 rounded-md border border-line px-3";
const today = () => new Date().toISOString().slice(0, 10);
const newKey = () => `recount-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const nf = (n: number) => n.toLocaleString("en-GH");
const signed = (n: number) => (n > 0 ? `+${nf(n)}` : nf(n));

export function PoultryRecountPage() {
  const [farms, setFarms] = useState<Farm[]>([]);
  const [houses, setHouses] = useState<House[]>([]);
  const [houseId, setHouseId] = useState("");
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState("");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Record<string, Outcome>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [banner, setBanner] = useState("");

  useEffect(() => {
    apiFetch<ApiEnvelope<{ farms: Farm[]; houses: House[] }>>("/poultry/options")
      .then((r) => { setFarms(r.data.farms ?? []); setHouses(r.data.houses ?? []); })
      .catch((e: any) => setError(e?.message ?? "Could not load the houses."));
  }, []);

  async function loadSheet(id: string) {
    setLoading(true); setError(""); setBanner(""); setOutcome({});
    try {
      const r = await apiFetch<ApiEnvelope<Sheet>>(`/poultry/recount-sheet?poultryHouseId=${encodeURIComponent(id)}`);
      setSheet(r.data);
      setCounted({});
      setKeys({});
    } catch (e: any) { setSheet(null); setError(e?.message ?? "Could not load the pens."); } finally { setLoading(false); }
  }
  useEffect(() => { if (houseId) void loadSheet(houseId); else setSheet(null); }, [houseId]);

  const farmName = useMemo(() => new Map(farms.map((f) => [f.id, f.name])), [farms]);
  const rows = sheet?.rows ?? [];
  const filled = rows.filter((r) => counted[r.penId] !== undefined && counted[r.penId] !== "");
  const bad = filled.filter((r) => !/^\d+$/.test(counted[r.penId]));

  async function save() {
    setBusy(true); setError(""); setBanner("");
    const next: Record<string, Outcome> = {};
    const usedKeys = { ...keys };
    for (const r of filled) {
      const key = usedKeys[r.penId] ?? newKey();
      usedKeys[r.penId] = key;
      try {
        const res = await apiFetch<{ data: { delta: number; expectedTotal: number } }>("/poultry/count-adjustments", {
          method: "POST",
          body: JSON.stringify({ flockBatchId: r.batchId, penId: r.penId, recordDate: date, countedTotal: Number(counted[r.penId]), reason: reason.trim() || undefined, idempotencyKey: key })
        });
        next[r.penId] = { state: "saved", text: `Saved. System expected ${nf(res.data.expectedTotal)}, ${res.data.delta === 0 ? "the same" : signed(res.data.delta)}.` };
      } catch (e: any) {
        next[r.penId] = { state: "error", text: e?.message ?? "Not saved." };
      }
    }
    setKeys(usedKeys);
    setOutcome(next);
    const saved = Object.values(next).filter((o) => o.state === "saved").length;
    const failed = Object.values(next).length - saved;
    setBanner(failed === 0 ? `All ${saved} pen counts are saved.` : `${saved} saved, ${failed} not saved. Fix the red ones and save again; the saved pens will not be counted twice.`);
    invalidateCache("/poultry", true);
    setBusy(false);
    // Reload so every pen shows its new expected count and last count; keep what failed typed in.
    if (houseId) {
      try {
        const r = await apiFetch<ApiEnvelope<Sheet>>(`/poultry/recount-sheet?poultryHouseId=${encodeURIComponent(houseId)}`);
        setSheet(r.data);
        setCounted((c) => Object.fromEntries(Object.entries(c).filter(([id]) => next[id]?.state !== "saved")));
        setKeys((k) => Object.fromEntries(Object.entries(k).filter(([id]) => next[id]?.state !== "saved")));
      } catch { /* the saved counts stand; the list refreshes on the next open */ }
    }
  }

  const totalExpected = rows.reduce((n, r) => n + r.expected, 0);
  const totalCounted = filled.reduce((n, r) => n + (Number(counted[r.penId]) || 0), 0);
  const totalExpectedOfFilled = filled.reduce((n, r) => n + r.expected, 0);

  return (
    <>
      <div className="mb-6">
        <h2 className="text-2xl font-semibold">Bird recount, pen by pen</h2>
        <p className="text-sm text-ink/65">Pick a house. Each pen shows the flock batch it holds and the count the system expects. Count the birds, type the number, and save the whole house at once. A pen you leave blank is skipped.</p>
      </div>
      {error && <p className="mb-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {banner && <p className="mb-4 rounded-md border border-line bg-field px-4 py-3 text-sm text-ink/80">{banner}</p>}

      <div className="mb-5 grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel md:grid-cols-3">
        <FormField label="House">
          <select className={inputClass} value={houseId} onChange={(e) => setHouseId(e.target.value)}>
            <option value="">Choose a house…</option>
            {houses.map((h) => <option key={h.id} value={h.id}>{h.name}{farmName.get(h.farmId) ? ` — ${farmName.get(h.farmId)}` : ""}</option>)}
          </select>
        </FormField>
        <FormField label="Count date"><input type="date" className={inputClass} value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></FormField>
        <FormField label="Reason (optional)"><input className={inputClass} value={reason} maxLength={240} onChange={(e) => setReason(e.target.value)} placeholder="e.g. monthly recount" /></FormField>
      </div>

      {loading && <p className="text-sm text-ink/60">Loading the pens…</p>}
      {sheet && !loading && rows.length === 0 && <p className="rounded-md border border-line bg-white p-4 text-sm text-ink/70">No pen in this house holds an active flock batch, so there is nothing to count.</p>}

      {sheet && rows.length > 0 && (
        <div className="rounded-md border border-line bg-white p-4 shadow-panel">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-ink/50">
                  <th className="py-2 pr-3 font-semibold">Pen</th>
                  <th className="py-2 pr-3 font-semibold">Belongs to (flock batch)</th>
                  <th className="py-2 pr-3 text-right font-semibold">System expects</th>
                  <th className="py-2 pr-3 font-semibold">Birds counted</th>
                  <th className="py-2 pr-3 font-semibold">Difference</th>
                  <th className="py-2 font-semibold">Last count</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const raw = counted[r.penId] ?? "";
                  const valid = /^\d+$/.test(raw);
                  const diff = valid ? Number(raw) - r.expected : null;
                  const o = outcome[r.penId];
                  return (
                    <tr key={r.penId} className="border-t border-line align-top">
                      <td className="py-2 pr-3"><div className="font-semibold">{r.penCode}</div>{r.penName && <div className="text-xs text-ink/50">{r.penName}</div>}</td>
                      <td className="py-2 pr-3"><div className="font-semibold">{r.batchName}</div><div className="text-xs text-ink/50">{r.batchCode} · {r.birdType.toLowerCase()}</div></td>
                      <td className="py-2 pr-3 text-right tabular-nums">{nf(r.expected)}<div className="text-xs text-ink/45">{nf(r.placed)} placed</div></td>
                      <td className="py-2 pr-3">
                        <input className={`${inputClass} w-32 ${raw !== "" && !valid ? "border-red-400" : ""}`} inputMode="numeric" value={raw} onChange={(e) => setCounted({ ...counted, [r.penId]: e.target.value.trim() })} aria-label={`Birds counted in pen ${r.penCode}, ${r.batchName}`} placeholder="count" />
                        {o && <div className={`mt-1 flex items-start gap-1 text-xs ${o.state === "saved" ? "text-green-700" : "text-red-700"}`}>{o.state === "saved" ? <CircleCheckBig className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}<span>{o.text}</span></div>}
                      </td>
                      <td className={`py-2 pr-3 tabular-nums ${diff === null ? "text-ink/40" : diff === 0 ? "text-ink/60" : diff < 0 ? "text-red-700" : "text-emerald-700"}`}>{diff === null ? "—" : diff === 0 ? "Same" : signed(diff)}</td>
                      <td className="py-2 text-xs text-ink/55">{r.lastCount ? `${nf(r.lastCount.counted)} on ${r.lastCount.date}` : "Never counted"}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-line font-semibold">
                  <td className="py-2 pr-3" colSpan={2}>House total</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{nf(totalExpected)}</td>
                  <td className="py-2 pr-3 tabular-nums" colSpan={4}>{filled.length > 0 ? `${nf(totalCounted)} counted in ${filled.length} ${filled.length === 1 ? "pen" : "pens"} (system expected ${nf(totalExpectedOfFilled)} there, ${signed(totalCounted - totalExpectedOfFilled)})` : ""}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="app-button-primary min-h-11 disabled:opacity-50" disabled={busy || filled.length === 0 || bad.length > 0} onClick={() => void save()}>
              {busy ? "Saving…" : filled.length > 0 ? `Save ${filled.length} pen ${filled.length === 1 ? "count" : "counts"}` : "Save counts"}
            </button>
            {bad.length > 0 && <span className="text-sm text-red-700">Counts must be whole numbers, no letters or decimals.</span>}
          </div>
        </div>
      )}
    </>
  );
}

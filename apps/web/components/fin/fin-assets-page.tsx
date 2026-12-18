"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Download, Plus } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { Badge, Modal, Spinner, useConfirm } from "../ui";
import { FinAccount, amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type Asset = { id: string; code: string; name: string; category: string; purchaseDate: string; cost: number; lifeMonths: number; depreciation: number; bookValue: number; lastPeriod: string | null; status: "ACTIVE" | "DISPOSED"; disposalDate: string | null };
type Run = { period: string; journalEntryId: string; amount: number; assets: number };
type Preview = { period: string; total: number; behind: string[]; lines: { assetId: string; code: string; name: string; amount: number }[] };
type PayAccount = { id: string; name: string; isActive: boolean };

const th = "px-3 py-3 text-xs uppercase tracking-wide text-ink/50";
const num = "px-3 py-2 text-right tabular-nums";

export function FinAssetsPage() {
  const confirm = useConfirm();
  useFinHeader("Fixed assets", "Buildings, machines, vehicles and equipment, and their depreciation");
  const canPost = useFinPermission("fin.accounting.post");
  const canVoid = useFinPermission("fin.accounting.void");
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [period, setPeriod] = useState(today().slice(0, 7));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [adding, setAdding] = useState(false);
  const [selling, setSelling] = useState<Asset | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    finGet<Asset[]>("/assets").then((r) => setAssets(r.data)).catch((e) => setError(errMsg(e)));
    finGet<Run[]>("/assets/depreciation").then((r) => setRuns(r.data)).catch(() => undefined);
  }, []);
  useEffect(load, [load]);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      setNote(await fn());
      setPreview(null);
      load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const withReason = (question: string, fn: (reason: string) => Promise<string>) => {
    const reason = window.prompt(question)?.trim();
    if (reason) void act(() => fn(reason));
  };

  const live = assets?.filter((a) => a.status === "ACTIVE") ?? [];
  const sum = (key: "cost" | "depreciation" | "bookValue") => live.reduce((n, a) => n + Math.round(a[key] * 100), 0) / 100;

  return (
    <FinGuard permission="fin.accounting.view">
      <div className="space-y-4">
        {assets && (
          <div className="grid gap-3 sm:grid-cols-3">
            {([["What the assets cost", sum("cost")], ["Depreciation so far", sum("depreciation")], ["Worth now", sum("bookValue")]] as const).map(([label, v]) => (
              <div key={label} className="app-card p-5"><div className="text-sm font-medium text-muted">{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums text-ink">{amount(v)}</div></div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1" />
          {assets && <button className="app-button-secondary" onClick={() => downloadRowsAsCsv(`assets-${today()}.csv`, [{ key: "code", label: "Code" }, { key: "name", label: "Asset" }, { key: "category", label: "Type" }, { key: "purchaseDate", label: "Bought" }, { key: "cost", label: "Cost" }, { key: "depreciation", label: "Depreciation" }, { key: "bookValue", label: "Value now" }, { key: "status", label: "Status" }], assets)}><Download className="h-4 w-4" aria-hidden /> CSV</button>}
          {canPost && <button className="app-button-primary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> Add asset</button>}
        </div>
        {note && <p className="rounded-lg border border-line bg-field px-4 py-3 text-sm text-ink/70">{note}</p>}
        <ErrorNote message={error} />
        {!assets && !error && <div className="flex justify-center py-16"><Spinner /></div>}

        {assets && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="border-b border-line text-left">
                <tr><th className={th}>Asset</th><th className={th}>Bought</th><th className={`${th} text-right`}>Cost</th><th className={`${th} text-right`}>Depreciation</th><th className={`${th} text-right`}>Value now</th><th className={th} /></tr>
              </thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.id} className={`border-t border-line/60 ${a.status === "DISPOSED" ? "opacity-60" : ""}`}>
                    <td className="px-3 py-2">{a.name}<span className="block text-xs text-ink/45">{a.code} · {a.category} · {a.lifeMonths} months{a.lastPeriod ? ` · charged to ${a.lastPeriod}` : ""}</span></td>
                    <td className="whitespace-nowrap px-3 py-2">{a.purchaseDate}</td>
                    <td className={num}>{amount(a.cost)}</td>
                    <td className={num}>{amount(a.depreciation)}</td>
                    <td className={`${num} font-semibold`}>{amount(a.bookValue)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-xs">
                      {a.status === "DISPOSED" ? (
                        <>
                          <Badge variant="neutral">disposed {a.disposalDate}</Badge>
                          {canVoid && <button className="ml-2 underline" onClick={() => withReason(`Undo the disposal of ${a.name}? Say why:`, async (reason) => { await finSend("POST", `/assets/${a.id}/undo-disposal`, { reason }); return "Disposal undone."; })}>Undo</button>}
                        </>
                      ) : (
                        canPost && (
                          <>
                            <button className="underline" onClick={() => setSelling(a)}>Sell or scrap</button>
                            {!a.lastPeriod && <button className="ml-2 underline" onClick={async () => (await confirm({ message: `Remove ${a.name}? Only for an entry made by mistake.`, confirmLabel: "Remove", variant: "danger" })) && void act(async () => { await finSend("DELETE", `/assets/${a.id}`); return "Removed."; })}>Remove</button>}
                          </>
                        )
                      )}
                    </td>
                  </tr>
                ))}
                {assets.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-ink/50">No assets yet. Add your buildings, mill machines, vehicles and equipment.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        <div className="app-card space-y-3 p-4">
          <p className="text-sm font-bold">Monthly depreciation</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs text-ink/55">Month<input type="month" className="app-control" value={period} onChange={(e) => { setPeriod(e.target.value); setPreview(null); }} /></label>
            <button className="app-button-secondary" disabled={!period} onClick={() => finGet<Preview>(`/assets/depreciation/preview?period=${period}`).then((r) => { setPreview(r.data); setError(""); }).catch((e) => setError(errMsg(e)))}>Show what will be charged</button>
          </div>
          {preview && (
            <div className="rounded-lg border border-line p-3 text-sm">
              {preview.behind.length > 0 && <p className="mb-2 font-semibold text-red-600">Earlier months have not been charged for: {preview.behind.join(", ")}. Charge those first.</p>}
              {preview.lines.map((l) => <div key={l.assetId} className="flex justify-between"><span>{l.code} {l.name}</span><span className="tabular-nums">{amount(l.amount)}</span></div>)}
              {preview.lines.length === 0 && <p className="text-ink/60">Nothing to charge for this month.</p>}
              {preview.lines.length > 0 && (
                <div className="mt-2 flex items-center justify-between border-t border-line pt-2 font-bold">
                  <span>Total {amount(preview.total)}</span>
                  {canPost && <button className="app-button-primary" disabled={busy || preview.behind.length > 0} onClick={() => void act(async () => { await finSend("POST", "/assets/depreciation", { period: preview.period }); return `Depreciation for ${preview.period} posted.`; })}>Post to the books</button>}
                </div>
              )}
            </div>
          )}
          {runs.length > 0 && (
            <ul className="divide-y divide-line text-sm">
              {runs.slice(0, 12).map((r, i) => (
                <li key={r.journalEntryId} className="flex items-center justify-between py-1.5">
                  <span>{r.period} · {r.assets} asset(s)</span>
                  <span className="flex items-center gap-3 tabular-nums">{amount(r.amount)}{canVoid && i === 0 && <button className="text-xs underline" onClick={() => withReason(`Undo depreciation for ${r.period}? Say why:`, async (reason) => { await finSend("POST", `/assets/depreciation/${r.period}/undo`, { reason }); return "Undone."; })}>Undo</button>}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {adding && <AddAsset onClose={() => setAdding(false)} onDone={() => { setAdding(false); setNote("Asset added."); load(); }} />}
      {selling && <SellAsset asset={selling} onClose={() => setSelling(null)} onDone={(gain) => { setSelling(null); setNote(gain === 0 ? "Disposed at book value." : gain > 0 ? `Disposed with a gain of ${amount(gain)}.` : `Disposed with a loss of ${amount(-gain)}.`); load(); }} />}
    </FinGuard>
  );
}

function usePay() {
  const [pay, setPay] = useState<PayAccount[]>([]);
  useEffect(() => {
    finGet<PayAccount[]>("/banking/accounts").then((r) => setPay(r.data.filter((a) => a.isActive))).catch(() => undefined);
  }, []);
  return pay;
}

function AddAsset({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const pay = usePay();
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [f, setF] = useState({ name: "", accountId: "", purchaseDate: today(), cost: "", salvage: "", years: "5", how: "RECORDED", paymentAccountId: "", opening: "", startPeriod: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));

  useEffect(() => {
    // Fixed asset accounts are the ones under the 16xx heading of the chart.
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setAccounts(r.data.filter((a) => a.type === "ASSET" && a.isPostable && a.isActive && !a.systemRole && a.code.startsWith("16")))).catch(() => undefined);
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await finSend("POST", "/assets", {
        name: f.name.trim(),
        accountId: f.accountId,
        purchaseDate: f.purchaseDate,
        cost: f.cost,
        salvage: f.salvage || 0,
        lifeMonths: Math.round(Number(f.years) * 12),
        acquisition: f.how,
        ...(f.how === "PAID" ? { paymentAccountId: f.paymentAccountId } : { openingDepreciation: f.opening || 0 }),
        ...(f.startPeriod ? { startPeriod: f.startPeriod } : {})
      });
      onDone();
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="Add a fixed asset">
      <form onSubmit={save} className="space-y-3 text-sm">
        <ErrorNote message={error} />
        <label className="grid gap-1">Name<input className="app-control" value={f.name} onChange={(e) => set({ name: e.target.value })} minLength={2} required /></label>
        <label className="grid gap-1">Type
          <select className="app-control" value={f.accountId} onChange={(e) => set({ accountId: e.target.value })} required>
            <option value="">Choose</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-3">
          <label className="grid flex-1 gap-1">Date bought<input type="date" className="app-control" value={f.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} required /></label>
          <label className="grid flex-1 gap-1">Cost<input className="app-control" inputMode="decimal" value={f.cost} onChange={(e) => set({ cost: e.target.value })} required /></label>
        </div>
        <div className="flex flex-wrap gap-3">
          <label className="grid flex-1 gap-1">Years it will last<input className="app-control" inputMode="decimal" value={f.years} onChange={(e) => set({ years: e.target.value })} required /></label>
          <label className="grid flex-1 gap-1">Worth at the end (optional)<input className="app-control" inputMode="decimal" value={f.salvage} onChange={(e) => set({ salvage: e.target.value })} /></label>
        </div>
        <label className="grid gap-1">How does it enter the books?
          <select className="app-control" value={f.how} onChange={(e) => set({ how: e.target.value })}>
            <option value="RECORDED">Already in the books (opening balances, a bill or a journal)</option>
            <option value="PAID">Bought now: post the payment</option>
          </select>
        </label>
        {f.how === "PAID" ? (
          <label className="grid gap-1">Paid from
            <select className="app-control" value={f.paymentAccountId} onChange={(e) => set({ paymentAccountId: e.target.value })} required>
              <option value="">Choose</option>
              {pay.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        ) : (
          <div className="flex flex-wrap gap-3">
            <label className="grid flex-1 gap-1">Depreciation already charged<input className="app-control" inputMode="decimal" value={f.opening} onChange={(e) => set({ opening: e.target.value })} placeholder="0" /></label>
            <label className="grid flex-1 gap-1">Charge from month<input type="month" className="app-control" value={f.startPeriod} onChange={(e) => set({ startPeriod: e.target.value })} /></label>
          </div>
        )}
        <p className="text-xs text-ink/55">Equal amounts each month. For something you already owned, set the month your books start (for example January 2027).</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="app-button-secondary" onClick={onClose}>Cancel</button>
          <button className="app-button-primary" disabled={busy}>{busy ? <Spinner size="sm" /> : null} Save</button>
        </div>
      </form>
    </Modal>
  );
}

function SellAsset({ asset, onClose, onDone }: { asset: Asset; onClose: () => void; onDone: (gain: number) => void }) {
  const pay = usePay();
  const [date, setDate] = useState(today());
  const [proceeds, setProceeds] = useState("0");
  const [account, setAccount] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await finSend<{ gain: number }>("POST", `/assets/${asset.id}/dispose`, { date, proceeds, ...(Number(proceeds) > 0 ? { paymentAccountId: account } : {}) });
      onDone(r.data.gain);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`Sell or scrap ${asset.name}`}>
      <form onSubmit={save} className="space-y-3 text-sm">
        <ErrorNote message={error} />
        <p className="text-ink/60">Its value in the books now is {amount(asset.bookValue)}.</p>
        <label className="grid gap-1">Date<input type="date" className="app-control" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
        <label className="grid gap-1">Money received (0 if scrapped)<input className="app-control" inputMode="decimal" value={proceeds} onChange={(e) => setProceeds(e.target.value)} required /></label>
        {Number(proceeds) > 0 && (
          <label className="grid gap-1">Money went into
            <select className="app-control" value={account} onChange={(e) => setAccount(e.target.value)} required>
              <option value="">Choose</option>
              {pay.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="app-button-secondary" onClick={onClose}>Cancel</button>
          <button className="app-button-primary" disabled={busy}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

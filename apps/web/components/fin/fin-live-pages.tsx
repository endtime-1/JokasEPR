"use client";

import { useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { Badge, Spinner } from "../ui";
import { amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

const th = "px-3 py-3 text-xs uppercase tracking-wide text-ink/50";
const num = "px-3 py-2 text-right tabular-nums";

type Owed = { id: string; code: string; name: string; phone: string | null; balance: number; overdue: number; documents: { number: string; date: string; due: string | null; balance: number }[] };
type Person = { id: string; code: string; name: string; phone: string | null };
type Live = { debtors: { rows: Owed[]; total: number; overdue: number }; creditors: { rows: Owed[]; total: number; overdue: number }; customers: Person[]; suppliers: Person[] };

const TABS = [["debtors", "Who owes us"], ["creditors", "Whom we owe"], ["customers", "Customers"], ["suppliers", "Suppliers"]] as const;
type Tab = (typeof TABS)[number][0];

export function FinLivePage() {
  useFinHeader("Live from main system", "Customers, suppliers and what is owed, as the main system has it now");
  const canImport = useFinPermission("fin.accounting.post");
  const [data, setData] = useState<Live | null>(null);
  const [tab, setTab] = useState<Tab>("debtors");
  const [open, setOpen] = useState("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    finGet<Live>("/live").then((r) => setData(r.data)).catch((e) => setError(errMsg(e)));
  }, []);
  useEffect(load, [load]);

  async function importContacts() {
    setBusy(true);
    setError("");
    try {
      const r = await finSend<{ added: number; failed: string[] }>("POST", "/live/import-contacts");
      setNote(`${r.data.added} added to Contacts.${r.data.failed.length ? ` ${r.data.failed.length} could not be added: ${r.data.failed.slice(0, 5).join("; ")}` : ""}`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function importItems() {
    setBusy(true);
    setError("");
    try {
      const r = await finSend<{ added: number; failed: string[] }>("POST", "/live/import-items");
      setNote(`${r.data.added} added to Items.${r.data.failed.length ? ` Not added: ${r.data.failed.slice(0, 5).join("; ")}` : ""}`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const match = (p: { name: string; code: string }) => `${p.name} ${p.code}`.toLowerCase().includes(search.trim().toLowerCase());
  const owed = tab === "debtors" || tab === "creditors" ? data?.[tab] : undefined;

  function csv() {
    if (!data) return;
    if (owed) downloadRowsAsCsv(`${tab}-${today()}.csv`, [{ key: "code", label: "Code" }, { key: "name", label: "Name" }, { key: "phone", label: "Phone" }, { key: "balance", label: "Balance" }, { key: "overdue", label: "Overdue" }], owed.rows);
    else downloadRowsAsCsv(`${tab}-${today()}.csv`, [{ key: "code", label: "Code" }, { key: "name", label: "Name" }, { key: "phone", label: "Phone" }], data[tab as "customers" | "suppliers"]);
  }

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <p className="rounded-lg border border-line bg-field px-4 py-3 text-sm text-ink/70">These figures are read straight from the main system. They are <b>not</b> posted into the finance books, so there is nothing to clear later. Use them to prepare your opening balances.</p>
        <div className="flex flex-wrap items-center gap-2">
          {TABS.map(([key, label]) => (
            <button key={key} className={tab === key ? "app-button-primary" : "app-button-secondary"} onClick={() => { setTab(key); setOpen(""); }}>{label}</button>
          ))}
          <div className="flex-1" />
          <input className="app-control w-48" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
          <button className="app-button-secondary" onClick={csv}><Download className="h-4 w-4" aria-hidden /> CSV</button>
          {canImport && <button className="app-button-secondary" disabled={busy} onClick={() => void importContacts()}>{busy ? <Spinner size="sm" /> : null} Bring into Contacts</button>}
          {canImport && <button className="app-button-secondary" disabled={busy} onClick={() => void importItems()}>Bring in products &amp; ingredients</button>}
        </div>
        {note && <p className="rounded-lg border border-line bg-field px-4 py-3 text-sm text-ink/70">{note}</p>}
        <ErrorNote message={error} />
        {!data && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && owed && (
          <>
            <div className="app-card flex flex-wrap gap-8 p-4">
              <div><p className="text-xs uppercase text-ink/50">Total</p><p className="text-xl font-bold tabular-nums">{amount(owed.total)}</p></div>
              <div><p className="text-xs uppercase text-ink/50">Overdue</p><p className="text-xl font-bold tabular-nums">{amount(owed.overdue)}</p></div>
            </div>
            <div className="app-card overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead className="border-b border-line text-left"><tr><th className={th}>Name</th><th className={th}>Phone</th><th className={`${th} text-right`}>Balance</th><th className={`${th} text-right`}>Overdue</th></tr></thead>
                <tbody>
                  {owed.rows.filter(match).map((r) => (
                    <FragmentRow key={r.id} row={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? "" : r.id)} />
                  ))}
                  {owed.rows.length === 0 && <tr><td colSpan={4} className="px-3 py-8 text-center text-ink/50">Nothing outstanding.</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
        {data && !owed && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead className="border-b border-line text-left"><tr><th className={th}>Code</th><th className={th}>Name</th><th className={th}>Phone</th></tr></thead>
              <tbody>
                {data[tab as "customers" | "suppliers"].filter(match).map((p) => (
                  <tr key={p.id} className="border-t border-line/60"><td className="px-3 py-2 font-mono text-xs">{p.code}</td><td className="px-3 py-2">{p.name}</td><td className="px-3 py-2">{p.phone}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </FinGuard>
  );
}

function FragmentRow({ row, open, onToggle }: { row: Owed; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="border-t border-line/60">
        <td className="px-3 py-2"><button className="font-semibold hover:text-brand hover:underline" onClick={onToggle} aria-expanded={open}>{row.name}</button></td>
        <td className="px-3 py-2">{row.phone}</td>
        <td className={num}>{amount(row.balance)}</td>
        <td className={num}>{row.overdue ? amount(row.overdue) : ""}</td>
      </tr>
      {open && row.documents.map((d) => (
        <tr key={d.number} className="bg-field/40 text-xs text-ink/70">
          <td className="px-6 py-1" colSpan={2}>{d.number} · {d.date}{d.due ? ` · due ${d.due}` : ""}</td>
          <td className={num}>{amount(d.balance)}</td>
          <td />
        </tr>
      ))}
    </>
  );
}

// ─── profitability ────────────────────────────────────────────────────────────

type ProductRow = { product: string; sku: string; unit: string; sold: number; revenue: number; unitCost: number | null; cost: number | null; profit: number | null; marginPct: number | null };
type Products = { from: string; to: string; rows: ProductRow[]; totals: { revenue: number; cost: number; profit: number; uncosted: number }; soya: { revenue: number; cost: number; profit: number }; eggs: { crates: number; revenue: number } };

export function FinProductProfitPage() {
  useFinHeader("Product profitability", "What each product sold for against what it cost to make");
  const [from, setFrom] = useState(`${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today());
  const [data, setData] = useState<Products | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (from && to) finGet<Products>(`/reports/product-profitability?from=${from}&to=${to}`).then((r) => { setData(r.data); setError(""); }).catch((e) => setError(errMsg(e)));
  }, [from, to]);

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-xs text-ink/55">From<input type="date" className="app-control" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="grid gap-1 text-xs text-ink/55">To<input type="date" className="app-control" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <div className="flex-1" />
          {data && <button className="app-button-secondary" onClick={() => downloadRowsAsCsv(`product-profit-${data.from}-to-${data.to}.csv`, [{ key: "product", label: "Product" }, { key: "unit", label: "Unit" }, { key: "sold", label: "Sold" }, { key: "revenue", label: "Revenue" }, { key: "unitCost", label: "Cost per unit" }, { key: "cost", label: "Cost" }, { key: "profit", label: "Profit" }], data.rows)}><Download className="h-4 w-4" aria-hidden /> CSV</button>}
        </div>
        <ErrorNote message={error} />
        {!data && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && (
          <>
            {data.totals.uncosted > 0 && <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{data.totals.uncosted} product(s) have no production cost recorded, so no profit is shown for them.</p>}
            <div className="app-card overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="border-b border-line text-left">
                  <tr><th className={th}>Product</th>{["Sold", "Revenue", "Cost per unit", "Cost", "Profit", "Margin"].map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.sku} className="border-t border-line/60">
                      <td className="px-3 py-2">{r.product}<span className="block text-xs text-ink/45">per {r.unit}</span></td>
                      <td className={num}>{r.sold}</td>
                      <td className={num}>{amount(r.revenue)}</td>
                      <td className={num}>{r.unitCost === null ? "no cost" : amount(r.unitCost)}</td>
                      <td className={num}>{r.cost === null ? "" : amount(r.cost)}</td>
                      <td className={`${num} font-semibold ${(r.profit ?? 0) < 0 ? "text-red-600" : ""}`}>{r.profit === null ? "" : amount(r.profit)}</td>
                      <td className={num}>{r.marginPct === null ? "" : `${r.marginPct}%`}</td>
                    </tr>
                  ))}
                  {data.rows.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-ink/50">No approved sales orders in this period.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="app-card p-4 text-sm"><p className="font-bold">Soya (oil and cake together)</p><p>Sales {amount(data.soya.revenue)} · Production cost {amount(data.soya.cost)} · Profit {amount(data.soya.profit)}</p></div>
              <div className="app-card p-4 text-sm"><p className="font-bold">Eggs</p><p>{data.eggs.crates} crates sold for {amount(data.eggs.revenue)}. Egg costs are under Flock costs.</p></div>
            </div>
            <p className="text-xs text-ink/50">A management view from sales orders and production records, not the ledger. Order-level discounts are not spread over products.</p>
          </>
        )}
      </div>
    </FinGuard>
  );
}

type Flock = { id: string; code: string; name: string; startDate: string; openingBirds: number; deaths: number; birdsLeft: number; chicks: number; feed: number; health: number; other: number; total: number; costPerBird: number | null; goodEggs: number; costPerCrate: number | null; missingFeedCost: boolean };

export function FinFlockCostsPage() {
  useFinHeader("Flock costs", "What each flock has cost so far, per bird and per crate of eggs");
  const [closed, setClosed] = useState(false);
  const [rows, setRows] = useState<Flock[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    finGet<Flock[]>(`/reports/flock-costs?includeClosed=${closed}`).then((r) => setRows(r.data)).catch((e) => setError(errMsg(e)));
  }, [closed]);

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Include closed flocks</label>
        <ErrorNote message={error} />
        {!rows && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {rows && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="border-b border-line text-left">
                <tr><th className={th}>Flock</th>{["Birds left", "Chicks", "Feed", "Health", "Other", "Total cost", "Per bird", "Per crate"].map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((f) => (
                  <tr key={f.id} className="border-t border-line/60">
                    <td className="px-3 py-2">{f.name}<span className="block text-xs text-ink/45">{f.code} · since {f.startDate}</span>{f.missingFeedCost && <Badge variant="danger">feed has no cost</Badge>}</td>
                    <td className={num}>{f.birdsLeft}<span className="block text-xs text-ink/45">of {f.openingBirds}</span></td>
                    <td className={num}>{amount(f.chicks)}</td>
                    <td className={num}>{amount(f.feed)}</td>
                    <td className={num}>{amount(f.health)}</td>
                    <td className={num}>{amount(f.other)}</td>
                    <td className={`${num} font-semibold`}>{amount(f.total)}</td>
                    <td className={num}>{f.costPerBird === null ? "" : amount(f.costPerBird)}</td>
                    <td className={num}>{f.costPerCrate === null ? "" : amount(f.costPerCrate)}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={9} className="px-3 py-8 text-center text-ink/50">No flocks to show.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-ink/50">From approved flock costs, feed given, egg and mortality records. Only as complete as what has been entered and approved.</p>
      </div>
    </FinGuard>
  );
}

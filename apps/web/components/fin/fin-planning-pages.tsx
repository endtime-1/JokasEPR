"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Download, Plus, Printer, Trash2 } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { Badge, Modal, Spinner, useConfirm } from "../ui";
import { amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

const th = "px-3 py-3 text-xs uppercase tracking-wide text-ink/50";
const num = "px-3 py-2 text-right tabular-nums";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// ─── budgets ──────────────────────────────────────────────────────────────────

type BudgetRow = { accountId: string; code: string; name: string; type: "REVENUE" | "EXPENSE"; annual: number; budgetToDate: number; actual: number; difference: number; usedPct: number | null };

export function FinBudgetsPage() {
  useFinHeader("Budgets", "What you planned against what actually happened");
  const canEdit = useFinPermission("fin.accounting.settings");
  const [year, setYear] = useState(Number(today().slice(0, 4)));
  const [month, setMonth] = useState(Number(today().slice(5, 7)));
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState<BudgetRow[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    finGet<{ rows: BudgetRow[] }>(`/budgets?year=${year}&month=${month}`).then((r) => { setRows(r.data.rows); setError(""); }).catch((e) => setError(errMsg(e)));
  }, [year, month]);
  useEffect(load, [load]);

  const shown = (rows ?? []).filter((r) => all || r.annual > 0 || r.actual !== 0);
  const save = (accountId: string, value: string) =>
    finSend("PUT", "/budgets", { year, accountId, annual: value || 0 }).then(load).catch((e) => setError(errMsg(e)));

  const group = (type: "REVENUE" | "EXPENSE", label: string) => {
    const list = shown.filter((r) => r.type === type);
    const sum = (k: "annual" | "budgetToDate" | "actual" | "difference") => list.reduce((n, r) => n + Math.round(r[k] * 100), 0) / 100;
    return (
      <>
        <tr className="bg-field/40"><td colSpan={5} className="px-3 py-1.5 text-xs font-bold uppercase text-ink/55">{label}</td></tr>
        {list.map((r) => (
          <tr key={r.accountId} className="border-t border-line/60">
            <td className="px-3 py-2"><Link className="hover:text-brand hover:underline" href={`/fin/accounting/ledger/${r.accountId}`}>{r.name}</Link></td>
            <td className={num}>
              {canEdit ? <input key={`${year}-${r.accountId}-${r.annual}`} className="app-control w-32 text-right" inputMode="decimal" defaultValue={r.annual || ""} placeholder="0" aria-label={`Budget for ${r.name}`} onBlur={(e) => Number(e.target.value || 0) !== r.annual && void save(r.accountId, e.target.value.trim())} /> : amount(r.annual)}
            </td>
            <td className={num}>{amount(r.budgetToDate)}</td>
            <td className={num}>{amount(r.actual)}{r.usedPct !== null && <span className="block text-xs text-ink/45">{r.usedPct}% of plan</span>}</td>
            <td className={`${num} font-semibold ${r.difference < 0 ? "text-red-600" : "text-emerald-600"}`}>{r.annual > 0 ? amount(r.difference) : ""}</td>
          </tr>
        ))}
        <tr className="border-t border-line font-bold">
          <td className="px-3 py-2">Total {label.toLowerCase()}</td>
          <td className={num}>{amount(sum("annual"))}</td>
          <td className={num}>{amount(sum("budgetToDate"))}</td>
          <td className={num}>{amount(sum("actual"))}</td>
          <td className={num}>{amount(sum("difference"))}</td>
        </tr>
      </>
    );
  };

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <label className="grid gap-1 text-xs text-ink/55">Year<input type="number" className="app-control w-28" value={year} onChange={(e) => setYear(Number(e.target.value))} /></label>
          <label className="grid gap-1 text-xs text-ink/55">Up to the end of
            <select className="app-control" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show every account (to set budgets)</label>
          <div className="flex-1" />
          <button className="app-button-secondary" onClick={() => downloadRowsAsCsv(`budget-${year}.csv`, [{ key: "name", label: "Account" }, { key: "annual", label: "Year budget" }, { key: "budgetToDate", label: "Budget to date" }, { key: "actual", label: "Actual" }, { key: "difference", label: "Better (worse)" }], shown)}><Download className="h-4 w-4" aria-hidden /> CSV</button>
          <button className="app-button-secondary" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</button>
        </div>
        <ErrorNote message={error} />
        {!rows && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {rows && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b border-line text-left"><tr><th className={th}>Account</th><th className={`${th} text-right`}>Budget for the year</th><th className={`${th} text-right`}>Budget to date</th><th className={`${th} text-right`}>Actual</th><th className={`${th} text-right`}>Better / worse</th></tr></thead>
              <tbody>
                {group("REVENUE", "Income")}
                {group("EXPENSE", "Expenses")}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-ink/50">Type the figure for the whole year; it is spread evenly over the months. Green is better than planned, red is worse.</p>
      </div>
    </FinGuard>
  );
}

// ─── purchase orders ──────────────────────────────────────────────────────────

type Line = { itemId: string | null; description: string; quantity: string; unitCost: string };
type Order = { id: string; number: string; supplier: string; orderDate: string; expectedDate: string | null; total: number; status: "DRAFT" | "APPROVED" | "BILLED" | "CANCELLED"; billId: string | null; notes: string | null; lines: Line[] };
const tone = { DRAFT: "neutral", APPROVED: "default", BILLED: "success", CANCELLED: "danger" } as const;
const blank = (): Line => ({ itemId: null, description: "", quantity: "1", unitCost: "" });

export function FinPurchaseOrdersPage() {
  const confirm = useConfirm();
  useFinHeader("Purchase orders", "Order, approve, then turn into a bill when the goods arrive");
  const canCreate = useFinPermission("fin.purchases.create");
  const canApprove = useFinPermission("fin.purchases.approve");
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Order | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    finGet<Order[]>("/purchase-orders").then((r) => setOrders(r.data)).catch((e) => setError(errMsg(e)));
  }, []);
  useEffect(load, [load]);

  const act = (o: Order, path: string, body?: unknown) =>
    finSend<{ billId?: string }>("POST", `/purchase-orders/${o.id}/${path}`, body)
      .then((r) => {
        if (r.data.billId) window.location.assign(`/fin/purchases/bills/${r.data.billId}`);
        else load();
        setOpen(null);
        setError("");
      })
      .catch((e) => { setError(errMsg(e)); setOpen(null); });

  return (
    <FinGuard permission="fin.purchases.view">
      <div className="space-y-4">
        <div className="flex justify-end">{canCreate && <button className="app-button-primary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> New order</button>}</div>
        <ErrorNote message={error} />
        {!orders && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {orders && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-line text-left"><tr><th className={th}>Order</th><th className={th}>Supplier</th><th className={th}>Date</th><th className={`${th} text-right`}>Total</th><th className={th}>Status</th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-t border-line/60">
                    <td className="px-3 py-2"><button className="font-semibold hover:text-brand hover:underline" onClick={() => setOpen(o)}>{o.number}</button></td>
                    <td className="px-3 py-2">{o.supplier}</td>
                    <td className="px-3 py-2">{o.orderDate}</td>
                    <td className={num}>{amount(o.total)}</td>
                    <td className="px-3 py-2"><Badge variant={tone[o.status]}>{o.status.toLowerCase()}</Badge></td>
                  </tr>
                ))}
                {orders.length === 0 && <tr><td colSpan={5} className="px-3 py-10 text-center text-ink/50">No purchase orders yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <Modal open onClose={() => setOpen(null)} title={`${open.number}: ${open.supplier}`}>
          <div className="space-y-3 text-sm">
            <p className="text-ink/60">Ordered {open.orderDate}{open.expectedDate ? `, expected ${open.expectedDate}` : ""}{open.notes ? `. ${open.notes}` : ""}</p>
            <table className="w-full">
              <tbody>
                {open.lines.map((l, i) => <tr key={i} className="border-t border-line/60"><td className="py-1.5">{l.description}</td><td className="py-1.5 text-right tabular-nums">{l.quantity} x {amount(Number(l.unitCost))}</td></tr>)}
                <tr className="border-t-2 border-line font-bold"><td className="py-1.5">Total</td><td className="py-1.5 text-right tabular-nums">{amount(open.total)}</td></tr>
              </tbody>
            </table>
            <div className="flex flex-wrap gap-2">
              <button className="app-button-secondary" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</button>
              {open.status === "DRAFT" && canApprove && <button className="app-button-primary" onClick={() => void act(open, "approve")}>Approve</button>}
              {open.status === "APPROVED" && canCreate && <button className="app-button-primary" onClick={() => void act(open, "bill", { billDate: today() })}>Goods arrived: make the bill</button>}
              {(open.status === "DRAFT" || open.status === "APPROVED") && canCreate && <button className="app-button-secondary" onClick={async () => (await confirm({ message: "Cancel this order?", confirmLabel: "Cancel order", variant: "danger" })) && void act(open, "cancel")}>Cancel order</button>}
              {open.billId && <Link className="app-button-secondary" href={`/fin/purchases/bills/${open.billId}`}>Open the bill</Link>}
            </div>
          </div>
        </Modal>
      )}
      {adding && <NewOrder onClose={() => setAdding(false)} onDone={() => { setAdding(false); load(); }} />}
    </FinGuard>
  );
}

function NewOrder({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [suppliers, setSuppliers] = useState<{ id: string; name: string; isSupplier: boolean }[]>([]);
  const [items, setItems] = useState<{ id: string; name: string; isActive: boolean }[]>([]);
  const [contactId, setContactId] = useState("");
  const [orderDate, setOrderDate] = useState(today());
  const [expectedDate, setExpected] = useState("");
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    finGet<{ id: string; name: string; isSupplier: boolean }[]>("/contacts?take=200&type=supplier").then((r) => setSuppliers(r.data.filter((c) => c.isSupplier))).catch((e) => setError(errMsg(e)));
    finGet<{ id: string; name: string; isActive: boolean }[]>("/items?take=200").then((r) => setItems(r.data.filter((i) => i.isActive))).catch(() => undefined);
  }, []);

  const set = (i: number, patch: Partial<Line>) => setLines((all) => all.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((n, l) => n + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await finSend("POST", "/purchase-orders", { contactId, orderDate, ...(expectedDate ? { expectedDate } : {}), lines });
      onDone();
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="New purchase order" size="lg">
      <form onSubmit={save} className="space-y-3 text-sm">
        <ErrorNote message={error} />
        <div className="flex flex-wrap gap-3">
          <label className="grid flex-1 gap-1">Supplier
            <select className="app-control" value={contactId} onChange={(e) => setContactId(e.target.value)} required>
              <option value="">Choose</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Date<input type="date" className="app-control" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} required /></label>
          <label className="grid gap-1">Expected<input type="date" className="app-control" value={expectedDate} onChange={(e) => setExpected(e.target.value)} /></label>
        </div>
        {lines.map((l, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2 border-t border-line/60 pt-2">
            <label className="grid gap-1 text-xs">Product or ingredient
              <select className="app-control w-48" value={l.itemId ?? ""} onChange={(e) => { const it = items.find((x) => x.id === e.target.value); set(i, { itemId: it?.id ?? null, description: it?.name ?? l.description }); }}>
                <option value="">Other (type it)</option>
                {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </label>
            <label className="grid flex-1 gap-1 text-xs">Description<input className="app-control" value={l.description} onChange={(e) => set(i, { description: e.target.value })} required /></label>
            <label className="grid gap-1 text-xs">Quantity<input className="app-control w-24" inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} required /></label>
            <label className="grid gap-1 text-xs">Price each<input className="app-control w-28" inputMode="decimal" value={l.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} required /></label>
            {lines.length > 1 && <button type="button" aria-label={`Remove line ${i + 1}`} className="pb-2" onClick={() => setLines((all) => all.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4 text-ink/40" /></button>}
          </div>
        ))}
        <button type="button" className="text-xs underline" onClick={() => setLines((all) => [...all, blank()])}>Add a line</button>
        <div className="flex items-center justify-between border-t border-line pt-3">
          <b>Total {amount(total)}</b>
          <div className="flex gap-2">
            <button type="button" className="app-button-secondary" onClick={onClose}>Cancel</button>
            <button className="app-button-primary" disabled={busy}>{busy ? <Spinner size="sm" /> : null} Save order</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

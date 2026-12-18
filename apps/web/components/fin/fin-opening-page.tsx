"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CircleAlert, CircleCheck, Plus, Trash2 } from "lucide-react";
import { FormField } from "../form-field";
import { Spinner } from "../ui";
import { FinAccount, FinContact, errMsg, finGet, finSend, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import { currencyCode } from "../../lib/money";

const control = "app-control w-full";

type Status = {
  asAt: string | null;
  mixedDates: boolean;
  dates: string[];
  lockedThrough: string | null;
  cash: { paymentAccountId: string; name: string; type: string; isActive: boolean; ledgerCode: string; ledgerName: string; posted: boolean; openingBalance: string }[];
  customers: { count: number; total: string; rows: { id: string; number: string | null; status: string; total: string; customer: { id: string; code: string; name: string } }[] };
  stock: { total: string };
  other: { id: string; reference: string; date: string; description: string; total: string }[];
  suppliers: { available: boolean; count: number; total: string; rows: { id: string; number: string | null; status: string; total: string; supplier: { id: string; code: string; name: string } }[] };
  equity: { account: { id: string; code: string; name: string } | null; balance: string };
  trialBalance: { balanced: boolean; totals: Record<string, number> } | null;
};

type Result = { posted: unknown[]; skipped: { reason: string; name?: string; customer?: string; supplier?: string }[]; failed?: { customer?: string; supplier?: string; reason: string }[] };

const cedi = (s: string | number) => Number(s).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Accounts that have their own detail ledger: the free-form step refuses them (the server enforces the same). */
const isControl = (role: string | null) => !!role && (["receivable", "payable", "customer_credit", "opening_equity", "inventory"].includes(role) || role.startsWith("inventory_"));

export function FinOpeningPage() {
  useFinHeader("Opening Balances", "What the business owned and owed the day before the new books start");
  const canPost = useFinPermission("fin.accounting.settings");
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [asAt, setAsAt] = useState("2026-12-31");

  const load = useCallback(() => {
    finGet<Status>("/accounting/opening").then((r) => { setStatus(r.data); if (r.data.asAt) setAsAt(r.data.asAt); }).catch((e) => setError(errMsg(e, "Could not load the opening balances.")));
  }, []);
  useEffect(load, [load]);

  const dateLocked = !!status?.asAt;

  return (
    <FinGuard permission="fin.accounting.view">
      <div className="mx-auto max-w-5xl space-y-6">
        <ErrorNote message={error} />
        {!status && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {status && (
          <>
            <section className="app-card space-y-3 p-5">
              <h2 className="text-base font-bold text-ink">Balance date</h2>
              <p className="text-sm text-ink/60">The last day BEFORE the new books start (for a 1 January start, 31 December). Every opening balance carries this date. Nothing posted can be edited or deleted: a mistake is fixed by reversing it and booking it again.</p>
              <div className="max-w-xs">
                <FormField label="Balances as at">
                  <input type="date" className={control} value={asAt} disabled={dateLocked || !canPost} onChange={(e) => setAsAt(e.target.value)} />
                </FormField>
              </div>
              {dateLocked && <p className="text-sm text-ink/60">Fixed by the first opening balance posted.</p>}
              {status.mixedDates && <p className="flex items-start gap-2 text-sm text-amber-700"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> Opening entries carry different dates ({status.dates.join(", ")}). The opening stock was probably booked on another day. Reverse the odd one and book it again on {status.asAt}.</p>}
              {status.lockedThrough && <p className="text-sm text-ink/60">Books are closed through {status.lockedThrough}.</p>}
            </section>

            <CashStep status={status} asAt={asAt} canPost={canPost} reload={load} />
            <CustomersStep status={status} asAt={asAt} canPost={canPost} reload={load} />
            <SuppliersStep status={status} asAt={asAt} canPost={canPost} reload={load} />
            <StockStep status={status} />
            <OtherStep status={status} asAt={asAt} canPost={canPost} reload={load} />
            <ReviewStep status={status} />
          </>
        )}
      </div>
    </FinGuard>
  );
}

function StepShell({ n, title, done, children }: { n: number; title: string; done?: boolean; children: React.ReactNode }) {
  return (
    <section className="app-card space-y-4 p-5">
      <div className="flex items-center gap-3">
        <span className={`grid h-7 w-7 place-items-center rounded-full text-xs font-bold ${done ? "bg-green-100 text-green-700" : "bg-field text-ink/60"}`}>{done ? <CircleCheck className="h-4 w-4" aria-hidden /> : n}</span>
        <h2 className="text-base font-bold text-ink">{title}</h2>
      </div>
      {children}
    </section>
  );
}

function Outcome({ result, error }: { result: Result | null; error: string }) {
  return (
    <>
      <ErrorNote message={error} />
      {result && (
        <div className="rounded-lg bg-field p-3 text-sm text-ink/80">
          <p className="font-medium">{result.posted.length} booked{result.skipped.length ? `, ${result.skipped.length} skipped` : ""}{result.failed?.length ? `, ${result.failed.length} failed` : ""}.</p>
          {result.skipped.map((s, i) => <p key={`s${i}`} className="text-ink/60">{s.name ?? s.customer ?? s.supplier}: {s.reason}</p>)}
          {result.failed?.map((s, i) => <p key={`f${i}`} className="text-red-700">{s.customer ?? s.supplier}: {s.reason}</p>)}
        </div>
      )}
    </>
  );
}

// ─── 1. cash, bank and mobile money ──────────────────────────────────────────

function CashStep({ status, asAt, canPost, reload }: { status: Status; asAt: string; canPost: boolean; reload: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const open = status.cash.filter((c) => c.isActive && !c.posted);
  const rows = open.filter((c) => (values[c.paymentAccountId] ?? "").trim() !== "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(""); setResult(null);
    try {
      const r = await finSend<Result>("POST", "/accounting/opening/cash", { asAt, rows: rows.map((c) => ({ paymentAccountId: c.paymentAccountId, amount: values[c.paymentAccountId].replace(/,/g, "").trim() })) });
      setResult(r.data); setValues({}); reload();
    } catch (err) { setError(errMsg(err, "Could not book the cash balances.")); } finally { setBusy(false); }
  }

  return (
    <StepShell n={1} title="Cash, bank and mobile money" done={status.cash.length > 0 && status.cash.every((c) => c.posted || !c.isActive)}>
      <p className="text-sm text-ink/60">The balance each account held on the balance date, counted or taken from the bank statement. A negative figure is an overdraft. Accounts are added under Banking.</p>
      {status.cash.length === 0 && <p className="text-sm text-ink/55">No payment accounts yet. <Link href="/fin/banking" className="text-brand underline">Add them under Banking</Link> first.</p>}
      <form onSubmit={submit} className="space-y-3">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-sm">
            <tbody className="divide-y divide-line">
              {status.cash.map((c) => (
                <tr key={c.paymentAccountId}>
                  <td className="py-2 pr-3"><p className="font-medium">{c.name}</p><p className="text-xs text-ink/50">{c.ledgerCode} {c.ledgerName}</p></td>
                  <td className="w-56 py-2">
                    {c.posted ? <span className="text-ink/70">Booked: {currencyCode()} {cedi(c.openingBalance)}</span>
                      : !c.isActive ? <span className="text-ink/45">Switched off</span>
                      : <input inputMode="decimal" className={control} placeholder="0.00" disabled={!canPost} value={values[c.paymentAccountId] ?? ""} onChange={(e) => setValues({ ...values, [c.paymentAccountId]: e.target.value })} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Outcome result={result} error={error} />
        {canPost && open.length > 0 && <button type="submit" className="app-button-primary" disabled={busy || rows.length === 0 || !asAt}>{busy ? <Spinner size="xs" /> : null} Book {rows.length || ""} opening balance{rows.length === 1 ? "" : "s"}</button>}
      </form>
    </StepShell>
  );
}

// ─── 2. customers ────────────────────────────────────────────────────────────

type CustRow = { contactId: string; amount: string; dueDate: string; reference: string };

function CustomersStep({ status, asAt, canPost, reload }: { status: Status; asAt: string; canPost: boolean; reload: () => void }) {
  const [contacts, setContacts] = useState<FinContact[]>([]);
  const [rows, setRows] = useState<CustRow[]>([]);
  const [paste, setPaste] = useState("");
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    finGet<FinContact[]>("/contacts?type=customer&activeOnly=true&take=200").then((r) => setContacts(r.data)).catch(() => undefined);
  }, []);
  const byId = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const booked = new Set(status.customers.rows.filter((r) => r.status === "SENT").map((r) => r.customer.id));

  /** Reads "customer, amount[, due date]" lines (tab or comma separated, as pasted from a spreadsheet) and matches them to customers by code or name. */
  function applyPaste() {
    const added: CustRow[] = [];
    const missed: string[] = [];
    for (const raw of paste.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.includes("\t") ? line.split("\t") : line.split(/,(?=[^,]*$)|,(?=[^,]*,[^,]*$)/);
      const name = (parts[0] ?? "").trim().replace(/^"|"$/g, "");
      const amountText = (parts[1] ?? "").replace(/[^0-9.-]/g, "");
      const due = (parts[2] ?? "").trim();
      const match = contacts.find((c) => c.code.toLowerCase() === name.toLowerCase()) ?? contacts.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (!match || !amountText || Number.isNaN(Number(amountText))) { missed.push(line); continue; }
      if (!added.some((a) => a.contactId === match.id)) added.push({ contactId: match.id, amount: amountText, dueDate: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : "", reference: "" });
    }
    setRows((cur) => [...cur.filter((r) => !added.some((a) => a.contactId === r.contactId)), ...added]);
    setUnmatched(missed);
    if (!missed.length) setPaste("");
  }

  const patch = (i: number, p: Partial<CustRow>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(""); setResult(null);
    try {
      const r = await finSend<Result>("POST", "/accounting/opening/customers", { asAt, rows: rows.map((r) => ({ contactId: r.contactId, amount: r.amount.replace(/,/g, ""), ...(r.dueDate ? { dueDate: r.dueDate } : {}), ...(r.reference.trim() ? { reference: r.reference.trim() } : {}) })) });
      setResult(r.data); setRows([]); reload();
    } catch (err) { setError(errMsg(err, "Could not book the customer balances.")); } finally { setBusy(false); }
  }

  return (
    <StepShell n={2} title="Customers who owe us" done={status.customers.count > 0}>
      <p className="text-sm text-ink/60">One opening invoice per customer for what they still owed on the balance date. It is not a sale: nothing is added to income or tax, and each customer&apos;s statement and ageing start correctly. Customers must already exist under Contacts.</p>
      {status.customers.count > 0 && <p className="text-sm text-ink/70">Booked so far: {status.customers.count} customer{status.customers.count === 1 ? "" : "s"}, {currencyCode()} {cedi(status.customers.total)}.</p>}
      {canPost && (
        <form onSubmit={submit} className="space-y-3">
          <FormField label="Paste from a spreadsheet: customer name (or code), amount, optional due date (YYYY-MM-DD)">
            <textarea className={`${control} min-h-24 font-mono text-xs`} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"Ada Mensah\t4200.75\nKofi Poultry Farm\t800"} />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="app-button-secondary" disabled={!paste.trim() || contacts.length === 0} onClick={applyPaste}>Match to customers</button>
            <select className="app-control" value="" onChange={(e) => { if (e.target.value) setRows((cur) => (cur.some((r) => r.contactId === e.target.value) ? cur : [...cur, { contactId: e.target.value, amount: "", dueDate: "", reference: "" }])); }}>
              <option value="">Add one customer…</option>
              {contacts.filter((c) => !booked.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          {unmatched.length > 0 && (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
              <p className="font-medium">These lines were not matched to a customer. Fix the name, or add the customer under Contacts:</p>
              {unmatched.map((u, i) => <p key={i} className="font-mono text-xs">{u}</p>)}
            </div>
          )}
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead className="text-xs text-ink/50"><tr><th className="py-1 pr-3">Customer</th><th className="py-1 pr-3">Owed ({currencyCode()})</th><th className="py-1 pr-3">Due date</th><th className="py-1 pr-3">Note</th><th /></tr></thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r, i) => (
                    <tr key={r.contactId}>
                      <td className="py-2 pr-3 font-medium">{byId.get(r.contactId)?.name ?? "?"}{booked.has(r.contactId) && <span className="ml-2 text-xs text-amber-700">already booked</span>}</td>
                      <td className="w-36 py-2 pr-3"><input inputMode="decimal" className={control} value={r.amount} onChange={(e) => patch(i, { amount: e.target.value })} /></td>
                      <td className="w-40 py-2 pr-3"><input type="date" className={control} value={r.dueDate} onChange={(e) => patch(i, { dueDate: e.target.value })} /></td>
                      <td className="py-2 pr-3"><input className={control} maxLength={300} value={r.reference} onChange={(e) => patch(i, { reference: e.target.value })} placeholder="e.g. old invoice numbers" /></td>
                      <td className="py-2"><button type="button" aria-label="Remove" className="rounded p-2 text-ink/50 hover:bg-field" onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-sm text-ink/70">{rows.length} customer{rows.length === 1 ? "" : "s"}, total {currencyCode()} {cedi(total)}</p>
            </div>
          )}
          <Outcome result={result} error={error} />
          <button type="submit" className="app-button-primary" disabled={busy || rows.length === 0 || rows.some((r) => !(Number(r.amount.replace(/,/g, "")) > 0)) || !asAt}>{busy ? <Spinner size="xs" /> : null} Book {rows.length || ""} opening invoice{rows.length === 1 ? "" : "s"}</button>
        </form>
      )}
      {status.customers.rows.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink/70">Opening invoices booked</summary>
          <ul className="mt-2 divide-y divide-line">
            {status.customers.rows.map((r) => <li key={r.id} className="flex justify-between py-1.5"><span>{r.customer.name} <span className="text-xs text-ink/45">{r.number ?? "draft"}{r.status === "VOID" ? " (void)" : ""}</span></span><span>{cedi(r.total)}</span></li>)}
          </ul>
        </details>
      )}
    </StepShell>
  );
}

// ─── 3. suppliers ────────────────────────────────────────────────────────────

type SuppRow = { contactId: string; amount: string; dueDate: string; reference: string };

function SuppliersStep({ status, asAt, canPost, reload }: { status: Status; asAt: string; canPost: boolean; reload: () => void }) {
  const [contacts, setContacts] = useState<FinContact[]>([]);
  const [rows, setRows] = useState<SuppRow[]>([]);
  const [paste, setPaste] = useState("");
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    finGet<FinContact[]>("/contacts?type=supplier&activeOnly=true&take=200").then((r) => setContacts(r.data)).catch(() => undefined);
  }, []);
  const byId = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const booked = new Set(status.suppliers.rows.filter((r) => r.status === "POSTED").map((r) => r.supplier.id));

  /** Reads "supplier, amount[, due date]" lines (tab or comma separated, as pasted from a spreadsheet) and matches them to suppliers by code or name. */
  function applyPaste() {
    const added: SuppRow[] = [];
    const missed: string[] = [];
    for (const raw of paste.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.includes("\t") ? line.split("\t") : line.split(/,(?=[^,]*$)|,(?=[^,]*,[^,]*$)/);
      const name = (parts[0] ?? "").trim().replace(/^"|"$/g, "");
      const amountText = (parts[1] ?? "").replace(/[^0-9.-]/g, "");
      const due = (parts[2] ?? "").trim();
      const match = contacts.find((c) => c.code.toLowerCase() === name.toLowerCase()) ?? contacts.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (!match || !amountText || Number.isNaN(Number(amountText))) { missed.push(line); continue; }
      if (!added.some((a) => a.contactId === match.id)) added.push({ contactId: match.id, amount: amountText, dueDate: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : "", reference: "" });
    }
    setRows((cur) => [...cur.filter((r) => !added.some((a) => a.contactId === r.contactId)), ...added]);
    setUnmatched(missed);
    if (!missed.length) setPaste("");
  }

  const patch = (i: number, p: Partial<SuppRow>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(""); setResult(null);
    try {
      const r = await finSend<Result>("POST", "/accounting/opening/suppliers", { asAt, rows: rows.map((r) => ({ contactId: r.contactId, amount: r.amount.replace(/,/g, ""), ...(r.dueDate ? { dueDate: r.dueDate } : {}), ...(r.reference.trim() ? { reference: r.reference.trim() } : {}) })) });
      setResult(r.data); setRows([]); reload();
    } catch (err) { setError(errMsg(err, "Could not book the supplier balances.")); } finally { setBusy(false); }
  }

  return (
    <StepShell n={3} title="Suppliers we owe" done={status.suppliers.count > 0}>
      <p className="text-sm text-ink/60">One opening bill per supplier for what the business still owed them on the balance date. It is not a purchase: nothing is added to expenses or tax, and each supplier&apos;s balance and ageing start correctly. Suppliers must already exist under Contacts.</p>
      {status.suppliers.count > 0 && <p className="text-sm text-ink/70">Booked so far: {status.suppliers.count} supplier{status.suppliers.count === 1 ? "" : "s"}, {currencyCode()} {cedi(status.suppliers.total)}.</p>}
      {canPost && (
        <form onSubmit={submit} className="space-y-3">
          <FormField label="Paste from a spreadsheet: supplier name (or code), amount, optional due date (YYYY-MM-DD)">
            <textarea className={`${control} min-h-24 font-mono text-xs`} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"Feed Mill Ltd\t4200.75\nVet Supplies\t800"} />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="app-button-secondary" disabled={!paste.trim() || contacts.length === 0} onClick={applyPaste}>Match to suppliers</button>
            <select className="app-control" value="" onChange={(e) => { if (e.target.value) setRows((cur) => (cur.some((r) => r.contactId === e.target.value) ? cur : [...cur, { contactId: e.target.value, amount: "", dueDate: "", reference: "" }])); }}>
              <option value="">Add one supplier…</option>
              {contacts.filter((c) => !booked.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          {unmatched.length > 0 && (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
              <p className="font-medium">These lines were not matched to a supplier. Fix the name, or add the supplier under Contacts:</p>
              {unmatched.map((u, i) => <p key={i} className="font-mono text-xs">{u}</p>)}
            </div>
          )}
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead className="text-xs text-ink/50"><tr><th className="py-1 pr-3">Supplier</th><th className="py-1 pr-3">We owe ({currencyCode()})</th><th className="py-1 pr-3">Due date</th><th className="py-1 pr-3">Note</th><th /></tr></thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r, i) => (
                    <tr key={r.contactId}>
                      <td className="py-2 pr-3 font-medium">{byId.get(r.contactId)?.name ?? "?"}{booked.has(r.contactId) && <span className="ml-2 text-xs text-amber-700">already booked</span>}</td>
                      <td className="w-36 py-2 pr-3"><input inputMode="decimal" className={control} value={r.amount} onChange={(e) => patch(i, { amount: e.target.value })} /></td>
                      <td className="w-40 py-2 pr-3"><input type="date" className={control} value={r.dueDate} onChange={(e) => patch(i, { dueDate: e.target.value })} /></td>
                      <td className="py-2 pr-3"><input className={control} maxLength={300} value={r.reference} onChange={(e) => patch(i, { reference: e.target.value })} placeholder="e.g. old invoice numbers" /></td>
                      <td className="py-2"><button type="button" aria-label="Remove" className="rounded p-2 text-ink/50 hover:bg-field" onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-sm text-ink/70">{rows.length} supplier{rows.length === 1 ? "" : "s"}, total {currencyCode()} {cedi(total)}</p>
            </div>
          )}
          <Outcome result={result} error={error} />
          <button type="submit" className="app-button-primary" disabled={busy || rows.length === 0 || rows.some((r) => !(Number(r.amount.replace(/,/g, "")) > 0)) || !asAt}>{busy ? <Spinner size="xs" /> : null} Book {rows.length || ""} opening bill{rows.length === 1 ? "" : "s"}</button>
        </form>
      )}
      {status.suppliers.rows.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink/70">Opening bills booked</summary>
          <ul className="mt-2 divide-y divide-line">
            {status.suppliers.rows.map((r) => <li key={r.id} className="flex justify-between py-1.5"><span>{r.supplier.name} <span className="text-xs text-ink/45">{r.number ?? "draft"}{r.status === "VOID" ? " (void)" : ""}</span></span><span>{cedi(r.total)}</span></li>)}
          </ul>
        </details>
      )}
    </StepShell>
  );
}

// ─── 4. stock ────────────────────────────────────────────────────────────────

function StockStep({ status }: { status: Status }) {
  return (
    <StepShell n={4} title="Stock" done={Number(status.stock.total) > 0}>
      <p className="text-sm text-ink/60">Stock comes in through Items, so quantities and values always agree. Import your items with an opening quantity and unit cost, dated on the balance date.</p>
      <p className="text-sm text-ink/70">Opening stock booked so far: {currencyCode()} {cedi(status.stock.total)}. <Link href="/fin/items" className="text-brand underline">Go to Items</Link></p>
    </StepShell>
  );
}

// ─── 4. everything else ──────────────────────────────────────────────────────

type OtherRow = { accountId: string; debit: string; credit: string };

function OtherStep({ status, asAt, canPost, reload }: { status: Status; asAt: string; canPost: boolean; reload: () => void }) {
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [rows, setRows] = useState<OtherRow[]>([{ accountId: "", debit: "", credit: "" }]);
  const [note, setNote] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setAccounts(r.data)).catch(() => undefined);
  }, []);
  const payment = useMemo(() => new Set(status.cash.map((c) => c.ledgerCode)), [status.cash]);
  const choices = accounts.filter((a) => a.isActive && a.isPostable && !isControl(a.systemRole) && !payment.has(a.code));
  const patch = (i: number, p: Partial<OtherRow>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const num = (s: string) => Number(s.replace(/,/g, "")) || 0;
  const dr = rows.reduce((s, r) => s + num(r.debit), 0);
  const cr = rows.reduce((s, r) => s + num(r.credit), 0);
  const filled = rows.filter((r) => r.accountId && (num(r.debit) > 0) !== (num(r.credit) > 0));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(""); setDone("");
    try {
      const r = await finSend<{ reference: string }>("POST", "/accounting/opening/other", { asAt, key, note: note.trim() || undefined, lines: filled.map((r) => ({ accountId: r.accountId, ...(num(r.debit) > 0 ? { debit: r.debit.replace(/,/g, "") } : { credit: r.credit.replace(/,/g, "") }) })) });
      setDone(`Booked as ${r.data.reference}.`); setRows([{ accountId: "", debit: "", credit: "" }]); setNote(""); setKey(crypto.randomUUID()); reload();
    } catch (err) { setError(errMsg(err, "Could not book these balances.")); } finally { setBusy(false); }
  }

  return (
    <StepShell n={5} title="Everything else" done={status.other.length > 0}>
      <p className="text-sm text-ink/60">Fixed assets, accumulated depreciation, loans, owner&apos;s capital and any other balance. Enter each as a debit or a credit. Opening Balance Equity takes the other side automatically, so the entry always balances. Cash, customers, suppliers and stock have their own steps.</p>
      {status.other.length > 0 && (
        <ul className="divide-y divide-line text-sm">
          {status.other.map((o) => <li key={o.id} className="flex justify-between py-1.5"><span>{o.reference} <span className="text-ink/50">{o.description}</span></span><span>{cedi(o.total)}</span></li>)}
        </ul>
      )}
      {canPost && (
        <form onSubmit={submit} className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs text-ink/50"><tr><th className="py-1 pr-3">Account</th><th className="py-1 pr-3">Debit ({currencyCode()})</th><th className="py-1 pr-3">Credit ({currencyCode()})</th><th /></tr></thead>
              <tbody className="divide-y divide-line">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-3">
                      <select className={control} value={r.accountId} onChange={(e) => patch(i, { accountId: e.target.value })}>
                        <option value="">Choose an account…</option>
                        {choices.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                      </select>
                    </td>
                    <td className="w-36 py-2 pr-3"><input inputMode="decimal" className={control} value={r.debit} onChange={(e) => patch(i, { debit: e.target.value, credit: e.target.value ? "" : r.credit })} /></td>
                    <td className="w-36 py-2 pr-3"><input inputMode="decimal" className={control} value={r.credit} onChange={(e) => patch(i, { credit: e.target.value, debit: e.target.value ? "" : r.debit })} /></td>
                    <td className="py-2"><button type="button" aria-label="Remove" className="rounded p-2 text-ink/50 hover:bg-field" disabled={rows.length === 1} onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className="app-button-secondary" onClick={() => setRows((cur) => [...cur, { accountId: "", debit: "", credit: "" }])}><Plus className="h-4 w-4" aria-hidden /> Add a line</button>
          <p className="text-sm text-ink/60">Debits {cedi(dr)} · credits {cedi(cr)} · Opening Balance Equity will take {cedi(Math.abs(dr - cr))} on the {dr >= cr ? "credit" : "debit"} side.</p>
          <FormField label="Note (optional)"><input className={control} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Fixed assets and loan as at 31 Dec 2026" /></FormField>
          <ErrorNote message={error} />
          {done && <p className="text-sm text-green-700">{done}</p>}
          <button type="submit" className="app-button-primary" disabled={busy || filled.length === 0 || filled.length !== rows.filter((r) => r.accountId || r.debit || r.credit).length || !asAt}>{busy ? <Spinner size="xs" /> : null} Book these balances</button>
        </form>
      )}
    </StepShell>
  );
}

// ─── 5. review ───────────────────────────────────────────────────────────────

function ReviewStep({ status }: { status: Status }) {
  const eq = Number(status.equity.balance);
  return (
    <StepShell n={6} title="Review and close">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-field p-3"><p className="text-xs text-ink/55">Books balanced</p><p className="text-lg font-bold">{status.trialBalance ? (status.trialBalance.balanced ? "Yes" : "NO: check the trial balance") : "Nothing booked yet"}</p></div>
        <div className="rounded-lg bg-field p-3"><p className="text-xs text-ink/55">Opening Balance Equity ({status.equity.account?.code ?? "3900"})</p><p className="text-lg font-bold">{currencyCode()} {cedi(Math.abs(eq))} {eq >= 0 ? "credit" : "debit"}</p></div>
        <div className="rounded-lg bg-field p-3"><p className="text-xs text-ink/55">Balance date</p><p className="text-lg font-bold">{status.asAt ?? "Not set yet"}</p></div>
      </div>
      <p className="text-sm text-ink/60">Opening Balance Equity is the owners&apos; stake: what the business owned minus what it owed on the balance date. When everything above is entered, move it to Owner&apos;s Capital or Retained Earnings with a manual journal, then check the <Link href="/fin/accounting/trial-balance" className="text-brand underline">trial balance</Link>.</p>
      <p className="text-sm text-ink/60">Last, <Link href="/fin/accounting/periods" className="text-brand underline">close the books through the balance date</Link> so nothing can be posted into the old year. The system only allows closing a day that has already ended, so do it on or after 1 January.</p>
    </StepShell>
  );
}

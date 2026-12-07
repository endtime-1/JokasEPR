"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Badge, Spinner } from "../ui";
import { FinAccount, amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type PayAccount = { id: string; name: string; type: "CASH" | "BANK" | "MOBILE_MONEY"; isActive: boolean; balance: string; ledgerAccount: { id: string; code: string } };
type Ledger = { closingBalance: number; rows: { entryId: string; reference: string; date: string; description: string; debit: number; credit: number; balance: number }[] };

function useAccounts() {
  const [pay, setPay] = useState<PayAccount[]>([]);
  const [chart, setChart] = useState<FinAccount[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    finGet<PayAccount[]>("/banking/accounts").then((r) => setPay(r.data.filter((a) => a.isActive))).catch((e) => setError(errMsg(e)));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setChart(r.data.filter((a) => a.isPostable && a.isActive))).catch(() => undefined);
  }, []);
  return { pay, chart, load, error };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-1 text-xs text-ink/55">
      {label}
      {children}
    </label>
  );
}

// ─── petty cash ──────────────────────────────────────────────────────────────

export function FinPettyCashPage() {
  useFinHeader("Petty cash", "The cash box: top it up, record small spending, see what is left");
  const canTopUp = useFinPermission("fin.banking.post");
  const canSpend = useFinPermission("fin.purchases.create");
  const { pay, chart, load, error: loadError } = useAccounts();
  const boxes = pay.filter((a) => a.type === "CASH");
  const [boxId, setBoxId] = useState("");
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [top, setTop] = useState({ from: "", amount: "", date: today() });
  const [spend, setSpend] = useState({ accountId: "", description: "", payee: "", amount: "", date: today() });

  const box = boxes.find((b) => b.id === boxId) ?? boxes.find((b) => /petty/i.test(b.name)) ?? boxes[0];

  const loadLedger = useCallback(() => {
    if (box) finGet<Ledger>(`/accounting/reports/account-ledger/${box.ledgerAccount.id}`).then((r) => setLedger(r.data)).catch(() => setLedger(null));
  }, [box]);
  useEffect(loadLedger, [loadLedger]);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      setNote(await fn());
      load();
      loadLedger();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  function topUp(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await finSend("POST", "/banking/transfers", { transferDate: top.date, fromPaymentAccountId: top.from, toPaymentAccountId: box!.id, amount: top.amount });
      setTop((t) => ({ ...t, amount: "" }));
      return "Cash box topped up.";
    });
  }

  function record(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const r = await finSend<{ status: string }>("POST", "/purchases/expenses", { expenseDate: spend.date, accountId: spend.accountId, description: spend.description.trim(), payeeName: spend.payee.trim() || undefined, amount: spend.amount, paidFromAccountId: box!.ledgerAccount.id, method: "CASH" });
      setSpend((s) => ({ ...s, description: "", payee: "", amount: "" }));
      return r.data.status === "PENDING" ? "Saved. It is above the approval limit, so someone else must approve it under Purchases, Expenses." : "Spending recorded.";
    });
  }

  return (
    <FinGuard permission="fin.banking.view">
      <div className="mx-auto max-w-3xl space-y-4">
        <ErrorNote message={error || loadError} />
        {note && <p className="rounded-lg border border-line bg-field px-4 py-3 text-sm text-ink/70">{note}</p>}
        {boxes.length === 0 && !loadError && <div className="app-card p-6 text-sm text-ink/70">Add a cash account first under Banking (type: Cash), for example &quot;Petty cash&quot;.</div>}
        {box && (
          <>
            <div className="app-card flex flex-wrap items-end justify-between gap-3 p-5">
              <Field label="Cash box">
                <select className="app-control" value={box.id} onChange={(e) => { setLedger(null); setBoxId(e.target.value); }}>
                  {boxes.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
              <div className="text-right">
                <p className="text-xs uppercase tracking-wide text-ink/50">In the box</p>
                <p className="text-2xl font-bold tabular-nums">{amount(Number(box.balance))}</p>
              </div>
            </div>

            {canTopUp && (
              <form onSubmit={topUp} className="app-card flex flex-wrap items-end gap-3 p-4">
                <p className="w-full text-sm font-bold">Top up</p>
                <Field label="From">
                  <select className="app-control" value={top.from} onChange={(e) => setTop({ ...top, from: e.target.value })} required>
                    <option value="">Choose</option>
                    {pay.filter((a) => a.id !== box.id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </Field>
                <Field label="Amount"><input className="app-control w-32" inputMode="decimal" value={top.amount} onChange={(e) => setTop({ ...top, amount: e.target.value })} required /></Field>
                <Field label="Date"><input type="date" className="app-control" value={top.date} onChange={(e) => setTop({ ...top, date: e.target.value })} required /></Field>
                <button className="app-button-secondary" disabled={busy}>Top up</button>
              </form>
            )}

            {canSpend && (
              <form onSubmit={record} className="app-card flex flex-wrap items-end gap-3 p-4">
                <p className="w-full text-sm font-bold">Record spending</p>
                <Field label="For">
                  <select className="app-control" value={spend.accountId} onChange={(e) => setSpend({ ...spend, accountId: e.target.value })} required>
                    <option value="">Choose expense type</option>
                    {chart.filter((a) => a.type === "EXPENSE").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </Field>
                <Field label="What was bought"><input className="app-control" value={spend.description} onChange={(e) => setSpend({ ...spend, description: e.target.value })} minLength={2} required /></Field>
                <Field label="Paid to (optional)"><input className="app-control w-40" value={spend.payee} onChange={(e) => setSpend({ ...spend, payee: e.target.value })} /></Field>
                <Field label="Amount"><input className="app-control w-32" inputMode="decimal" value={spend.amount} onChange={(e) => setSpend({ ...spend, amount: e.target.value })} required /></Field>
                <Field label="Date"><input type="date" className="app-control" value={spend.date} onChange={(e) => setSpend({ ...spend, date: e.target.value })} required /></Field>
                <button className="app-button-primary" disabled={busy}>{busy ? <Spinner size="sm" /> : null} Save</button>
              </form>
            )}

            {ledger && (
              <div className="app-card overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-ink/50">
                    <tr><th className="px-3 py-3">Date</th><th className="px-3 py-3">Details</th><th className="px-3 py-3 text-right">In</th><th className="px-3 py-3 text-right">Out</th><th className="px-3 py-3 text-right">Balance</th></tr>
                  </thead>
                  <tbody>
                    {[...ledger.rows].reverse().slice(0, 100).map((r, i) => (
                      <tr key={`${r.entryId}-${i}`} className="border-t border-line/60">
                        <td className="whitespace-nowrap px-3 py-2">{r.date}</td>
                        <td className="px-3 py-2">{r.description}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.debit ? amount(r.debit) : ""}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.credit ? amount(r.credit) : ""}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{amount(r.balance)}</td>
                      </tr>
                    ))}
                    {ledger.rows.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-ink/50">Nothing yet.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </FinGuard>
  );
}

// ─── other income ─────────────────────────────────────────────────────────────

type Income = { id: string; reference: string; date: string; description: string; status: string; amount: number; incomeAccount: string; moneyAccount: string };
const newKey = () => `oi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export function FinOtherIncomePage() {
  useFinHeader("Other income", "Money received that is not paying an invoice");
  const canPost = useFinPermission("fin.banking.post");
  const canVoid = useFinPermission("fin.accounting.void");
  const { pay, chart, error: loadError } = useAccounts();
  const [rows, setRows] = useState<Income[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ accountId: "", paymentAccountId: "", description: "", receivedFrom: "", amount: "", date: today(), clientKey: newKey() });

  const load = useCallback(() => {
    finGet<Income[]>("/other-income").then((r) => setRows(r.data)).catch((e) => setError(errMsg(e)));
  }, []);
  useEffect(load, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await finSend("POST", "/other-income", { ...form, receivedFrom: form.receivedFrom.trim() || undefined });
      setForm((f) => ({ ...f, description: "", receivedFrom: "", amount: "", clientKey: newKey() }));
      load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  function reverse(r: Income) {
    const reason = window.prompt(`Reverse ${r.reference}? Say why:`)?.trim();
    if (!reason) return;
    finSend("POST", `/accounting/journals/${r.id}/reverse`, { reason }).then(load).catch((e) => setError(errMsg(e)));
  }

  return (
    <FinGuard permission="fin.banking.view">
      <div className="space-y-4">
        <ErrorNote message={error || loadError} />
        {canPost && (
          <form onSubmit={save} className="app-card flex flex-wrap items-end gap-3 p-4">
            <Field label="Kind of income">
              <select className="app-control" value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })} required>
                <option value="">Choose</option>
                {chart.filter((a) => a.type === "REVENUE").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            <Field label="Money went into">
              <select className="app-control" value={form.paymentAccountId} onChange={(e) => setForm({ ...form, paymentAccountId: e.target.value })} required>
                <option value="">Choose</option>
                {pay.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            <Field label="What for"><input className="app-control" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} minLength={2} required /></Field>
            <Field label="From (optional)"><input className="app-control w-40" value={form.receivedFrom} onChange={(e) => setForm({ ...form, receivedFrom: e.target.value })} /></Field>
            <Field label="Amount"><input className="app-control w-32" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required /></Field>
            <Field label="Date"><input type="date" className="app-control" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required /></Field>
            <button className="app-button-primary" disabled={busy}>{busy ? <Spinner size="sm" /> : null} Record</button>
          </form>
        )}
        {!rows && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {rows && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[680px] text-sm">
              <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-ink/50">
                <tr><th className="px-3 py-3">Date</th><th className="px-3 py-3">Details</th><th className="px-3 py-3">Income</th><th className="px-3 py-3">Into</th><th className="px-3 py-3 text-right">Amount</th><th className="px-3 py-3" /></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-line/60">
                    <td className="whitespace-nowrap px-3 py-2">{r.date}</td>
                    <td className="px-3 py-2">{r.description}<span className="block font-mono text-xs text-ink/45">{r.reference}</span></td>
                    <td className="px-3 py-2">{r.incomeAccount}</td>
                    <td className="px-3 py-2">{r.moneyAccount}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{amount(r.amount)}</td>
                    <td className="px-3 py-2 text-right">
                      {r.status === "REVERSED" ? <Badge variant="danger">reversed</Badge> : canVoid && <button className="text-xs underline" onClick={() => reverse(r)}>Reverse</button>}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-ink/50">Nothing recorded yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </FinGuard>
  );
}

"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { FormField } from "../form-field";
import { Badge, Spinner } from "../ui";
import { FinAccount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

const control = "app-control w-full";
const n = (s: string) => Number(s).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Row = { id: string; kind: "PREPAYMENT" | "ACCRUAL"; description: string; amount: string; startDate: string; months: number; status: "ACTIVE" | "COMPLETED" | "CANCELLED"; balanceAccount: string; expenseAccount: string; released: string; remaining: string };
type RunResult = { posted: { description: string; period: string; amount: string; reference: string }[]; skipped: { description: string; period: string; reason: string }[] };

export function FinDeferralsPage() {
  useFinHeader("Prepayments & accruals", "Spread a cost over months, or book a cost before its bill arrives");
  return (
    <FinGuard permission="fin.accounting.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const canPost = useFinPermission("fin.accounting.post");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"PREPAYMENT" | "ACCRUAL">("PREPAYMENT");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today());
  const [months, setMonths] = useState("12");
  const [balanceId, setBalanceId] = useState("");
  const [expenseId, setExpenseId] = useState("");

  const load = useCallback(async () => {
    try {
      setRows((await finGet<Row[]>("/accounting/deferrals")).data);
    } catch (e) {
      setError(errMsg(e, "Could not load."));
    }
  }, []);
  useEffect(() => {
    void load();
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setAccounts(r.data.filter((a) => a.isPostable && a.isActive))).catch(() => undefined);
  }, [load]);

  const assets = accounts.filter((a) => a.type === "ASSET");
  const liabilities = accounts.filter((a) => a.type === "LIABILITY");
  const expenses = accounts.filter((a) => a.type === "EXPENSE");

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  function create(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      if (mode === "PREPAYMENT") {
        await finSend("POST", "/accounting/deferrals/prepayments", { description: description.trim(), amount: amount.trim(), startDate: date, months: Number(months), balanceAccountId: balanceId, expenseAccountId: expenseId });
        setNote("Prepayment saved. Use “Release what is due” at each month end.");
      } else {
        const r = (await finSend<{ reference: string; reversalReference: string; reversalDate: string }>("POST", "/accounting/deferrals/accruals", { description: description.trim(), amount: amount.trim(), asAt: date, liabilityAccountId: balanceId, expenseAccountId: expenseId })).data;
        setNote(`Accrual posted as ${r.reference}. It reverses itself on ${r.reversalDate} (${r.reversalReference}).`);
      }
      setDescription("");
      setAmount("");
    });
  }

  function release() {
    void run(async () => {
      const r = (await finSend<RunResult>("POST", "/accounting/deferrals/run", { through: today() })).data;
      const skipped = r.skipped.length ? ` ${r.skipped.length} could not be posted: ${r.skipped.map((s) => `${s.description} ${s.period} (${s.reason})`).join("; ")}` : "";
      setNote(r.posted.length ? `Released ${r.posted.length} month(s).${skipped}` : `Nothing is due.${skipped}`);
    });
  }

  if (!rows) return <div className="app-card p-8 text-center"><Spinner /></div>;
  return (
    <div className="space-y-5">
      <ErrorNote message={error} />
      {note && <p className="text-sm font-semibold text-emerald-700">{note}</p>}

      {canPost && (
        <form onSubmit={create} className="app-card grid gap-4 p-5 sm:grid-cols-3">
          <div className="sm:col-span-3 flex gap-2">
            {(["PREPAYMENT", "ACCRUAL"] as const).map((m) => (
              <button key={m} type="button" className={mode === m ? "app-button-primary" : "app-button-secondary"} onClick={() => { setMode(m); setBalanceId(""); }}>{m === "PREPAYMENT" ? "Prepayment" : "Accrual"}</button>
            ))}
          </div>
          <p className="sm:col-span-3 text-sm text-ink/60">
            {mode === "PREPAYMENT" ? "Money paid ahead (insurance, rent, a licence) sits in a prepaid account until it is used. This releases it into the expense a month at a time, at each month end." : "A cost that belongs to this period but has not been billed yet. It is booked into the period and reversed the next day, so you enter the real bill normally when it arrives."}
          </p>
          <div className="sm:col-span-2"><FormField label="What is it for" required><input className={control} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} required /></FormField></div>
          <FormField label="Amount" required><input className={control} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></FormField>
          <FormField label={mode === "PREPAYMENT" ? "First month" : "Closing date"} required hint={mode === "PREPAYMENT" ? "The month of this date is released first" : "Up to today"}><input type="date" className={control} value={date} max={mode === "ACCRUAL" ? today() : undefined} onChange={(e) => setDate(e.target.value)} required /></FormField>
          {mode === "PREPAYMENT" && <FormField label="Spread over (months)" required><input className={control} inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value.replace(/\D/g, ""))} required /></FormField>}
          <FormField label={mode === "PREPAYMENT" ? "Prepaid account (asset)" : "Accrued account (liability)"} required>
            <select className={control} value={balanceId} onChange={(e) => setBalanceId(e.target.value)} required>
              <option value="">Choose…</option>
              {(mode === "PREPAYMENT" ? assets : liabilities).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
          </FormField>
          <FormField label="Expense account" required>
            <select className={control} value={expenseId} onChange={(e) => setExpenseId(e.target.value)} required>
              <option value="">Choose…</option>
              {expenses.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
          </FormField>
          <div className="sm:col-span-3"><button className="app-button-primary" disabled={busy || !balanceId || !expenseId || !amount.trim() || description.trim().length < 2}>{mode === "PREPAYMENT" ? "Save prepayment" : "Post accrual"}</button></div>
        </form>
      )}

      <div className="app-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold">Your prepayments and accruals</h3>
          {canPost && <button className="app-button-secondary" disabled={busy} onClick={release}>{busy ? <Spinner size="xs" /> : null} Release what is due</button>}
        </div>
        {rows.length === 0 ? <p className="text-sm text-ink/55">Nothing yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50"><tr><th className="py-2">What</th><th>Type</th><th className="text-right">Amount</th><th>From</th><th className="text-right">Released</th><th className="text-right">Still to release</th><th>Status</th><th /></tr></thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2">{r.description}<span className="block text-xs text-ink/45">{r.expenseAccount}{r.kind === "PREPAYMENT" ? ` from ${r.balanceAccount} over ${r.months} months` : ` against ${r.balanceAccount}`}</span></td>
                    <td>{r.kind === "PREPAYMENT" ? "Prepayment" : "Accrual"}</td>
                    <td className="text-right tabular-nums">{n(r.amount)}</td>
                    <td className="whitespace-nowrap">{r.startDate}</td>
                    <td className="text-right tabular-nums">{r.kind === "PREPAYMENT" ? n(r.released) : ""}</td>
                    <td className="text-right tabular-nums">{r.kind === "PREPAYMENT" ? n(r.remaining) : ""}</td>
                    <td><Badge variant={r.status === "ACTIVE" ? "info" : r.status === "COMPLETED" ? "success" : "neutral"}>{r.status === "ACTIVE" ? "Running" : r.status === "COMPLETED" ? "Done" : "Stopped"}</Badge></td>
                    <td className="text-right">{canPost && r.status === "ACTIVE" && <button className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={() => void run(async () => { await finSend("POST", `/accounting/deferrals/${r.id}/cancel`); })}>Stop</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { FormField } from "../form-field";
import { Badge, Modal, Spinner } from "../ui";
import { FinAccount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

const control = "app-control w-full";
const n = (s: string) => Number(s).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Payment = { id: string; date: string; amount: string; interest: string; principal: string; status: string; reference: string | null };
type Loan = { id: string; lender: string; description: string; principal: string; annualRatePercent: string; startDate: string; termMonths: number; status: "ACTIVE" | "PAID"; outstanding: string; interestDue: string; suggestedInstalment: string; payments: Payment[] };

export function FinLoansPage() {
  useFinHeader("Loans", "Money the business has borrowed, and what has been repaid");
  return (
    <FinGuard permission="fin.accounting.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const canPost = useFinPermission("fin.accounting.post");
  const [loans, setLoans] = useState<Loan[] | null>(null);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState<Loan | null>(null);
  const [open, setOpen] = useState<string>("");
  // new loan form
  const [lender, setLender] = useState("");
  const [description, setDescription] = useState("");
  const [principal, setPrincipal] = useState("");
  const [rate, setRate] = useState("");
  const [start, setStart] = useState(today());
  const [term, setTerm] = useState("12");
  const [receivedId, setReceivedId] = useState("");
  const [liabilityId, setLiabilityId] = useState("");
  const [interestId, setInterestId] = useState("");
  // payment form
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(today());
  const [payFrom, setPayFrom] = useState("");
  const [payRef, setPayRef] = useState("");

  const load = useCallback(async () => {
    try {
      setLoans((await finGet<Loan[]>("/accounting/loans")).data);
    } catch (e) {
      setError(errMsg(e, "Could not load loans."));
    }
  }, []);
  useEffect(() => {
    void load();
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setAccounts(r.data.filter((a) => a.isPostable && a.isActive))).catch(() => undefined);
  }, [load]);

  const assets = accounts.filter((a) => a.type === "ASSET");
  const liabilities = accounts.filter((a) => a.type === "LIABILITY");
  const expenses = accounts.filter((a) => a.type === "EXPENSE");

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await finSend("POST", "/accounting/loans", { lender: lender.trim(), description: description.trim(), principal: principal.trim(), annualRatePercent: rate.trim(), startDate: start, termMonths: Number(term), receivedIntoAccountId: receivedId, liabilityAccountId: liabilityId, interestAccountId: interestId });
      setLender("");
      setDescription("");
      setPrincipal("");
      setRate("");
    });
  };

  const pay = (e: FormEvent) => {
    e.preventDefault();
    if (!paying) return;
    void run(async () => {
      await finSend("POST", `/accounting/loans/${paying.id}/payments`, { paymentDate: payDate, amount: payAmount.trim(), paidFromAccountId: payFrom, reference: payRef.trim() || undefined });
      setPaying(null);
    });
  };

  if (!loans) return <div className="app-card p-8 text-center"><Spinner /></div>;
  return (
    <div className="space-y-5">
      <ErrorNote message={error} />
      {canPost && (
        <form onSubmit={create} className="app-card grid gap-4 p-5 sm:grid-cols-4">
          <p className="sm:col-span-4 text-sm text-ink/60">Enter a loan on the day the money arrived: it is booked as money in and a loan owed. Each repayment is then split for you into interest and principal. Interest is worked out by the day on what is still owed.</p>
          <FormField label="Lender" required><input className={control} value={lender} onChange={(e) => setLender(e.target.value)} maxLength={160} required /></FormField>
          <div className="sm:col-span-3"><FormField label="What it is for" required><input className={control} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} required /></FormField></div>
          <FormField label="Amount borrowed" required><input className={control} inputMode="decimal" value={principal} onChange={(e) => setPrincipal(e.target.value)} required /></FormField>
          <FormField label="Interest per year (%)" required><input className={control} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="24" required /></FormField>
          <FormField label="Day received" required><input type="date" className={control} value={start} max={today()} onChange={(e) => setStart(e.target.value)} required /></FormField>
          <FormField label="Term (months)" required><input className={control} inputMode="numeric" value={term} onChange={(e) => setTerm(e.target.value.replace(/\D/g, ""))} required /></FormField>
          <FormField label="Money paid into" required><select className={control} value={receivedId} onChange={(e) => setReceivedId(e.target.value)} required><option value="">Choose…</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></FormField>
          <FormField label="Loan account (liability)" required><select className={control} value={liabilityId} onChange={(e) => setLiabilityId(e.target.value)} required><option value="">Choose…</option>{liabilities.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></FormField>
          <FormField label="Interest charged to" required><select className={control} value={interestId} onChange={(e) => setInterestId(e.target.value)} required><option value="">Choose…</option>{expenses.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></FormField>
          <div className="flex items-end"><button className="app-button-primary" disabled={busy || !receivedId || !liabilityId || !interestId || !principal.trim() || !rate.trim() || lender.trim().length < 2 || description.trim().length < 2}>Record loan</button></div>
        </form>
      )}

      <div className="app-card p-5">
        <h3 className="mb-3 text-sm font-bold">Your loans</h3>
        {loans.length === 0 ? <p className="text-sm text-ink/55">No loans yet.</p> : (
          <div className="space-y-3">
            {loans.map((l) => (
              <div key={l.id} className="rounded-lg border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">{l.lender} <span className="font-normal text-ink/55">· {l.description}</span></p>
                    <p className="text-xs text-ink/50">{n(l.principal)} at {Number(l.annualRatePercent)}% a year from {l.startDate}, {l.termMonths} months. A level monthly payment would be about {n(l.suggestedInstalment)}.</p>
                  </div>
                  <Badge variant={l.status === "PAID" ? "success" : "info"}>{l.status === "PAID" ? "Repaid" : "Running"}</Badge>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                  <div><p className="text-xs uppercase tracking-wide text-ink/45">Still owed</p><p className="text-lg font-bold tabular-nums">{n(l.outstanding)}</p></div>
                  <div><p className="text-xs uppercase tracking-wide text-ink/45">Interest built up</p><p className="text-lg font-bold tabular-nums">{n(l.interestDue)}</p></div>
                  <div><p className="text-xs uppercase tracking-wide text-ink/45">To clear it today</p><p className="text-lg font-bold tabular-nums text-brand">{n(String(Number(l.outstanding) + Number(l.interestDue)))}</p></div>
                  <div className="flex items-end justify-end gap-3">
                    <button className="text-xs font-semibold text-brand hover:underline" onClick={() => setOpen(open === l.id ? "" : l.id)}>{open === l.id ? "Hide payments" : `Payments (${l.payments.filter((p) => p.status === "POSTED").length})`}</button>
                    {canPost && l.status === "ACTIVE" && <button className="app-button-primary" onClick={() => { setPaying(l); setPayAmount(l.suggestedInstalment); setPayDate(today()); setPayFrom(""); setPayRef(""); }}>Record payment</button>}
                  </div>
                </div>
                {open === l.id && (
                  <table className="mt-3 w-full text-left text-sm">
                    <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50"><tr><th className="py-1.5">Date</th><th className="text-right">Paid</th><th className="text-right">Interest</th><th className="text-right">Principal</th><th>Reference</th><th /></tr></thead>
                    <tbody className="divide-y divide-line">
                      {l.payments.map((p, i, all) => (
                        <tr key={p.id} className={p.status === "VOID" ? "text-ink/40 line-through" : ""}>
                          <td className="py-1.5">{p.date}</td><td className="text-right tabular-nums">{n(p.amount)}</td><td className="text-right tabular-nums">{n(p.interest)}</td><td className="text-right tabular-nums">{n(p.principal)}</td><td>{p.reference ?? ""}</td>
                          <td className="text-right">{canPost && p.status === "POSTED" && all.slice(i + 1).every((q) => q.status === "VOID") && <button className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={() => { const reason = window.prompt("Why is this payment being cancelled?"); if (reason && reason.trim().length >= 3) void run(() => finSend("POST", `/accounting/loans/${l.id}/payments/${p.id}/void`, { reason: reason.trim() })); }}>Void</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal open={!!paying} onClose={() => setPaying(null)} title={paying ? `Payment to ${paying.lender}` : ""} size="sm">
        {paying && (
          <form onSubmit={pay} className="grid gap-4">
            <p className="text-sm text-ink/65">Enter the whole amount paid. It goes to interest first, then reduces the loan. To clear it today: <b>{n(String(Number(paying.outstanding) + Number(paying.interestDue)))}</b>.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Amount paid" required><input className={control} inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} required autoFocus /></FormField>
              <FormField label="Date" required><input type="date" className={control} value={payDate} min={paying.startDate} max={today()} onChange={(e) => setPayDate(e.target.value)} required /></FormField>
            </div>
            <FormField label="Paid from" required><select className={control} value={payFrom} onChange={(e) => setPayFrom(e.target.value)} required><option value="">Choose…</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></FormField>
            <FormField label="Reference"><input className={control} value={payRef} onChange={(e) => setPayRef(e.target.value)} maxLength={100} /></FormField>
            <div className="flex justify-end gap-2">
              <button type="button" className="app-button-secondary" onClick={() => setPaying(null)}>Cancel</button>
              <button className="app-button-primary" disabled={busy || !payFrom || !payAmount.trim()}>{busy ? <Spinner size="xs" /> : null} Record payment</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

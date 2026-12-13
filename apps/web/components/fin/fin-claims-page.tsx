"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { FormField } from "../form-field";
import { Badge, Modal, Spinner } from "../ui";
import { FinAccount, amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { useAuth } from "../auth-context";
import { ErrorNote, FinGuard } from "./fin-common";
import { CostCentreCell, useCostCentres } from "./fin-cost-centre-ui";
import { AttachmentsPanel } from "./fin-purchases-extras";
import { useFinHeader } from "./fin-shell";

const control = "app-control w-full";

type ClaimLine = { id: string; lineNo: number; expenseDate: string; description: string; accountId: string; account: string; amount: number; costCentreId: string | null };
type Claim = { receipts: number; id: string; number: string; claimant: string; description: string; status: "DRAFT" | "SUBMITTED" | "REJECTED" | "APPROVED" | "PAID" | "VOID"; total: number; rejectedReason: string | null; paidAt: string | null; paymentReference: string | null; createdById: string | null; lines: ClaimLine[] };
type Row = { expenseDate: string; description: string; accountId: string; amount: string; costCentreId: string };

const LABEL: Record<Claim["status"], string> = { DRAFT: "Draft", SUBMITTED: "Waiting for approval", REJECTED: "Sent back", APPROVED: "Approved: to be paid", PAID: "Paid", VOID: "Void" };
const VARIANT: Record<Claim["status"], "neutral" | "info" | "warning" | "success" | "danger"> = { DRAFT: "neutral", SUBMITTED: "info", REJECTED: "danger", APPROVED: "warning", PAID: "success", VOID: "neutral" };
const emptyRow = (): Row => ({ expenseDate: today(), description: "", accountId: "", amount: "", costCentreId: "" });

export function FinClaimsPage() {
  useFinHeader("Staff expense claims", "What staff paid for the business from their own pocket");
  return (
    <FinGuard permission="fin.purchases.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const { profile } = useAuth();
  const canCreate = useFinPermission("fin.purchases.create");
  const canApprove = useFinPermission("fin.purchases.approve");
  const canPay = useFinPermission("fin.purchases.post");
  const canVoid = useFinPermission("fin.purchases.void");
  const centres = useCostCentres();
  const [claims, setClaims] = useState<Claim[] | null>(null);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [status, setStatus] = useState("all");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string | null; claimant: string; description: string; rows: Row[] } | null>(null);
  const [paying, setPaying] = useState<Claim | null>(null);
  const [showReceipts, setShowReceipts] = useState<string>("");
  const [needReceipt, setNeedReceipt] = useState(false);
  const [payFrom, setPayFrom] = useState("");
  const [payDate, setPayDate] = useState(today());
  const [payRef, setPayRef] = useState("");

  const load = useCallback(async () => {
    try {
      setClaims((await finGet<Claim[]>(`/purchases/claims?status=${status}`)).data);
    } catch (e) {
      setError(errMsg(e, "Could not load claims."));
    }
  }, [status]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    finGet<{ requireReceipt: boolean }>("/purchases/claims/rules").then((r) => setNeedReceipt(r.data.requireReceipt)).catch(() => undefined);
  }, []);
  useEffect(() => {
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setAccounts(r.data.filter((a) => a.isPostable && a.isActive))).catch(() => undefined);
  }, []);

  const expense = accounts.filter((a) => a.type === "EXPENSE");
  const money = accounts.filter((a) => a.type === "ASSET");
  const mine = (c: Claim) => !!profile && c.createdById === profile.id;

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
  const act = (c: Claim, path: string, body?: unknown) => run(() => finSend("POST", `/purchases/claims/${c.id}/${path}`, body));
  const ask = (text: string) => {
    const v = window.prompt(text);
    return v && v.trim().length >= 3 ? v.trim() : null;
  };

  function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const body = { claimant: editing.claimant.trim() || undefined, description: editing.description.trim(), lines: editing.rows.map((r) => ({ expenseDate: r.expenseDate, description: r.description.trim(), accountId: r.accountId, amount: r.amount.trim(), costCentreId: r.costCentreId || undefined })) };
    void run(async () => {
      if (editing.id) await finSend("PATCH", `/purchases/claims/${editing.id}`, body);
      else await finSend("POST", "/purchases/claims", body);
      setEditing(null);
    });
  }
  const setRow = (i: number, patch: Partial<Row>) => setEditing((c) => (c ? { ...c, rows: c.rows.map((r, n) => (n === i ? { ...r, ...patch } : r)) } : c));
  const sum = editing ? editing.rows.reduce((n, r) => n + Math.round(Number(r.amount || 0) * 100), 0) / 100 : 0;

  if (!claims) return <div className="app-card p-8 text-center"><Spinner /></div>;
  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <select className="app-control w-56" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Show">
          <option value="all">All claims</option>
          <option value="SUBMITTED">Waiting for approval</option>
          <option value="APPROVED">To be paid</option>
          <option value="DRAFT">Drafts</option>
          <option value="REJECTED">Sent back</option>
          <option value="PAID">Paid</option>
        </select>
        {canApprove && <label className="flex items-center gap-2 text-xs text-ink/70"><input type="checkbox" checked={needReceipt} onChange={(e) => { const v = e.target.checked; void run(async () => { await finSend("PUT", "/purchases/claims/rules", { requireReceipt: v }); setNeedReceipt(v); }); }} /> Claims must have a receipt before they can be submitted</label>}
        {canCreate && <button className="app-button-primary" onClick={() => setEditing({ id: null, claimant: "", description: "", rows: [emptyRow()] })}><Plus className="h-4 w-4" aria-hidden /> New claim</button>}
      </div>

      {claims.length === 0 ? <div className="app-card p-8 text-center text-sm text-ink/55">No claims here.</div> : claims.map((c) => (
        <div key={c.id} className="app-card p-4 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-semibold"><span className="mr-2 font-mono text-xs text-ink/50">{c.number}</span>{c.claimant}<span className="font-normal text-ink/55"> · {c.description}</span></p>
              {c.status === "REJECTED" && c.rejectedReason && <p className="text-xs text-red-600">Sent back: {c.rejectedReason}</p>}
              {c.status === "PAID" && <p className="text-xs text-ink/55">Paid {c.paidAt}{c.paymentReference ? ` · ${c.paymentReference}` : ""}</p>}
            </div>
            <div className="text-right"><p className="text-lg font-bold tabular-nums">{amount(c.total)}</p><Badge variant={VARIANT[c.status]}>{LABEL[c.status]}</Badge></div>
          </div>
          <table className="mt-3 w-full text-left">
            <tbody className="divide-y divide-line/60">
              {c.lines.map((l) => <tr key={l.id}><td className="py-1 text-ink/55">{l.expenseDate}</td><td>{l.description}</td><td className="text-ink/55">{l.account}</td><td className="text-right tabular-nums">{amount(l.amount)}</td></tr>)}
            </tbody>
          </table>
          {showReceipts === c.id && <div className="mt-3"><AttachmentsPanel type="CLAIM" entityId={c.id} compact readOnly={!(mine(c) && ["DRAFT", "REJECTED", "SUBMITTED"].includes(c.status))} onChange={() => void load()} /></div>}
          <div className="mt-3 flex flex-wrap justify-end gap-3">
            <button className="text-xs font-semibold text-brand hover:underline" onClick={() => setShowReceipts(showReceipts === c.id ? "" : c.id)}>{showReceipts === c.id ? "Hide receipts" : `Receipts (${c.receipts})`}</button>
            {canCreate && mine(c) && (c.status === "DRAFT" || c.status === "REJECTED") && <button className="text-xs font-semibold text-brand hover:underline" onClick={() => setEditing({ id: c.id, claimant: c.claimant, description: c.description, rows: c.lines.map((l) => ({ expenseDate: l.expenseDate, description: l.description, accountId: l.accountId, amount: String(l.amount), costCentreId: l.costCentreId ?? "" })) })}>Edit</button>}
            {canCreate && mine(c) && c.status === "DRAFT" && <button className="app-button-primary" disabled={busy} onClick={() => void act(c, "submit")}>Submit for approval</button>}
            {canCreate && mine(c) && ["DRAFT", "REJECTED", "SUBMITTED"].includes(c.status) && <button className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={() => void run(() => finSend("DELETE", `/purchases/claims/${c.id}`))}>Delete</button>}
            {canApprove && c.status === "SUBMITTED" && <button className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={() => { const r = ask("Why is this claim being sent back?"); if (r) void act(c, "reject", { reason: r }); }}>Send back</button>}
            {canApprove && c.status === "SUBMITTED" && <button className="app-button-primary" disabled={busy} onClick={() => void act(c, "approve")}>Approve</button>}
            {canPay && c.status === "APPROVED" && <button className="app-button-primary" disabled={busy} onClick={() => { setPaying(c); setPayFrom(""); setPayDate(today()); setPayRef(""); }}>Pay back</button>}
            {canVoid && c.status === "APPROVED" && <button className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={() => { const r = ask("Why is this claim being cancelled?"); if (r) void act(c, "void", { reason: r }); }}>Cancel claim</button>}
          </div>
        </div>
      ))}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? "Edit claim" : "New claim"} size="lg">
        {editing && (
          <form onSubmit={save} className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField label="Who spent the money" hint="Blank = you"><input className={control} value={editing.claimant} onChange={(e) => setEditing({ ...editing, claimant: e.target.value })} maxLength={160} /></FormField>
              <div className="sm:col-span-2"><FormField label="What it was for" required><input className={control} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} maxLength={300} required /></FormField></div>
            </div>
            <div className="space-y-2">
              {editing.rows.map((r, i) => (
                <div key={i} className="grid items-end gap-2 sm:grid-cols-[130px_1fr_1fr_110px_auto]">
                  <input type="date" className="app-control" aria-label="Date" value={r.expenseDate} max={today()} onChange={(e) => setRow(i, { expenseDate: e.target.value })} required />
                  <input className="app-control" aria-label="What" placeholder="What was bought" value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} maxLength={240} required />
                  <select className="app-control" aria-label="Spent on" value={r.accountId} onChange={(e) => setRow(i, { accountId: e.target.value })} required><option value="">Spent on…</option>{expense.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
                  <input className="app-control text-right" aria-label="Amount" inputMode="decimal" placeholder="0.00" value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value })} required />
                  {editing.rows.length > 1 ? <button type="button" aria-label="Remove line" onClick={() => setEditing({ ...editing, rows: editing.rows.filter((_, n) => n !== i) })}><Trash2 className="h-4 w-4 text-ink/40" /></button> : <span />}
                  {centres.length > 0 && <div className="sm:col-span-5 sm:max-w-xs"><CostCentreCell value={r.costCentreId} centres={centres} onChange={(id) => setRow(i, { costCentreId: id })} /></div>}
                </div>
              ))}
              <button type="button" className="text-xs underline" onClick={() => setEditing({ ...editing, rows: [...editing.rows, emptyRow()] })}>Add another item</button>
            </div>
            <div className="flex items-center justify-between">
              <p>Total: <b className="text-lg tabular-nums">{amount(sum)}</b></p>
              <div className="flex gap-2"><button type="button" className="app-button-secondary" onClick={() => setEditing(null)}>Cancel</button><button className="app-button-primary" disabled={busy || sum <= 0}>{busy ? <Spinner size="xs" /> : null} Save</button></div>
            </div>
            <p className="text-xs text-ink/55">Saved as a draft. Press “Submit for approval” on the claim when it is ready. Keep the receipts: whoever approves may ask for them.</p>
          </form>
        )}
      </Modal>

      <Modal open={!!paying} onClose={() => setPaying(null)} title={paying ? `Pay back ${paying.claimant}` : ""} size="sm">
        {paying && (
          <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await finSend("POST", `/purchases/claims/${paying.id}/pay`, { paidOn: payDate, paidFromAccountId: payFrom, reference: payRef.trim() || undefined }); setPaying(null); }); }} className="grid gap-4">
            <p className="text-sm text-ink/65">Amount: <b>{amount(paying.total)}</b></p>
            <FormField label="Paid from" required><select className={control} value={payFrom} onChange={(e) => setPayFrom(e.target.value)} required><option value="">Choose…</option>{money.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></FormField>
            <FormField label="Date" required><input type="date" className={control} value={payDate} max={today()} onChange={(e) => setPayDate(e.target.value)} required /></FormField>
            <FormField label="Reference"><input className={control} value={payRef} onChange={(e) => setPayRef(e.target.value)} maxLength={100} placeholder="MoMo ID, cheque number…" /></FormField>
            <div className="flex justify-end gap-2"><button type="button" className="app-button-secondary" onClick={() => setPaying(null)}>Cancel</button><button className="app-button-primary" disabled={busy || !payFrom}>Record payment</button></div>
          </form>
        )}
      </Modal>
    </div>
  );
}

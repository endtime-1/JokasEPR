"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { FormField } from "../form-field";
import { Badge, Modal, Spinner } from "../ui";
import { errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { CostCentreField } from "./fin-cost-centre-ui";
import { SupplierSelect, usePurchaseLookups } from "./fin-purchases-pages";
import { control } from "./fin-sales-parts";
import { useFinHeader } from "./fin-shell";

type Template = { id: string; name: string; contact: { id: string; code: string; name: string } | null; frequency: "WEEKLY" | "MONTHLY"; startDate: string; nextRunDate: string; endDate: string | null; termsDays: number; autoPost: boolean; active: boolean; runCount: number; lines: { description: string; quantity: string; unitCost: string }[] };
type Row = { description: string; quantity: string; unitCost: string; accountId: string; taxCodeId: string };
const emptyRow = (): Row => ({ description: "", quantity: "1", unitCost: "", accountId: "", taxCodeId: "" });
const cedi = (n: number) => n.toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function FinRecurringBillsPage() {
  useFinHeader("Recurring bills", "Costs that repeat: rent, internet, subscriptions");
  return (
    <FinGuard permission="fin.purchases.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const canCreate = useFinPermission("fin.purchases.create");
  const { expense, taxCodes } = usePurchaseLookups();
  const [rows, setRows] = useState<Template[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [supplier, setSupplier] = useState("");
  const [frequency, setFrequency] = useState<"WEEKLY" | "MONTHLY">("MONTHLY");
  const [start, setStart] = useState(today());
  const [end, setEnd] = useState("");
  const [terms, setTerms] = useState("");
  const [autoPost, setAutoPost] = useState(false);
  const [costCentreId, setCostCentreId] = useState("");
  const [lines, setLines] = useState<Row[]>([emptyRow()]);

  const load = useCallback(async () => {
    try {
      setRows((await finGet<Template[]>("/purchases/recurring")).data);
    } catch (e) {
      setError(errMsg(e, "Could not load recurring bills."));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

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
  const setLine = (i: number, patch: Partial<Row>) => setLines((all) => all.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  const sum = lines.reduce((n, l) => n + Math.round(Number(l.quantity || 0) * Number(l.unitCost || 0) * 100), 0) / 100;

  function save(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await finSend("POST", "/purchases/recurring", {
        name: name.trim(), contactId: supplier, frequency, startDate: start, ...(end ? { endDate: end } : {}), ...(terms.trim() ? { termsDays: Number(terms) } : {}), autoPost, costCentreId: costCentreId || undefined,
        lines: lines.map((l) => ({ description: l.description.trim(), quantity: l.quantity.trim(), unitCost: l.unitCost.trim(), accountId: l.accountId || undefined, taxCodeId: l.taxCodeId || undefined }))
      });
      setOpen(false);
      setName("");
      setLines([emptyRow()]);
    });
  }

  if (!rows) return <div className="app-card p-8 text-center"><Spinner /></div>;
  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-ink/60">Set a cost up once and a bill is made for you on each date. Each bill starts as a draft for someone to check, or is posted straight away if you choose. Stock purchases are entered as normal bills.</p>
        {canCreate && <button className="app-button-primary" onClick={() => setOpen(true)}><Plus className="h-4 w-4" aria-hidden /> New recurring bill</button>}
      </div>

      {rows.length === 0 ? <div className="app-card p-8 text-center text-sm text-ink/55">No recurring bills yet.</div> : rows.map((r) => (
        <div key={r.id} className="app-card p-4 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-semibold">{r.name}<span className="font-normal text-ink/55"> · {r.contact?.name ?? ""}</span></p>
              <p className="text-xs text-ink/55">{r.frequency === "MONTHLY" ? "Every month" : "Every week"} from {r.startDate}{r.endDate ? ` to ${r.endDate}` : ""}. {r.autoPost ? "Posted automatically." : "Left as a draft to check."} Made {r.runCount} time{r.runCount === 1 ? "" : "s"}.</p>
              <p className="text-xs text-ink/55">{r.lines.map((l) => `${l.description} ${cedi(Number(l.quantity) * Number(l.unitCost))}`).join(" · ")}</p>
            </div>
            <div className="text-right">
              <Badge variant={r.active ? "info" : "neutral"}>{r.active ? `Next: ${r.nextRunDate}` : "Paused"}</Badge>
              {canCreate && <div className="mt-2"><button className="text-xs font-semibold text-brand hover:underline" disabled={busy} onClick={() => void run(() => finSend("POST", `/purchases/recurring/${r.id}/state`, { active: !r.active }))}>{r.active ? "Pause" : "Resume"}</button></div>}
            </div>
          </div>
        </div>
      ))}

      <Modal open={open} onClose={() => setOpen(false)} title="New recurring bill" size="lg">
        <form onSubmit={save} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Name" required hint="For example Office rent"><input className={control} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required /></FormField>
            <FormField label="Supplier" required><SupplierSelect value={supplier} onChange={setSupplier} /></FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-4">
            <FormField label="How often" required><select className={control} value={frequency} onChange={(e) => setFrequency(e.target.value as "WEEKLY" | "MONTHLY")}><option value="MONTHLY">Every month</option><option value="WEEKLY">Every week</option></select></FormField>
            <FormField label="First bill on" required><input type="date" className={control} value={start} min={today()} onChange={(e) => setStart(e.target.value)} required /></FormField>
            <FormField label="Last bill by" hint="Blank = keeps going"><input type="date" className={control} value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></FormField>
            <FormField label="Days to pay" hint="Blank = supplier's terms"><input className={control} inputMode="numeric" value={terms} onChange={(e) => setTerms(e.target.value.replace(/\D/g, ""))} /></FormField>
          </div>
          <CostCentreField value={costCentreId} onChange={setCostCentreId} />
          <div className="space-y-2">
            {lines.map((l, i) => (
              <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_70px_100px_1fr_110px_auto]">
                <input className="app-control" aria-label="What" placeholder="What is it for" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} maxLength={300} required />
                <input className="app-control text-right" aria-label="Quantity" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} required />
                <input className="app-control text-right" aria-label="Amount each" inputMode="decimal" placeholder="0.00" value={l.unitCost} onChange={(e) => setLine(i, { unitCost: e.target.value })} required />
                <select className="app-control" aria-label="Account" value={l.accountId} onChange={(e) => setLine(i, { accountId: e.target.value })}><option value="">Purchases (default)</option>{expense.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
                <select className="app-control" aria-label="Tax" value={l.taxCodeId} onChange={(e) => setLine(i, { taxCodeId: e.target.value })}><option value="">No tax</option>{taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code}</option>)}</select>
                {lines.length > 1 ? <button type="button" aria-label="Remove line" onClick={() => setLines((all) => all.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4 text-ink/40" /></button> : <span />}
              </div>
            ))}
            <button type="button" className="text-xs underline" onClick={() => setLines((all) => [...all, emptyRow()])}>Add another line</button>
          </div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={autoPost} onChange={(e) => setAutoPost(e.target.checked)} /><span>Post each bill automatically<span className="block text-xs text-ink/55">Off is safer: each bill waits as a draft until someone checks and posts it.</span></span></label>
          <div className="flex items-center justify-between">
            <p>Each bill (before tax): <b className="tabular-nums">{cedi(sum)}</b></p>
            <div className="flex gap-2"><button type="button" className="app-button-secondary" onClick={() => setOpen(false)}>Cancel</button><button className="app-button-primary" disabled={busy || !supplier || sum <= 0}>{busy ? <Spinner size="xs" /> : null} Save</button></div>
          </div>
        </form>
      </Modal>
    </div>
  );
}

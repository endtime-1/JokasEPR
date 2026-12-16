"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, Copy, Mail, MessageCircle, NotebookPen, Phone } from "lucide-react";
import { FormField } from "../form-field";
import { Badge, EmptyState, Modal, Spinner } from "../ui";
import { amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { control } from "./fin-sales-parts";
import { useFinHeader } from "./fin-shell";

type Status = "BROKEN" | "NEW" | "CONTACTED" | "PROMISED";
type Kind = "CALL" | "MESSAGE" | "PROMISE" | "NOTE";
type Row = {
  contactId: string; name: string; phone: string | null; email: string | null; status: Status;
  overdue: number; invoiceCount: number; oldestDaysLate: number;
  lastNote: { kind: Kind; note: string; at: string; promiseDate: string | null } | null;
  promiseDate: string | null; lastReminderAt: string | null; message: string; whatsappUrl: string | null;
  invoices: { id: string; number: string; dueDate: string; daysLate: number; currency: string; balanceDue: string }[];
};
type Data = { currency: string; totals: { overdue: number; customers: number; broken: number; new: number; contacted: number; promised: number }; rows: Row[] };
type Note = { id: string; kind: Kind; note: string; promiseDate: string | null; createdAt: string };

const STATUS: Record<Status, { label: string; tone: "danger" | "warning" | "info" | "success" }> = {
  BROKEN: { label: "Broke a promise", tone: "danger" },
  NEW: { label: "Not chased yet", tone: "warning" },
  CONTACTED: { label: "Contacted", tone: "info" },
  PROMISED: { label: "Promised to pay", tone: "success" }
};
const KIND_LABEL: Record<Kind, string> = { CALL: "Phone call", MESSAGE: "Message sent", PROMISE: "Promise to pay", NOTE: "Note" };
const day = (s: string) => new Date(s.length === 10 ? `${s}T00:00:00` : s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function FinFollowUpPage() {
  useFinHeader("Collections", "Who to chase today, biggest and oldest debts first");
  return (
    <FinGuard permission="fin.sales.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const canLog = useFinPermission("fin.sales.create");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Status | "ALL">("ALL");
  const [logFor, setLogFor] = useState<Row | null>(null);
  const [copied, setCopied] = useState("");

  const load = useCallback(async () => {
    try {
      setData((await finGet<Data>("/sales/follow-up")).data);
      setError("");
    } catch (e) {
      setError(errMsg(e, "Could not load the follow-up list."));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => (data ? data.rows.filter((r) => filter === "ALL" || r.status === filter) : []), [data, filter]);
  const cur = data?.currency ?? "";

  async function copy(r: Row) {
    try {
      await navigator.clipboard.writeText(r.message);
      setCopied(r.contactId);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      setError("Your browser would not copy the message. Select the text and copy it by hand.");
    }
  }

  if (!data) return error ? <ErrorNote message={error} /> : <div className="flex justify-center py-16"><Spinner /></div>;

  const pills: { key: Status | "ALL"; label: string; n: number }[] = [
    { key: "ALL", label: "Everyone", n: data.totals.customers },
    { key: "BROKEN", label: "Broke a promise", n: data.totals.broken },
    { key: "NEW", label: "Not chased yet", n: data.totals.new },
    { key: "CONTACTED", label: "Contacted", n: data.totals.contacted },
    { key: "PROMISED", label: "Promised", n: data.totals.promised }
  ];

  return (
    <div className="grid gap-5">
      <ErrorNote message={error} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="app-card p-5"><div className="text-sm font-medium text-muted">Overdue in all</div><div className="mt-1 text-2xl font-semibold text-ink">{cur} {amount(data.totals.overdue)}</div></div>
        <div className="app-card p-5"><div className="text-sm font-medium text-muted">Customers to chase</div><div className="mt-1 text-2xl font-semibold text-ink">{data.totals.customers}</div></div>
        <div className="app-card p-5"><div className="text-sm font-medium text-muted">Broken promises</div><div className={`mt-1 text-2xl font-semibold ${data.totals.broken ? "text-red-700" : "text-ink"}`}>{data.totals.broken}</div></div>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter by status">
        {pills.map((p) => (
          <button key={p.key} type="button" role="tab" aria-selected={filter === p.key} onClick={() => setFilter(p.key)} className={`rounded-full border px-3 py-1.5 text-sm font-medium transition ${filter === p.key ? "border-brandDark bg-brandDark text-white" : "border-line bg-card text-ink hover:bg-field"}`}>
            {p.label} <span className="opacity-70">{p.n}</span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="app-card"><EmptyState icon={Phone} title={data.totals.customers === 0 ? "Nobody is overdue" : "Nobody in this group"} description={data.totals.customers === 0 ? "Every customer is up to date. Late invoices will show here the day after they fall due." : "Pick another group above."} /></div>
      ) : (
        <ul className="grid gap-3">
          {shown.map((r) => (
            <Card key={r.contactId} r={r} cur={cur} canLog={canLog} copied={copied === r.contactId} onCopy={() => copy(r)} onLog={() => setLogFor(r)} />
          ))}
        </ul>
      )}

      <LogModal row={logFor} onClose={() => setLogFor(null)} onDone={() => { setLogFor(null); void load(); }} />
    </div>
  );
}

function Card({ r, cur, canLog, copied, onCopy, onLog }: { r: Row; cur: string; canLog: boolean; copied: boolean; onCopy: () => void; onLog: () => void }) {
  const [open, setOpen] = useState(false);
  const s = STATUS[r.status];
  return (
    <li className="app-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-ink">{r.name}</span>
            <Badge variant={s.tone}>{s.label}</Badge>
          </div>
          <div className="mt-1 text-sm text-muted">
            {r.invoiceCount === 1 ? "1 invoice" : `${r.invoiceCount} invoices`}, the oldest {r.oldestDaysLate} {r.oldestDaysLate === 1 ? "day" : "days"} late
            {r.promiseDate ? ` · promised ${day(r.promiseDate)}` : ""}
          </div>
          {r.lastNote && (
            <div className="mt-2 text-sm text-ink"><span className="font-medium">{KIND_LABEL[r.lastNote.kind]}</span> on {day(r.lastNote.at)}: {r.lastNote.note}</div>
          )}
          {r.lastReminderAt && <div className="mt-1 text-xs text-muted">Last automatic reminder: {day(r.lastReminderAt)}</div>}
        </div>
        <div className="text-right">
          <div className="text-xl font-semibold text-ink">{cur} {amount(r.overdue)}</div>
          <div className="text-xs text-muted">overdue</div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {r.whatsappUrl ? (
          <a className="app-button-secondary" href={r.whatsappUrl} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" aria-hidden /> WhatsApp</a>
        ) : (
          <span className="rounded-lg border border-dashed border-line px-3 py-2 text-sm text-muted">No phone number</span>
        )}
        {r.phone && <a className="app-button-secondary" href={`tel:${r.phone}`}><Phone className="h-4 w-4" aria-hidden /> Call</a>}
        {r.email && <a className="app-button-secondary" href={`mailto:${r.email}?subject=${encodeURIComponent("Overdue invoices")}&body=${encodeURIComponent(r.message)}`}><Mail className="h-4 w-4" aria-hidden /> Email</a>}
        <button type="button" className="app-button-secondary" onClick={onCopy}><Copy className="h-4 w-4" aria-hidden /> {copied ? "Copied" : "Copy message"}</button>
        {canLog && <button type="button" className="app-button-primary" onClick={onLog}><NotebookPen className="h-4 w-4" aria-hidden /> Log a call or promise</button>}
        <button type="button" className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
          Invoices {open ? <ChevronUp className="h-4 w-4" aria-hidden /> : <ChevronDown className="h-4 w-4" aria-hidden />}
        </button>
      </div>

      {open && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-muted"><th className="py-1 pr-3 font-medium">Invoice</th><th className="py-1 pr-3 font-medium">Was due</th><th className="py-1 pr-3 font-medium">Days late</th><th className="py-1 text-right font-medium">Still owed</th></tr></thead>
            <tbody>
              {r.invoices.map((i) => (
                <tr key={i.id} className="border-t border-line">
                  <td className="py-1.5 pr-3"><Link href={`/fin/sales/invoices/${i.id}`} className="font-medium text-ink hover:underline">{i.number}</Link></td>
                  <td className="py-1.5 pr-3">{day(i.dueDate)}</td>
                  <td className="py-1.5 pr-3">{i.daysLate}</td>
                  <td className="py-1.5 text-right">{i.currency} {amount(Number(i.balanceDue))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <HistoryList contactId={r.contactId} />
        </div>
      )}
    </li>
  );
}

function HistoryList({ contactId }: { contactId: string }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  useEffect(() => {
    let live = true;
    finGet<Note[]>(`/sales/follow-up/${contactId}/notes`).then((r) => live && setNotes(r.data)).catch(() => live && setNotes([]));
    return () => { live = false; };
  }, [contactId]);
  if (!notes) return null;
  if (notes.length === 0) return <p className="mt-3 text-sm text-muted">Nothing logged for this customer yet.</p>;
  return (
    <ul className="mt-3 grid gap-1.5 border-t border-line pt-3 text-sm">
      {notes.map((n) => (
        <li key={n.id}><span className="font-medium text-ink">{KIND_LABEL[n.kind]}</span> <span className="text-muted">{day(n.createdAt)}</span>: {n.note}{n.promiseDate ? ` (promised ${day(n.promiseDate)})` : ""}</li>
      ))}
    </ul>
  );
}

function LogModal({ row, onClose, onDone }: { row: Row | null; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<Kind>("CALL");
  const [note, setNote] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (row) {
      setKind("CALL");
      setNote("");
      setDate("");
      setError("");
    }
  }, [row]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!row) return;
    setBusy(true);
    setError("");
    try {
      await finSend("POST", `/sales/follow-up/${row.contactId}/notes`, { kind, note: note.trim(), ...(kind === "PROMISE" ? { promiseDate: date } : {}) });
      onDone();
    } catch (err) {
      setError(errMsg(err, "Could not save the note."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={!!row} onClose={onClose} title={row ? `Log for ${row.name}` : "Log"} size="md">
      <form onSubmit={submit} className="grid gap-4">
        <FormField label="What happened?">
          <select className={control} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="CALL">I phoned them</option>
            <option value="MESSAGE">I sent a message</option>
            <option value="PROMISE">They promised to pay</option>
            <option value="NOTE">Just a note</option>
          </select>
        </FormField>
        {kind === "PROMISE" && (
          <FormField label="Promised date" required><input type="date" className={control} value={date} min={today()} onChange={(e) => setDate(e.target.value)} required /></FormField>
        )}
        <FormField label="Details" required><textarea className={control} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required placeholder="e.g. Spoke to the manager, will pay half on Friday" /></FormField>
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className="app-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="app-button-primary" disabled={busy || note.trim().length < 2 || (kind === "PROMISE" && !date)}>{busy ? <Spinner size="xs" /> : null} Save</button>
        </div>
      </form>
    </Modal>
  );
}

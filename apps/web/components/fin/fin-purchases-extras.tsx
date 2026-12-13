"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Paperclip, Trash2 } from "lucide-react";
import { FormField } from "../form-field";
import { Modal, Spinner } from "../ui";
import { apiFetch, apiFetchResponse } from "../../lib/api";
import { errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote } from "./fin-common";
import { control, money } from "./fin-sales-parts";

// ─── attachments ─────────────────────────────────────────────────────────────

type Attachment = { id: string; fileName: string; mimeType: string; size: number; createdAt: string };

/** Scans and photos kept with a bill, an expense or a debit note (PDF, PNG or JPG, up to 5 MB, five per document). */
export function AttachmentsPanel({ type, entityId, readOnly, onChange, compact }: { type: "BILL" | "EXPENSE" | "DEBIT_NOTE" | "CLAIM"; entityId: string; readOnly?: boolean; onChange?: () => void; compact?: boolean }) {
  const canEdit = useFinPermission("fin.purchases.create") && !readOnly;
  const [rows, setRows] = useState<Attachment[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    finGet<Attachment[]>(`/purchases/attachments/${type}/${entityId}`)
      .then((r) => { setRows(r.data); onChange?.(); })
      .catch((e) => setError(errMsg(e, "Could not load the attachments.")));
    // eslint-disable-next-line
  }, [type, entityId]);
  useEffect(() => load(), [load]);

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("That file is larger than 5 MB. Take a smaller photo or scan.");
      const body = new FormData();
      body.append("file", file);
      await apiFetch(`/fin/purchases/attachments/${type}/${entityId}`, { method: "POST", body });
      load();
    } catch (e) {
      setError(errMsg(e, "Could not attach the file."));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function open(a: Attachment) {
    setError("");
    try {
      const res = await apiFetchResponse(`/fin/purchases/attachments/file/${a.id}`);
      const url = URL.createObjectURL(await res.blob());
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(errMsg(e, "Could not open the file."));
    }
  }

  async function remove(a: Attachment) {
    setError("");
    try {
      await finSend("DELETE", `/purchases/attachments/file/${a.id}`);
      load();
    } catch (e) {
      setError(errMsg(e, "Could not remove the file."));
    }
  }

  return (
    <div className={compact ? "rounded-lg border border-line p-3" : "app-card p-5"}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><Paperclip className="h-4 w-4" aria-hidden /> {type === "CLAIM" ? "Receipts" : "Attachments"}</h3>
        {canEdit && rows.length < 5 && (
          <>
            <input ref={input} type="file" accept="application/pdf,image/png,image/jpeg" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} aria-label="Choose a file to attach" />
            <button type="button" className="app-button-secondary" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Spinner size="xs" /> : null} Attach a file</button>
          </>
        )}
      </div>
      <ErrorNote message={error} />
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-ink/50">No files attached. Keep the supplier&apos;s invoice or receipt here (PDF, PNG or JPG, up to 5 MB).</p>
      ) : (
        <ul className="mt-3 divide-y divide-line text-sm">
          {rows.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 py-2">
              <button type="button" className="min-w-0 truncate text-left font-medium text-brand hover:underline" onClick={() => void open(a)}>{a.fileName}</button>
              <span className="flex shrink-0 items-center gap-3 text-ink/50">
                <span>{Math.max(1, Math.round(a.size / 1024))} KB</span>
                {canEdit && <button type="button" className="text-red-600 hover:text-red-700" onClick={() => void remove(a)} aria-label={`Remove ${a.fileName}`}><Trash2 className="h-4 w-4" aria-hidden /></button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ─── debit note ──────────────────────────────────────────────────────────────

export type DebitableLine = { id?: string; description: string; quantity: string; lineTotal?: string; itemId: string | null };
type ItemFlag = { id: string; kind: string; trackStock: boolean };

/** Raise a supplier credit against one posted bill: goods sent back (by quantity) or a price reduction (by amount). */
export function DebitNoteModal({ open, bill, items, onClose, onDone }: { open: boolean; bill: { id: string; number: string | null; balanceDue: string; lines: DebitableLine[] }; items: ItemFlag[]; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState("");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [amt, setAmt] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setDate(today());
      setReason("");
      setQty({});
      setAmt({});
      setError("");
    }
  }, [open]);
  const isStock = (l: DebitableLine) => !!l.itemId && items.some((i) => i.id === l.itemId && i.trackStock && i.kind === "GOODS");
  const chosen = bill.lines.filter((l) => l.id && (Number(qty[l.id] || 0) > 0 || Number(amt[l.id] || 0) > 0));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const lines = chosen.map((l) => (Number(qty[l.id!] || 0) > 0 ? { billLineId: l.id, quantity: qty[l.id!].trim() } : { billLineId: l.id, amount: amt[l.id!].trim() }));
      await finSend("POST", "/purchases/debit-notes", { billId: bill.id, debitDate: date, reason: reason.trim(), lines });
      onDone();
    } catch (err) {
      setError(errMsg(err, "Could not record the debit note."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Debit note for ${bill.number ?? "bill"}`} size="lg">
      <form onSubmit={submit} className="grid gap-4">
        <p className="text-sm text-ink/65">Use this when goods go back to the supplier or they cut the price. Goods that were stock leave stock at the cost they came in at. The bill still owes {money(bill.balanceDue)}.</p>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
              <tr><th className="px-3 py-2">Line</th><th className="px-3 py-2 text-right">Bought</th><th className="px-3 py-2 w-28">Qty sent back</th><th className="px-3 py-2 w-32">Price credit</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {bill.lines.map((l, i) => (
                <tr key={l.id ?? i}>
                  <td className="px-3 py-2">{l.description}{isStock(l) && <span className="ml-1 text-xs text-ink/45">(stock)</span>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Number(l.quantity)} · {money(l.lineTotal ?? "0")}</td>
                  <td className="px-3 py-2"><input className="app-control w-full" inputMode="decimal" value={l.id ? qty[l.id] ?? "" : ""} onChange={(e) => l.id && setQty({ ...qty, [l.id]: e.target.value })} placeholder="0" aria-label={`Quantity sent back, ${l.description}`} /></td>
                  <td className="px-3 py-2"><input className="app-control w-full" inputMode="decimal" disabled={isStock(l)} title={isStock(l) ? "Stock goods are credited by quantity" : undefined} value={l.id ? amt[l.id] ?? "" : ""} onChange={(e) => l.id && setAmt({ ...amt, [l.id]: e.target.value })} placeholder="0.00" aria-label={`Price credit before tax, ${l.description}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Date" required><input type="date" className={control} value={date} onChange={(e) => setDate(e.target.value)} required /></FormField>
          <div className="sm:col-span-2"><FormField label="Reason" required><input className={control} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required placeholder="Damaged bags returned" /></FormField></div>
        </div>
        <p className="text-xs text-ink/45">Fill the quantity for goods sent back, or a price credit (before tax) for a reduction, on each line. Tax is worked out for you.</p>
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className="app-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="app-button-primary" disabled={busy || chosen.length === 0 || reason.trim().length < 3}>{busy ? <Spinner size="xs" /> : null} Record debit note</button>
        </div>
      </form>
    </Modal>
  );
}

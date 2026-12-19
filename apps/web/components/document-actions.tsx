"use client";

import { FormEvent, useState } from "react";
import { Mail } from "lucide-react";
import { Modal, useToast } from "./ui";
import { ApiEnvelope, apiFetch, downloadReport } from "../lib/api";

export type DocumentType = "purchase-order" | "egg-sale" | "batch-sheet" | "invoice" | "quote" | "receipt" | "delivery-note";

const btn = "rounded-lg border border-line px-2 py-1 text-xs font-semibold text-ink/70 hover:bg-field";

/** "Email" button that opens a small form, prefilled with the customer's or supplier's address, and sends the PDF through the communication hub. */
export function EmailDocumentButton({ type, id, canEmail = true }: { type: DocumentType; id: string; canEmail?: boolean }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [to, setTo] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  if (!canEmail) return null;

  async function openForm() {
    setOpen(true);
    setTo("");
    setMessage("");
    try {
      const r = await apiFetch<ApiEnvelope<{ to: string | null; label: string; number: string }>>(`/documents/${type}/${id}/recipient`, { quiet: true });
      setTo(r.data.to ?? "");
      setLabel(`${r.data.label} ${r.data.number}`);
    } catch (err) {
      toast.error((err as Error).message);
      setOpen(false);
    }
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await apiFetch<ApiEnvelope<{ status: string; error: string | null }>>(`/documents/${type}/${id}/email`, {
        method: "POST",
        body: JSON.stringify({ to, message: message || undefined })
      });
      if (r.data.status === "SENT") { toast.success("Sent."); setOpen(false); }
      else toast.error(r.data.error ?? "It could not be sent.");
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" onClick={() => void openForm()} className={`${btn} inline-flex items-center gap-1`} title="Email this as a PDF"><Mail className="h-3 w-3" />Email</button>
      <Modal open={open} onClose={() => setOpen(false)} title={label ? `Email ${label}` : "Email document"}>
        <form onSubmit={send} className="grid gap-3">
          <label className="grid gap-1 text-sm font-semibold">Send to
            <input required type="email" className="min-h-11 rounded-md border border-line px-3" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com" />
            {!to && <span className="text-xs font-normal text-ink/60">No email is saved on the record. Type one here.</span>}
          </label>
          <label className="grid gap-1 text-sm font-semibold">Message (optional)
            <textarea rows={4} className="rounded-md border border-line px-3 py-2" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Leave blank to send a short standard message." />
          </label>
          <p className="text-xs text-ink/60">The document goes as a PDF attachment and is kept in Communications &gt; History.</p>
          <button disabled={busy} className="min-h-11 w-fit app-button-primary disabled:opacity-60" type="submit">{busy ? "Sending…" : "Send"}</button>
        </form>
      </Modal>
    </>
  );
}

/** PDF + Email together, for lists that have no PDF button yet. */
export function DocumentButtons({ type, id, filename, canEmail }: { type: DocumentType; id: string; filename: string; canEmail?: boolean }) {
  const toast = useToast();
  return (
    <span className="inline-flex items-center gap-1">
      <button type="button" className={btn} onClick={() => downloadReport(`/documents/${type}/${id}/pdf`, filename).catch((e: unknown) => toast.error(e instanceof Error ? e.message : "Download failed"))}>PDF</button>
      <EmailDocumentButton type={type} id={id} canEmail={canEmail} />
    </span>
  );
}

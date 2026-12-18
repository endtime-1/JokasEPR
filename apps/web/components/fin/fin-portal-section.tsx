"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Link2 } from "lucide-react";
import { errMsg, finGet, finSend, useFinPermission } from "./fin-api";
import { useConfirm } from "../ui";

type Status = { enabled: boolean; link: string | null };

/** On a customer's record: switch their portal link on or off, copy it, or replace it (the old one stops working at once). */
export function PortalSection({ contactId, phone }: { contactId: string; phone: string | null }) {
  const confirm = useConfirm();
  const canEdit = useFinPermission("fin.sales.create");
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    finGet<Status>(`/sales/portal/${contactId}`).then((r) => setStatus(r.data)).catch((e) => setError(errMsg(e, "Could not load the portal link.")));
  }, [contactId]);
  useEffect(() => load(), [load]);

  async function run(fn: () => Promise<{ data: Status }>) {
    setBusy(true);
    setError("");
    try {
      setStatus((await fn()).data);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    if (!status?.link) return;
    try {
      await navigator.clipboard.writeText(status.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy. Select the link and copy it by hand.");
    }
  }

  if (!status) return error ? <p className="text-sm text-red-600">{error}</p> : null;
  const wa = status.link ? `https://wa.me/${(phone ?? "").replace(/\D/g, "")}?text=${encodeURIComponent(`Here is your account page, where you can see what is outstanding and pay: ${status.link}`)}` : "";
  return (
    <div className="rounded-lg border border-line p-3 text-sm">
      <p className="flex items-center gap-2 font-semibold"><Link2 className="h-4 w-4" aria-hidden /> Customer portal</p>
      <p className="mt-1 text-xs text-ink/60">A private page for this customer that always shows what they owe, invoice by invoice, with a pay button on each, and what they paid recently. No login. Anyone with the link can see it, so send it only to them.</p>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      {status.enabled && status.link ? (
        <div className="mt-2 space-y-2">
          <input readOnly className="app-control w-full text-xs" value={status.link} onFocus={(e) => e.currentTarget.select()} aria-label="Portal link" />
          <div className="flex flex-wrap gap-3">
            <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline" onClick={() => void copy()}><Copy className="h-3.5 w-3.5" aria-hidden /> {copied ? "Copied" : "Copy link"}</button>
            {phone && <a className="text-xs font-semibold text-brand hover:underline" href={wa} target="_blank" rel="noreferrer">Send on WhatsApp</a>}
            {canEdit && <button type="button" className="text-xs font-semibold text-ink/70 hover:underline" disabled={busy} onClick={async () => { if (await confirm({ title: "Make a new link", message: "Make a new link? The old one will stop working straight away.", confirmLabel: "Make a new link", variant: "danger" })) void run(() => finSend<Status>("POST", `/sales/portal/${contactId}/new-link`)); }}>Make a new link</button>}
            {canEdit && <button type="button" className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={() => void run(() => finSend<Status>("PUT", `/sales/portal/${contactId}`, { enabled: false }))}>Switch off</button>}
          </div>
        </div>
      ) : (
        canEdit && <button type="button" className="app-button-secondary mt-2" disabled={busy} onClick={() => void run(() => finSend<Status>("PUT", `/sales/portal/${contactId}`, { enabled: true }))}>Switch on the portal link</button>
      )}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Landmark } from "lucide-react";
import { errMsg, finGet, finSend, useFinPermission } from "./fin-api";

type Bank = { bankName: string | null; accountNumber: string | null; accountName: string | null; momoNumber: string | null };

/** On a supplier's record: where to send their money. Used by the pay-suppliers run for the bank transfer file. */
export function SupplierBankSection({ contactId }: { contactId: string }) {
  const canEdit = useFinPermission("fin.purchases.create");
  const [bank, setBank] = useState<Bank | null>(null);
  const [bankName, setBankName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountName, setAccountName] = useState("");
  const [momo, setMomo] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    finGet<Bank>(`/purchases/supplier-bank/${contactId}`)
      .then((r) => {
        setBank(r.data);
        setBankName(r.data.bankName ?? "");
        setAccountNumber(r.data.accountNumber ?? "");
        setAccountName(r.data.accountName ?? "");
        setMomo(r.data.momoNumber ?? "");
      })
      .catch((e) => setError(errMsg(e, "Could not load the payment details.")));
  }, [contactId]);

  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await finSend("PUT", `/purchases/supplier-bank/${contactId}`, { bankName, accountNumber, accountName, momoNumber: momo });
      setSaved(true);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  if (!bank) return error ? <p className="text-sm text-red-600">{error}</p> : null;
  return (
    <div className="rounded-lg border border-line p-3 text-sm">
      <p className="flex items-center gap-2 font-semibold"><Landmark className="h-4 w-4" aria-hidden /> How we pay this supplier</p>
      <p className="mt-1 text-xs text-ink/60">Kept here so the pay-suppliers run can list who to pay in the bank transfer file. Saved on its own, apart from the rest of this form.</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <input className="app-control" placeholder="Bank" aria-label="Bank" value={bankName} maxLength={100} disabled={!canEdit} onChange={(e) => { setBankName(e.target.value); setSaved(false); }} />
        <input className="app-control" placeholder="Account number" aria-label="Account number" value={accountNumber} maxLength={40} disabled={!canEdit} onChange={(e) => { setAccountNumber(e.target.value); setSaved(false); }} />
        <input className="app-control" placeholder="Account name" aria-label="Account name" value={accountName} maxLength={120} disabled={!canEdit} onChange={(e) => { setAccountName(e.target.value); setSaved(false); }} />
        <input className="app-control" placeholder="Mobile money number" aria-label="Mobile money number" value={momo} maxLength={20} disabled={!canEdit} onChange={(e) => { setMomo(e.target.value); setSaved(false); }} />
      </div>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      {canEdit && <div className="mt-2 flex items-center gap-3"><button type="button" className="app-button-secondary" disabled={busy} onClick={() => void save()}>Save payment details</button>{saved && <span className="text-xs font-semibold text-emerald-700">Saved</span>}</div>}
    </div>
  );
}

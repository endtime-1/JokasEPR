"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { FormField } from "../form-field";
import { Spinner, useConfirm } from "../ui";
import { amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { usePurchaseLookups } from "./fin-purchases-pages";
import { control } from "./fin-sales-parts";
import { useFinHeader } from "./fin-shell";

type Bank = { bankName: string | null; accountNumber: string | null; accountName: string | null; momoNumber: string | null };
type Supplier = { contactId: string; name: string; code: string; bank: Bank | null; total: string; bills: { id: string; number: string | null; supplierRef: string | null; dueDate: string; balanceDue: string }[] };
type Preview = { dueOn: string; suppliers: Supplier[]; total: string; truncated: boolean };
type Result = { paid: { supplier: string; paymentNumber: string; amount: string; bills: number; bank: Bank }[]; failed: { supplier: string; reason: string }[]; total: string };
const METHODS: [string, string][] = [["BANK_TRANSFER", "Bank transfer"], ["MOBILE_MONEY", "Mobile money"], ["CHEQUE", "Cheque"], ["CASH", "Cash"], ["CARD", "Card"]];
const n = (s: string | number) => amount(Number(s));

export function FinPaymentRunPage() {
  useFinHeader("Supplier payment run", "Pay everything that is due in one go");
  return (
    <FinGuard permission="fin.purchases.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const confirm = useConfirm();
  const canPay = useFinPermission("fin.purchases.post");
  const { moneyAccounts } = usePurchaseLookups();
  const [dueOn, setDueOn] = useState(today());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [from, setFrom] = useState("");
  const [method, setMethod] = useState("BANK_TRANSFER");
  const [date, setDate] = useState(today());
  const [reference, setReference] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const p = (await finGet<Preview>(`/purchases/payment-run?dueOn=${dueOn}`)).data;
      setPreview(p);
      setPicked(new Set(p.suppliers.flatMap((s) => s.bills.map((b) => b.id))));
    } catch (e) {
      setError(errMsg(e, "Could not load what is due."));
    }
  }, [dueOn]);
  useEffect(() => {
    void load();
  }, [load]);

  const chosenTotal = useMemo(() => (preview ? preview.suppliers.reduce((t, s) => t + s.bills.filter((b) => picked.has(b.id)).reduce((x, b) => x + Math.round(Number(b.balanceDue) * 100), 0), 0) / 100 : 0), [preview, picked]);
  const toggleBill = (id: string) => setPicked((p) => { const q = new Set(p); if (q.has(id)) q.delete(id); else q.add(id); return q; });
  const toggleSupplier = (s: Supplier) => setPicked((p) => { const q = new Set(p); const all = s.bills.every((b) => q.has(b.id)); s.bills.forEach((b) => (all ? q.delete(b.id) : q.add(b.id))); return q; });

  async function pay(e: FormEvent) {
    e.preventDefault();
    if (!preview) return;
    const suppliers = preview.suppliers.map((s) => ({ contactId: s.contactId, billIds: s.bills.filter((b) => picked.has(b.id)).map((b) => b.id) })).filter((s) => s.billIds.length > 0);
    if (!(await confirm({ title: "Pay suppliers", message: `Pay ${suppliers.length} supplier(s), ${n(chosenTotal)} in all? Each is recorded as its own payment.`, confirmLabel: "Pay" }))) return;
    setBusy(true);
    setError("");
    try {
      setResult((await finSend<Result>("POST", "/purchases/payment-run", { paymentDate: date, method, paidFromAccountId: from, reference: reference.trim() || undefined, suppliers })).data);
      await load();
    } catch (err) {
      setError(errMsg(err, "Could not run the payments."));
    } finally {
      setBusy(false);
    }
  }

  function bankFile() {
    if (!result) return;
    downloadRowsAsCsv(`payment-run-${date}.csv`, [{ key: "supplier", label: "Supplier" }, { key: "bank", label: "Bank" }, { key: "account", label: "Account number" }, { key: "accountName", label: "Account name" }, { key: "momo", label: "Mobile money" }, { key: "amount", label: "Amount" }, { key: "payment", label: "Our payment no." }, { key: "reference", label: "Reference" }],
      result.paid.map((p) => ({ supplier: p.supplier, bank: p.bank.bankName ?? "", account: p.bank.accountNumber ?? "", accountName: p.bank.accountName ?? "", momo: p.bank.momoNumber ?? "", amount: p.amount, payment: p.paymentNumber, reference })));
  }

  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      <div className="app-card flex flex-wrap items-end gap-3 p-4">
        <FormField label="Bills due up to"><input type="date" className="app-control" value={dueOn} onChange={(e) => { setDueOn(e.target.value); setResult(null); }} /></FormField>
        <p className="max-w-xl text-xs text-ink/55">Only bills in your own currency are listed. Tick what you want to pay now; everything ticked is cleared in full.</p>
      </div>

      {result && (
        <div className="app-card space-y-3 p-4 text-sm">
          <p className="font-semibold">{result.paid.length} supplier(s) paid, {n(result.total)} in all.</p>
          {result.failed.length > 0 && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
              <p className="font-semibold">Not paid ({result.failed.length}):</p>
              <ul className="mt-1 list-disc pl-5">{result.failed.map((f, i) => <li key={i}>{f.supplier}: {f.reason}</li>)}</ul>
            </div>
          )}
          {result.paid.length > 0 && <button className="app-button-secondary" onClick={bankFile}><Download className="h-4 w-4" aria-hidden /> Download the bank transfer file (CSV)</button>}
          {result.paid.some((p) => !p.bank.accountNumber && !p.bank.momoNumber) && <p className="text-xs text-ink/55">Some suppliers have no payment details saved, so those rows in the file are blank. Add them on the supplier&apos;s record (Contacts › edit the supplier).</p>}
        </div>
      )}

      {!preview ? <div className="app-card p-8 text-center"><Spinner /></div> : preview.suppliers.length === 0 ? (
        <div className="app-card p-8 text-center text-sm text-ink/55">Nothing is due up to {preview.dueOn}.</div>
      ) : (
        <form onSubmit={pay} className="space-y-4">
          {preview.truncated && <p className="text-sm text-amber-700">Showing the oldest 500 bills. Run this again after paying to see the rest.</p>}
          {preview.suppliers.map((s) => {
            const all = s.bills.every((b) => picked.has(b.id));
            const some = s.bills.some((b) => picked.has(b.id));
            return (
              <div key={s.contactId} className="app-card p-4 text-sm">
                <label className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                  <span className="flex items-center gap-2"><input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = some && !all; }} onChange={() => toggleSupplier(s)} /> {s.name}</span>
                  <span className="tabular-nums">{n(s.total)}</span>
                </label>
                <p className="ml-6 text-xs text-ink/55">{s.bank && (s.bank.accountNumber || s.bank.momoNumber) ? [s.bank.bankName, s.bank.accountNumber, s.bank.accountName, s.bank.momoNumber ? `MoMo ${s.bank.momoNumber}` : ""].filter(Boolean).join(" · ") : "No payment details saved for this supplier."}</p>
                <ul className="ml-6 mt-2 divide-y divide-line/60">
                  {s.bills.map((b) => (
                    <li key={b.id}><label className="flex items-center justify-between gap-2 py-1"><span className="flex items-center gap-2"><input type="checkbox" checked={picked.has(b.id)} onChange={() => toggleBill(b.id)} /> {b.number}{b.supplierRef ? <span className="text-ink/45"> · {b.supplierRef}</span> : null}<span className="text-xs text-ink/50">due {b.dueDate}</span></span><span className="tabular-nums">{n(b.balanceDue)}</span></label></li>
                  ))}
                </ul>
              </div>
            );
          })}
          {canPay && (
            <div className="app-card grid gap-4 p-4 sm:grid-cols-4">
              <FormField label="Paid from" required><select className={control} value={from} onChange={(e) => setFrom(e.target.value)} required><option value="">Choose…</option>{moneyAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></FormField>
              <FormField label="Method" required><select className={control} value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></FormField>
              <FormField label="Payment date" required><input type="date" className={control} value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></FormField>
              <FormField label="Reference"><input className={control} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} placeholder="Run of 13 Dec" /></FormField>
              <div className="flex items-center justify-between sm:col-span-4">
                <p>Paying now: <b className="text-lg tabular-nums">{n(chosenTotal)}</b></p>
                <button className="app-button-primary" disabled={busy || !from || chosenTotal <= 0}>{busy ? <Spinner size="xs" /> : null} Pay the ticked bills</button>
              </div>
            </div>
          )}
        </form>
      )}
    </div>
  );
}

"use client";

import { useState } from "react";
import { errMsg, finSend, today, useFinPermission } from "./fin-api";
import { FormField } from "../form-field";
import { Spinner } from "../ui";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type Side = { count: number; foreignOpen: string; carrying: string; adjustment: string };
type Result = { currency: string; rate: string; rateSource: "typed" | "saved"; receivables: Side; payables: Side };
type Preview = { asAt: string; base: string; currencies: Result[]; missingRates: string[]; receivablesAdjustment: string; payablesAdjustment: string; netGain: string };

const n = (s: string | number) => Number(s).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function FinRevaluationPage() {
  useFinHeader("Currency revaluation", "Restate open foreign invoices and bills at the closing rate");
  return (
    <FinGuard permission="fin.accounting.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const canPost = useFinPermission("fin.accounting.post");
  const [asAt, setAsAt] = useState(today());
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [pv, setPv] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  const rates = () => Object.fromEntries(Object.entries(typed).filter(([, v]) => v.trim()));

  async function preview() {
    setBusy(true);
    setError("");
    setDone("");
    try {
      setPv((await finSend<Preview>("POST", "/accounting/revaluation/preview", { asAt, rates: rates() })).data);
    } catch (e) {
      setError(errMsg(e, "Could not work out the revaluation."));
    } finally {
      setBusy(false);
    }
  }

  async function post() {
    setBusy(true);
    setError("");
    try {
      const r = (await finSend<{ posted: boolean; message?: string; reference?: string; reversalReference?: string; reversalDate?: string }>("POST", "/accounting/revaluation", { asAt, rates: rates() })).data;
      setDone(r.posted ? `Posted ${r.reference}. It reverses itself on ${r.reversalDate} (${r.reversalReference}).` : (r.message ?? "Nothing to post."));
      setPv(null);
    } catch (e) {
      setError(errMsg(e, "Could not post the revaluation."));
    } finally {
      setBusy(false);
    }
  }

  const control = "app-control w-full";
  return (
    <div className="space-y-5">
      <div className="app-card p-5">
        <p className="mb-4 text-sm text-ink/60">At the end of a month, what customers still owe you and what you still owe suppliers in foreign currency is worth a different amount in cedis than when it was booked. This books the difference as an exchange gain or loss, and reverses it the next day so the real gain or loss is booked when the money moves. Do this once per period end.</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Closing date" required><input type="date" className={control} value={asAt} max={today()} onChange={(e) => { setAsAt(e.target.value); setPv(null); }} /></FormField>
          {pv?.missingRates.map((c) => (
            <FormField key={c} label={`Closing rate for ${c}`} hint="No saved rate for this date. Type one, or save it under Settings › Currencies."><input className={control} inputMode="decimal" value={typed[c] ?? ""} onChange={(e) => setTyped({ ...typed, [c]: e.target.value })} /></FormField>
          ))}
        </div>
        <div className="mt-4"><button className="app-button-primary" disabled={busy || !asAt} onClick={() => void preview()}>{busy ? <Spinner size="xs" /> : null} Work it out</button></div>
        <div className="mt-3"><ErrorNote message={error} /></div>
        {done && <p className="mt-3 text-sm font-semibold text-emerald-700">{done}</p>}
      </div>

      {pv && (
        <div className="app-card p-5">
          {pv.currencies.length === 0 ? <p className="text-sm text-ink/60">No open foreign-currency invoices or bills to revalue{pv.missingRates.length ? ", except those in a currency that needs a rate above" : ""}.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50"><tr><th className="py-2">Currency</th><th className="text-right">Rate</th><th className="text-right">Customers owe</th><th className="text-right">Booked at</th><th className="text-right">Adjust</th><th className="text-right">We owe</th><th className="text-right">Booked at</th><th className="text-right">Adjust</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {pv.currencies.map((c) => (
                    <tr key={c.currency}>
                      <td className="py-2 font-semibold">{c.currency}</td>
                      <td className="text-right tabular-nums">{Number(c.rate)}{c.rateSource === "typed" ? " (typed)" : ""}</td>
                      <td className="text-right tabular-nums">{n(c.receivables.foreignOpen)}</td><td className="text-right tabular-nums">{n(c.receivables.carrying)}</td><td className="text-right font-semibold tabular-nums">{n(c.receivables.adjustment)}</td>
                      <td className="text-right tabular-nums">{n(c.payables.foreignOpen)}</td><td className="text-right tabular-nums">{n(c.payables.carrying)}</td><td className="text-right font-semibold tabular-nums">{n(c.payables.adjustment)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">{Number(pv.netGain) >= 0 ? "Exchange gain" : "Exchange loss"} to book: <b className="text-lg tabular-nums">{pv.base} {n(Math.abs(Number(pv.netGain)))}</b></p>
            {canPost && <button className="app-button-primary" disabled={busy || pv.currencies.length === 0 || pv.missingRates.length > 0} onClick={() => void post()}>Post revaluation</button>}
          </div>
        </div>
      )}
    </div>
  );
}

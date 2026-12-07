"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleCheck } from "lucide-react";
import { Badge, Modal, Spinner } from "../ui";
import { amount, errMsg, finGet, finSend, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type Year = { from: string; to: string; profit: number; closed: boolean; closingEntryId: string | null; reference: string | null; canClose: boolean; reason: string | null };

/** Closing a finished financial year: its profit moves into retained earnings, and the year can be reopened. */
export function FinYearEndPage() {
  useFinHeader("Year-end close", "Move each finished year's profit into retained earnings");
  const canChange = useFinPermission("fin.accounting.settings");
  const [years, setYears] = useState<Year[] | null>(null);
  const [error, setError] = useState("");
  const [closing, setClosing] = useState<Year | null>(null);
  const [lockAfter, setLockAfter] = useState(true);
  const [reopening, setReopening] = useState<Year | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    finGet<Year[]>("/accounting/year-end").then((r) => setYears(r.data)).catch((e) => setError(errMsg(e, "Could not load the years.")));
  }, []);
  useEffect(load, [load]);

  async function run(fn: () => Promise<unknown>, done: () => void) {
    setBusy(true);
    setError("");
    try {
      await fn();
      done();
      load();
    } catch (e) {
      setError(errMsg(e));
      done();
    } finally {
      setBusy(false);
    }
  }

  return (
    <FinGuard permission="fin.accounting.view">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="app-card p-5 text-sm text-ink/70">
          Closing a year clears that year&apos;s revenue and expense accounts into <b>retained earnings</b> with one entry dated the last day of the year. Nothing is deleted, and the profit and loss for that year still shows its profit. You can only close a year after it has ended, and you can reopen it to correct something.
        </div>
        <ErrorNote message={error} />
        {!years && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {years && years.length === 0 && <div className="app-card p-8 text-center text-sm text-ink/55">No financial year has finished yet, so there is nothing to close.</div>}
        {years && years.length > 0 && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-ink/50">
                <tr>
                  <th className="px-4 py-3">Financial year</th>
                  <th className="px-4 py-3 text-right">Profit</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {years.map((y) => (
                  <tr key={y.to} className="border-t border-line/60">
                    <td className="px-4 py-3">{y.from} to {y.to}</td>
                    <td className={`px-4 py-3 text-right tabular-nums ${y.profit < 0 ? "text-red-600" : ""}`}>{amount(y.profit)}</td>
                    <td className="px-4 py-3">
                      {y.closed ? <Badge variant="success"><CircleCheck className="mr-1 inline h-3.5 w-3.5" aria-hidden />Closed {y.reference ? `(${y.reference})` : ""}</Badge> : <Badge variant="neutral">{y.reason ?? "Open"}</Badge>}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {canChange && y.canClose && <button className="app-button-primary" onClick={() => { setLockAfter(true); setClosing(y); }}>Close year</button>}
                      {canChange && y.closed && <button className="app-button-secondary" onClick={() => { setReason(""); setReopening(y); }}>Reopen</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal open={!!closing} onClose={() => setClosing(null)} title={closing ? `Close the year ended ${closing.to}?` : ""}>
        {closing && (
          <div className="space-y-4 text-sm">
            <p>
              Profit of <b>{amount(closing.profit)}</b> for {closing.from} to {closing.to} will be moved to retained earnings. You can reopen the year later to correct it.
            </p>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={lockAfter} onChange={(e) => setLockAfter(e.target.checked)} /> Also close the books through {closing.to} so nothing more can be posted into that year
            </label>
            <div className="flex justify-end gap-2">
              <button className="app-button-secondary" onClick={() => setClosing(null)}>Cancel</button>
              <button className="app-button-primary" disabled={busy} onClick={() => run(() => finSend("POST", "/accounting/year-end/close", { through: closing.to, lockAfter }), () => setClosing(null))}>
                {busy ? <Spinner size="sm" /> : null} Close the year
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!reopening} onClose={() => setReopening(null)} title={reopening ? `Reopen the year ended ${reopening.to}?` : ""}>
        {reopening && (
          <div className="space-y-4 text-sm">
            <p>The closing entry will be reversed, so that year&apos;s revenue and expenses are back on their own accounts. If the books are closed through that date, open the period first under Accounting, Periods.</p>
            <label className="grid gap-1">
              Why is it being reopened?
              <input className="app-control" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: a late supplier bill" />
            </label>
            <div className="flex justify-end gap-2">
              <button className="app-button-secondary" onClick={() => setReopening(null)}>Cancel</button>
              <button className="app-button-primary" disabled={busy || reason.trim().length < 3} onClick={() => run(() => finSend("POST", "/accounting/year-end/reopen", { through: reopening.to, reason: reason.trim() }), () => setReopening(null))}>
                {busy ? <Spinner size="sm" /> : null} Reopen the year
              </button>
            </div>
          </div>
        )}
      </Modal>
    </FinGuard>
  );
}

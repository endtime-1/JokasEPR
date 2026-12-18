"use client";

import { ChangeEvent, useRef, useState } from "react";
import Link from "next/link";
import { CircleCheck, FileUp } from "lucide-react";
import { Spinner, useConfirm } from "../ui";
import { errMsg, finSend } from "./fin-api";
import { FinGuard } from "./fin-common";
import { PickedFile, readPickedFile } from "./fin-import-file";
import { useFinHeader } from "./fin-shell";

type Row = { line: number; date: string; label: string; lines: number; amount: string; status: "ready" | "skip" | "error"; message?: string };
type Preview = {
  rows: Row[]; truncated: boolean; notes: { line: number; message: string }[]; entriesInFile: number;
  counts: { ready: number; skip: number; error: number }; total: string;
  firstDate: string | null; lastDate: string | null; openingDay: string | null; lockedDay: string | null;
};
type Done = { posted: number; alreadyThere: number; skipped: number; failed: { line: number; reason: string }[] };

const cedi = (s: string | number) => Number(s).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const STATUS: Record<Row["status"], { text: string; cls: string }> = {
  ready: { text: "Ready", cls: "text-green-700" },
  skip: { text: "Skipped", cls: "text-ink/55" },
  error: { text: "Fix this", cls: "text-red-700" }
};

export function FinHistoryImportPage() {
  const confirm = useConfirm();
  useFinHeader("Import past transactions", "Bring in your old transactions from a QuickBooks, Sage or Excel journal");
  const [file, setFile] = useState<PickedFile | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [allowControl, setAllowControl] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const body = (f: PickedFile | null = file, o: { from?: string; to?: string; allow?: boolean } = {}) => ({
    csv: f?.csv, fileBase64: f?.fileBase64, fileName: f?.name,
    from: (o.from ?? from) || undefined, to: (o.to ?? to) || undefined, allowControlAccounts: o.allow ?? allowControl
  });

  async function runPreview(f: PickedFile | null = file, o: { from?: string; to?: string; allow?: boolean } = {}) {
    if (!f) return;
    setBusy(true); setError(""); setDone(null);
    try {
      setPreview((await finSend<Preview>("POST", "/import/history/preview", body(f, o))).data);
    } catch (e) {
      setPreview(null);
      setError(errMsg(e, "Could not read that file."));
    } finally { setBusy(false); }
  }

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setError(""); setPreview(null); setDone(null);
    try {
      const picked = await readPickedFile(f);
      setFile(picked);
      await runPreview(picked);
    } catch (err) {
      setFile(null);
      setError(errMsg(err, "Could not read that file."));
    }
  }

  async function commit() {
    if (!preview) return;
    if (!(await confirm({ title: "Book past transactions", message: `Book ${preview.counts.ready} past transactions? Posted entries cannot be deleted, only reversed.`, confirmLabel: "Book them" }))) return;
    setBusy(true); setError("");
    try {
      setDone((await finSend<Done>("POST", "/import/history/commit", body())).data);
      setPreview(null);
    } catch (e) {
      setError(errMsg(e, "The import failed. Nothing more was booked."));
    } finally { setBusy(false); }
  }

  return (
    <FinGuard permission="fin.accounting.settings">
      <div className="grid gap-5">
        <section className="app-card grid gap-3 p-5 text-sm text-ink/70">
          <p className="font-semibold text-ink">Past transactions as journal entries</p>
          <p>Use the Journal report from QuickBooks (or the same layout from Sage or Excel). Every transaction in the file becomes one balanced entry in your ledger, so reports for those months show your old figures. Posted entries cannot be deleted, only reversed.</p>
          <p><span className="font-semibold">The file needs:</span> Date, Account, Debit and Credit columns. Num, Type, Name and Memo columns are read too. QuickBooks prints the date and number once per transaction; that is fine.</p>
          <p><span className="font-semibold">Before you start:</span> bring in history that comes <em>after</em> your opening balances, or use history <em>instead of</em> opening balances. Dates on or before an opening balance date are refused, so the same money is never counted twice. Customer and supplier invoices have their own steps in <Link className="font-semibold text-brand underline" href="/fin/accounting/import">Import from file</Link>.</p>
        </section>

        <section className="app-card grid gap-4 p-5">
          <div className="flex flex-wrap items-end gap-4">
            <label className="grid gap-1 text-sm font-semibold">From (optional)
              <input type="date" className="app-control" value={from} onChange={(e) => { setFrom(e.target.value); void runPreview(file, { from: e.target.value }); }} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">To (optional)
              <input type="date" className="app-control" value={to} onChange={(e) => { setTo(e.target.value); void runPreview(file, { to: e.target.value }); }} />
            </label>
            <input ref={input} type="file" accept=".csv,.txt,.xlsx" className="sr-only" aria-label="Choose a file" onChange={pick} />
            <button className="app-button-primary" disabled={busy} onClick={() => input.current?.click()}><FileUp className="h-4 w-4" aria-hidden /> {file ? "Choose another file" : "Choose a file"}</button>
            {file && <span className="text-sm text-ink/60">{file.name}</span>}
            {busy && <Spinner />}
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={allowControl} onChange={(e) => { setAllowControl(e.target.checked); void runPreview(file, { allow: e.target.checked }); }} />
            <span>Also bring in entries that touch debtors, creditors, customer deposits or stock<span className="block text-xs text-ink/55">Off by default. The ledger will show these amounts, but customer statements and stock records will not, so those totals can differ until you tidy them up.</span></span>
          </label>
        </section>

        {error && <p className="app-card border-red-200 p-4 text-sm text-red-700" role="alert">{error}</p>}

        {preview && (
          <section className="app-card grid gap-3 p-5">
            <p className="text-sm font-semibold">
              {preview.entriesInFile} transactions in the file · {preview.counts.ready} ready, {preview.counts.skip} skipped, {preview.counts.error} to fix
              {preview.firstDate ? ` · ${preview.firstDate} to ${preview.lastDate} · ${cedi(preview.total)} moved` : ""}
            </p>
            {preview.notes.length > 0 && <ul className="text-xs text-ink/60">{preview.notes.map((n, i) => <li key={i}>Line {n.line}: {n.message}</li>)}</ul>}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b border-line text-xs uppercase text-ink/50"><th className="py-2 pr-3">Line</th><th className="pr-3">Date</th><th className="pr-3">Transaction</th><th className="pr-3 text-right">Amount</th><th>What happens</th></tr></thead>
                <tbody>
                  {preview.rows.map((r, i) => (
                    <tr key={i} className="border-b border-line/60 align-top">
                      <td className="py-2 pr-3 tabular-nums text-ink/55">{r.line}</td>
                      <td className="pr-3 whitespace-nowrap">{r.date}</td>
                      <td className="pr-3">{r.label}<span className="block text-xs text-ink/50">{r.lines} lines</span></td>
                      <td className="pr-3 text-right tabular-nums">{cedi(r.amount)}</td>
                      <td><span className={`font-semibold ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>{r.message && <span className="block text-xs text-ink/60">{r.message}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.truncated && <p className="text-xs text-ink/55">Only the first 600 rows are shown. Everything in the file is checked.</p>}
            <div className="flex flex-wrap items-center gap-3">
              <button className="app-button-primary disabled:opacity-60" disabled={busy || preview.counts.ready === 0 || preview.counts.error > 0} onClick={commit}>Book {preview.counts.ready} transaction{preview.counts.ready === 1 ? "" : "s"}</button>
              {preview.counts.error > 0 && <span className="text-xs text-red-700">Fix the rows marked “Fix this” first, or narrow the From and To dates to leave them out.</span>}
            </div>
          </section>
        )}

        {done && (
          <section className="app-card flex gap-3 p-5 text-sm" role="status">
            <CircleCheck aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-green-600" />
            <div>
              <p className="font-semibold">Done.</p>
              <p>{done.posted} transactions booked{done.alreadyThere ? `, ${done.alreadyThere} were already in the books` : ""}{done.skipped ? `, ${done.skipped} skipped` : ""}.</p>
              {done.failed.length > 0 && <ul className="mt-2 text-red-700">{done.failed.map((f, i) => <li key={i}>Line {f.line}: {f.reason}</li>)}</ul>}
              <p className="mt-2">Check the <Link className="font-semibold text-brand underline" href="/fin/accounting/trial-balance">Trial Balance</Link> and <Link className="font-semibold text-brand underline" href="/fin/accounting/journals">Journals</Link>.</p>
            </div>
          </section>
        )}
      </div>
    </FinGuard>
  );
}

"use client";

import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CircleCheck, FileUp } from "lucide-react";
import { Spinner, useConfirm } from "../ui";
import { errMsg, finSend, today } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { PickedFile, readPickedFile } from "./fin-import-file";
import { useFinHeader } from "./fin-shell";

type Kind = "customers" | "suppliers" | "accounts";
type Row = { line: number; label: string; status: "ready" | "create" | "skip" | "error"; matched?: string; amount?: string; debit?: string; credit?: string; message?: string };
type Preview = {
  rows: Row[]; truncated: boolean; notes: { line: number; message: string }[];
  counts: { ready: number; create: number; skip: number; error: number };
  total: { amount?: string; debit?: string; credit?: string; balancingToEquity?: string };
};
type Done = { createdContacts?: number; posted?: number; booked?: number; skipped?: unknown; failed?: { reason: string; customer?: string; supplier?: string }[] };

const TABS: { kind: Kind; label: string; help: string; columns: string }[] = [
  { kind: "customers", label: "Who owes us", help: "Customer balances, for example the A/R Aging Summary from QuickBooks. Each customer gets one opening invoice, so their statement ties to the books.", columns: "A name column (Customer) and a balance column (Open balance, Balance, Amount due or Total). An optional Due date and Memo are read too." },
  { kind: "suppliers", label: "Whom we owe", help: "Supplier balances, for example the A/P Aging Summary. Each supplier gets one opening bill.", columns: "A name column (Vendor or Supplier) and a balance column (Open balance, Balance, Amount due or Total)." },
  { kind: "accounts", label: "Trial balance", help: "Every other account balance: equipment, loans, capital and so on. Debtors, creditors, cash and stock are skipped here because they have their own steps. The difference goes to Opening Balance Equity.", columns: "An Account column (a code and name such as “1500 Equipment” works) plus Debit and Credit columns." }
];

const cedi = (s: string | number) => Number(s).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const STATUS: Record<Row["status"], { text: string; cls: string }> = {
  ready: { text: "Ready", cls: "text-green-700" },
  create: { text: "Will be created", cls: "text-blue-700" },
  skip: { text: "Skipped", cls: "text-ink/55" },
  error: { text: "Fix this", cls: "text-red-700" }
};

export function FinImportPage() {
  const confirm = useConfirm();
  useFinHeader("Import from file", "Bring in customers, suppliers, items and opening balances from QuickBooks, Sage or Excel");
  const [kind, setKind] = useState<Kind>("customers");
  const [asAt, setAsAt] = useState("2026-12-31");
  const [file, setFile] = useState<PickedFile | null>(null);
  const [createMissing, setCreateMissing] = useState(true);
  const [separate, setSeparate] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const key = useMemo(() => crypto.randomUUID().slice(0, 32), [file, asAt]);
  const input = useRef<HTMLInputElement>(null);
  const tab = TABS.find((t) => t.kind === kind)!;

  const body = (f: PickedFile | null = file) => ({ kind, asAt, csv: f?.csv, fileBase64: f?.fileBase64, fileName: f?.name, createMissing: kind !== "accounts" ? createMissing : undefined, separateInvoices: kind !== "accounts" ? separate : undefined, key });

  function switchTab(k: Kind) {
    setKind(k); setFile(null); setPreview(null); setDone(null); setError("");
    if (input.current) input.current.value = "";
  }

  async function runPreview(f: PickedFile | null = file, date = asAt) {
    if (!f) return;
    setBusy(true); setError(""); setDone(null);
    try {
      setPreview((await finSend<Preview>("POST", "/import/opening/preview", { ...body(f), asAt: date })).data);
    } catch (e) {
      setPreview(null);
      setError(errMsg(e, "Could not read that file."));
    } finally { setBusy(false); }
  }

  // A changed choice changes what would be booked, so the preview is worked out again.
  useEffect(() => {
    if (file && preview && kind !== "accounts") void runPreview();
  }, [separate]);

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
    if (!(await confirm({ title: "Book opening balances", message: `Book these opening balances as at ${asAt}? Posted entries cannot be deleted, only reversed.`, confirmLabel: "Book them" }))) return;
    setBusy(true); setError("");
    try {
      setDone((await finSend<Done>("POST", "/import/opening/commit", body())).data);
      setPreview(null);
    } catch (e) {
      setError(errMsg(e, "The import failed. Nothing was booked."));
    } finally { setBusy(false); }
  }

  const bookable = preview ? (kind === "accounts" ? preview.counts.ready : preview.counts.ready + (createMissing ? preview.counts.create : 0)) : 0;

  return (
    <FinGuard permission="fin.accounting.settings">
      <div className="grid gap-5">
        <section className="app-card p-5 text-sm text-ink/70">
          <p className="font-semibold text-ink">Customers, suppliers and items</p>
          <p className="mt-1">Use the Import button on the <Link className="font-semibold text-brand underline" href="/fin/contacts">Contacts</Link> and <Link className="font-semibold text-brand underline" href="/fin/items">Items</Link> pages. They now open Excel files and QuickBooks exports directly. Import contacts first, then the balances below.</p>
        </section>

        <div className="flex flex-wrap gap-2" role="tablist">
          {TABS.map((t) => (
            <button key={t.kind} role="tab" aria-selected={kind === t.kind} onClick={() => switchTab(t.kind)} className={kind === t.kind ? "app-button-primary" : "app-button-secondary"}>{t.label}</button>
          ))}
        </div>

        <section className="app-card grid gap-4 p-5">
          <p className="text-sm text-ink/70">{tab.help}</p>
          <p className="text-xs text-ink/55"><span className="font-semibold">The file needs:</span> {tab.columns} CSV and Excel (.xlsx) both work, and title rows above the header are ignored.</p>
          <div className="flex flex-wrap items-end gap-4">
            <label className="grid gap-1 text-sm font-semibold">Balance date (the day before go-live)
              <input type="date" className="app-control" value={asAt} max={today()} onChange={(e) => { setAsAt(e.target.value); if (file) void runPreview(file, e.target.value); }} />
            </label>
            <input ref={input} type="file" accept=".csv,.txt,.xlsx" className="sr-only" aria-label="Choose a file" onChange={pick} />
            <button className="app-button-primary" disabled={busy} onClick={() => input.current?.click()}><FileUp className="h-4 w-4" aria-hidden /> {file ? "Choose another file" : "Choose a file"}</button>
            {file && <span className="text-sm text-ink/60">{file.name}</span>}
            {busy && <Spinner />}
          </div>
          {kind !== "accounts" && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={createMissing} onChange={(e) => { setCreateMissing(e.target.checked); }} />
              Create the {kind === "customers" ? "customers" : "suppliers"} that are not in the books yet
            </label>
          )}
          {kind !== "accounts" && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={separate} onChange={(e) => setSeparate(e.target.checked)} />
              <span>Keep each invoice separate, with its own due date<span className="block text-xs text-ink/55">Recommended. A file with several rows for one {kind === "customers" ? "customer" : "supplier"} is booked as several invoices, so the ageing report stays true. Turn it off to book one lump balance per person.</span></span>
            </label>
          )}
          <ErrorNote message={error} />
        </section>

        {preview && (
          <section className="app-card grid gap-3 p-5">
            <p className="text-sm font-semibold">
              {preview.counts.ready} ready{kind !== "accounts" ? `, ${preview.counts.create} new` : ""}, {preview.counts.skip} skipped, {preview.counts.error} to fix
              {kind === "accounts" ? ` · debits ${cedi(preview.total.debit ?? 0)} · credits ${cedi(preview.total.credit ?? 0)} · balancing to Opening Balance Equity ${cedi(preview.total.balancingToEquity ?? 0)}` : ` · total ${cedi(preview.total.amount ?? 0)}`}
            </p>
            {preview.notes.length > 0 && (
              <ul className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">{preview.notes.map((n, i) => <li key={i}>Line {n.line}: {n.message}</li>)}</ul>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b border-line text-xs uppercase text-ink/50"><th className="py-2 pr-3">Line</th><th className="pr-3">In the file</th><th className="pr-3">Matches</th>{kind === "accounts" ? <><th className="pr-3 text-right">Debit</th><th className="pr-3 text-right">Credit</th></> : <th className="pr-3 text-right">Balance</th>}<th>What happens</th></tr></thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.line + r.label} className="border-b border-line/60 align-top">
                      <td className="py-2 pr-3 text-ink/50">{r.line}</td>
                      <td className="pr-3 font-medium">{r.label}</td>
                      <td className="pr-3 text-ink/70">{r.matched ?? "—"}</td>
                      {kind === "accounts" ? <><td className="pr-3 text-right tabular-nums">{r.debit ? cedi(r.debit) : ""}</td><td className="pr-3 text-right tabular-nums">{r.credit ? cedi(r.credit) : ""}</td></> : <td className="pr-3 text-right tabular-nums">{r.amount ? cedi(r.amount) : ""}</td>}
                      <td><span className={`font-semibold ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>{r.message && <span className="block text-xs text-ink/60">{r.message}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.truncated && <p className="text-xs text-ink/55">Only the first 600 rows are listed; all rows are imported.</p>}
            <div className="flex items-center gap-3">
              <button className="app-button-primary disabled:opacity-60" disabled={busy || bookable === 0 || (kind !== "accounts" && preview.counts.error > 0)} onClick={commit}>Book {bookable} opening balance{bookable === 1 ? "" : "s"}</button>
              {kind !== "accounts" && preview.counts.error > 0 && <span className="text-xs text-red-700">Fix the rows marked “Fix this” first.</span>}
            </div>
          </section>
        )}

        {done && (
          <section className="app-card flex gap-3 p-5 text-sm" role="status">
            <CircleCheck aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-green-600" />
            <div>
              <p className="font-semibold">Done.</p>
              <p>
                {done.booked !== undefined ? `${done.booked} account balances booked.` : `${done.posted ?? 0} opening ${kind === "customers" ? "invoices" : "bills"} booked${done.createdContacts ? `, ${done.createdContacts} new ${kind === "customers" ? "customers" : "suppliers"} created` : ""}.`}
              </p>
              {(done.failed?.length ?? 0) > 0 && <ul className="mt-2 text-red-700">{done.failed!.map((f, i) => <li key={i}>{f.customer ?? f.supplier}: {f.reason}</li>)}</ul>}
              <p className="mt-2"><Link className="font-semibold text-brand underline" href="/fin/accounting/opening">Check the Opening Balances page</Link> and the <Link className="font-semibold text-brand underline" href="/fin/accounting/trial-balance">Trial Balance</Link>.</p>
            </div>
          </section>
        )}
      </div>
    </FinGuard>
  );
}

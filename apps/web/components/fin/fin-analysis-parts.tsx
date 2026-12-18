"use client";

import { useEffect, useState } from "react";
import { Download, Printer } from "lucide-react";
import { Spinner } from "../ui";
import { amount, errMsg, finGet } from "./fin-api";
import { ErrorNote } from "./fin-common";

export type Range = { from: string; to: string };

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const firstOfMonth = (offset: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + offset, 1); };

/** The last twelve months to date: the same period the server uses when no dates are given. */
export function defaultRange(): Range {
  return { from: iso(firstOfMonth(-11)), to: iso(new Date()) };
}

const PRESETS: { key: string; label: string; range: () => Range }[] = [
  { key: "this-month", label: "This month", range: () => ({ from: iso(firstOfMonth(0)), to: iso(new Date()) }) },
  { key: "last-month", label: "Last month", range: () => ({ from: iso(firstOfMonth(-1)), to: iso(new Date(new Date().getFullYear(), new Date().getMonth(), 0)) }) },
  { key: "3m", label: "Last 3 months", range: () => ({ from: iso(firstOfMonth(-2)), to: iso(new Date()) }) },
  { key: "6m", label: "Last 6 months", range: () => ({ from: iso(firstOfMonth(-5)), to: iso(new Date()) }) },
  { key: "12m", label: "Last 12 months", range: defaultRange },
  { key: "this-year", label: "This year", range: () => ({ from: `${new Date().getFullYear()}-01-01`, to: iso(new Date()) }) },
  { key: "last-year", label: "Last year", range: () => ({ from: `${new Date().getFullYear() - 1}-01-01`, to: `${new Date().getFullYear() - 1}-12-31` }) },
  { key: "5y", label: "Last 5 years", range: () => ({ from: iso(new Date(new Date().getFullYear() - 4, 0, 1)), to: iso(new Date()) }) }
];

/** Quick periods, or any two dates the owner chooses. Changing a date applies it as soon as both are valid and in order. */
export function PeriodPicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const active = PRESETS.find((p) => { const r = p.range(); return r.from === value.from && r.to === value.to; })?.key ?? "custom";
  const [bad, setBad] = useState("");
  function setDate(part: "from" | "to", v: string) {
    const next = { ...value, [part]: v };
    if (!next.from || !next.to) { setBad("Choose both dates."); return; }
    if (next.from > next.to) { setBad("The start date is after the end date."); return; }
    setBad("");
    onChange(next);
  }
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm font-semibold">From
          <input type="date" className="app-control" value={value.from} max={value.to} onChange={(e) => setDate("from", e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm font-semibold">To
          <input type="date" className="app-control" value={value.to} min={value.from} onChange={(e) => setDate("to", e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm font-semibold">Quick period
          <select className="app-control" value={active} onChange={(e) => { const p = PRESETS.find((x) => x.key === e.target.value); if (p) { setBad(""); onChange(p.range()); } }}>
            {active === "custom" && <option value="custom">Custom dates</option>}
            {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </label>
      </div>
      {bad && <p className="text-xs text-red-700" role="alert">{bad}</p>}
    </div>
  );
}

type LedgerLine = { date: string; kind: string; ref: string; description: string; debit: string; credit: string; balance: string };
type Ledger = {
  side: "customer" | "supplier"; currency: string; contact: { id: string; code: string; name: string };
  from: string; to: string; opening: string; lines: LedgerLine[]; truncated: boolean;
  totals: { debit: string; credit: string; closing: string; count: number }; tiesToBooks: boolean | null;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (s: string) => Number(s);
const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The account ledger of one customer or supplier for the period: opening balance, every transaction with a running balance, totals. */
export function LedgerPanel({ kind, contactId, range }: { kind: "customer" | "supplier"; contactId: string; range: Range }) {
  const [data, setData] = useState<Ledger | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true); setError("");
    finGet<Ledger>(`/${kind}-analysis/${contactId}/ledger?from=${range.from}&to=${range.to}`)
      .then((r) => setData(r.data))
      .catch((e) => { setData(null); setError(errMsg(e, "Could not load the ledger.")); })
      .finally(() => setLoading(false));
  }, [kind, contactId, range]);

  const balanceHead = kind === "customer" ? "Balance (they owe us)" : "Balance (we owe them)";
  const title = kind === "customer" ? "Customer ledger" : "Supplier ledger";

  function download() {
    if (!data) return;
    const rows = [
      [`${title}: ${data.contact.name} (${data.contact.code})`], [`Period: ${data.from} to ${data.to}`, `Currency: ${data.currency}`], [],
      ["Date", "Type", "Reference", "Description", "Debit", "Credit", "Balance"],
      [data.from, "Opening balance", "", "Balance brought forward", "", "", data.opening],
      ...data.lines.map((l) => [l.date, l.kind, l.ref, l.description, l.debit, l.credit, l.balance]),
      [data.to, "Closing balance", "", "", data.totals.debit, data.totals.credit, data.totals.closing]
    ];
    const blob = new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${kind}-ledger-${data.contact.code}-${data.from}-to-${data.to}.csv`.replace(/[^A-Za-z0-9._-]+/g, "_");
    a.click();
    URL.revokeObjectURL(url);
  }

  function print() {
    if (!data) return;
    const w = window.open("", "_blank", "width=900,height=700");
    if (!w) { setError("Your browser blocked the print window. Allow pop-ups for this site and try again."); return; }
    const money = (s: string) => (s === "" ? "" : amount(n(s)));
    const body = data.lines.map((l) => `<tr><td>${esc(l.date)}</td><td>${esc(l.kind)}</td><td>${esc(l.ref)}</td><td>${esc(l.description)}</td><td class="r">${money(l.debit)}</td><td class="r">${money(l.credit)}</td><td class="r">${money(l.balance)}</td></tr>`).join("");
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} ${esc(data.contact.name)}</title><style>
      body{font:13px system-ui,Arial,sans-serif;margin:24px;color:#111} h1{font-size:18px;margin:0 0 4px} p{margin:2px 0;color:#555}
      table{width:100%;border-collapse:collapse;margin-top:14px} th,td{padding:5px 6px;border-bottom:1px solid #ddd;text-align:left;vertical-align:top} th{font-size:11px;text-transform:uppercase;color:#555}
      .r{text-align:right;font-variant-numeric:tabular-nums} tr.b td{font-weight:600;background:#f6f6f6}</style></head><body>
      <h1>${esc(title)}: ${esc(data.contact.name)}</h1><p>${esc(data.contact.code)} · ${esc(data.from)} to ${esc(data.to)} · amounts in ${esc(data.currency)}</p>
      <table><thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Description</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">${esc(balanceHead)}</th></tr></thead><tbody>
      <tr class="b"><td>${esc(data.from)}</td><td colspan="5">Opening balance</td><td class="r">${amount(n(data.opening))}</td></tr>${body}
      <tr class="b"><td>${esc(data.to)}</td><td colspan="3">Closing balance</td><td class="r">${amount(n(data.totals.debit))}</td><td class="r">${amount(n(data.totals.credit))}</td><td class="r">${amount(n(data.totals.closing))}</td></tr>
      </tbody></table></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  return (
    <section className="app-card p-5" aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-ink">{title}</h2>
          <p className="text-[13px] text-muted">Every transaction from {range.from} to {range.to}, with a running balance</p>
        </div>
        <div className="flex gap-2">
          <button className="app-button-secondary" onClick={download} disabled={!data}><Download className="h-4 w-4" aria-hidden /> CSV</button>
          <button className="app-button-secondary" onClick={print} disabled={!data}><Printer className="h-4 w-4" aria-hidden /> Print</button>
        </div>
      </div>
      {loading && <div className="mt-3"><Spinner /></div>}
      {error && <div className="mt-3"><ErrorNote message={error} /></div>}
      {data && (
        <>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b border-line text-xs uppercase text-muted"><th className="py-2 pr-3">Date</th><th className="pr-3">Type</th><th className="pr-3">Reference</th><th className="pr-3">Description</th><th className="pr-3 text-right">Debit</th><th className="pr-3 text-right">Credit</th><th className="text-right">{balanceHead}</th></tr></thead>
              <tbody>
                <tr className="border-b border-line/60 bg-field font-semibold"><td className="py-2 pr-3">{data.from}</td><td colSpan={5} className="pr-3">Opening balance</td><td className="text-right tabular-nums">{amount(n(data.opening))}</td></tr>
                {data.lines.length === 0 && <tr><td colSpan={7} className="py-4 text-muted">No transactions in this period.</td></tr>}
                {data.lines.map((l, i) => (
                  <tr key={i} className="border-b border-line/60 align-top">
                    <td className="whitespace-nowrap py-2 pr-3 text-muted">{l.date}</td>
                    <td className="pr-3 font-semibold text-ink">{l.kind}</td>
                    <td className="pr-3">{l.ref}</td>
                    <td className="pr-3 text-muted">{l.description}</td>
                    <td className="pr-3 text-right tabular-nums">{l.debit ? amount(n(l.debit)) : ""}</td>
                    <td className="pr-3 text-right tabular-nums">{l.credit ? amount(n(l.credit)) : ""}</td>
                    <td className="text-right font-semibold tabular-nums">{amount(n(l.balance))}</td>
                  </tr>
                ))}
                <tr className="bg-field font-semibold"><td className="py-2 pr-3">{data.to}</td><td colSpan={3} className="pr-3">Closing balance</td><td className="pr-3 text-right tabular-nums">{amount(n(data.totals.debit))}</td><td className="pr-3 text-right tabular-nums">{amount(n(data.totals.credit))}</td><td className="text-right tabular-nums">{amount(n(data.totals.closing))}</td></tr>
              </tbody>
            </table>
          </div>
          {data.truncated && <p className="mt-2 text-xs text-muted">Only the first 2,000 lines are shown. Narrow the dates to see the rest.</p>}
          {data.tiesToBooks === true && <p className="mt-2 text-xs text-emerald-700">The closing balance agrees with the {kind === "customer" ? "receivable and customer credit" : "payable"} in your books.</p>}
          {data.tiesToBooks === false && <p className="mt-2 text-xs text-amber-700">The closing balance differs from the {kind === "customer" ? "receivable and customer credit" : "payable"} in your books. This can happen with foreign-currency documents. Check the {kind === "customer" ? "Customer statements" : "Aged payables"} report.</p>}
        </>
      )}
    </section>
  );
}

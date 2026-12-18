"use client";

import { useEffect, useState } from "react";
import { CircleAlert, Download, Printer } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { Spinner } from "../ui";
import { amount, errMsg, finGet, today } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

const ROWS = [
  ["revenue", "Revenue"],
  ["costOfSales", "Cost of sales"],
  ["operatingExpenses", "Operating expenses"],
  ["netProfit", "Net profit"],
  ["cash", "Cash, bank and MoMo"],
  ["assets", "Total assets"],
  ["liabilities", "Total liabilities"],
  ["equity", "Equity"]
] as const;
type Key = (typeof ROWS)[number][0];
type Figures = Record<Key, number>;
type Group = {
  from: string;
  to: string;
  companies: { id: string; name: string; figures: Figures; balanced: boolean }[];
  remove: Figures;
  group: Figures;
  internal: { contactId: string; contact: string; company: string; other: string; sales: number; purchases: number; owedToThem: number; theyOwe: number; included: boolean }[];
  mismatch: { salesVersusPurchases: number; owedVersusOwing: number };
};

export function FinGroupPage() {
  useFinHeader("Combined report", "All your companies side by side, added up for the mother company");
  const [from, setFrom] = useState(`${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today());
  const [keep, setKeep] = useState<string[]>([]);
  const [data, setData] = useState<Group | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!from || !to) return;
    finGet<Group>(`/books/group?from=${from}&to=${to}&keep=${keep.join(",")}`)
      .then((r) => { setData(r.data); setError(""); })
      .catch((e) => setError(errMsg(e)));
  }, [from, to, keep]);

  function csv() {
    if (!data) return;
    const rows = ROWS.map(([k, label]) => ({ line: label, ...Object.fromEntries(data.companies.map((c) => [c.id, c.figures[k]])), remove: -data.remove[k], group: data.group[k] }));
    downloadRowsAsCsv(`combined-${data.from}-to-${data.to}.csv`, [{ key: "line", label: "" }, ...data.companies.map((c) => ({ key: c.id, label: c.name })), { key: "remove", label: "Between companies" }, { key: "group", label: "Group" }], rows);
  }

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <label className="grid gap-1 text-xs text-ink/55">From<input type="date" className="app-control" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="grid gap-1 text-xs text-ink/55">To<input type="date" className="app-control" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <div className="flex-1" />
          <button className="app-button-secondary" onClick={csv}><Download className="h-4 w-4" aria-hidden /> CSV</button>
          <button className="app-button-secondary" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</button>
        </div>
        <ErrorNote message={error} />
        {!data && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && data.companies.length < 2 && <p className="app-card p-4 text-sm text-ink/70">Only one company is available to you, so there is nothing to combine.</p>}
        {data && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
                <tr>
                  <th className="px-4 py-3 text-left">{data.from} to {data.to}</th>
                  {data.companies.map((c) => <th key={c.id} className="px-3 py-3 text-right">{c.name}</th>)}
                  <th className="px-3 py-3 text-right">Between them</th>
                  <th className="px-3 py-3 text-right">Group</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map(([k, label]) => (
                  <tr key={k} className={`border-t border-line/60 ${k === "netProfit" || k === "equity" ? "bg-field/50 font-bold" : ""}`}>
                    <td className="px-4 py-2">{label}</td>
                    {data.companies.map((c) => <td key={c.id} className="px-3 py-2 text-right tabular-nums">{amount(c.figures[k])}</td>)}
                    <td className="px-3 py-2 text-right tabular-nums text-ink/55">{data.remove[k] ? amount(-data.remove[k]) : ""}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{amount(data.group[k])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.companies.some((c) => !c.balanced) && <p className="px-4 py-2 text-sm font-semibold text-red-600">A company&apos;s balance sheet does not balance. Open its Balance Sheet.</p>}
          </div>
        )}
        {data && (data.mismatch.salesVersusPurchases !== 0 || data.mismatch.owedVersusOwing !== 0) && (
          <p className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>The two sides do not agree. Sales to each other differ from purchases by {amount(data.mismatch.salesVersusPurchases)}, and what one says it is owed differs from what the other says it owes by {amount(data.mismatch.owedVersusOwing)}. One company has probably not recorded an invoice, bill or payment.</span>
          </p>
        )}
        {data && (
          <div className="app-card p-4 text-sm">
            <p className="font-bold">Dealings between your companies</p>
            <p className="text-xs text-ink/55">Suggested from contact names and removed from the group figures. Untick any that is really an outside customer or supplier.</p>
            <ul className="mt-2 divide-y divide-line">
              {data.internal.map((i) => (
                <li key={i.contactId} className="flex flex-wrap items-center gap-2 py-2">
                  <input type="checkbox" checked={i.included} aria-label={`Treat ${i.contact} as ${i.other}`} onChange={(e) => setKeep((k) => (e.target.checked ? k.filter((x) => x !== i.contactId) : [...k, i.contactId]))} />
                  <span className="min-w-0 flex-1">{i.company}: &quot;{i.contact}&quot; is {i.other}</span>
                  <span className="text-xs text-ink/60">sold {amount(i.sales)} · bought {amount(i.purchases)} · owed {amount(i.owedToThem)} · owes {amount(i.theyOwe)}</span>
                </li>
              ))}
              {data.internal.length === 0 && <li className="py-2 text-ink/60">None found. For this to work, name the customer or supplier after the other company (for example &quot;Jokas Farm&quot;).</li>}
            </ul>
          </div>
        )}
      </div>
    </FinGuard>
  );
}

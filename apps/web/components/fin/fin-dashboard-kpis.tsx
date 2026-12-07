"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { amount, finGet, useFinPermission } from "./fin-api";

type Pl = { revenue: number; expenses: number; profit: number };
type Dash = {
  asAt: string;
  cash: { accounts: { id: string; name: string; type: string; balance: number }[]; total: number };
  receivables: { total: number; overdue: number; count: number };
  payables: { total: number; overdue: number; count: number };
  thisMonth: Pl;
  thisYear: Pl & { from: string };
  months: ({ month: string } & Pl)[];
};

function Tile({ label, value, note, href }: { label: string; value: string; note?: string; href?: string }) {
  const body = (
    <div className="app-card h-full p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink/50">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums text-ink">{value}</p>
      {note && <p className="mt-0.5 text-xs text-ink/55">{note}</p>}
    </div>
  );
  return href ? <Link href={href} className="block hover:opacity-90">{body}</Link> : body;
}

/** The owner's first look: cash, who owes, whom we owe, and how the month and year are going. */
export function FinDashboardKpis() {
  const can = useFinPermission("fin.reports.view");
  const [d, setD] = useState<Dash | null>(null);
  useEffect(() => {
    if (can) finGet<Dash>("/reports/dashboard").then((r) => setD(r.data)).catch(() => undefined);
  }, [can]);
  if (!can || !d) return null;

  const top = Math.max(1, ...d.months.flatMap((m) => [m.revenue, m.expenses]));
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Cash and bank" value={amount(d.cash.total)} note={`${d.cash.accounts.length} account${d.cash.accounts.length === 1 ? "" : "s"}`} href="/fin/banking" />
        <Tile label="Customers owe you" value={amount(d.receivables.total)} note={d.receivables.overdue > 0 ? `${amount(d.receivables.overdue)} is overdue` : "Nothing overdue"} href="/fin/reports/aged-receivables" />
        <Tile label="You owe suppliers" value={amount(d.payables.total)} note={d.payables.overdue > 0 ? `${amount(d.payables.overdue)} is overdue` : "Nothing overdue"} href="/fin/purchases/bills" />
        <Tile label="Profit this year" value={amount(d.thisYear.profit)} note={`This month ${amount(d.thisMonth.profit)}`} href="/fin/reports/profit-loss" />
      </div>
      <div className="app-card p-4">
        <div className="flex items-center justify-between">
          <p className="text-sm font-bold text-ink">Revenue and expenses, last 6 months</p>
          <div className="flex items-center gap-3 text-xs text-ink/60">
            <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500" aria-hidden />Revenue</span>
            <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-500" aria-hidden />Expenses</span>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-6 gap-2">
          {d.months.map((m) => (
            <div key={m.month} className="text-center">
              <div className="flex h-28 items-end justify-center gap-1" role="img" aria-label={`${m.month}: revenue ${amount(m.revenue)}, expenses ${amount(m.expenses)}`}>
                <div className="w-4 rounded-t bg-emerald-500" style={{ height: `${Math.max(2, (m.revenue / top) * 100)}%` }} />
                <div className="w-4 rounded-t bg-amber-500" style={{ height: `${Math.max(2, (m.expenses / top) * 100)}%` }} />
              </div>
              <p className="mt-1 text-xs text-ink/60">{m.month.slice(5)}/{m.month.slice(2, 4)}</p>
              <p className="text-[11px] tabular-nums text-ink/50">{amount(m.profit)}</p>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink/50">The small figure under each month is its profit.</p>
      </div>
    </div>
  );
}

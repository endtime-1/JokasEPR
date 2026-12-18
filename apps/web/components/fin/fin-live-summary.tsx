"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { amount, finGet, useFinPermission } from "./fin-api";

type Live = { debtors: { total: number; overdue: number }; creditors: { total: number; overdue: number } };

/** The figures people expect on the finance home before the books are in use: what the main system says is owed now. */
export function FinLiveSummary() {
  const canReports = useFinPermission("fin.reports.view");
  const canInbox = useFinPermission("fin.accounting.view");
  const [live, setLive] = useState<Live | null>(null);
  const [pending, setPending] = useState<number | null>(null);

  useEffect(() => {
    if (canReports) finGet<Live>("/live").then((r) => setLive(r.data)).catch(() => undefined);
    if (canInbox) finGet<unknown[]>("/inbox?status=PENDING").then((r) => setPending(r.meta?.total ?? 0)).catch(() => undefined);
  }, [canReports, canInbox]);

  if (!live && pending === null) return null;
  const tile = (href: string, label: string, value: string, note: string) => (
    <Link href={href} className="app-card block p-4 transition hover:border-brand hover:shadow-md">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink/50">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums text-ink">{value}</p>
      <p className="mt-0.5 text-xs text-ink/55">{note}</p>
    </Link>
  );
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-bold text-ink">Live from the main system</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        {live && tile("/fin/live", "Customers owe", amount(live.debtors.total), `${amount(live.debtors.overdue)} overdue`)}
        {live && tile("/fin/live", "Owed to suppliers", amount(live.creditors.total), `${amount(live.creditors.overdue)} overdue`)}
        {pending !== null && tile("/fin/inbox", "Waiting for approval", String(pending), "items in the approval inbox")}
      </div>
    </section>
  );
}

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CircleCheck, Printer } from "lucide-react";
import { Spinner } from "../ui";
import { amount, errMsg, finGet } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import { addDaysTo, ymd } from "./fin-calendar-model";
import { when } from "./fin-inbox-trail";
import { currencyCode } from "../../lib/money";

type Item = { at: string; who: string; what: string; amount: string | null; href: string | null };
type Section = { key: string; title: string; why: string; count: number; items: Item[]; info?: boolean };
type Review = { from: string; to: string; workingHours: string; sections: Section[]; anyFound: boolean };

const PRESETS = [["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]] as const;

/**
 * The owner's review of how the books were handled: what an auditor would ask about first. Nothing here is proof of anything
 * wrong; it is where to look. Each part says why it matters, and a part with nothing in it says so.
 */
export function FinControlsPage() {
  useFinHeader("Controls review", "How the books were handled: what an auditor would ask about first");
  const [days, setDays] = useState("7");
  const [data, setData] = useState<Review | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const today = new Date();
    const key = days;
    setData(null);
    setError("");
    let live = true;
    finGet<Review>(`/controls?from=${ymd(addDaysTo(today, -(Number(key) - 1)))}&to=${ymd(today)}`)
      .then((r) => { if (live) setData(r.data); })
      .catch((e) => { if (live) setError(errMsg(e, "Could not load the review.")); });
    return () => { live = false; };
  }, [days]);

  const checks = data?.sections.filter((s) => !s.info) ?? [];
  const flagged = checks.filter((s) => s.count > 0).length;

  return (
    <FinGuard permission="audit.read">
      <div className="grid gap-5">
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <div role="group" aria-label="Period" className="inline-flex overflow-hidden rounded-lg border border-line text-sm font-semibold">
            {PRESETS.map(([v, label]) => (
              <button key={v} type="button" aria-pressed={days === v} onClick={() => setDays(v)} className={`px-3 py-2 transition ${days === v ? "bg-brand text-white" : "bg-surface text-ink/70 hover:bg-field"}`}>{label}</button>
            ))}
          </div>
          {!data && !error && <Spinner />}
          <button className="app-button-secondary ml-auto" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</button>
        </div>

        {error && <ErrorNote message={error} />}

        {data && (
          <>
            <p className="text-sm text-muted">
              {data.from} to {data.to}. Nothing here is proof that anything is wrong: it is where to look first. Working hours are {data.workingHours}.
            </p>

            <section aria-label="Summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {data.sections.map((s) => (
                <a key={s.key} href={`#${s.key}`} className={`app-card block p-4 transition hover:border-brandDark/40 ${s.count > 0 && !s.info ? "ring-1 ring-amber-300" : ""}`}>
                  <p className="text-sm text-muted">{s.title}</p>
                  <p className={`mt-1 text-2xl font-bold tabular-nums ${s.info ? "text-ink" : s.count > 0 ? "text-amber-700" : "text-emerald-700"}`}>{s.count}</p>
                </a>
              ))}
            </section>

            {!data.anyFound && (
              <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"><CircleCheck className="h-4 w-4" aria-hidden /> Nothing to look at in this period.</p>
            )}
            {data.anyFound && <p className="text-sm font-semibold text-ink">{flagged} of {checks.length} checks found something to look at.</p>}

            {data.sections.map((s) => (
              <section key={s.key} id={s.key} className="app-card scroll-mt-4 p-5" aria-label={s.title}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-bold text-ink">{s.title}</h2>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${s.info ? "bg-field text-ink/70" : s.count > 0 ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-800"}`}>{s.count === 0 ? "None" : s.count}</span>
                </div>
                <p className="mt-1 text-[13px] text-muted">{s.why}</p>
                {s.count > 0 && (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full min-w-[720px] table-fixed border-collapse text-left text-sm">
                      <colgroup><col className="w-40" /><col className="w-44" /><col /><col className="w-36" /><col className="w-14 print:hidden" /></colgroup>
                      <thead className="border-b border-line text-[11.5px] uppercase tracking-[0.06em] text-muted">
                        <tr><th className="py-2 pr-3 font-semibold">When</th><th className="py-2 pr-3 font-semibold">Who</th><th className="py-2 pr-3 font-semibold">What</th><th className="py-2 pr-3 text-right font-semibold">Amount</th><th className="py-2 font-semibold print:hidden"><span className="sr-only">Open</span></th></tr>
                      </thead>
                      <tbody>
                        {s.items.map((i, n) => (
                          <tr key={n} className="border-b border-line/60 align-top">
                            <td className="whitespace-nowrap py-2 pr-3 text-ink/70">{when(i.at)}</td>
                            <td className="py-2 pr-3 font-semibold text-ink">{i.who}</td>
                            <td className="py-2 pr-3 text-ink/85">{i.what}</td>
                            <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">{i.amount ? `${currencyCode()} ${amount(Number(i.amount))}` : ""}</td>
                            <td className="py-2 text-right print:hidden">{i.href && <Link href={i.href} className="text-xs font-semibold text-brand underline">Open</Link>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {s.count > s.items.length && <p className="mt-2 text-xs text-muted">Showing the first {s.items.length} of {s.count}.</p>}
                  </div>
                )}
              </section>
            ))}
          </>
        )}
      </div>
    </FinGuard>
  );
}

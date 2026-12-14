"use client";

// A "selected dates" box with its own From and To calendars. It starts on the
// dashboard's dates and only changes itself.
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { ApiEnvelope, apiFetch } from "../lib/api";
import type { CardSkin, SectionFilters } from "./executive-sections";

export type PeriodData = Record<string, number | null>;
type Shown = { main: string; unit?: string; lines?: Array<string | false> };

export function PeriodBox({ title, metric, skin, href, filters, initial, controls, show, fetchAlways }: {
  title: string;
  metric: "mortality" | "eggs" | "feedConsumed" | "feedProduced" | "soya";
  skin: CardSkin;
  href: string;
  filters: SectionFilters;
  initial: PeriodData;
  controls?: ReactNode;
  // Ask the server even for the dashboard's own dates, for a figure the dashboard did not already bring.
  fetchAlways?: boolean;
  show: (data: PeriodData) => Shown;
}) {
  const [from, setFrom] = useState(filters.startDate);
  const [to, setTo] = useState(filters.endDate);
  const [fetched, setFetched] = useState<PeriodData | null>(null);
  const [failed, setFailed] = useState(false);
  const changed = from !== filters.startDate || to !== filters.endDate;
  const valid = Boolean(from && to && from <= to);

  useEffect(() => {
    setFailed(false);
    setFetched(null);
    if ((!changed && !fetchAlways) || !valid) return;
    let cancelled = false;
    const query = new URLSearchParams({ metric, startDate: from, endDate: to });
    for (const key of ["branchId", "farmId", "flockBatchId", "productionSiteId"] as const) {
      if (filters[key]) query.set(key, filters[key]);
    }
    apiFetch<ApiEnvelope<PeriodData>>(`/dashboard/executive/period?${query}`)
      .then((res) => { if (!cancelled) setFetched(res.data); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [metric, from, to, changed, valid, fetchAlways, filters.branchId, filters.farmId, filters.flockBatchId, filters.productionSiteId]);

  const data = changed || fetchAlways ? fetched ?? (changed ? null : initial) : initial;
  const shown = data ? show(data) : null;
  const input = "mt-0.5 w-full rounded-lg border border-line bg-white px-2 py-1 text-xs font-semibold text-ink";
  return (
    <div className={`rounded-2xl border bg-gradient-to-b ${skin.wrap} to-white p-4 shadow-card`}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase leading-snug tracking-wide text-ink/50">{title}</p>
        <Link href={href} className={`shrink-0 text-[11px] font-bold hover:underline ${skin.val}`}>View records</Link>
      </div>
      {controls}
      <strong className={`mt-3 block font-display tabular-nums text-[22px] font-extrabold leading-none tracking-tight ${skin.val}`}>
        {shown ? shown.main : "…"}
        {shown?.unit && <span className="ml-1 text-xs font-bold text-ink/40">{shown.unit}</span>}
      </strong>
      {shown?.lines?.map((line) => line && <span key={line} className="mt-1 block text-[12px] font-bold text-ink/55">{line}</span>)}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="text-[10px] font-bold uppercase text-ink/45">From
          <input type="date" className={input} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-[10px] font-bold uppercase text-ink/45">To
          <input type="date" className={input} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {!valid && <p className="mt-2 text-[11px] font-semibold text-red-700">Choose a From date that is not after the To date.</p>}
      {failed && <p className="mt-2 text-[11px] font-semibold text-red-700">Could not load those dates. Try again.</p>}
    </div>
  );
}

export const periodKey = (filters: SectionFilters) => [filters.startDate, filters.endDate, filters.branchId, filters.farmId, filters.flockBatchId, filters.productionSiteId].join("|");

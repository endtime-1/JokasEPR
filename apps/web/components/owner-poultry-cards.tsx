"use client";

// The owner's own layout of the executive Poultry section: four boxes to a line,
// one colour per line. The standard grid in executive-sections.tsx is kept for
// the SaaS version: set NEXT_PUBLIC_DASHBOARD_LAYOUT=standard to show it.
import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiEnvelope, apiFetch } from "../lib/api";
import { MetricCard, type CardSkin, type DashboardSection, type SectionFilters } from "./executive-sections";

const BIRDS: CardSkin = { wrap: "from-sky-50 border-sky-200", val: "text-sky-800", dot: "bg-sky-400" };
const EGGS: CardSkin = { wrap: "from-emerald-50 border-emerald-200", val: "text-emerald-700", dot: "bg-emerald-400" };
const FEED: CardSkin = { wrap: "from-amber-50 border-amber-200", val: "text-caution", dot: "bg-amber-400" };

const count = (n: number) => new Intl.NumberFormat("en-GH").format(n);

function PeriodMortality({ initial, filters }: { initial: number; filters: SectionFilters }) {
  const [from, setFrom] = useState(filters.startDate);
  const [to, setTo] = useState(filters.endDate);
  const [total, setTotal] = useState<number | null>(initial);
  const [failed, setFailed] = useState(false);
  const changed = from !== filters.startDate || to !== filters.endDate;
  const valid = Boolean(from && to && from <= to);

  useEffect(() => {
    setFailed(false);
    if (!changed) { setTotal(initial); return; }
    if (!valid) { setTotal(null); return; }
    let cancelled = false;
    setTotal(null);
    const query = new URLSearchParams({ startDate: from, endDate: to });
    if (filters.farmId) query.set("farmId", filters.farmId);
    apiFetch<ApiEnvelope<{ total: number }>>(`/dashboard/executive/mortality?${query}`)
      .then((res) => { if (!cancelled) setTotal(res.data.total); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [from, to, changed, valid, initial, filters.farmId]);

  const input = "mt-0.5 w-full rounded-lg border border-sky-200 bg-white px-2 py-1 text-xs font-semibold text-ink";
  return (
    <div className={`rounded-2xl border bg-gradient-to-b ${BIRDS.wrap} to-white p-4 shadow-card`}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase leading-snug tracking-wide text-ink/50">Mortality · selected dates</p>
        <Link href="/poultry/mortality" className="text-[11px] font-bold text-sky-800 hover:underline">View records</Link>
      </div>
      <strong className={`mt-3 block font-display tabular-nums text-[22px] font-extrabold leading-none tracking-tight ${BIRDS.val}`}>
        {total === null ? "…" : count(total)}
        <span className="ml-1 text-xs font-bold text-ink/40">birds</span>
      </strong>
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

export function OwnerPoultryCards({ section, filters }: { section: DashboardSection; filters: SectionFilters }) {
  const byKey = new Map(section.cards.map((c) => [c.key, c]));
  const opening = byKey.get("openingBirds");
  const current = byKey.get("currentBirds");
  const toDate = byKey.get("mortToDate");
  const period = byKey.get("mortPeriod");
  const eggsToDate = byKey.get("eggsToDate");
  const eggs7 = byKey.get("eggs7");
  const eggsToday = byKey.get("eggsToday");
  const eggsPeriod = byKey.get("eggsPeriod");
  const { flock, lay } = section;
  if (!opening || !current || !toDate || !period || !eggsToDate || !eggs7 || !eggsToday || !eggsPeriod || !flock || !lay) return null;

  // Mortality here counts the same flocks as opening and current stock. Anything
  // else that moved the count is named under the figure it explains.
  const closedDeaths = toDate.value - flock.deaths;
  const mortality = {
    ...toDate,
    sub: "to date",
    value: flock.deaths,
    note: closedDeaths > 0 ? `${count(toDate.value)} including closed flocks` : undefined,
  };
  const stock = {
    ...current,
    note: flock.other !== 0 ? `Includes ${flock.other > 0 ? "+" : "−"}${count(Math.abs(flock.other))} from corrections and transfers` : undefined,
  };
  const percent = (value: number | null) => (value === null ? "No eggs recorded" : `${value}% laying`);

  const line = "grid gap-3 sm:grid-cols-2 xl:grid-cols-4 [&>a]:h-full";
  return (
    <div className="space-y-3 p-4">
      <div className={line}>
        <MetricCard card={opening} skin={BIRDS} />
        <MetricCard card={mortality} skin={BIRDS} />
        <MetricCard card={stock} skin={BIRDS} />
        <PeriodMortality key={`${filters.startDate}|${filters.endDate}|${filters.farmId}`} initial={period.value} filters={filters} />
      </div>
      <div className={line}>
        <MetricCard card={eggsToDate} skin={EGGS} />
        <MetricCard card={eggs7} skin={EGGS} />
        <MetricCard card={{ ...eggsToday, note: percent(lay.today) }} skin={EGGS} />
        <MetricCard card={{ ...eggsPeriod, note: percent(lay.period) }} skin={EGGS} />
      </div>
      <div className={line}>
        {["feedToDate", "feedPeriod", "feed7", "feedToday"].map((key) => {
          const card = byKey.get(key);
          return card ? <MetricCard key={key} card={card} skin={FEED} /> : null;
        })}
      </div>
    </div>
  );
}

"use client";

// The owner's own layout of the executive Poultry section: four boxes to a line,
// one colour per line. The standard grid in executive-sections.tsx is kept for
// the SaaS version: set NEXT_PUBLIC_DASHBOARD_LAYOUT=standard to show it.
import { toBags, toCrates } from "../lib/units";
import { MetricCard, type CardSkin, type DashboardSection, type SectionFilters } from "./executive-sections";
import { PeriodBox, periodKey } from "./owner-period-box";

const BIRDS: CardSkin = { wrap: "from-sky-50 border-sky-200", val: "text-sky-800", dot: "bg-sky-400" };
const EGGS: CardSkin = { wrap: "from-emerald-50 border-emerald-200", val: "text-emerald-700", dot: "bg-emerald-400" };
const FEED: CardSkin = { wrap: "from-amber-50 border-amber-200", val: "text-caution", dot: "bg-amber-400" };

const count = (n: number) => new Intl.NumberFormat("en-GH").format(n);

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
  const feedToDate = byKey.get("feedToDate");
  const feed7 = byKey.get("feed7");
  const feedPeriod = byKey.get("feedPeriod");
  const { flock, lay, owner } = section;
  if (!opening || !current || !toDate || !period || !eggsToDate || !eggs7 || !eggsToday || !eggsPeriod || !feedToDate || !feed7 || !feedPeriod || !flock || !lay || !owner) return null;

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
        <PeriodBox key={periodKey(filters)} title="Mortality · selected dates" metric="mortality" skin={BIRDS} href="/poultry/mortality" filters={filters}
          initial={{ total: period.value }} show={(d) => ({ main: count(d.total ?? 0), unit: "birds" })} />
      </div>
      <div className={line}>
        <MetricCard card={eggsToDate} skin={EGGS} />
        <MetricCard card={eggs7} skin={EGGS} />
        <MetricCard card={{ ...eggsToday, note: percent(lay.today) }} skin={EGGS} />
        <PeriodBox key={periodKey(filters)} title="Egg production · selected dates" metric="eggs" skin={EGGS} href="/poultry/egg-production" filters={filters}
          initial={{ eggs: eggsPeriod.value, layPct: lay.period }}
          show={(d) => { const c = toCrates(d.eggs ?? 0); return { main: c.main, unit: c.mainUnit, lines: [(d.eggs ?? 0) > 0 && c.under, percent(d.layPct)] }; }} />
      </div>
      <div className={line}>
        <MetricCard card={feedToDate} skin={FEED} />
        <MetricCard card={feed7} skin={FEED} />
        <MetricCard card={{ ...feed7, key: "feedSupplied7", label: "Feed supplied", value: owner.feedSupplied7 ?? 0, href: "/poultry/feed-store", note: filters.flockBatchId ? "Whole farm: not recorded by batch" : undefined }} skin={FEED} />
        <PeriodBox key={periodKey(filters)} title="Feed consumed · selected dates" metric="feedConsumed" skin={FEED} href="/poultry/feed-consumption" filters={filters} fetchAlways
          initial={{ kg: feedPeriod.value }}
          show={(d) => { const b = toBags(d.kg ?? 0); return { main: b.main, unit: b.mainUnit, lines: [(d.kg ?? 0) > 0 && b.under, (d.kg ?? 0) > 0 && d.gramsPerBird !== undefined && (d.gramsPerBird !== null ? `${d.gramsPerBird} g per bird a day` : "Per bird: no live birds to count")] }; }} />
      </div>
    </div>
  );
}

"use client";

// The owner's layout of the executive Feed (mill) and Soya sections.
import { useState } from "react";
import { toBags } from "../lib/units";
import { MetricCard, type CardSkin, type DashboardSection, type SectionFilters } from "./executive-sections";
import { PeriodBox, periodKey, type PeriodData } from "./owner-period-box";

const MILL: CardSkin = { wrap: "from-amber-50 border-amber-200", val: "text-caution", dot: "bg-amber-400" };
const STOCK: CardSkin = { wrap: "from-white border-line", val: "text-ink", dot: "bg-brand" };
const TOTALS: CardSkin = { wrap: "from-emerald-50 border-emerald-200", val: "text-emerald-700", dot: "bg-emerald-400" };
const TODAY: CardSkin = { wrap: "from-sky-50 border-sky-200", val: "text-sky-800", dot: "bg-sky-400" };

const line = "grid gap-3 sm:grid-cols-2 xl:grid-cols-4 [&>a]:h-full";
const litres = (n: number) => new Intl.NumberFormat("en-GH", { maximumFractionDigits: 1 }).format(n);
const ofBeans = (pct: number | null | undefined) => (pct === null || pct === undefined ? "No beans processed" : `${pct}% of beans processed`);

export function OwnerFeedCards({ section, filters }: { section: DashboardSection; filters: SectionFilters }) {
  const byKey = new Map(section.cards.map((c) => [c.key, c]));
  const produced = byKey.get("produced");
  const owner = section.owner;
  if (!produced || !owner) return null;
  const made = (key: string, sub: string, value: number | null | undefined) => ({ ...produced, key, label: "Feed produced", sub, value: value ?? 0 });

  return (
    <div className="space-y-3 p-4">
      <div className={line}>
        <MetricCard card={{ ...produced, label: "Feed produced", sub: "to date" }} skin={MILL} />
        <MetricCard card={made("produced7", "this week", owner.produced7)} skin={MILL} />
        <MetricCard card={made("producedToday", "today", owner.producedToday)} skin={MILL} />
        <PeriodBox key={periodKey(filters)} title="Feed produced · selected dates" metric="feedProduced" skin={MILL} href="/feed-production/batches" filters={filters}
          initial={{ kg: owner.producedPeriod ?? 0 }}
          show={(d) => { const b = toBags(d.kg ?? 0); return { main: b.main, unit: b.mainUnit, lines: [(d.kg ?? 0) > 0 && b.under] }; }} />
      </div>
      <div className={line}>
        {["finishedFeed", "prodTarget", "rawMaterial", "restock"].map((key) => {
          const card = byKey.get(key);
          return card ? <MetricCard key={key} card={card} skin={STOCK} /> : null;
        })}
      </div>
    </div>
  );
}

type Item = "cake" | "oil" | "beans";
const ITEMS: Array<[Item, string]> = [["cake", "Cake"], ["oil", "Oil"], ["beans", "Soya beans"]];

function amount(item: Item, data: PeriodData) {
  const value = data[item] ?? 0;
  if (item === "oil") return { main: litres(value), unit: "L" };
  const bags = toBags(value);
  return { main: bags.main, unit: bags.mainUnit, under: value > 0 ? bags.under : undefined };
}

export function OwnerSoyaCards({ section, filters }: { section: DashboardSection; filters: SectionFilters }) {
  const [item, setItem] = useState<Item>("cake");
  const byKey = new Map(section.cards.map((c) => [c.key, c]));
  const beans = byKey.get("beanStock");
  const cake = byKey.get("cake");
  const oil = byKey.get("oil");
  const owner = section.owner;
  if (!beans || !cake || !oil || !owner) return null;

  const period: PeriodData = { beans: owner.beansPeriod, cake: owner.cakePeriod, oil: owner.oilPeriod, cakePct: owner.cakePctPeriod, oilPct: owner.oilPctPeriod };
  const today = { sub: "today", note: undefined as string | undefined };

  const picker = (
    <select aria-label="Item" value={item} onChange={(e) => setItem(e.target.value as Item)} className="mt-2 w-full rounded-lg border border-line bg-white px-2 py-1 text-xs font-bold text-ink">
      {ITEMS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  );

  return (
    <div className="space-y-3 p-4">
      <div className={line}>
        <MetricCard card={beans} skin={TOTALS} />
        <MetricCard card={cake} skin={TOTALS} />
        <MetricCard card={oil} skin={TOTALS} />
        <PeriodBox key={periodKey(filters)} title="Soya · selected dates" metric="soya" skin={TOTALS} href="/soya-processing" filters={filters} initial={period} controls={picker}
          show={(d) => {
            const a = amount(item, d);
            return { main: a.main, unit: a.unit, lines: [a.under ?? false, item !== "beans" && ofBeans(item === "cake" ? d.cakePct : d.oilPct)] };
          }} />
      </div>
      <div className={line}>
        <MetricCard card={{ ...beans, ...today, key: "beansToday", label: "Beans processed", value: owner.beansToday ?? 0 }} skin={TODAY} />
        <MetricCard card={{ ...cake, ...today, key: "cakeToday", value: owner.cakeToday ?? 0, note: ofBeans(owner.cakePctToday) }} skin={TODAY} />
        <MetricCard card={{ ...oil, ...today, key: "oilToday", value: owner.oilToday ?? 0, note: ofBeans(owner.oilPctToday) }} skin={TODAY} />
        <PeriodBox key={periodKey(filters)} title="Percentages · selected dates" metric="soya" skin={TODAY} href="/soya-processing" filters={filters} initial={period}
          show={(d) => (d.cakePct === null || d.oilPct === null
            ? { main: "—", lines: ["No beans processed"] }
            : { main: `${d.cakePct}%`, unit: "cake", lines: [`${d.oilPct}% oil (litres per kg of beans)`] })} />
      </div>
    </div>
  );
}

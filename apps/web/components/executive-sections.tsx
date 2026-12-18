"use client";

import Link from "next/link";
import { ArrowRight, Bird, Boxes, Factory, ShoppingCart, Wheat, type LucideIcon } from "lucide-react";
import { toBags, toCrates } from "../lib/units";
import { OwnerPoultryCards } from "./owner-poultry-cards";
import { OwnerFeedCards, OwnerSoyaCards } from "./owner-feed-soya-cards";
import { currencyCode } from "../lib/money";

// "owner" is this business's layout; "standard" is the general grid kept for SaaS.
export const OWNER_LAYOUT = process.env.NEXT_PUBLIC_DASHBOARD_LAYOUT !== "standard";

type SectionCard = {
  key: string;
  label: string;
  sub?: string;
  value: number;
  unit?: string;
  note?: string;
  tone: "neutral" | "good" | "warning" | "critical";
  href: string;
};
export type DashboardSection = {
  key: string;
  label: string;
  icon: string;
  moduleHref: string;
  cards: SectionCard[];
  // Poultry only: deaths in the current flocks, and any other change to their count.
  flock?: { deaths: number; other: number };
  lay?: { today: number | null; period: number | null };
  owner?: Record<string, number | null>;
  // Feed only: finished feed in the mill now, one line for each feed.
  stock?: Array<{ name: string; kg: number }>;
};
export type SectionFilters = { startDate: string; endDate: string; branchId: string; farmId: string; flockBatchId: string; productionSiteId: string };
export type CardSkin = { wrap: string; val: string; dot: string };

const ICONS: Record<string, LucideIcon> = { bird: Bird, wheat: Wheat, factory: Factory, cart: ShoppingCart, boxes: Boxes };

// Owner request (2026-11-11): the business works in crates and bags, so those are the big figure on
// every card and the raw pieces / kilos sit underneath (1 crate = 30 eggs, 1 bag = 50 kg; see lib/units).

const TONE: Record<SectionCard["tone"], { wrap: string; val: string; dot: string }> = {
  critical: { wrap: "from-red-50 border-red-200", val: "text-red-700", dot: "bg-red-400" },
  warning: { wrap: "from-amber-50 border-amber-200", val: "text-caution", dot: "bg-amber-400" },
  good: { wrap: "from-emerald-50 border-emerald-200", val: "text-emerald-700", dot: "bg-emerald-400" },
  neutral: { wrap: "from-white border-line", val: "text-ink", dot: "bg-brand" },
};

function fmt(value: number, unit?: string): string {
  const n = new Intl.NumberFormat("en-GH", { maximumFractionDigits: unit === "kg" || unit === "L" || unit === "crates" ? 1 : 0 }).format(value);
  if (unit === currencyCode()) return `${currencyCode()} ${n}`;
  return n;
}

export function MetricCard({ card, skin }: { card: SectionCard; skin?: CardSkin }) {
  const t = skin ?? TONE[card.tone];
  // Eggs -> crates, kg -> bags (headline); the original pieces / kilos go underneath.
  const conv = card.unit === "eggs" ? toCrates(card.value) : card.unit === "kg" ? toBags(card.value) : null;
  // A "N bags" note on a kg card would just repeat the headline.
  const sub = card.sub && !(conv && /bags?$/i.test(card.sub.trim())) ? card.sub : undefined;
  return (
    <Link
      href={card.href}
      className={`group block rounded-2xl border bg-gradient-to-b ${t.wrap} to-white p-4 shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase leading-snug tracking-wide text-ink/50">
          {card.label}
          {sub && <span className="ml-1 inline-block rounded bg-field px-1.5 py-0.5 text-[9px] font-bold normal-case tracking-normal text-ink/45">{sub}</span>}
        </p>
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
          <span className={`h-2 w-2 rounded-full ${t.dot} opacity-70`} />
          <ArrowRight aria-hidden className="h-3.5 w-3.5 text-ink/20 opacity-0 transition-opacity group-hover:opacity-100" />
        </span>
      </div>
      <strong className={`mt-3 block font-display tabular-nums text-[22px] font-extrabold leading-none tracking-tight ${t.val}`}>
        {conv ? conv.main : fmt(card.value, card.unit)}
        {conv
          ? <span className="ml-1 text-xs font-bold text-ink/40">{conv.mainUnit}</span>
          : card.unit && card.unit !== currencyCode() && <span className="ml-1 text-xs font-bold text-ink/40">{card.unit}</span>}
      </strong>
      {conv && card.value > 0 && (
        <span className="mt-1 block text-[11px] font-semibold text-ink/40">{conv.under}</span>
      )}
      {card.note && <span className="mt-1 block text-[12px] font-bold text-ink/55">{card.note}</span>}
    </Link>
  );
}

export function ExecutiveSections({ sections, filters }: { sections: DashboardSection[]; filters: SectionFilters }) {
  // With a branch chosen, a part of the business with nothing in it is named, not shown as a wall of zeros.
  const empty = (s: DashboardSection) => s.cards.every((c) => !c.value) && Object.values(s.owner ?? {}).every((v) => !v);
  const quiet = OWNER_LAYOUT && filters.branchId ? sections.filter(empty) : [];
  return (
    <div className="space-y-6">
      {quiet.length > 0 && <p className="text-sm font-semibold text-ink/50">Nothing recorded in this branch for: {quiet.map((s) => s.label).join(", ")}.</p>}
      {sections.filter((s) => !quiet.includes(s)).map((section) => {
        const Icon = ICONS[section.icon] ?? Boxes;
        return (
          <section key={section.key} className="app-card overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line bg-gradient-to-r from-white to-field px-5 py-3.5">
              <span className="flex items-center gap-2.5 text-sm font-bold text-ink">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10 text-brand"><Icon className="h-4 w-4" /></span>
                {section.label}
              </span>
              <Link
                href={section.moduleHref}
                className="flex items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1 text-xs font-semibold text-ink/60 transition hover:border-brand/40 hover:text-brand"
              >
                Open module
                <ArrowRight aria-hidden className="h-3.5 w-3.5" />
              </Link>
            </div>
            {OWNER_LAYOUT && section.key === "poultry" && section.owner ? (
              <OwnerPoultryCards section={section} filters={filters} />
            ) : OWNER_LAYOUT && section.key === "feed" && section.owner ? (
              <OwnerFeedCards section={section} filters={filters} />
            ) : OWNER_LAYOUT && section.key === "soya" && section.owner ? (
              <OwnerSoyaCards section={section} filters={filters} />
            ) : (
              <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
                {section.cards.map((card) => (
                  <MetricCard key={card.key} card={card} />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

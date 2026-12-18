"use client";

// Shared look for every module dashboard (the Soya design): a hero, big friendly KPI tiles, cards,
// meter bars, a plain-words box and a coloured alert strip. Pure presentation, no data fetching.

import { ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, ChartBar, FileText, RefreshCw } from "lucide-react";
import { currencyCode } from "../lib/money";

export const nf = (n: number | undefined | null, d = 0) => (n ?? 0).toLocaleString("en-GH", { minimumFractionDigits: d, maximumFractionDigits: d });
export const ghs = (n: number | undefined | null) => `${currencyCode()} ${nf(n, 2)}`;

export type Tone = "blue" | "orange" | "violet" | "green" | "teal" | "slate" | "red" | "amber";
const TONES: Record<Tone, { wrap: string; icon: string }> = {
  blue: { wrap: "from-blue-50/80", icon: "bg-blue-100 text-blue-600" },
  orange: { wrap: "from-orange-50/80", icon: "bg-orange-100 text-orange-600" },
  violet: { wrap: "from-violet-50/80", icon: "bg-violet-100 text-violet-600" },
  green: { wrap: "from-emerald-50/80", icon: "bg-emerald-100 text-emerald-600" },
  teal: { wrap: "from-teal-50/80", icon: "bg-teal-100 text-teal-600" },
  slate: { wrap: "from-slate-50", icon: "bg-slate-100 text-slate-600" },
  red: { wrap: "from-red-50/80", icon: "bg-red-100 text-red-600" },
  amber: { wrap: "from-amber-50/80", icon: "bg-amber-100 text-amber-600" }
};

export function Kpi({ label, value, unit, sub, icon: Icon, tone, href }: { label: string; value: string; unit?: string; sub?: ReactNode; icon: typeof ChartBar; tone: Tone; href?: string }) {
  const t = TONES[tone];
  const inner = (
    <article className={`group h-full rounded-2xl border border-line bg-gradient-to-br ${t.wrap} to-white p-5 shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:shadow-soft`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-bold uppercase tracking-wider text-ink/50">{label}</p>
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${t.icon}`}><Icon aria-hidden className="h-[18px] w-[18px]" /></span>
      </div>
      <p className="mt-3 font-display text-[30px] font-extrabold leading-none tracking-tight text-ink tabular-nums">{value}{unit && <span className="ml-1.5 text-base font-bold text-ink/45">{unit}</span>}</p>
      {sub && <div className="mt-2.5 text-xs leading-relaxed text-ink/55">{sub}</div>}
    </article>
  );
  return href ? <Link href={href} className="block h-full">{inner}</Link> : inner;
}

export function Card({ title, subtitle, icon: Icon, right, children, className = "" }: { title: string; subtitle?: string; icon?: typeof ChartBar; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`app-card overflow-hidden ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          {Icon && <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10 text-brand"><Icon className="h-4 w-4" aria-hidden /></span>}
          <div>
            <h3 className="text-sm font-bold text-ink">{title}</h3>
            {subtitle && <p className="text-xs text-ink/50">{subtitle}</p>}
          </div>
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

// A name, a bar and a figure per row; all bars share one scale so rows compare honestly.
export function MeterList({ rows, unit = "", color, decimals = 0 }: { rows: Array<{ label: string; value: number; sub?: string; color?: string; muted?: boolean }>; unit?: string; color: string; decimals?: number }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="space-y-3.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className={r.muted ? "text-ink/55" : "font-medium text-ink/80"}>{r.label}</span>
            <span className="font-bold tabular-nums text-ink">{nf(r.value, decimals)}{unit}{r.sub && <span className="ml-1.5 text-xs font-normal text-ink/45">{r.sub}</span>}</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full transition-all duration-700" style={{ width: `${(r.value / max) * 100}%`, background: r.muted ? "#c2c2c2" : r.color ?? color }} /></div>
        </li>
      ))}
    </ul>
  );
}

export function PlainWords({ title = "In simple words", lines }: { title?: string; lines: ReactNode[] }) {
  if (lines.length === 0) return null;
  return (
    <section className="mb-6 rounded-2xl border border-brand/20 bg-gradient-to-r from-brand/5 via-white to-white p-5 shadow-card">
      <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-brand"><FileText className="h-4 w-4" aria-hidden />{title}</p>
      <ul className="space-y-1.5 text-[17px] leading-relaxed text-ink/80">
        {lines.map((l, i) => <li key={i} className="flex gap-2.5"><span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" /><span>{l}</span></li>)}
      </ul>
    </section>
  );
}

export function Hero({ kicker, title, subtitle, loading, updatedAt, onRefresh, children }: { kicker: string; title: string; subtitle: string; loading: boolean; updatedAt: Date; onRefresh: () => void; children?: ReactNode }) {
  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-white via-white to-field shadow-panel">
      <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-5">
        <div className="max-w-xl">
          <p className="app-kicker flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />{kicker}</p>
          <h1 className="mt-2 font-display text-[28px] font-extrabold leading-tight tracking-tight text-ink">{title}</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-ink/55">{subtitle}</p>
        </div>
        <button onClick={onRefresh} disabled={loading} className="app-button-secondary">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
          {loading ? "Loading…" : `Updated ${updatedAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`}
        </button>
      </div>
      {children}
    </div>
  );
}

export function Callout({ tone = "amber", children, href, cta }: { tone?: "amber" | "red" | "blue"; children: ReactNode; href?: string; cta?: string }) {
  const c = { amber: "border-amber-200 border-l-amber-500 bg-amber-50/60 text-amber-900", red: "border-red-200 border-l-red-500 bg-red-50/60 text-red-900", blue: "border-blue-200 border-l-blue-500 bg-blue-50/60 text-blue-900" }[tone];
  return (
    <section className={`mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-l-[3px] px-4 py-3 ${c}`}>
      <span className="flex items-center gap-2.5 text-sm font-semibold"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />{children}</span>
      {href && <Link href={href} className="flex items-center gap-1 rounded-lg border border-current/20 bg-white px-2.5 py-1 text-xs font-semibold hover:bg-white/70">{cta ?? "Open"} <ArrowRight className="h-3 w-3" /></Link>}
    </section>
  );
}

export function QuickLinks({ title = "Quick entry", links }: { title?: string; links: Array<{ href: string; label: string; icon: typeof ChartBar }> }) {
  return (
    <section className="mb-8">
      <h3 className="mb-3 text-sm font-bold text-ink">{title}</h3>
      <div className="flex flex-wrap gap-2">
        {links.map((a) => {
          const Icon = a.icon;
          return (
            <Link key={a.href} href={a.href} className="flex items-center gap-2 rounded-xl border border-line bg-white px-4 py-2.5 text-xs font-bold text-ink/75 shadow-sm transition hover:-translate-y-0.5 hover:border-brand hover:text-brand hover:shadow">
              <Icon className="h-3.5 w-3.5" aria-hidden />{a.label}
            </Link>
          );
        })}
      </div>
    </section>
  );
}

// Status chip bars (Draft / Approved / ...) on one scale.
export function StatusBars({ title, stats, href, colors }: { title: string; stats: Array<{ status: string; count: number }>; href?: string; colors?: Record<string, string> }) {
  const sorted = [...stats].sort((a, b) => b.count - a.count);
  const total = sorted.reduce((s, r) => s + r.count, 0);
  return (
    <Card title={title} right={href ? <Link href={href} className="text-xs font-semibold text-brand hover:underline">View all →</Link> : undefined}>
      <div className="space-y-3 p-5">
        {sorted.map((row) => (
          <div key={row.status} className="flex items-center gap-2">
            <span className="min-w-[110px] truncate text-xs font-semibold text-ink/70">{row.status.replace(/_/g, " ")}</span>
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full transition-all duration-700" style={{ width: total > 0 ? `${(row.count / total) * 100}%` : "0%", background: colors?.[row.status] ?? "#2f6fd6" }} /></div>
            <span className="w-8 text-right text-sm font-extrabold tabular-nums text-ink">{row.count}</span>
          </div>
        ))}
        {sorted.length === 0 && <p className="text-xs text-ink/40">Nothing yet.</p>}
      </div>
    </Card>
  );
}

// ─── Period filter: "All time" is the default; a chosen range narrows the figures ───────────────

export type Period = { id: string; startDate: string | null; endDate: string | null };
export const ALL_TIME: Period = { id: "all", startDate: null, endDate: null };

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const PERIOD_PRESETS: Array<{ id: string; label: string }> = [
  { id: "all", label: "All time" }, { id: "today", label: "Today" }, { id: "7d", label: "7 days" }, { id: "30d", label: "30 days" },
  { id: "mtd", label: "This month" }, { id: "qtd", label: "This quarter" }, { id: "ytd", label: "This year" }
];

export function periodFor(id: string): Period {
  const t = new Date();
  const end = isoDay(t);
  if (id === "today") return { id, startDate: end, endDate: end };
  if (id === "7d") { const s = new Date(t); s.setDate(s.getDate() - 6); return { id, startDate: isoDay(s), endDate: end }; }
  if (id === "30d") { const s = new Date(t); s.setDate(s.getDate() - 29); return { id, startDate: isoDay(s), endDate: end }; }
  if (id === "mtd") return { id, startDate: isoDay(new Date(Date.UTC(t.getFullYear(), t.getMonth(), 1))), endDate: end };
  if (id === "qtd") return { id, startDate: isoDay(new Date(Date.UTC(t.getFullYear(), Math.floor(t.getMonth() / 3) * 3, 1))), endDate: end };
  if (id === "ytd") return { id, startDate: isoDay(new Date(Date.UTC(t.getFullYear(), 0, 1))), endDate: end };
  return ALL_TIME;
}

export const periodQuery = (p: Period) => (p.startDate && p.endDate ? `?startDate=${p.startDate}&endDate=${p.endDate}` : "");
export const periodLabel = (p: Period) => (p.id === "all" ? "All time" : p.id === "custom" ? `${p.startDate} → ${p.endDate}` : PERIOD_PRESETS.find((x) => x.id === p.id)?.label ?? "");

export function PeriodBar({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const today = isoDay(new Date());
  return (
    <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line bg-white px-4 py-3 shadow-card">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Choose a period">
        {PERIOD_PRESETS.map((p) => (
          <button key={p.id} type="button" onClick={() => onChange(periodFor(p.id))}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${value.id === p.id ? "bg-brand text-white shadow-sm" : "bg-field text-ink/60 hover:bg-line hover:text-ink"}`}>{p.label}</button>
        ))}
      </div>
      <div className="flex items-center gap-2 text-xs text-ink/55">
        <label className="flex items-center gap-1.5">From
          <input className="app-control text-sm" type="date" value={value.startDate ?? ""} max={value.endDate ?? today}
            onChange={(e) => { if (e.target.value) onChange({ id: "custom", startDate: e.target.value, endDate: value.endDate ?? today }); }} /></label>
        <label className="flex items-center gap-1.5">To
          <input className="app-control text-sm" type="date" value={value.endDate ?? ""} min={value.startDate ?? undefined}
            onChange={(e) => { if (e.target.value) onChange({ id: "custom", startDate: value.startDate ?? e.target.value, endDate: e.target.value }); }} /></label>
      </div>
      <p className="ml-auto text-xs text-ink/50">{value.id === "all" ? "Showing everything since the start" : <>Showing <b className="text-ink/75">{periodLabel(value)}</b></>}</p>
    </div>
  );
}

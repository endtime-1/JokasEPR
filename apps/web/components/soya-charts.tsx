"use client";

import { useMemo, useState } from "react";
import { Table2 } from "lucide-react";

// Shared, readable bar chart for the soya dashboard and report.
// Real axis numbers and gridlines, a value tooltip on hover/focus, a legend and a table view.
// One unit per chart (1 litre of oil = 1 kg, so oil and cake share kg).

export const SOYA_COLORS = {
  oil: "#257de0",
  cake: "#f47230",
  waste: "#8c8c8c",
  delivered: "#6a4ce2",
  processed: "#008a17"
} as const;

export type ChartSeries = { name: string; color: string };
export type ChartBucket = { label: string; fullLabel: string; values: number[] };

const nf = (n: number, d = 0) => Number(n).toLocaleString("en-GH", { minimumFractionDigits: d, maximumFractionDigits: d });

// Round the top of the axis to a friendly number so tick labels read cleanly (50, 100, 250 ...).
function niceScale(max: number, ticks = 4) {
  if (max <= 0) return { top: 1, step: 1 };
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { top: Math.ceil(max / step) * step, step };
}

const compact = (n: number) => (n >= 1_000_000 ? `${nf(n / 1_000_000, 1)}M` : n >= 10_000 ? `${nf(n / 1000, 0)}k` : n >= 1000 ? `${nf(n / 1000, 1)}k` : nf(n));

export function BarChart({
  title, subtitle, buckets, series, mode = "stacked", unit, decimals = 0, emptyText = "Nothing recorded in this period.", footer
}: {
  title: string; subtitle?: string; buckets: ChartBucket[]; series: ChartSeries[]; mode?: "stacked" | "grouped";
  unit: string; decimals?: number; emptyText?: string; footer?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);

  const totals = useMemo(() => buckets.map((b) => b.values.reduce((s, v) => s + v, 0)), [buckets]);
  const grand = totals.reduce((s, v) => s + v, 0);
  const seriesTotals = series.map((_, i) => buckets.reduce((s, b) => s + (b.values[i] ?? 0), 0));
  const yMax = mode === "stacked" ? Math.max(...totals, 0) : Math.max(...buckets.flatMap((b) => b.values), 0);
  const { top, step } = niceScale(yMax);

  const W = 640, H = 230, PL = 46, PR = 10, PT = 14, PB = 28;
  const plotW = W - PL - PR, plotH = H - PT - PB;
  const n = Math.max(buckets.length, 1);
  const band = plotW / n;
  const barW = Math.min(band * 0.68, mode === "grouped" ? 40 : 34);
  const y = (v: number) => PT + plotH - (v / top) * plotH;
  const ticks: number[] = [];
  for (let t = 0; t <= top + 1e-9; t += step) ticks.push(t);
  const labelEvery = Math.max(1, Math.ceil(n / 8));
  const showTotals = n <= 10 && mode === "stacked";

  const hb = hover === null ? null : buckets[hover];

  return (
    <section className="app-card overflow-hidden break-inside-avoid">
      <div className="flex flex-wrap items-start justify-between gap-2 px-5 pt-4">
        <div>
          <h3 className="text-sm font-bold text-ink">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-ink/50">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-3">
          <div className={mode === "grouped" && series.length > 1 ? "hidden" : "text-right"}>
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink/40">{mode === "stacked" && series.length > 1 ? "Total" : "Period total"}</p>
            <p className="text-lg font-extrabold leading-tight tabular-nums text-ink">{series.length > 1 && mode === "grouped" ? "" : `${nf(grand, decimals)}${unit}`}</p>
          </div>
          <button type="button" onClick={() => setAsTable((v) => !v)} className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold print:hidden ${asTable ? "border-brand bg-brand/10 text-brand" : "border-line text-ink/55 hover:text-ink"}`} aria-pressed={asTable}>
            <Table2 className="h-3.5 w-3.5" aria-hidden /> Table
          </button>
        </div>
      </div>

      {series.length > 1 || mode === "grouped" ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-5 pt-2 text-xs text-ink/65">
          {series.map((s, i) => (
            <span key={s.name} className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px]" style={{ background: s.color }} />{s.name}<b className="font-bold tabular-nums text-ink">{nf(seriesTotals[i], decimals)}{unit}</b></span>
          ))}
        </div>
      ) : null}

      {grand <= 0 ? (
        <p className="px-5 py-14 text-center text-sm text-ink/45">{emptyText}</p>
      ) : asTable ? (
        <div className="max-h-72 overflow-auto px-5 pb-4 pt-3">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink/45"><th className="py-1.5 pr-3">Date</th>{series.map((s) => <th key={s.name} className="py-1.5 pr-3 text-right">{s.name}</th>)}</tr></thead>
            <tbody className="divide-y divide-line/60">
              {buckets.map((b, i) => (
                <tr key={i}><td className="py-1.5 pr-3 text-ink/70">{b.fullLabel}</td>{b.values.map((v, j) => <td key={j} className="py-1.5 pr-3 text-right tabular-nums text-ink">{v > 0 ? nf(v, decimals) : "–"}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative px-3 pb-3 pt-2">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${title}. Total ${nf(grand, decimals)}${unit}.`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#c2c2c2" : "#e7e7e7"} strokeWidth={t === 0 ? 1.25 : 1} />
                <text x={PL - 8} y={y(t) + 3.5} textAnchor="end" fontSize="10.5" fill="#666666" className="tabular-nums">{compact(t)}</text>
              </g>
            ))}
            {buckets.map((b, i) => {
              const cx = PL + band * i + band / 2;
              const active = hover === i;
              let acc = 0;
              return (
                <g key={i}>
                  {active && <rect x={PL + band * i} y={PT} width={band} height={plotH} fill="#191919" opacity="0.045" rx="4" />}
                  {mode === "stacked" ? (
                    b.values.map((v, si) => {
                      if (v <= 0) return null;
                      const y0 = y(acc), y1 = y(acc + v);
                      acc += v;
                      const h = Math.max(y0 - y1 - (si > 0 ? 2 : 0), 1.5);
                      return <rect key={si} x={cx - barW / 2} y={y1} width={barW} height={h} fill={series[si].color} rx="3" opacity={hover === null || active ? 1 : 0.55} />;
                    })
                  ) : (
                    b.values.map((v, si) => {
                      const w = barW / b.values.length;
                      const x = cx - barW / 2 + si * w;
                      return v > 0 ? <rect key={si} x={x + 1} y={y(v)} width={Math.max(w - 2, 2)} height={y(0) - y(v)} fill={series[si].color} rx="2.5" opacity={hover === null || active ? 1 : 0.55} /> : null;
                    })
                  )}
                  {showTotals && totals[i] > 0 && <text x={cx} y={y(totals[i]) - 5} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#191919" className="tabular-nums">{compact(totals[i])}</text>}
                  {i % labelEvery === 0 && <text x={cx} y={H - 9} textAnchor="middle" fontSize="10.5" fill="#666666">{b.label}</text>}
                  <rect x={PL + band * i} y={PT} width={band} height={plotH + PB} fill="transparent" tabIndex={0} role="img" aria-label={`${b.fullLabel}: ${series.map((s, si) => `${s.name} ${nf(b.values[si] ?? 0, decimals)}${unit}`).join(", ")}`}
                    onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
                </g>
              );
            })}
          </svg>
          {hb && hover !== null && (
            <div className="pointer-events-none absolute top-2 z-10 w-max min-w-[150px] max-w-[220px] rounded-xl border border-line bg-white px-3 py-2 text-xs shadow-soft"
              style={{ left: `clamp(8px, calc(${((PL + band * hover + band / 2) / W) * 100}% - 75px), calc(100% - 228px))` }}>
              <p className="mb-1 font-bold text-ink">{hb.fullLabel}</p>
              {series.map((s, si) => (
                <p key={s.name} className="flex items-center justify-between gap-4 py-0.5">
                  <span className="flex items-center gap-1.5 text-ink/60"><i className="h-[3px] w-3 rounded" style={{ background: s.color }} />{s.name}</span>
                  <b className="tabular-nums text-ink">{nf(hb.values[si] ?? 0, decimals)}{unit}</b>
                </p>
              ))}
              {mode === "stacked" && series.length > 1 && <p className="mt-1 flex justify-between border-t border-line pt-1 font-bold text-ink"><span>Total</span><span className="tabular-nums">{nf(totals[hover], decimals)}{unit}</span></p>}
            </div>
          )}
        </div>
      )}
      {footer && <p className="border-t border-line px-5 py-2 text-[11px] text-ink/45">{footer}</p>}
    </section>
  );
}

// Groups dated rows into daily buckets (<= 31 days) or weekly buckets, ready for BarChart.
export function bucketize(
  rows: Array<{ date: string; v: number[] }>, startDate: string, endDate: string, seriesCount: number
): ChartBucket[] {
  const t0 = new Date(`${startDate}T00:00:00Z`).getTime();
  const t1 = new Date(`${endDate}T00:00:00Z`).getTime();
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 < t0) return [];
  const totalDays = Math.round((t1 - t0) / 86400000) + 1;
  const step = totalDays > 31 ? 7 : 1;
  const fmtDay = (ms: number, long: boolean) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(long ? { year: "numeric" } : {}), timeZone: "UTC" });
  const out: ChartBucket[] = [];
  for (let off = 0; off < totalDays; off += step) {
    const from = t0 + off * 86400000;
    const last = Math.min(from + (step - 1) * 86400000, t1);
    const values = Array.from({ length: seriesCount }, () => 0);
    for (const r of rows) {
      const t = new Date(`${r.date.slice(0, 10)}T00:00:00Z`).getTime();
      if (t >= from && t <= last) r.v.forEach((v, i) => { values[i] += v; });
    }
    out.push({
      label: step === 1 && totalDays <= 10 ? new Date(from).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" }) : fmtDay(from, false),
      fullLabel: step === 1 ? fmtDay(from, true) : `${fmtDay(from, false)} – ${fmtDay(last, true)}`,
      values
    });
  }
  return out;
}

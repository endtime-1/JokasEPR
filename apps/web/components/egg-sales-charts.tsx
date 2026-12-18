"use client";

// Egg-sales graphics: a 30-egg tray, a stock "bridge" (waterfall) and a line chart with hover values.

import { useState } from "react";
import { nf } from "./dash-kit";

export const EGG_COLORS = { sold: "#257de0", store: "#c98500", lost: "#d64545", moving: "#6a4ce2", in: "#008a17", total: "#52525b" } as const;

// ─── One tray of 30 eggs: where every 30 eggs that were available ended up ──────────────────────

export function EggTray({ parts }: { parts: Array<{ label: string; value: number; color: string }> }) {
  const shown = parts.filter((p) => p.value > 0);
  const total = shown.reduce((s, p) => s + p.value, 0);
  if (total <= 0) return <p className="py-10 text-center text-sm text-ink/45">No eggs in this period yet.</p>;

  // Share out the 30 eggs by largest remainder, so they always add to exactly 30.
  const raw = shown.map((p) => (p.value / total) * 30);
  const counts = raw.map(Math.floor);
  const spare = 30 - counts.reduce((s, c) => s + c, 0);
  raw.map((r, i) => ({ i, rest: r - Math.floor(r) })).sort((a, b) => b.rest - a.rest).slice(0, spare).forEach(({ i }) => { counts[i] += 1; });
  // A small but real part still gets one egg (taken from the largest), so it can be seen.
  counts.forEach((n, i) => { if (n === 0) { counts[counts.indexOf(Math.max(...counts))] -= 1; counts[i] = 1; } });
  const eggs = shown.flatMap((p, i) => Array.from({ length: counts[i] }, () => p.color));

  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox="0 0 240 210" className="w-[240px] max-w-full" role="img" aria-label={shown.map((p) => `${p.label} ${nf((p.value / total) * 100)} percent`).join(", ")}>
        <rect x="2" y="2" width="236" height="206" rx="16" fill="#f4ead8" stroke="#e3d3b3" strokeWidth="2" />
        {eggs.map((color, i) => {
          const cx = 28 + (i % 6) * 37, cy = 27 + Math.floor(i / 6) * 39;
          return (
            <g key={i}>
              <ellipse cx={cx} cy={cy + 5} rx="15" ry="14" fill="#e6d5b2" />
              <path d={`M ${cx} ${cy - 16} C ${cx + 10} ${cy - 16}, ${cx + 14} ${cy - 1}, ${cx + 14} ${cy + 4} C ${cx + 14} ${cy + 13}, ${cx + 7} ${cy + 17}, ${cx} ${cy + 17} C ${cx - 7} ${cy + 17}, ${cx - 14} ${cy + 13}, ${cx - 14} ${cy + 4} C ${cx - 14} ${cy - 1}, ${cx - 10} ${cy - 16}, ${cx} ${cy - 16} Z`} fill={color} />
              <ellipse cx={cx - 5} cy={cy - 5} rx="3.2" ry="5" fill="#fff" opacity="0.35" />
            </g>
          );
        })}
      </svg>
      <ul className="min-w-[220px] flex-1 space-y-2.5" aria-label="Legend">
        {shown.map((p) => (
          <li key={p.label} className="flex items-baseline justify-between gap-3 border-b border-line/60 pb-2 text-sm">
            <span className="flex items-center gap-2 text-ink/75"><i className="h-3 w-3 rounded-full" style={{ background: p.color }} />{p.label}</span>
            <span className="text-right"><b className="tabular-nums text-ink">{nf(p.value, 1)} crates</b><span className="ml-2 inline-block min-w-[48px] text-xs text-ink/45">{(p.value / total) * 100 < 1 ? "<1%" : `${nf((p.value / total) * 100)}%`}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Stock bridge: opening stock, each thing that added or took away, closing stock ─────────────

export type Step = { label: string; value: number; kind: "total" | "in" | "out" | "sold" | "moving" };

export function Waterfall({ steps }: { steps: Step[] }) {
  const W = 700, H = 280, PT = 26, PB = 46, PX = 8;
  let run = 0;
  const bars = steps.map((s) => {
    const from = s.kind === "total" ? 0 : run;
    const to = s.kind === "total" ? s.value : run + s.value;
    run = to;
    return { ...s, from, to };
  });
  const hi = Math.max(...bars.flatMap((b) => [b.from, b.to]), 1);
  const lo = Math.min(...bars.flatMap((b) => [b.from, b.to]), 0);
  const y = (v: number) => PT + ((hi - v) / (hi - lo)) * (H - PT - PB);
  const band = (W - PX * 2) / bars.length;
  const bw = Math.min(band * 0.62, 62);
  const color = { total: EGG_COLORS.total, in: EGG_COLORS.in, out: EGG_COLORS.lost, sold: EGG_COLORS.sold, moving: EGG_COLORS.moving };

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={steps.map((s) => `${s.label} ${nf(s.value, 1)} crates`).join(", ")}>
      <line x1={PX} x2={W - PX} y1={y(0)} y2={y(0)} stroke="#c2c2c2" />
      {bars.map((b, i) => {
        const x = PX + band * i + (band - bw) / 2;
        const top = y(Math.max(b.from, b.to));
        const height = Math.max(Math.abs(y(b.from) - y(b.to)), 2);
        const words = b.label.split(" ");
        const half = Math.ceil(words.length / 2);
        return (
          <g key={b.label}>
            <rect x={x} y={top} width={bw} height={height} rx="4" fill={color[b.kind]} />
            {i < bars.length - 1 && <line x1={x + bw} x2={x + band} y1={y(b.to)} y2={y(b.to)} stroke="#8c8c8c" strokeDasharray="3 3" />}
            <text x={x + bw / 2} y={top - 6} textAnchor="middle" fontSize="11.5" fontWeight="700" fill="#191919">{b.kind === "total" ? "" : b.value > 0 ? "+" : "−"}{nf(Math.abs(b.value), Math.abs(b.value) < 100 ? 1 : 0)}</text>
            <text x={x + bw / 2} y={H - 28} textAnchor="middle" fontSize="11" fill="#555">{words.slice(0, half).join(" ")}</text>
            <text x={x + bw / 2} y={H - 14} textAnchor="middle" fontSize="11" fill="#555">{words.slice(half).join(" ")}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ─── One line over time, with the value under the pointer ───────────────────────────────────────

export function LineChart({ points, color, unit = "", decimals = 0, fromZero = true }: { points: Array<{ label: string; value: number }>; color: string; unit?: string; decimals?: number; fromZero?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length === 0) return <p className="py-14 text-center text-sm text-ink/45">Nothing recorded in this period.</p>;

  const W = 640, H = 220, PL = 52, PR = 12, PT = 14, PB = 26;
  const values = points.map((p) => p.value);
  let lo = fromZero ? Math.min(0, ...values) : Math.min(...values);
  let hi = Math.max(...values);
  if (hi === lo) { hi += 1; lo -= fromZero ? 0 : 1; }
  const pad = (hi - lo) * 0.08;
  hi += pad;
  if (!fromZero) lo -= pad;
  const x = (i: number) => PL + (points.length === 1 ? (W - PL - PR) / 2 : (i / (points.length - 1)) * (W - PL - PR));
  const y = (v: number) => PT + ((hi - v) / (hi - lo)) * (H - PT - PB);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.value)}`).join(" ");
  const at = hover === null ? null : points[hover];
  const every = Math.max(1, Math.ceil(points.length / 6));

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`From ${nf(values[0], decimals)}${unit} to ${nf(values[values.length - 1], decimals)}${unit}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          setHover(Math.max(0, Math.min(points.length - 1, Math.round(((px - PL) / (W - PL - PR)) * (points.length - 1)))));
        }}>
        {[0, 0.5, 1].map((t) => {
          const v = lo + (hi - lo) * t;
          return (
            <g key={t}>
              <line x1={PL} x2={W - PR} y1={y(v)} y2={y(v)} stroke="#e7e7e7" />
              <text x={PL - 8} y={y(v) + 3.5} textAnchor="end" fontSize="10.5" fill="#666">{nf(v, decimals)}</text>
            </g>
          );
        })}
        {fromZero && <path d={`${line} L${x(points.length - 1)},${y(lo)} L${x(0)},${y(lo)} Z`} fill={color} opacity="0.12" />}
        <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
        {points.length <= 14 && points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.value)} r="4" fill={color} stroke="#fff" strokeWidth="2" />)}
        {points.map((p, i) => (i % every === 0 ? <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="10.5" fill="#666">{p.label}</text> : null))}
        {hover !== null && at && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={PT} y2={H - PB} stroke="#191919" opacity="0.2" />
            <circle cx={x(hover)} cy={y(at.value)} r="4.5" fill={color} stroke="#fff" strokeWidth="2" />
          </g>
        )}
      </svg>
      {at && (
        <p className="pointer-events-none absolute right-3 top-0 rounded-lg border border-line bg-white px-2.5 py-1 text-xs shadow-soft">
          <span className="text-ink/55">{at.label}</span> <b className="tabular-nums text-ink">{nf(at.value, decimals)}{unit}</b>
        </p>
      )}
    </div>
  );
}

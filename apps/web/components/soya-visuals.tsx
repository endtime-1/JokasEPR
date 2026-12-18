import { ReactNode } from "react";
import { SOYA_COLORS } from "./soya-charts";
import { currencyCode } from "../lib/money";

// Self-explaining pictures for the soya dashboard and report: a flow diagram (the journey of the beans),
// an oil-yield dial, picture counts (bags and drums) and a progress ring. Plain words, big numbers.
// 1 bag = 50 kg. 1 litre of oil = 1 kg.

export const BAG_KG = 50;
const nf = (n: number, d = 0) => Number(n).toLocaleString("en-GH", { minimumFractionDigits: d, maximumFractionDigits: d });
const bagsOf = (kg: number) => nf(kg / BAG_KG, 1);

const INK = "#191919";
const INK2 = "#666666";

// ─── Flow diagram ─────────────────────────────────────────────────────────────

export type FlowInput = {
  processedKg: number; oilL: number; cakeKg: number; wasteKg: number;
  oil: { soldL: number; soldAmount: number; toFeedRoomL: number; toOtherStoresL: number };
  cake: { soldKg: number; soldAmount: number; toFeedRoomKg: number; toOtherStoresKg: number };
};

type Slice = { key: string; label: string; value: number; sub: string; color: string; tint: string };

const ribbon = (x1: number, ya: number, yb: number, x2: number, yc: number, yd: number) => {
  const mx = (x1 + x2) / 2;
  return `M${x1},${ya} C${mx},${ya} ${mx},${yc} ${x2},${yc} L${x2},${yd} C${mx},${yd} ${mx},${yb} ${x1},${yb} Z`;
};

export function FlowDiagram({ data }: { data: FlowInput }) {
  const { processedKg: P, oilL: O, cakeKg: C, wasteKg: W } = data;
  if (P <= 0 || O + C + W <= 0) {
    return <p className="px-5 py-12 text-center text-base text-ink/50">No beans were processed in this period, so there is nothing to draw yet.</p>;
  }
  const loss = Math.max(P - O - C - W, 0);
  const NODE_MIN = 46;
  const s = 250 / P;

  const stage1: Slice[] = [
    { key: "oil", label: "Oil", value: O, sub: `${nf(O, 1)} litres`, color: SOYA_COLORS.oil, tint: "#e6f0fc" },
    { key: "cake", label: "Cake", value: C, sub: `${nf(C)} kg · ${bagsOf(C)} bags`, color: SOYA_COLORS.cake, tint: "#fdece3" },
    { key: "waste", label: "Waste", value: W, sub: `${nf(W)} kg`, color: SOYA_COLORS.waste, tint: "#efefef" },
    { key: "loss", label: "Moisture & dust", value: loss, sub: `${nf(loss)} kg`, color: "#c2c2c2", tint: "#f6f6f6" }
  ].filter((x) => x.value > 0);

  // Source column: one tall block, split in proportion.
  const GAP1 = 14;
  const h1 = stage1.map((x) => Math.max(x.value * s, NODE_MIN));
  const col1Total = h1.reduce((a, b) => a + b, 0) + GAP1 * (stage1.length - 1);
  let y = 0;
  const col1 = stage1.map((x, i) => { const top = y; y += h1[i] + GAP1; return { ...x, top, h: h1[i] }; });

  // Destinations of oil and cake.
  type Dest = { label: string; value: number; sub: string; color: string; tint: string; from: string };
  const oilMoved = data.oil.soldL + data.oil.toFeedRoomL + data.oil.toOtherStoresL;
  const cakeMoved = data.cake.soldKg + data.cake.toFeedRoomKg + data.cake.toOtherStoresKg;
  const oilDests: Dest[] = [
    { label: "Sold to market", value: data.oil.soldL, sub: `${nf(data.oil.soldL, 1)} L · ${currencyCode()} ${nf(data.oil.soldAmount)}` },
    { label: "Sent to feed room", value: data.oil.toFeedRoomL, sub: `${nf(data.oil.toFeedRoomL, 1)} L` },
    { label: "Sent to other stores", value: data.oil.toOtherStoresL, sub: `${nf(data.oil.toOtherStoresL, 1)} L` },
    { label: "Kept in the oil store", value: Math.max(O - oilMoved, 0), sub: `${nf(Math.max(O - oilMoved, 0), 1)} L` }
  ].map((d) => ({ ...d, color: SOYA_COLORS.oil, tint: "#e6f0fc", from: "oil" }));
  const cakeDests: Dest[] = [
    { label: "Sold to market", value: data.cake.soldKg, sub: `${nf(data.cake.soldKg)} kg · ${currencyCode()} ${nf(data.cake.soldAmount)}` },
    { label: "Sent to feed room", value: data.cake.toFeedRoomKg, sub: `${nf(data.cake.toFeedRoomKg)} kg · ${bagsOf(data.cake.toFeedRoomKg)} bags` },
    { label: "Sent to other stores", value: data.cake.toOtherStoresKg, sub: `${nf(data.cake.toOtherStoresKg)} kg` },
    { label: "Kept in the cake store", value: Math.max(C - cakeMoved, 0), sub: `${nf(Math.max(C - cakeMoved, 0))} kg · ${bagsOf(Math.max(C - cakeMoved, 0))} bags` }
  ].map((d) => ({ ...d, color: SOYA_COLORS.cake, tint: "#fdece3", from: "cake" }));

  const groups = [
    { key: "oil", total: O, items: oilDests.filter((d) => d.value > 0.0001) },
    { key: "cake", total: C, items: cakeDests.filter((d) => d.value > 0.0001) }
  ].filter((g) => g.total > 0);

  const GAP2 = 12, GAPG = 30;
  let yy = 0;
  const placed: Array<Dest & { top: number; h: number; srcTop: number; srcBottom: number }> = [];
  for (const g of groups) {
    const node = col1.find((c) => c.key === g.key)!;
    let srcY = node.top;
    for (const d of g.items) {
      const h = Math.max((d.value / g.total) * node.h, NODE_MIN);
      const srcH = (d.value / g.total) * node.h;
      placed.push({ ...d, top: yy, h, srcTop: srcY, srcBottom: srcY + srcH });
      yy += h + GAP2;
      srcY += srcH;
    }
    yy += GAPG - GAP2;
  }
  const col2Total = Math.max(yy - GAPG, 0);

  const X0 = 0, W0 = 190, X1 = 380, W1 = 190, X2 = 760, W2 = 230;
  const VW = 990;
  const body = Math.max(col1Total, col2Total, 120);
  const VH = body + 40;
  const off1 = (body - col1Total) / 2;
  const off2 = (body - col2Total) / 2;
  const col0H = col1.reduce((a, c) => a + c.h, 0);
  const off0 = (body - col0H) / 2;

  let a0 = off0;
  const sources = col1.map((c) => { const top = a0; a0 += c.h; return { ...c, srcTop: top }; });

  return (
    <div className="overflow-x-auto px-3 py-4">
      <svg viewBox={`0 0 ${VW} ${VH}`} className="mx-auto h-auto w-full min-w-[760px]" role="img"
        aria-label={`Journey of the beans: ${nf(P)} kg processed gave ${nf(O, 1)} litres of oil, ${nf(C)} kg of cake and ${nf(W)} kg of waste.`}>
        <g transform="translate(0,34)">
        {/* Beans -> products */}
        {sources.map((c) => (
          <path key={`r1-${c.key}`} d={ribbon(X0 + W0, c.srcTop, c.srcTop + c.h, X1, c.top + off1, c.top + off1 + c.h)} fill={c.color} opacity="0.28" />
        ))}
        {/* Products -> destinations */}
        {placed.map((d, i) => {
          const node = col1.find((c) => c.key === d.from)!;
          return <path key={`r2-${i}`} d={ribbon(X1 + W1, d.srcTop + off1, d.srcBottom + off1, X2, d.top + off2, d.top + off2 + d.h)} fill={d.color} opacity="0.28" data-from={node.key} />;
        })}

        {/* Column 0: the beans */}
        <g>
          <rect x={X0} y={off0} width={W0} height={col0H} rx="12" fill="#f1ecfd" />
          <rect x={X0} y={off0} width="8" height={col0H} rx="4" fill={SOYA_COLORS.delivered} />
          <text x={X0 + 24} y={off0 + col0H / 2 - 22} fontSize="14" fontWeight="700" fill={INK2}>BEANS PUT</text>
          <text x={X0 + 24} y={off0 + col0H / 2 - 5} fontSize="14" fontWeight="700" fill={INK2}>THROUGH PLANT</text>
          <text x={X0 + 24} y={off0 + col0H / 2 + 26} fontSize="26" fontWeight="800" fill={INK}>{nf(P)} kg</text>
          <text x={X0 + 24} y={off0 + col0H / 2 + 48} fontSize="16" fontWeight="600" fill={INK2}>{bagsOf(P)} bags</text>
        </g>

        {/* Column 1: what came out */}
        {col1.map((c) => (
          <g key={`n1-${c.key}`} transform={`translate(${X1},${c.top + off1})`}>
            <rect width={W1} height={c.h} rx="10" fill={c.tint} />
            <rect width="7" height={c.h} rx="3.5" fill={c.color} />
            <text x="22" y={c.h / 2 - 3} fontSize="16" fontWeight="800" fill={INK}>{c.label}</text>
            <text x="22" y={c.h / 2 + 16} fontSize="13.5" fontWeight="600" fill={INK2}>{c.sub}</text>
          </g>
        ))}

        {/* Column 2: where it went */}
        {placed.map((d, i) => (
          <g key={`n2-${i}`} transform={`translate(${X2},${d.top + off2})`}>
            <rect width={W2} height={d.h} rx="10" fill={d.tint} />
            <rect width="7" height={d.h} rx="3.5" fill={d.color} />
            <text x="22" y={d.h / 2 - 3} fontSize="15" fontWeight="800" fill={INK}>{d.label}</text>
            <text x="22" y={d.h / 2 + 16} fontSize="13" fontWeight="600" fill={INK2}>{d.sub}</text>
          </g>
        ))}

        </g>
        {/* Column headings, centred over their columns */}
        {([[X0 + W0 / 2, "1 · BEANS IN"], [X1 + W1 / 2, "2 · WHAT CAME OUT"], [X2 + W2 / 2, "3 · WHERE IT WENT"]] as Array<[number, string]>).map(([x, t]) => (
          <text key={t} x={x} y="16" textAnchor="middle" fontSize="13" fontWeight="800" letterSpacing="1.2" fill={INK2}>{t}</text>
        ))}
      </svg>
    </div>
  );
}

// ─── Oil yield dial ───────────────────────────────────────────────────────────

const polar = (cx: number, cy: number, r: number, deg: number) => {
  const rad = (Math.PI * (180 - deg)) / 180; // 0deg = left, 180deg = right
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
};
const arc = (cx: number, cy: number, r: number, from: number, to: number) => {
  const a = polar(cx, cy, r, from), b = polar(cx, cy, r, to);
  return `M${a.x.toFixed(1)},${a.y.toFixed(1)} A${r},${r} 0 ${to - from > 180 ? 1 : 0} 1 ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
};

export function YieldGauge({ actualPct, expectedPct, hasData }: { actualPct: number; expectedPct: number; hasData: boolean }) {
  const MAX = 20; // the dial runs from 0% to 20% oil
  const toDeg = (p: number) => (Math.min(Math.max(p, 0), MAX) / MAX) * 180;
  const cx = 130, cy = 120, r = 92;
  const diff = actualPct - expectedPct;
  const state = !hasData ? "none" : diff >= -0.6 ? "good" : diff >= -2 ? "near" : "low";
  const verdict = {
    none: { text: "Nothing processed yet", cls: "bg-field text-ink/60", color: "#8c8c8c" },
    good: { text: "On target", cls: "bg-emerald-100 text-emerald-800", color: "#0a8a20" },
    near: { text: "A little below target", cls: "bg-amber-100 text-amber-900", color: "#d28e05" },
    low: { text: "Below target", cls: "bg-red-100 text-red-800", color: "#dc3c3d" }
  }[state];
  const tick = polar(cx, cy, r + 10, toDeg(expectedPct));
  const tickIn = polar(cx, cy, r - 16, toDeg(expectedPct));
  const label = polar(cx, cy, r + 26, toDeg(expectedPct));
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 260 150" className="h-auto w-full max-w-[300px]" role="img" aria-label={`Oil yield ${nf(actualPct, 1)} percent against a target of ${expectedPct} percent. ${verdict.text}.`}>
        <path d={arc(cx, cy, r, 0, 180)} fill="none" stroke="#ececec" strokeWidth="20" strokeLinecap="round" />
        {hasData && actualPct > 0 && <path d={arc(cx, cy, r, 0, Math.max(toDeg(actualPct), 2))} fill="none" stroke={verdict.color} strokeWidth="20" strokeLinecap="round" />}
        <line x1={tickIn.x} y1={tickIn.y} x2={tick.x} y2={tick.y} stroke={INK} strokeWidth="3" strokeLinecap="round" />
        <text x={label.x} y={label.y - 2} textAnchor="middle" fontSize="11.5" fontWeight="700" fill={INK}>Target {expectedPct}%</text>
        <text x={cx} y={cy - 12} textAnchor="middle" fontSize="34" fontWeight="800" fill={INK}>{hasData ? `${nf(actualPct, 1)}%` : "–"}</text>
        <text x={cx} y={cy + 8} textAnchor="middle" fontSize="12" fill={INK2}>oil from the beans</text>
        <text x={cx - r} y={cy + 24} textAnchor="middle" fontSize="11" fill={INK2}>0%</text>
        <text x={cx + r} y={cy + 24} textAnchor="middle" fontSize="11" fill={INK2}>{MAX}%</text>
      </svg>
      <span className={`mt-1 rounded-full px-3 py-1 text-sm font-bold ${verdict.cls}`}>{verdict.text}</span>
    </div>
  );
}

// ─── Picture counts (bags and drums) ──────────────────────────────────────────

function BagIcon({ color, fill = 1 }: { color: string; fill?: number }) {
  return (
    <svg viewBox="0 0 24 28" width="26" height="30" aria-hidden>
      <path d="M5 6 L8 2 H16 L19 6 L21 9 V24 a2 2 0 0 1 -2 2 H5 a2 2 0 0 1 -2 -2 V9 Z" fill={color} opacity={0.18 + 0.82 * fill} />
      <path d="M8 2 H16 L19 6 H5 Z" fill="#000" opacity="0.14" />
      <path d="M8 12 H16 M8 16 H14" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity="0.9" />
    </svg>
  );
}
function DrumIcon({ color, fill = 1 }: { color: string; fill?: number }) {
  return (
    <svg viewBox="0 0 24 28" width="24" height="30" aria-hidden>
      <rect x="4" y="3" width="16" height="22" rx="3" fill={color} opacity={0.18 + 0.82 * fill} />
      <ellipse cx="12" cy="3.5" rx="8" ry="2.6" fill="#000" opacity="0.14" />
      <path d="M4 10 H20 M4 18 H20" stroke="#fff" strokeWidth="1.5" opacity="0.9" />
    </svg>
  );
}

// Each icon stands for a round number of units, so a big stock still fits on one or two lines.
export function Pictogram({ units, unitName, perIconOptions, color, kind }: { units: number; unitName: string; perIconOptions: number[]; color: string; kind: "bag" | "drum" }) {
  if (units <= 0) return <p className="text-sm text-ink/45">None in store.</p>;
  const perIcon = perIconOptions.find((p) => units / p <= 24) ?? perIconOptions[perIconOptions.length - 1];
  const full = Math.floor(units / perIcon);
  const part = units / perIcon - full;
  const Icon = kind === "bag" ? BagIcon : DrumIcon;
  const icons: ReactNode[] = Array.from({ length: Math.min(full, 48) }, (_, i) => <Icon key={i} color={color} />);
  if (part > 0.05) icons.push(<Icon key="part" color={color} fill={part} />);
  return (
    <div>
      <div className="flex flex-wrap gap-1" role="img" aria-label={`${nf(units, 1)} ${unitName}`}>{icons}</div>
      <p className="mt-1.5 text-xs text-ink/55">Each picture = <b className="text-ink/75">{nf(perIcon)} {unitName}</b></p>
    </div>
  );
}

// ─── Progress ring ────────────────────────────────────────────────────────────

export function Ring({ pct, color, size = 112, children }: { pct: number; color: string; size?: number; children?: ReactNode }) {
  const r = 44, c = 2 * Math.PI * r;
  const v = Math.min(Math.max(pct, 0), 100);
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden>
        <circle cx="50" cy="50" r={r} fill="none" stroke="#ececec" strokeWidth="11" />
        <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="11" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 50 50)" />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  );
}

// ─── Plain-words summary ──────────────────────────────────────────────────────

export function plainSummary(d: {
  periodLabel: string; deliveredKg: number; processedKg: number; oilL: number; expectedOilL: number; cakeKg: number;
  oilSoldL: number; oilToFeedL: number; cakeSoldKg: number; cakeToFeedKg: number; salesAmount: number;
}): string[] {
  const lines: string[] = [];
  const bags = (kg: number) => `${nf(kg / BAG_KG, 1)} bags`;
  if (d.deliveredKg > 0) lines.push(`Beans came in: ${bags(d.deliveredKg)} (${nf(d.deliveredKg)} kg).`);
  else lines.push("No beans were delivered in this period.");
  if (d.processedKg > 0) {
    lines.push(`${bags(d.processedKg)} (${nf(d.processedKg)} kg) were put through the plant.`);
    lines.push(`That gave ${nf(d.oilL, 1)} litres of oil (we expected about ${nf(d.expectedOilL, 1)}) and ${nf(d.cakeKg)} kg of cake, which is ${bags(d.cakeKg)}.`);
  } else lines.push("No beans were processed, so no new oil or cake was made.");
  const parts: string[] = [];
  if (d.oilSoldL > 0 || d.cakeSoldKg > 0) parts.push(`sold ${[d.oilSoldL > 0 ? `${nf(d.oilSoldL, 1)} L of oil` : "", d.cakeSoldKg > 0 ? `${nf(d.cakeSoldKg)} kg of cake` : ""].filter(Boolean).join(" and ")} to the market for ${currencyCode()} ${nf(d.salesAmount)}`);
  if (d.oilToFeedL > 0 || d.cakeToFeedKg > 0) parts.push(`sent ${[d.oilToFeedL > 0 ? `${nf(d.oilToFeedL, 1)} L of oil` : "", d.cakeToFeedKg > 0 ? `${nf(d.cakeToFeedKg)} kg of cake` : ""].filter(Boolean).join(" and ")} to the feed room`);
  if (parts.length) lines.push(`We ${parts.join(" and ")}.`);
  return lines;
}

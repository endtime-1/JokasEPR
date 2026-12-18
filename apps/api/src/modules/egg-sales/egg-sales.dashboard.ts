/**
 * Egg sales dashboard: how eggs moved through the egg stores and what was sold. Pure functions (no database).
 * All quantities are CRATES. Sales figures come from the egg sales; stock figures from the stock movements.
 */

export type DashMovement = {
  warehouseId: string;
  toWarehouseId: string | null;
  type: string;
  qty: number;
  referenceType: string | null;
  referenceId: string | null;
  date: Date;
};
export type DashSale = { id: string; number: string; date: Date; warehouseId: string; buyer: string | null; crates: number; pieces: number; unitPrice: number; amount: number; notes: string | null };
export type DashStore = { id: string; name: string; onHand: number };
export type DashInput = { perCrate: number; today: Date; stores: DashStore[]; movements: DashMovement[]; sales: DashSale[] };

export type Flows = { opening: number; collected: number; bought: number; adjustedUp: number; movedIn: number; sold: number; movedOut: number; writtenOff: number; otherOut: number; closing: number };

const DAY = 86_400_000;
const r2 = (x: number) => Math.round(x * 100) / 100;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const startOf = (d: Date) => new Date(`${iso(d)}T00:00:00.000Z`);
const endOf = (d: Date) => new Date(`${iso(d)}T23:59:59.999Z`);

type Bucket = keyof Omit<Flows, "opening" | "closing">;

// Which line of the stock story a movement belongs to, and whether it adds to or takes from that line.
export function classify(m: DashMovement): { key: Bucket; line: 1 | -1; stock: 1 | -1 } {
  switch (m.type) {
    case "PRODUCTION_OUTPUT": return { key: "collected", line: 1, stock: 1 };
    case "PURCHASE_RECEIPT":
    case "OPENING_BALANCE": return { key: "bought", line: 1, stock: 1 };
    case "ADJUSTMENT_IN": return { key: "adjustedUp", line: 1, stock: 1 };
    case "SALE_DISPATCH": return { key: "sold", line: 1, stock: -1 };
    case "RETURN_IN": return m.referenceType === "EggSale" ? { key: "sold", line: -1, stock: 1 } : { key: "adjustedUp", line: 1, stock: 1 };
    case "TRANSFER": return m.toWarehouseId === m.warehouseId ? { key: "movedIn", line: 1, stock: 1 } : { key: "movedOut", line: 1, stock: -1 };
    case "WASTE": return { key: "writtenOff", line: 1, stock: -1 };
    case "ADJUSTMENT_OUT":
      // A corrected or deleted production record takes back what it had credited.
      return m.referenceType === "EggProductionRecord" ? { key: "collected", line: -1, stock: -1 } : { key: "writtenOff", line: 1, stock: -1 };
    default: return { key: "otherOut", line: 1, stock: -1 };
  }
}

const emptyFlows = (): Flows => ({ opening: 0, collected: 0, bought: 0, adjustedUp: 0, movedIn: 0, sold: 0, movedOut: 0, writtenOff: 0, otherOut: 0, closing: 0 });
const roundFlows = (f: Flows): Flows => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, r2(v)])) as Flows;

function flowsFor(movements: DashMovement[], from: Date | null, to: Date): Flows {
  const f = emptyFlows();
  for (const m of movements) {
    if (m.date > to) continue;
    const c = classify(m);
    if (from && m.date < from) f.opening += c.stock * m.qty;
    else f[c.key] += c.line * m.qty;
    f.closing += c.stock * m.qty;
  }
  return roundFlows(f);
}

function totalsOf(sales: DashSale[]) {
  const crates = sales.reduce((s, x) => s + x.crates, 0);
  const revenue = sales.reduce((s, x) => s + x.amount, 0);
  const prices = sales.map((s) => s.unitPrice).filter((p) => p > 0);
  const named = new Set(sales.map((s) => (s.buyer ?? "").trim().toLowerCase()).filter(Boolean));
  return {
    count: sales.length,
    crates: r2(crates),
    pieces: sales.reduce((s, x) => s + x.pieces, 0),
    revenue: r2(revenue),
    avgPrice: crates > 0 ? r2(revenue / crates) : null,
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
    buyers: named.size
  };
}

export function buildEggDashboard(input: DashInput, opts: { from?: Date | null; to?: Date | null } = {}) {
  const from = opts.from ? startOf(opts.from) : null;
  const to = endOf(opts.to ?? input.today);
  const upToNow = to >= endOf(input.today);
  const inRange = (d: Date) => (!from || d >= from) && d <= to;

  const sales = input.sales.filter((s) => inRange(s.date)).sort((a, b) => b.date.getTime() - a.date.getTime() || b.number.localeCompare(a.number));
  const total = totalsOf(sales);

  // The same number of days just before the chosen period, for "up or down" comparisons.
  let previous: ReturnType<typeof totalsOf> | null = null;
  if (from) {
    const span = to.getTime() - from.getTime() + 1;
    const pFrom = new Date(from.getTime() - span), pTo = new Date(from.getTime() - 1);
    previous = totalsOf(input.sales.filter((s) => s.date >= pFrom && s.date <= pTo));
  }

  const flows = flowsFor(input.movements, from, to);
  const onHandNow = r2(input.stores.reduce((s, w) => s + w.onHand, 0));
  const movementsNow = r2(input.movements.reduce((s, m) => s + classify(m).stock * m.qty, 0));

  const stores = input.stores.map((w) => {
    const mine = input.movements.filter((m) => m.warehouseId === w.id);
    const own = sales.filter((s) => s.warehouseId === w.id);
    return { id: w.id, name: w.name, onHand: r2(w.onHand), flows: flowsFor(mine, from, to), sales: own.length, revenue: r2(own.reduce((s, x) => s + x.amount, 0)) };
  }).sort((a, b) => b.onHand - a.onHand || a.name.localeCompare(b.name));

  // Day by day: what came in, what went out, what was sold, and the stock left at the end of the day.
  const dates = [...input.movements.map((m) => m.date), ...input.sales.map((s) => s.date)];
  const first = from ?? (dates.length ? startOf(new Date(Math.min(...dates.map((d) => d.getTime())))) : startOf(to));
  const days = new Map<string, { date: string; sold: number; revenue: number; in: number; out: number; stock: number }>();
  for (let t = first.getTime(); t <= to.getTime() && days.size < 3660; t += DAY) {
    const date = iso(new Date(t));
    days.set(date, { date, sold: 0, revenue: 0, in: 0, out: 0, stock: 0 });
  }
  for (const m of input.movements) {
    const d = days.get(iso(m.date));
    if (!d) continue;
    const c = classify(m);
    // Moves between our own stores are neither new eggs nor eggs leaving.
    if (m.type === "TRANSFER") continue;
    if (c.stock > 0) d.in += m.qty; else d.out += m.qty;
  }
  for (const s of sales) {
    const d = days.get(iso(s.date));
    if (d) { d.sold += s.crates; d.revenue += s.amount; }
  }
  let running = input.movements.filter((m) => m.date < first).reduce((s, m) => s + classify(m).stock * m.qty, 0);
  const net = new Map<string, number>();
  for (const m of input.movements) net.set(iso(m.date), (net.get(iso(m.date)) ?? 0) + classify(m).stock * m.qty);
  const daily = [...days.values()].map((d) => {
    running += net.get(d.date) ?? 0;
    return { date: d.date, sold: r2(d.sold), revenue: r2(d.revenue), in: r2(d.in), out: r2(d.out), stock: r2(running) };
  });

  const buyerMap = new Map<string, { name: string; sales: number; crates: number; revenue: number; lastDate: string }>();
  for (const s of sales) {
    const name = (s.buyer ?? "").trim();
    const key = name.toLowerCase();
    const b = buyerMap.get(key) ?? { name: name || "Walk-in / no name", sales: 0, crates: 0, revenue: 0, lastDate: iso(s.date) };
    b.sales += 1; b.crates += s.crates; b.revenue += s.amount;
    if (iso(s.date) > b.lastDate) b.lastDate = iso(s.date);
    buyerMap.set(key, b);
  }
  const buyers = [...buyerMap.values()]
    .map((b) => ({ ...b, crates: r2(b.crates), revenue: r2(b.revenue), avgPrice: b.crates > 0 ? r2(b.revenue / b.crates) : 0 }))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 50);

  const priceMap = new Map<number, { price: number; crates: number; sales: number }>();
  for (const s of sales) {
    const price = r2(s.unitPrice);
    const p = priceMap.get(price) ?? { price, crates: 0, sales: 0 };
    p.crates += s.crates; p.sales += 1;
    priceMap.set(price, p);
  }
  const prices = [...priceMap.values()].map((p) => ({ ...p, crates: r2(p.crates) })).sort((a, b) => b.crates - a.crates).slice(0, 8).sort((a, b) => a.price - b.price);

  const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((day) => ({ day, crates: 0, revenue: 0, sales: 0 }));
  for (const s of sales) {
    const w = weekdays[(s.date.getUTCDay() + 6) % 7];
    w.crates += s.crates; w.revenue += s.amount; w.sales += 1;
  }
  for (const w of weekdays) { w.crates = r2(w.crates); w.revenue = r2(w.revenue); }

  // Days the present stock would last at the pace of the last 30 days of sales.
  const recentFrom = new Date(endOf(input.today).getTime() - 30 * DAY);
  const recent = input.sales.filter((s) => s.date > recentFrom).reduce((s, x) => s + x.crates, 0);
  const daysOfCover = recent > 0 ? Math.round(onHandNow / (recent / 30)) : null;

  const dispatched = new Set(input.movements.filter((m) => m.type === "SALE_DISPATCH" && m.referenceType === "EggSale").map((m) => m.referenceId));
  const withoutStockOut = sales.filter((s) => !dispatched.has(s.id)).length;

  const names = new Map(input.stores.map((w) => [w.id, w.name]));
  return {
    perCrate: input.perCrate,
    period: { from: from ? iso(from) : null, to: iso(to), firstDate: iso(first), upToNow },
    totals: total,
    previous,
    stock: {
      onHand: onHandNow,
      value: total.avgPrice === null ? null : r2(onHandNow * total.avgPrice),
      daysOfCover,
      last30Sold: r2(recent),
      agrees: Math.abs(onHandNow - movementsNow) < 0.05,
      movementsSay: movementsNow
    },
    flows,
    stores,
    daily,
    buyers,
    prices,
    weekdays,
    withoutStockOut,
    register: sales.slice(0, 1000).map((s) => ({ id: s.id, saleNumber: s.number, saleDate: s.date.toISOString(), warehouseName: names.get(s.warehouseId) ?? "", buyerName: s.buyer, crates: r2(s.crates), pieces: s.pieces, unitPrice: r2(s.unitPrice), amount: r2(s.amount), notes: s.notes })),
    registerTotal: sales.length
  };
}

export type EggDashboard = ReturnType<typeof buildEggDashboard>;

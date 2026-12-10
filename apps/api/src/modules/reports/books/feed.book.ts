import { Cell, Finding, Period, Sheet, bags, changeText, col, daysBetween, percent, previousPeriod, round } from "./book.types";

export type MillBatch = { id: string; number: string; date: string; site: string; product: string; kg: number; wasteKg: number; status: string; cost: number | null };
export type UsageRow = { batchId: string; material: string; kg: number; wasteKg: number; unitCost: number };
export type TransferRow = { date: string; product: string; farm: string; kg: number; status: string };
export type SaleRow = { date: string; product: string; customer: string; kg: number; value: number };
export type StockRow = { product: string; site: string; kg: number };
export type FeedData = {
  // Batches for the period AND the same length of time before it.
  batches: MillBatch[];
  usage: UsageRow[];
  transfers: TransferRow[];
  sales: SaleRow[];
  stock: StockRow[];
};

const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
const group = <T,>(rows: T[], key: (row: T) => string) => {
  const map = new Map<string, T[]>();
  for (const row of rows) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
};

export function buildFeedSheets(data: FeedData, period: Period, withMoney: boolean): Sheet[] {
  const before = previousPeriod(period);
  const within = (p: Period) => (d: string) => d >= p.from && d <= p.to;
  const batches = data.batches.filter((b) => within(period)(b.date)).sort((a, b) => a.date.localeCompare(b.date));
  const earlier = data.batches.filter((b) => within(before)(b.date));
  const ids = new Set(batches.map((b) => b.id));
  const usage = data.usage.filter((u) => ids.has(u.batchId));
  const transfers = data.transfers.filter((t) => within(period)(t.date)).sort((a, b) => a.date.localeCompare(b.date));
  const sales = data.sales.filter((s) => within(period)(s.date)).sort((a, b) => a.date.localeCompare(b.date));

  const produced = sum(batches, (b) => b.kg);
  const wasted = sum(batches, (b) => b.wasteKg);
  const wastePct = percent(wasted, produced + wasted);
  const usedKg = sum(usage, (u) => u.kg);
  const usedCost = sum(usage, (u) => u.kg * u.unitCost);

  const findings: Finding[] = [];
  findings.push({ level: "INFO", title: "Production against the period before", detail: changeText(bags(produced), bags(sum(earlier, (b) => b.kg)), "bags") });
  findings.push((wastePct ?? 0) > 2
    ? { level: "WATCH", title: "Wastage is high", detail: `${round(wasted)} kg wasted, ${wastePct}% of what went through the mill.` }
    : { level: "OK", title: "Wastage is low", detail: `${round(wasted)} kg wasted${wastePct === null ? "." : ` (${wastePct}%).`}` });
  const empty = batches.filter((b) => b.kg <= 0);
  findings.push(empty.length
    ? { level: "WATCH", title: "Batches with no quantity produced", detail: empty.map((b) => b.number).join(", ") + ". Either they are not finished or the output was not entered." }
    : { level: "OK", title: "Every batch has an output", detail: `${batches.length} batch(es) in these dates.` });
  const noUsage = batches.filter((b) => b.kg > 0 && !usage.some((u) => u.batchId === b.id));
  if (noUsage.length) findings.push({ level: "WATCH", title: "Batches with no raw materials recorded", detail: noUsage.map((b) => b.number).join(", ") + ". Raw material stock and cost will be wrong for these." });
  const out = sum(transfers, (t) => t.kg) + sum(sales, (s) => s.kg);
  findings.push({ level: "INFO", title: "Where the feed went", detail: `${bags(sum(transfers, (t) => t.kg))} bags sent to farms and ${bags(sum(sales, (s) => s.kg))} bags sold, against ${bags(produced)} bags produced.` });
  if (out > produced * 1.1 && out > 0) findings.push({ level: "INFO", title: "More feed went out than was produced", detail: "The difference came from stock made before these dates." });

  const money = (label: string, total = true) => (withMoney ? [col(label, "money", total)] : []);
  const when = new Map(batches.map((b) => [b.id, b]));
  const headline: Cell[][] = [
    ["Feed produced", bags(produced), "bags (50 kg)"],
    ["Feed produced", round(produced), "kg"],
    ["Batches", batches.length, "batches"],
    ["Wasted", round(wasted), "kg"],
    ["Raw materials used", round(usedKg), "kg"],
    ...(withMoney ? [["Raw material cost", round(usedCost, 2), "GHS"], ["Raw material cost for each bag produced", produced > 0 ? round(usedCost / (produced / 50), 2) : null, "GHS"], ["Feed sales", round(sum(sales, (s) => s.value), 2), "GHS"]] as Cell[][] : []),
    ["Finished feed in stock now", bags(sum(data.stock, (s) => s.kg)), "bags (50 kg)"],
  ];

  return [
    { key: "summary", name: "Summary", title: "Feed mill summary", findings, tables: [{ title: "The headline", columns: [col(""), col("Figure", "num"), col("Unit")], rows: headline }] },
    {
      key: "days", name: "By day", title: "Day by day",
      tables: [{
        columns: [col("Date"), col("Batches", "int", true), col("Bags produced", "num", true), col("Kg produced", "num", true), col("Kg wasted", "num", true), col("Bags to farms", "num", true), col("Bags sold", "num", true)],
        rows: daysBetween(period.from, period.to).map((d) => {
          const day = batches.filter((b) => b.date === d);
          return [d, day.length, bags(sum(day, (b) => b.kg)), round(sum(day, (b) => b.kg)), round(sum(day, (b) => b.wasteKg)), bags(sum(transfers.filter((t) => t.date === d), (t) => t.kg)), bags(sum(sales.filter((s) => s.date === d), (s) => s.kg))];
        }),
      }],
    },
    {
      key: "products", name: "By product", title: "Feed type by feed type",
      tables: [{
        columns: [col("Feed"), col("Batches", "int", true), col("Bags produced", "num", true), col("Kg produced", "num", true), col("Kg wasted", "num", true), col("Share of production", "pct")],
        rows: group(batches, (b) => b.product).map(([product, rows]) => [product, rows.length, bags(sum(rows, (b) => b.kg)), round(sum(rows, (b) => b.kg)), round(sum(rows, (b) => b.wasteKg)), percent(sum(rows, (b) => b.kg), produced)]),
      }],
    },
    {
      key: "batches", name: "Batches", title: "Every production batch",
      tables: [{
        columns: [col("Date"), col("Batch"), col("Site"), col("Feed"), col("Bags", "num", true), col("Kg", "num", true), col("Wasted kg", "num", true), col("Status"), ...money("Total cost (GHS)")],
        rows: batches.map((b) => [b.date, b.number, b.site, b.product, bags(b.kg), b.kg, b.wasteKg, b.status, ...(withMoney ? [b.cost] : [])]),
      }],
    },
    {
      key: "materials", name: "Raw materials", title: "Raw materials used",
      tables: [
        { title: "By material", columns: [col("Material"), col("Kg used", "num", true), col("Kg wasted", "num", true), ...money("Cost (GHS)")], rows: group(usage, (u) => u.material).map(([material, rows]) => [material, round(sum(rows, (u) => u.kg)), round(sum(rows, (u) => u.wasteKg)), ...(withMoney ? [round(sum(rows, (u) => u.kg * u.unitCost), 2)] : [])]) },
        { title: "By batch", columns: [col("Date"), col("Batch"), col("Material"), col("Kg used", "num", true), col("Kg wasted", "num", true), ...money("Cost (GHS)")], rows: usage.map((u): Cell[] => [when.get(u.batchId)?.date ?? "", when.get(u.batchId)?.number ?? "", u.material, u.kg, u.wasteKg, ...(withMoney ? [round(u.kg * u.unitCost, 2)] : [])]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))) },
      ],
    },
    {
      key: "out", name: "Sent and sold", title: "Feed sent to farms and sold",
      tables: [
        { title: "Sent to farms", columns: [col("Date"), col("Feed"), col("Farm"), col("Bags", "num", true), col("Kg", "num", true), col("Status")], rows: transfers.map((t) => [t.date, t.product, t.farm, bags(t.kg), t.kg, t.status]) },
        { title: "Sold from the mill", columns: [col("Date"), col("Feed"), col("Customer"), col("Bags", "num", true), col("Kg", "num", true), ...money("Value (GHS)")], rows: sales.map((s) => [s.date, s.product, s.customer, bags(s.kg), s.kg, ...(withMoney ? [s.value] : [])]) },
      ],
    },
    { key: "stock", name: "Stock now", title: "Finished feed in stock today", tables: [{ columns: [col("Feed"), col("Site"), col("Bags", "num", true), col("Kg", "num", true)], rows: data.stock.map((s) => [s.product, s.site, bags(s.kg), round(s.kg)]) }] },
    {
      key: "notes", name: "Notes", title: "How the figures are worked out",
      tables: [{ columns: [col("Figure"), col("How it is worked out")], rows: [
        ["Bags", "Kilograms divided by 50."],
        ["Produced", "Quantity produced on batches dated inside the period."],
        ["Wastage %", "Wasted kg divided by produced plus wasted kg."],
        ["Stock now", "Finished feed in the mill's stock today, whatever the dates chosen."],
        ["Period before", `The same number of days just before: ${before.from} to ${before.to}.`],
      ] }],
    },
  ];
}

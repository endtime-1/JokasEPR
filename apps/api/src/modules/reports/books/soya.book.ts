import { Cell, Finding, Period, Sheet, bags, changeText, col, daysBetween, percent, previousPeriod, round } from "./book.types";

export type SoyaBatch = { id: string; number: string; date: string; site: string; status: string; beansKg: number; cakeKg: number; oilL: number; wasteKg: number };
export type Intake = { date: string; receipt: string; supplier: string; site: string; kg: number; moisture: number | null; quality: string; cost: number | null };
export type Waste = { batchId: string; kg: number; reason: string };
export type SoyaData = {
  // Batches and deliveries for the period AND the same length of time before it.
  batches: SoyaBatch[];
  intakes: Intake[];
  waste: Waste[];
};

const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((s, r) => s + pick(r), 0);

export function buildSoyaSheets(data: SoyaData, period: Period, withMoney: boolean): Sheet[] {
  const before = previousPeriod(period);
  const within = (p: Period) => (d: string) => d >= p.from && d <= p.to;
  const batches = data.batches.filter((b) => within(period)(b.date)).sort((a, b) => a.date.localeCompare(b.date));
  const earlier = data.batches.filter((b) => within(before)(b.date));
  const intakes = data.intakes.filter((i) => within(period)(i.date)).sort((a, b) => a.date.localeCompare(b.date));
  const beans = sum(batches, (b) => b.beansKg);
  const cake = sum(batches, (b) => b.cakeKg);
  const oil = sum(batches, (b) => b.oilL);
  const wasted = sum(batches, (b) => b.wasteKg);
  const received = sum(intakes, (i) => i.kg);
  const cakePct = percent(cake, beans);
  const oilPct = percent(oil, beans);
  const priorCake = percent(sum(earlier, (b) => b.cakeKg), sum(earlier, (b) => b.beansKg));
  const priorOil = percent(sum(earlier, (b) => b.oilL), sum(earlier, (b) => b.beansKg));

  const findings: Finding[] = [];
  findings.push({ level: "INFO", title: "Beans processed against the period before", detail: changeText(round(beans), round(sum(earlier, (b) => b.beansKg)), "kg") });
  for (const [what, nowPct, wasPct] of [["Cake", cakePct, priorCake], ["Oil", oilPct, priorOil]] as const) {
    if (nowPct === null) continue;
    findings.push({ level: wasPct !== null && wasPct - nowPct > 2 ? "WATCH" : "INFO", title: `${what} yield`, detail: `${nowPct}% of the beans processed${wasPct === null ? "." : `; it was ${wasPct}% in the period before.`}` });
  }
  const noOutput = batches.filter((b) => b.cakeKg <= 0 && b.oilL <= 0);
  findings.push(noOutput.length
    ? { level: "WATCH", title: "Batches with no cake or oil recorded", detail: noOutput.map((b) => b.number).join(", ") + "." }
    : { level: "OK", title: "Every batch has an output", detail: `${batches.length} batch(es) in these dates.` });
  const low = batches.filter((b) => cakePct !== null && b.beansKg > 0 && b.cakeKg > 0 && cakePct - (b.cakeKg / b.beansKg) * 100 > 5);
  if (low.length) findings.push({ level: "WATCH", title: "Batches with unusually little cake", detail: low.map((b) => `${b.number}: ${percent(b.cakeKg, b.beansKg)}%`).join("; ") + ` against an average of ${cakePct}%.` });
  findings.push({ level: "INFO", title: "Beans received and used", detail: `${round(received)} kg received and ${round(beans)} kg processed in these dates.` });

  const money = (label: string) => (withMoney ? [col(label, "money", true)] : []);
  const number = new Map(batches.map((b) => [b.id, b]));
  const headline: Cell[][] = [
    ["Beans received", round(received), "kg"],
    ["Beans processed", round(beans), "kg"],
    ["Cake produced", bags(cake), "bags (50 kg)"],
    ["Cake produced", round(cake), "kg"],
    ["Cake yield", cakePct, "% of beans processed"],
    ["Oil produced", round(oil), "litres"],
    ["Oil yield", oilPct, "litres per 100 kg of beans"],
    ["Waste recorded", round(wasted), "kg"],
    ["Batches", batches.length, "batches"],
    ...(withMoney ? [["Cost of beans received", round(sum(intakes, (i) => i.cost ?? 0), 2), "GHS"]] as Cell[][] : []),
  ];

  return [
    { key: "summary", name: "Summary", title: "Soya summary", findings, tables: [{ title: "The headline", columns: [col(""), col("Figure", "num"), col("Unit")], rows: headline }] },
    {
      key: "days", name: "By day", title: "Day by day",
      tables: [{
        columns: [col("Date"), col("Beans received kg", "num", true), col("Beans processed kg", "num", true), col("Cake kg", "num", true), col("Cake %", "pct"), col("Oil litres", "num", true), col("Oil %", "pct"), col("Waste kg", "num", true)],
        rows: daysBetween(period.from, period.to).map((d) => {
          const day = batches.filter((b) => b.date === d);
          const used = sum(day, (b) => b.beansKg);
          return [d, round(sum(intakes.filter((i) => i.date === d), (i) => i.kg)), round(used), round(sum(day, (b) => b.cakeKg)), percent(sum(day, (b) => b.cakeKg), used), round(sum(day, (b) => b.oilL)), percent(sum(day, (b) => b.oilL), used), round(sum(day, (b) => b.wasteKg))];
        }),
      }],
    },
    {
      key: "batches", name: "Batches", title: "Every processing batch",
      tables: [{
        columns: [col("Date"), col("Batch"), col("Site"), col("Beans kg", "num", true), col("Cake kg", "num", true), col("Cake %", "pct"), col("Oil litres", "num", true), col("Oil %", "pct"), col("Waste kg", "num", true), col("Status")],
        rows: batches.map((b) => [b.date, b.number, b.site, b.beansKg, b.cakeKg, percent(b.cakeKg, b.beansKg), b.oilL, percent(b.oilL, b.beansKg), b.wasteKg, b.status]),
      }],
    },
    {
      key: "deliveries", name: "Deliveries", title: "Every bean delivery",
      tables: [{
        columns: [col("Date"), col("Receipt"), col("Supplier"), col("Site"), col("Kg", "num", true), col("Moisture %", "pct"), col("Quality"), ...money("Cost (GHS)")],
        rows: intakes.map((i) => [i.date, i.receipt, i.supplier, i.site, i.kg, i.moisture, i.quality, ...(withMoney ? [i.cost] : [])]),
      }],
    },
    {
      key: "waste", name: "Waste", title: "Waste",
      tables: [{ columns: [col("Date"), col("Batch"), col("Kg", "num", true), col("Reason")], rows: data.waste.filter((w) => number.has(w.batchId)).map((w) => [number.get(w.batchId)!.date, number.get(w.batchId)!.number, w.kg, w.reason]) }],
    },
    {
      key: "notes", name: "Notes", title: "How the figures are worked out",
      tables: [{ columns: [col("Figure"), col("How it is worked out")], rows: [
        ["Dates", "Cake, oil and waste are dated by the day their batch was processed."],
        ["Yield %", "Cake kg, or oil litres, divided by the kg of beans processed."],
        ["Bags", "Kilograms divided by 50."],
        ["Period before", `The same number of days just before: ${before.from} to ${before.to}.`],
      ] }],
    },
  ];
}

import { Cell, Finding, Period, Sheet, bags, changeText, col, dayKey, daysBetween, percent, previousPeriod, round } from "./book.types";

export type PoultryBatch = {
  id: string; code: string; name: string; farm: string; house: string; birdType: string; active: boolean;
  startDate: string; openingBirds: number; liveBirds: number;
};
export type EggRow = { batchId: string; date: string; good: number; cracked: number; dirty: number; broken: number; rejected: number };
export type DeathRow = { batchId: string; date: string; birds: number; culled: boolean; reason: string };
export type FeedRow = { batchId: string; date: string; feed: string; kg: number; cost: number | null };
export type SupplyRow = { date: string; farm: string; store: string; feed: string; source: string; supplier: string; kg: number; cost: number | null };
export type PoultryData = {
  batches: PoultryBatch[];
  // Records for the period AND the same length of time before it.
  eggs: EggRow[];
  deaths: DeathRow[];
  feed: FeedRow[];
  supplies: SupplyRow[];
};

const LAYING = new Set(["LAYERS", "BREEDERS"]);
const eggCount = (r: EggRow) => r.good + r.cracked + r.dirty + r.broken + r.rejected;
const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
const crates = (eggs: number) => round(eggs / 30, 1);

function figures(batches: Map<string, PoultryBatch>, eggs: EggRow[], deaths: DeathRow[], feed: FeedRow[]) {
  const total = sum(eggs, eggCount);
  // Laying %: eggs against live birds, counting each batch only on days it recorded eggs.
  const batchDays = new Set(eggs.map((r) => `${r.batchId}|${r.date}`));
  let birdDays = 0;
  for (const key of batchDays) birdDays += batches.get(key.split("|")[0])?.liveBirds ?? 0;
  return {
    eggs: total,
    lay: percent(total, birdDays),
    deaths: sum(deaths.filter((d) => !d.culled), (d) => d.birds),
    culls: sum(deaths.filter((d) => d.culled), (d) => d.birds),
    feedKg: sum(feed, (f) => f.kg),
    eggDays: new Set(eggs.map((r) => r.date)).size,
  };
}

export function buildPoultrySheets(data: PoultryData, period: Period, today: string, withMoney: boolean): Sheet[] {
  const batches = new Map(data.batches.map((b) => [b.id, b]));
  const before = previousPeriod(period);
  const inside = (p: Period) => <T extends { date: string }>(row: T) => row.date >= p.from && row.date <= p.to;
  const eggs = data.eggs.filter(inside(period));
  const deaths = data.deaths.filter(inside(period));
  const feed = data.feed.filter(inside(period));
  const supplies = data.supplies.filter(inside(period));
  const now = figures(batches, eggs, deaths, feed);
  const prior = figures(batches, data.eggs.filter(inside(before)), data.deaths.filter(inside(before)), data.feed.filter(inside(before)));
  const days = daysBetween(period.from, period.to);
  const live = sum(data.batches.filter((b) => b.active), (b) => b.liveBirds);

  // ── Per batch ──
  const perBatch = data.batches.map((b) => {
    const be = eggs.filter((r) => r.batchId === b.id);
    const bd = deaths.filter((r) => r.batchId === b.id);
    const bf = feed.filter((r) => r.batchId === b.id);
    const f = figures(batches, be, bd, bf);
    // Days that should have a record: in the period, since the batch started, before today.
    const due = b.active ? days.filter((d) => d >= b.startDate && d < today) : [];
    const eggRecorded = new Set(be.map((r) => r.date));
    const feedRecorded = new Set(bf.map((r) => r.date));
    const feedDays = feedRecorded.size;
    return {
      batch: b,
      ...f,
      grams: feedDays > 0 && b.liveBirds > 0 ? round((f.feedKg * 1000) / (b.liveBirds * feedDays)) : null,
      noEggs: LAYING.has(b.birdType) ? due.filter((d) => !eggRecorded.has(d)).length : 0,
      noFeed: due.filter((d) => !feedRecorded.has(d)).length,
      deathRate: percent(f.deaths, b.liveBirds + f.deaths),
    };
  });

  // ── What to look at ──
  const findings: Finding[] = [];
  const weeks = Math.max(days.length / 7, 1);
  const deadly = perBatch.filter((p) => p.batch.active && (p.deathRate ?? 0) / weeks > 0.5);
  findings.push(deadly.length
    ? { level: "WATCH", title: "Deaths are high", detail: deadly.map((p) => `${p.batch.code}: ${p.deaths} birds (${p.deathRate}% of the batch)`).join("; ") + ". More than 0.5% a week is worth a visit." }
    : { level: "OK", title: "Deaths are within the usual range", detail: `${now.deaths} birds died and ${now.culls} were culled.` });
  findings.push({ level: now.deaths > prior.deaths * 1.25 && now.deaths - prior.deaths > 5 ? "WATCH" : "INFO", title: "Deaths against the period before", detail: changeText(now.deaths, prior.deaths, "birds") });
  findings.push({ level: now.lay !== null && prior.lay !== null && prior.lay - now.lay > 3 ? "WATCH" : "INFO", title: "Laying rate", detail: now.lay === null ? "No eggs were recorded in these dates." : `${now.lay}% across the batches that recorded eggs${prior.lay === null ? "." : `; it was ${prior.lay}% in the period before.`}` });
  findings.push({ level: "INFO", title: "Eggs against the period before", detail: changeText(crates(now.eggs), crates(prior.eggs), "crates") });
  const missingEggs = perBatch.filter((p) => p.noEggs > 0);
  findings.push(missingEggs.length
    ? { level: "WATCH", title: "Days with no egg record", detail: missingEggs.map((p) => `${p.batch.code}: ${p.noEggs} day(s)`).join("; ") + ". Either nothing was collected or it was not entered." }
    : { level: "OK", title: "Egg records are complete", detail: "Every active laying batch has a record for every day before today." });
  const missingFeed = perBatch.filter((p) => p.noFeed > 0);
  if (missingFeed.length) findings.push({ level: "WATCH", title: "Days with no feed record", detail: missingFeed.map((p) => `${p.batch.code}: ${p.noFeed} day(s)`).join("; ") + "." });
  const odd = perBatch.filter((p) => p.batch.active && LAYING.has(p.batch.birdType) && p.grams !== null && (p.grams < 95 || p.grams > 135));
  if (odd.length) findings.push({ level: "WATCH", title: "Feed per bird looks unusual", detail: odd.map((p) => `${p.batch.code}: ${p.grams} g a bird a day`).join("; ") + ". Laying birds usually eat about 100 to 130 g." });
  if (now.eggs > 0) findings.push({ level: "INFO", title: "Feed for each crate of eggs", detail: `${round(now.feedKg / (now.eggs / 30), 2)} kg of feed for every crate.` });

  // ── Sheets ──
  const headline: Cell[][] = [
    ["Live birds today (active batches)", live, "birds"],
    ["Deaths", now.deaths, "birds"],
    ["Culled", now.culls, "birds"],
    ["Eggs produced", crates(now.eggs), "crates"],
    ["Eggs produced", now.eggs, "eggs"],
    ["Laying rate", now.lay, "%"],
    ["Feed eaten", bags(now.feedKg), "bags (50 kg)"],
    ["Feed supplied to farms", bags(sum(supplies, (s) => s.kg)), "bags (50 kg)"],
  ];

  const byDay: Cell[][] = days.map((d) => {
    const f = figures(batches, eggs.filter((r) => r.date === d), deaths.filter((r) => r.date === d), feed.filter((r) => r.date === d));
    return [d, crates(f.eggs), f.eggs, f.lay, f.deaths, f.culls, bags(f.feedKg), round(f.feedKg, 1)];
  });

  const money = (label: string) => (withMoney ? [col(label, "money", true)] : []);
  const code = (id: string) => batches.get(id)?.code ?? "";
  const byDate = <T extends { date: string }>(rows: T[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date));

  return [
    { key: "summary", name: "Summary", title: "Poultry summary", findings, tables: [{ title: "The headline", columns: [col(""), col("Figure", "num"), col("Unit")], rows: headline }] },
    {
      key: "days", name: "By day", title: "Day by day",
      tables: [{ columns: [col("Date"), col("Crates", "num", true), col("Eggs", "int", true), col("Laying %", "pct"), col("Deaths", "int", true), col("Culled", "int", true), col("Feed bags", "num", true), col("Feed kg", "num", true)], rows: byDay }],
    },
    {
      key: "batches", name: "By batch", title: "Batch by batch",
      tables: [{
        columns: [col("Batch"), col("Farm"), col("House"), col("Bird type"), col("State"), col("Started"), col("Opening", "int", true), col("Live now", "int", true), col("Deaths", "int", true), col("Culled", "int", true), col("Death %", "pct"), col("Crates", "num", true), col("Laying %", "pct"), col("Feed bags", "num", true), col("g a bird a day", "num"), col("Days no eggs", "int", true), col("Days no feed", "int", true)],
        rows: perBatch.map((p) => [p.batch.code, p.batch.farm, p.batch.house, p.batch.birdType, p.batch.active ? "Active" : "Closed", p.batch.startDate, p.batch.openingBirds, p.batch.liveBirds, p.deaths, p.culls, p.deathRate, crates(p.eggs), p.lay, bags(p.feedKg), p.grams, p.noEggs, p.noFeed]),
      }],
    },
    {
      key: "eggs", name: "Egg records", title: "Every egg record",
      tables: [{ columns: [col("Date"), col("Batch"), col("Good", "int", true), col("Cracked", "int", true), col("Dirty", "int", true), col("Broken", "int", true), col("Rejected", "int", true), col("Total eggs", "int", true), col("Crates", "num", true)], rows: byDate(eggs).map((r) => [r.date, code(r.batchId), r.good, r.cracked, r.dirty, r.broken, r.rejected, eggCount(r), crates(eggCount(r))]) }],
    },
    {
      key: "deaths", name: "Deaths", title: "Deaths and culls",
      tables: [{ columns: [col("Date"), col("Batch"), col("Birds", "int", true), col("Kind"), col("Reason")], rows: byDate(deaths).map((r) => [r.date, code(r.batchId), r.birds, r.culled ? "Culled" : "Died", r.reason]) }],
    },
    {
      key: "feed", name: "Feed", title: "Feed eaten and supplied",
      tables: [
        { title: "Eaten", columns: [col("Date"), col("Batch"), col("Feed"), col("Kg", "num", true), col("Bags", "num", true), ...money("Cost (GHS)")], rows: byDate(feed).map((r) => [r.date, code(r.batchId), r.feed, r.kg, bags(r.kg), ...(withMoney ? [r.cost] : [])]) },
        { title: "Supplied to farm stores", note: "Supplies are recorded by farm store, not by batch.", columns: [col("Date"), col("Farm"), col("Store"), col("Feed"), col("From"), col("Supplier"), col("Kg", "num", true), col("Bags", "num", true), ...money("Cost (GHS)")], rows: byDate(supplies).map((r) => [r.date, r.farm, r.store, r.feed, r.source, r.supplier, r.kg, bags(r.kg), ...(withMoney ? [r.cost] : [])]) },
      ],
    },
    {
      key: "notes", name: "Notes", title: "How the figures are worked out",
      tables: [{ columns: [col("Figure"), col("How it is worked out")], rows: [
        ["Crates", "Eggs divided by 30. Good, cracked, dirty, broken and rejected eggs are all counted."],
        ["Laying %", "Eggs divided by live birds multiplied by the days each batch recorded eggs. Uses today's live birds, as the Poultry module does."],
        ["Live birds", "Opening birds, less deaths, culls and birds moved out, plus count corrections."],
        ["Bags", "Kilograms divided by 50."],
        ["Days with no record", "Days in the period, since the batch started and before today, that have no record at all."],
        ["Period before", `The same number of days just before: ${before.from} to ${before.to}.`],
        ["Dates", `Records dated ${dayKey(period.from)} to ${dayKey(period.to)}. Deleted records are left out.`],
      ] }],
    },
  ];
}

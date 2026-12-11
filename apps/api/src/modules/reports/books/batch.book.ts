// A flock batch's own report: its whole life, worked out with the same ledger the
// Poultry module shows, so the two always agree.
import { standardLayPct, standardWeightKg } from "@jokas/shared";
import { buildDailyLedger, bucketWeekly } from "../../poultry/batch-ledger.util";
import { Cell, Finding, Sheet, Table, bags, col, dayKey, num, percent, round } from "./book.types";
import { Row } from "./register";

export type BatchRecords = {
  eggs: Row[]; deaths: Row[]; feed: Row[]; weights: Row[]; medications: Row[]; vaccinations: Row[];
  health: Row[]; transfers: Row[]; adjustments: Row[]; costs: Row[];
};
export type BatchInfo = {
  id: string; code: string; name: string; birdType: string; status: string; farmId: string; farm: string; house: string;
  openingBirds: number; startDate: Date; expectedCloseDate: Date | null; actualCloseDate: Date | null; notes: string | null;
};

const LAYING = new Set(["LAYERS", "BREEDERS"]);
const date = (v: unknown) => v as Date;
const total = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
const eggsOf = (r: Row) => num(r.goodEggs) + num(r.crackedEggs) + num(r.dirtyEggs) + num(r.brokenEggs) + num(r.rejectedEggs);

function work(batch: BatchInfo, records: BatchRecords, today: string) {
  const moves = records.transfers.filter((t) => t.fromFarmId !== t.toFarmId && t.status !== "CANCELLED" && !t.isFullBatchRelocation);
  const recorded = [...records.eggs, ...records.deaths, ...records.feed].map((r) => dayKey(date(r.recordDate))).sort();
  const through = batch.status === "ACTIVE" ? today : batch.actualCloseDate ? dayKey(batch.actualCloseDate) : recorded.at(-1) ?? today;
  const days = buildDailyLedger({
    openingBirdCount: batch.openingBirds,
    startDate: batch.startDate,
    through,
    mortality: records.deaths.map((m) => ({ date: date(m.recordDate), birdCount: num(m.birdCount), isCulling: Boolean(m.isCulling) })),
    transfersIn: moves.filter((t) => t.toFarmId === batch.farmId).map((t) => ({ date: date(t.transferDate), birdCount: num(t.birdCount) })),
    transfersOut: moves.filter((t) => t.fromFarmId === batch.farmId).map((t) => ({ date: date(t.transferDate), birdCount: num(t.birdCount) })),
    adjustments: records.adjustments.map((a) => ({ date: date(a.adjustmentDate), delta: num(a.delta) })),
    eggs: records.eggs.map((e) => ({ date: date(e.recordDate), count: eggsOf(e) })),
    feedKg: records.feed.map((f) => ({ date: date(f.recordDate), kg: num(f.quantityKg) })),
    weights: records.weights.map((w) => ({ date: date(w.recordDate), averageWeightKg: num(w.averageWeightKg) })),
    medications: records.medications.map((m) => ({ startDate: date(m.startDate), endDate: (m.endDate as Date | null) ?? null, label: `${m.medicationName}${m.dosage ? ` (${m.dosage})` : ""}` })),
  });
  const weeks = bucketWeekly(days, (week) => standardWeightKg(batch.birdType, week));
  return { days, weeks };
}

function weeklyTable(batch: BatchInfo, weeks: ReturnType<typeof work>["weeks"]): Table {
  const laying = LAYING.has(batch.birdType);
  return {
    title: "Week by week",
    columns: [
      col("Week of age", "int"), col("From"), col("To"), col("Birds at start", "int"), col("Died", "int", true), col("Culled", "int", true),
      col("Moved in", "int", true), col("Moved out", "int", true), col("Count correction", "int", true), col("Birds at end", "int"),
      col("Deaths to date", "int"), col("Death % to date", "pct"),
      ...(laying ? [col("Eggs", "int", true), col("Crates", "num", true), col("Laying %", "pct"), col("Standard laying %", "pct")] : []),
      col("Feed kg", "num", true), col("Feed bags", "num", true), col("g a bird a day", "num"), col("Weight kg", "num"), col("Target weight kg", "num"), col("Medication"),
    ],
    rows: weeks.map((w) => [
      w.week, w.fromDate, w.toDate, w.opening, w.mortality, w.culls, w.transferIn, w.transferOut, w.adjustment, w.closing,
      w.cumulativeDeaths, w.cumulativeMortalityPct,
      ...(laying ? [w.eggs, round(w.eggs / 30, 1), w.avgLayPct, standardLayPct(batch.birdType, w.week) ?? null] : []),
      w.feedKg, w.feedBags, w.feedPerBirdG, w.actualWeightKg, w.targetWeightKg, w.medications.join("; "),
    ]),
  };
}

export function buildBatchSheets(batch: BatchInfo, records: BatchRecords, today: string, withMoney: boolean): Sheet[] {
  const { days, weeks } = work(batch, records, today);
  const laying = LAYING.has(batch.birdType);
  const active = batch.status === "ACTIVE";
  const last = days.at(-1);
  const died = total(days, (d) => d.mortality);
  const culled = total(days, (d) => d.culls);
  const movedIn = total(days, (d) => d.transferIn);
  const movedOut = total(days, (d) => d.transferOut);
  const corrected = total(days, (d) => d.adjustment);
  const live = last?.closing ?? batch.openingBirds;
  const eggs = total(records.eggs, eggsOf);
  const feedKg = total(records.feed, (f) => num(f.quantityKg));
  const deathPct = percent(died, batch.openingBirds);
  const weight = [...records.weights].sort((a, b) => date(a.recordDate).getTime() - date(b.recordDate).getTime()).at(-1);
  const weightWeek = weight ? Math.floor((date(weight.recordDate).getTime() - batch.startDate.getTime()) / (7 * 86_400_000)) + 1 : null;
  const targetKg = weightWeek ? standardWeightKg(batch.birdType, weightWeek) : null;
  const layWeeks = weeks.filter((w) => w.avgLayPct !== null);
  const recentDays = days.filter((d) => d.date < today).slice(-7);
  const recentLay = laying ? percent(total(recentDays, (d) => d.eggs), total(recentDays, (d) => (d.eggs > 0 ? d.opening : 0))) : null;
  const standard = last ? standardLayPct(batch.birdType, last.ageWeeks) : null;
  const costTotal = total(records.costs, (c) => num(c.amount));
  const feedCost = total(records.feed, (f) => num(f.costAmount));

  const findings: Finding[] = [];
  findings.push({ level: (deathPct ?? 0) > 5 ? "WATCH" : "OK", title: "Deaths over the whole batch", detail: `${died} of ${batch.openingBirds} birds placed (${deathPct ?? 0}%), and ${culled} culled. ${live} birds ${active ? "are alive today" : "remained at the end"}.` });
  const lastWeek = total(days.slice(-7), (d) => d.mortality);
  if (active && live > 0) findings.push({ level: lastWeek / live > 0.005 ? "WATCH" : "INFO", title: "Deaths in the last 7 days", detail: `${lastWeek} birds (${round((lastWeek / live) * 100, 2)}% of the flock).` });
  if (laying && recentLay !== null && standard) findings.push({ level: standard - recentLay > 10 ? "WATCH" : "INFO", title: "Laying rate, last 7 recorded days", detail: `${recentLay}% against a breed standard of about ${standard}% at ${last!.ageWeeks} weeks.` });
  if (weight && targetKg) findings.push({ level: num(weight.averageWeightKg) < targetKg * 0.9 ? "WATCH" : "INFO", title: "Latest body weight", detail: `${round(num(weight.averageWeightKg), 3)} kg on ${dayKey(date(weight.recordDate))}; the target at that age is ${targetKg} kg.` });
  if (active) {
    const due = days.filter((d) => d.date < today).slice(-14);
    const noFeed = due.filter((d) => d.feedKg <= 0).length;
    const noEggs = laying && eggs > 0 ? due.filter((d) => d.eggs <= 0).length : 0;
    if (noFeed || noEggs) findings.push({ level: "WATCH", title: "Missing records in the last 14 days", detail: [noEggs ? `${noEggs} day(s) with no eggs` : "", noFeed ? `${noFeed} day(s) with no feed` : ""].filter(Boolean).join(" and ") + "." });
    const overdue = records.vaccinations.filter((v) => v.nextDueDate && dayKey(date(v.nextDueDate)) < today && !records.vaccinations.some((o) => o.vaccineName === v.vaccineName && date(o.vaccinationDate) > date(v.vaccinationDate)));
    if (overdue.length) findings.push({ level: "WATCH", title: "Vaccinations overdue", detail: overdue.map((v) => `${v.vaccineName} was due ${dayKey(date(v.nextDueDate))}`).join("; ") + "." });
    const withdrawal = records.medications.filter((m) => m.withdrawalUntil && dayKey(date(m.withdrawalUntil)) >= today);
    if (withdrawal.length) findings.push({ level: "WATCH", title: "Medicine withdrawal still running", detail: withdrawal.map((m) => `${m.medicationName} until ${dayKey(date(m.withdrawalUntil))}`).join("; ") + ". Check before selling eggs or birds." });
  }
  const serious = records.health.filter((h) => h.severity === "HIGH" || h.severity === "CRITICAL");
  if (serious.length) findings.push({ level: "WATCH", title: "Serious health observations", detail: serious.map((h) => `${dayKey(date(h.observationDate))}: ${h.observation}`).slice(0, 8).join("; ") + "." });
  if (corrected) findings.push({ level: "INFO", title: "Bird count was corrected", detail: `Physical counts changed the book figure by ${corrected > 0 ? "+" : ""}${corrected} birds.` });

  const facts: Cell[][] = [
    ["Batch", `${batch.code} – ${batch.name}`], ["Farm", batch.farm], ["House", batch.house], ["Bird type", batch.birdType.replace(/_/g, " ")],
    ["State", batch.status.replace(/_/g, " ")], ["Started", dayKey(batch.startDate)],
    ["Expected to close", batch.expectedCloseDate ? dayKey(batch.expectedCloseDate) : null], ["Closed", batch.actualCloseDate ? dayKey(batch.actualCloseDate) : null],
    ["Age", last ? `${last.ageDays} days (week ${last.ageWeeks})` : null], ["Notes", batch.notes],
  ];

  const results: Cell[][] = [
    ["Birds placed", batch.openingBirds, "birds"], ["Died", died, "birds"], ["Culled", culled, "birds"], ["Moved in", movedIn, "birds"], ["Moved out", movedOut, "birds"],
    ["Count corrections", corrected, "birds"], [active ? "Live birds today" : "Birds at the end", live, "birds"], ["Death rate", deathPct, "% of birds placed"],
  ];
  if (laying) {
    results.push(
      ["Eggs produced", eggs, "eggs"], ["Eggs produced", round(eggs / 30, 1), "crates"],
      ["Eggs for each bird placed", batch.openingBirds ? round(eggs / batch.openingBirds, 1) : null, "eggs"],
      ["Laying rate, last 7 recorded days", recentLay, "%"],
      ["Best week", layWeeks.length ? Math.max(...layWeeks.map((w) => w.avgLayPct!)) : null, "% laying"],
    );
  }
  results.push(
    ["Feed eaten", round(feedKg, 1), "kg"], ["Feed eaten", bags(feedKg), "bags (50 kg)"],
    ["Feed for each bird placed", batch.openingBirds ? round(feedKg / batch.openingBirds, 2) : null, "kg"],
  );
  if (laying && eggs > 0) results.push(["Feed for each crate of eggs", round(feedKg / (eggs / 30), 2), "kg"]);
  if (!laying && weight && live > 0) results.push(["Feed conversion", round(feedKg / (num(weight.averageWeightKg) * live), 2), "kg feed per kg of bird"]);
  results.push(
    ["Latest average weight", weight ? round(num(weight.averageWeightKg), 3) : null, "kg"],
    ["Vaccinations given", records.vaccinations.length, "records"], ["Medications given", records.medications.length, "records"],
    ["Health observations", records.health.length, "records"], ["Weighings", records.weights.length, "records"],
  );
  if (withMoney) {
    results.push(
      ["Batch costs recorded", round(costTotal, 2), "GHS"], ["Cost of feed eaten, where priced", round(feedCost, 2), "GHS"],
      ["Recorded cost for each bird placed", batch.openingBirds ? round(costTotal / batch.openingBirds, 2) : null, "GHS"],
    );
  }

  const byType = new Map<string, number>();
  for (const c of records.costs) byType.set(String(c.costType), (byType.get(String(c.costType)) ?? 0) + num(c.amount));

  const tables: Table[] = [
    { title: "The batch", columns: [col("Detail"), col("Value")], rows: facts.filter((f) => f[1] !== null && f[1] !== "") },
    { title: "Results from the start", columns: [col("Figure"), col("Amount", "num"), col("Unit")], rows: results.filter((f) => f[1] !== null) },
  ];
  if (withMoney && byType.size) tables.push({ title: "Costs by type", columns: [col("Type"), col("GHS", "money", true)], rows: [...byType].map(([type, amount]) => [type.replace(/_/g, " "), round(amount, 2)]) });

  return [
    { key: "batch", name: "Batch report", title: `Batch ${batch.code}`, findings, tables },
    { key: "weekly", name: "Weekly", title: `${batch.code}: week by week`, tables: [weeklyTable(batch, weeks)] },
    {
      key: "daily", name: "Daily", title: `${batch.code}: day by day`,
      tables: [{
        columns: [
          col("Date"), col("Day of age", "int"), col("Week", "int"), col("Birds at start", "int"), col("Died", "int", true), col("Culled", "int", true),
          col("Moved in", "int", true), col("Moved out", "int", true), col("Count correction", "int", true), col("Birds at end", "int"), col("Death % to date", "pct"),
          ...(laying ? [col("Eggs", "int", true), col("Crates", "num", true), col("Laying %", "pct")] : []),
          col("Feed kg", "num", true), col("Feed bags", "num", true), col("g a bird", "num"), col("Weight kg", "num"), col("Medication"),
        ],
        rows: days.map((d) => [
          d.date, d.ageDays, d.ageWeeks, d.opening, d.mortality, d.culls, d.transferIn, d.transferOut, d.adjustment, d.closing, d.cumulativeMortalityPct,
          ...(laying ? [d.eggs, round(d.eggs / 30, 1), d.layPct] : []),
          d.feedKg, d.feedBags, d.feedPerBirdG, d.weightKg, d.medications.join("; "),
        ]),
      }],
    },
  ];
}

/** The shorter page each batch gets inside the report of the whole farm. */
export function buildBatchPage(batch: BatchInfo, records: BatchRecords, today: string, withMoney: boolean): Sheet {
  const [overview, weekly] = buildBatchSheets(batch, records, today, withMoney);
  return { key: `batch-${batch.id}`, name: batch.code, title: `Batch ${batch.code} – ${batch.name}`, findings: overview.findings, tables: [...overview.tables, ...weekly.tables] };
}

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { maskEncryptedFields } from "../../../common/field-crypto";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { AuditService } from "../../audit/audit.service";
import { FinBooksService } from "../../fin/fin-books.service";
import { PrismaService } from "../../prisma/prisma.service";
import { BatchInfo, BatchRecords, buildBatchPage, buildBatchSheets } from "./batch.book";
import { Book, Cell, Period, Sheet, Table, View, col, dayKey, num, previousPeriod, viewOf } from "./book.types";
import { writeBook } from "./book.workbook";
import { buildFeedSheets } from "./feed.book";
import { financeStatements } from "./finance.statements";
import { REPORT_MODULES, ReportModule } from "./modules";
import { buildPoultrySheets } from "./poultry.book";
import { Access, Names, Register, Row, delegateName, factsTable, has, idsNeeded, labelFields, modelOf, registerTable } from "./register";
import { buildSoyaSheets } from "./soya.book";
import { SUMMARIES } from "./summaries";

export type BookQuery = { from?: string; to?: string; branchId?: string; farmId?: string; flockBatchId?: string; productionSiteId?: string; recordId?: string; bookId?: string } & View;

const MAX_DAYS = 400;
const LIMIT = 20_000;
const HISTORY_LIMIT = 100_000;

type Wanted = string | { in: string[] } | undefined;
type Scope = { companyId: string; branchId: Wanted; farmId: Wanted; siteId: Wanted; ownOnly?: string };
type Reader = { findMany(args: unknown): Promise<Row[]>; findFirst(args: unknown): Promise<Row | null> };

@Injectable()
export class BooksService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly finBooks: FinBooksService) {}

  private may(user: AuthenticatedUser, permission: string) {
    return user.hasGlobalAccess || user.permissions.includes(permission);
  }

  private module(user: AuthenticatedUser, key: string): ReportModule {
    const found = REPORT_MODULES.find((m) => m.key === key);
    if (!found) throw new NotFoundException("There is no report for that module.");
    if (!this.may(user, found.permission)) throw new ForbiddenException("You do not have permission to view this report.");
    return found;
  }

  list(user: AuthenticatedUser) {
    return {
      data: REPORT_MODULES.filter((m) => this.may(user, m.permission)).map((m) => ({ key: m.key, title: m.title, filters: m.filters, subject: m.subject?.label ?? null })),
    };
  }

  /** The batches, customers, people… that can have a report of their own. For finance, the companies' books. */
  async records(user: AuthenticatedUser, module: string, query: BookQuery) {
    const mod = this.module(user, module);
    if (mod.key === "finance") return { data: (await this.finBooks.listFor(user)).map((b) => ({ id: b.id, label: b.name })) };
    if (!mod.subject) return { data: [] };
    const model = mod.subject.model;
    const labels = [...new Set(["code", "name", "fullName", "batchNumber", "status"])].filter((f) => has(model, f));
    const rows = await this.reader(model).findMany({
      where: this.where(model, this.scope(user, mod, user.companyId, query), { master: true }),
      select: { id: true, ...Object.fromEntries(labels.map((f) => [f, true])) },
      orderBy: has(model, "createdAt") ? { createdAt: "desc" } : undefined,
      take: 2000,
    });
    const label = (r: Row) => {
      const title = [r.code, r.batchNumber, r.fullName ?? r.name].filter(Boolean).join(" – ");
      return `${title || "Unnamed"}${r.status && r.status !== "ACTIVE" ? ` (${String(r.status).replace(/_/g, " ").toLowerCase()})` : ""}`;
    };
    return { data: rows.map((r) => ({ id: r.id as string, label: label(r) })) };
  }

  private period(query: BookQuery, today: string): Period {
    const to = query.to ?? today;
    const from = query.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
    const start = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`);
    if (Number.isNaN(start) || Number.isNaN(end)) throw new BadRequestException("Choose real dates.");
    if (start > end) throw new BadRequestException("The start date is after the end date.");
    if ((end - start) / 86_400_000 >= MAX_DAYS) throw new BadRequestException(`Choose ${MAX_DAYS} days or fewer.`);
    return { from, to };
  }

  // A chosen branch, farm or site, never reaching outside what this person is allowed to see.
  private narrow(user: AuthenticatedUser, chosen: string | undefined, allowed: string[], what: string) {
    if (chosen) {
      if (!user.hasGlobalAccess && allowed.length && !allowed.includes(chosen)) throw new ForbiddenException(`You do not have access to this ${what}.`);
      return chosen;
    }
    return !user.hasGlobalAccess && allowed.length ? { in: allowed } : undefined;
  }

  private scope(user: AuthenticatedUser, mod: ReportModule, companyId: string, query: BookQuery): Scope {
    // The finance books are separated by company, not by branch.
    if (mod.key === "finance") return { companyId, branchId: undefined, farmId: undefined, siteId: undefined };
    const plansOwnOnly = mod.key === "marketing" && !user.hasGlobalAccess && !user.permissions.includes(PERMISSIONS.MARKET_PLANNING_MANAGE) && user.permissions.includes(PERMISSIONS.MARKET_PLANNING_SUBMIT);
    return {
      companyId,
      branchId: this.narrow(user, query.branchId, user.branchIds, "branch"),
      farmId: this.narrow(user, mod.filters.includes("farm") ? query.farmId : undefined, user.farmIds, "farm"),
      siteId: this.narrow(user, mod.filters.includes("site") ? query.productionSiteId : undefined, user.productionSiteIds, "production site"),
      ...(plansOwnOnly ? { ownOnly: user.id } : {}),
    };
  }

  /** The conditions every read of this record type carries: the company, not deleted, and only where this person may look. */
  private where(model: string, scope: Scope, options: { master: boolean }): Record<string, unknown> {
    const and: Record<string, unknown>[] = [];
    const optional = (field: string) => !modelOf(model).fields.some((f) => f.name === field && (f as { isRequired?: boolean }).isRequired);
    const limit = (field: string, wanted: Wanted, keepEmpty: boolean) => {
      if (!wanted || !has(model, field)) return;
      // Something chosen on screen means only that. A limit on the person still shows what belongs to no place at all.
      and.push(typeof wanted !== "string" && keepEmpty && optional(field) ? { OR: [{ [field]: wanted }, { [field]: null }] } : { [field]: wanted });
    };
    if (has(model, "companyId")) and.push({ companyId: scope.companyId });
    if (has(model, "deletedAt")) and.push({ deletedAt: null });
    limit("branchId", scope.branchId, options.master);
    limit("farmId", scope.farmId, true);
    limit("productionSiteId", scope.siteId, true);
    if (scope.farmId && !has(model, "farmId") && has(model, "fromFarmId")) and.push({ OR: [{ fromFarmId: scope.farmId }, { toFarmId: scope.farmId }] });
    if (scope.ownOnly && model === "MarketingPlan") and.push({ marketerId: scope.ownOnly });
    if (scope.ownOnly && (model === "FieldVisit" || model === "ProspectVisit")) and.push({ repId: scope.ownOnly });
    return { AND: and };
  }

  private reader(model: string): Reader {
    return (this.prisma as unknown as Record<string, Reader>)[delegateName(model)];
  }

  /** Reads every record type of the report. Children follow the parents that were read, so they obey the same limits. */
  private async gather(user: AuthenticatedUser, mod: ReportModule, scope: Scope, period: Period, subject: string | undefined) {
    const data = new Map<string, Row[]>();
    const shown: Array<{ spec: Register; rows: Row[]; cut: boolean }> = [];
    const limited = Boolean(scope.branchId || scope.farmId || scope.siteId);
    for (const spec of mod.registers) {
      if (spec.permission && !this.may(user, spec.permission)) continue;
      const parent = subject ? (spec.link ? undefined : spec.via ?? spec.parent) : spec.loose && !limited ? undefined : spec.parent;
      if (subject && !spec.link && !(parent && data.has(parent[0]))) continue;
      if (!has(spec.model, "companyId") && !parent) throw new Error(`${spec.model} can only be read through its parent.`);

      const and: Record<string, unknown>[] = [this.where(spec.model, scope, { master: !spec.date })];
      if (subject && spec.link) and.push({ [spec.link]: subject });
      if (parent) and.push({ [parent[1]]: { in: (data.get(parent[0]) ?? []).map((r) => r.id as string) } });
      const date = subject || (parent && !spec.date) ? undefined : spec.date;
      if (date) and.push({ [date]: { gte: new Date(`${period.from}T00:00:00.000Z`), lte: new Date(`${period.to}T23:59:59.999Z`) } });

      const orderBy = spec.date ? { [spec.date]: "desc" } : has(spec.model, "createdAt") ? { createdAt: "desc" } : undefined;
      const found = await this.reader(spec.model).findMany({ where: { AND: and }, orderBy, take: LIMIT + 1 });
      const rows = found.slice(0, LIMIT).reverse().map((r) => maskEncryptedFields(r)); // newest kept if there are too many; shown oldest first; protected personal numbers masked
      data.set(spec.model, rows);
      shown.push({ spec, rows, cut: found.length > LIMIT });
    }
    return { data, shown };
  }

  private async names(companyIds: string[], data: Map<string, Row[]>): Promise<Names> {
    const wanted = new Map<string, Set<string>>();
    for (const [model, rows] of data) idsNeeded(model, rows, wanted);
    const names: Names = new Map();
    await Promise.all([...wanted].map(async ([model, ids]) => {
      const fields = labelFields(model);
      if (!fields.length) return;
      const found = await this.reader(model).findMany({
        where: { id: { in: [...ids] }, ...(has(model, "companyId") ? { companyId: { in: companyIds } } : {}) },
        select: { id: true, [fields[0]]: true },
      });
      names.set(model, new Map(found.map((r) => [r.id as string, String(r[fields[0]] ?? "")])));
    }));
    return names;
  }

  private access(user: AuthenticatedUser, mod: ReportModule): Access {
    const finance = this.may(user, PERMISSIONS.FINANCE_READ);
    const hr = this.may(user, PERMISSIONS.HR_MANAGE);
    // In these modules prices and amounts are already on their own screens.
    const priced = ["sales", "egg-sales", "procurement", "marketing", "finance"].includes(mod.key);
    return { money: priced || finance, pay: hr || finance, personal: mod.key === "hr" ? hr : finance };
  }

  async book(user: AuthenticatedUser, module: string, query: BookQuery): Promise<Book> {
    const mod = this.module(user, module);
    const companyId = mod.key === "finance" ? await this.finBooks.resolve(user, query.bookId) : user.companyId;
    const scope = this.scope(user, mod, companyId, query);
    const access = this.access(user, mod);
    const today = new Date().toISOString().slice(0, 10);

    // One batch, customer, person… : its whole life, so the dates on screen do not apply.
    const subject = mod.subject ? query.recordId ?? (mod.key === "poultry" ? query.flockBatchId : undefined) : undefined;
    let record: Row | null = null;
    let period: Period;
    if (subject) {
      record = await this.reader(mod.subject!.model).findFirst({ where: { AND: [{ id: subject }, this.where(mod.subject!.model, scope, { master: true })] } });
      if (!record) throw new NotFoundException(`That ${mod.subject!.label.toLowerCase()} was not found.`);
      const started = record[mod.subject!.date ?? "createdAt"] as Date | undefined;
      period = { from: started ? dayKey(started) : today, to: today };
    } else {
      period = this.period(query, today);
    }

    const { data, shown } = await this.gather(user, mod, scope, period, subject);
    const names = await this.names([...new Set([user.companyId, companyId])], new Map([...data, ...(record ? [[mod.subject!.model, [record]] as [string, Row[]]] : [])]));
    const registers: Sheet[] = shown.filter((s) => s.rows.length).map(({ spec, rows, cut }) => ({
      key: `r-${spec.model}`, name: spec.name, title: spec.name,
      tables: [registerTable(spec, rows, names, access, cut ? `Only the newest ${LIMIT} are shown; choose fewer days.` : undefined)],
    }));
    const contents: Table = {
      title: "What is in this report",
      note: "One sheet for each. A zero means nothing of that kind has been recorded.",
      columns: [col("Record"), col("How many", "int"), col("Covers")],
      rows: shown.map(({ spec, rows }) => [spec.name, rows.length, subject ? "Whole life" : spec.date ? "These dates" : spec.parent ? "Belongs to the above" : "Current list"] as Cell[]),
    };

    let sheets: Sheet[];
    if (subject && mod.key === "poultry") {
      const [info] = await this.batchInfo(user.companyId, [subject]);
      sheets = buildBatchSheets(info, this.batchRecords(data, subject), today, access.money);
      sheets[0].tables.push(contents);
      sheets.push(...registers.filter((s) => s.key !== "r-FlockBatch"));
    } else {
      const summary = SUMMARIES[mod.key]?.({ rows: (model) => data.get(model) ?? [], names, access, period, today });
      let main: Sheet[] = [];
      if (!subject && ["poultry", "feed", "soya"].includes(mod.key)) {
        const range = { gte: new Date(`${previousPeriod(period).from}T00:00:00.000Z`), lte: new Date(`${period.to}T23:59:59.999Z`) };
        main = await this.analysis(mod.key, user, { ...query, flockBatchId: undefined }, period, range, scope.branchId, today, access.money);
        // The full record sheets below replace the shorter copies.
        if (mod.key === "poultry") main = main.filter((s) => !["eggs", "deaths", "feed"].includes(s.key));
        if (summary) {
          main[0].findings = [...(main[0].findings ?? []), ...summary.findings];
          main[0].tables.push(...summary.tables.slice(1));
        }
      } else if (summary) {
        const facts = record ? [factsTable(mod.subject!.model, record, names, access, `This ${mod.subject!.label.toLowerCase()}`)] : [];
        main = [{ key: "summary", name: "Summary", title: `${mod.title} summary`, findings: summary.findings, tables: [...facts, ...summary.tables] }];
      }
      main[0].tables.push(contents);
      if (!subject && mod.key === "poultry") main.push(...(await this.batchPages(user, data, period, today, access.money)));
      // The statements, for those who may see the finance portal's own reports.
      if (mod.key === "finance" && this.may(user, PERMISSIONS.FIN_REPORTS_VIEW)) {
        const statements = await financeStatements(this.prisma, companyId, period);
        main[0].findings = [...statements.findings, ...(main[0].findings ?? [])];
        main.push(...statements.sheets);
      }
      sheets = [...main, ...registers];
    }

    return {
      module: mod.key,
      title: `${mod.title} report`,
      period,
      scope: await this.scopeLabel(user.companyId, mod, companyId, scope, record),
      generatedAt: new Date().toISOString(),
      sheets: this.uniqueNames(sheets),
    };
  }

  // Excel allows 31 characters, no [ ] : * ? / \, and no two sheets alike.
  private uniqueNames(sheets: Sheet[]) {
    const taken = new Set<string>();
    return sheets.map((sheet) => {
      const base = sheet.name.replace(/[[\]:*?/\\]/g, "-").slice(0, 31) || "Sheet";
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base.slice(0, 27)} ${n}`;
      taken.add(name.toLowerCase());
      return { ...sheet, name };
    });
  }

  private async scopeLabel(companyId: string, mod: ReportModule, bookId: string, scope: Scope, record: Row | null) {
    if (mod.key === "finance") return (await this.finBooks.listFor({ id: "", companyId, hasGlobalAccess: true })).find((b) => b.id === bookId)?.name ?? "Main books";
    const chosen = (wanted: Wanted) => (typeof wanted === "string" ? wanted : undefined);
    const find = (model: string, id: string | undefined) => (id ? this.reader(model).findFirst({ where: { id, companyId }, select: { name: true } }) : null);
    const [branch, farm, site] = await Promise.all([find("Branch", chosen(scope.branchId)), find("Farm", chosen(scope.farmId)), find("ProductionSite", chosen(scope.siteId))]);
    const subject = record ? `${mod.subject!.label}: ${[record.code, record.batchNumber, record.fullName ?? record.name].filter(Boolean).join(" – ")}` : null;
    return [subject, branch?.name ?? (record ? null : "All branches"), farm?.name, site?.name].filter(Boolean).join(", ");
  }

  private async batchInfo(companyId: string, ids: string[]): Promise<BatchInfo[]> {
    const found = await this.prisma.flockBatch.findMany({
      where: { companyId, id: { in: ids } },
      select: {
        id: true, code: true, name: true, birdType: true, status: true, farmId: true, openingBirdCount: true, startDate: true,
        expectedCloseDate: true, actualCloseDate: true, notes: true, farm: { select: { name: true } }, poultryHouse: { select: { name: true } },
      },
      orderBy: { code: "asc" },
    });
    return found.map((b) => ({
      id: b.id, code: b.code, name: b.name, birdType: String(b.birdType), status: String(b.status), farmId: b.farmId, farm: b.farm?.name ?? "",
      house: b.poultryHouse?.name ?? "Several houses", openingBirds: b.openingBirdCount, startDate: b.startDate,
      expectedCloseDate: b.expectedCloseDate, actualCloseDate: b.actualCloseDate, notes: b.notes,
    }));
  }

  private batchRecords(data: Map<string, Row[]>, batchId: string): BatchRecords {
    const of = (model: string) => (data.get(model) ?? []).filter((r) => r.flockBatchId === batchId);
    return {
      eggs: of("EggProductionRecord"), deaths: of("MortalityRecord"), feed: of("FeedConsumptionRecord"), weights: of("BirdWeightRecord"),
      medications: of("MedicationRecord"), vaccinations: of("VaccinationRecord"), health: of("PoultryHealthObservation"),
      transfers: of("PoultryTransferRecord"), adjustments: of("PoultryCountAdjustment"), costs: of("PoultryCostRecord"),
    };
  }

  /** Inside the whole-farm report, a page for every batch that is running or had records in these dates. */
  private async batchPages(user: AuthenticatedUser, data: Map<string, Row[]>, period: Period, today: string, withMoney: boolean): Promise<Sheet[]> {
    const busy = new Set(["EggProductionRecord", "MortalityRecord", "FeedConsumptionRecord"].flatMap((m) => (data.get(m) ?? []).map((r) => r.flockBatchId as string)));
    const ids = (data.get("FlockBatch") ?? []).filter((b) => (b.status === "ACTIVE" && dayKey(b.startDate as Date) <= period.to) || busy.has(b.id as string)).map((b) => b.id as string);
    if (!ids.length) return [];
    const models = ["EggProductionRecord", "MortalityRecord", "FeedConsumptionRecord", "BirdWeightRecord", "MedicationRecord", "VaccinationRecord", "PoultryHealthObservation", "PoultryTransferRecord", "PoultryCountAdjustment", "PoultryCostRecord"];
    // A batch's page covers its whole life, not only the dates chosen.
    const history = new Map(await Promise.all(models.map(async (model) =>
      [model, await this.reader(model).findMany({ where: { companyId: user.companyId, deletedAt: null, flockBatchId: { in: ids } }, take: HISTORY_LIMIT })] as const)));
    return (await this.batchInfo(user.companyId, ids)).map((info) => buildBatchPage(info, this.batchRecords(history, info.id), today, withMoney));
  }

  private async analysis(module: string, user: AuthenticatedUser, query: BookQuery, period: Period, range: { gte: Date; lte: Date }, branchId: string | { in: string[] } | undefined, today: string, withMoney: boolean): Promise<Sheet[]> {
    const base = { companyId: user.companyId, deletedAt: null, ...(branchId ? { branchId } : {}) };

    if (module === "poultry") {
      const farmId = this.narrow(user, query.farmId, user.farmIds, "farm");
      const farm = { ...base, ...(farmId ? { farmId } : {}) };
      const batches = await this.prisma.flockBatch.findMany({
        where: { ...farm, ...(query.flockBatchId ? { id: query.flockBatchId } : {}) },
        select: {
          id: true, code: true, name: true, birdType: true, status: true, startDate: true, openingBirdCount: true,
          farm: { select: { name: true } }, poultryHouse: { select: { name: true } },
          mortalityRecords: { where: { deletedAt: null }, select: { birdCount: true } },
          poultryTransferRecords: { where: { deletedAt: null }, select: { birdCount: true, isFullBatchRelocation: true, fromFarmId: true, toFarmId: true, status: true } },
          countAdjustments: { where: { deletedAt: null }, select: { delta: true } },
        },
        orderBy: { code: "asc" },
      });
      const records = { companyId: user.companyId, deletedAt: null, flockBatchId: { in: batches.map((b) => b.id) }, recordDate: range };
      const [eggs, deaths, feed, supplies] = await Promise.all([
        this.prisma.eggProductionRecord.findMany({ where: records, select: { flockBatchId: true, recordDate: true, goodEggs: true, crackedEggs: true, dirtyEggs: true, brokenEggs: true, rejectedEggs: true }, take: LIMIT, orderBy: { recordDate: "desc" } }),
        this.prisma.mortalityRecord.findMany({ where: records, select: { flockBatchId: true, recordDate: true, birdCount: true, isCulling: true, reason: true }, take: LIMIT, orderBy: { recordDate: "desc" } }),
        this.prisma.feedConsumptionRecord.findMany({ where: records, select: { flockBatchId: true, recordDate: true, quantityKg: true, costAmount: true, feedProduct: { select: { name: true } } }, take: LIMIT, orderBy: { recordDate: "desc" } }),
        // Supplies go to a farm's store, so a batch choice cannot narrow them.
        this.prisma.feedReceiptRecord.findMany({ where: { ...farm, receiptDate: range }, select: { receiptDate: true, quantityKg: true, totalCost: true, sourceType: true, supplierName: true, farm: { select: { name: true } }, warehouse: { select: { name: true } }, feedProduct: { select: { name: true } } }, take: LIMIT, orderBy: { receiptDate: "desc" } }),
      ]);
      const live = (b: (typeof batches)[number]) => Math.max(0,
        b.openingBirdCount
        - b.mortalityRecords.reduce((s, r) => s + r.birdCount, 0)
        - b.poultryTransferRecords.filter((t) => !t.isFullBatchRelocation && t.fromFarmId !== t.toFarmId && t.status !== "CANCELLED").reduce((s, t) => s + t.birdCount, 0)
        + b.countAdjustments.reduce((s, a) => s + a.delta, 0));
      // Closed batches with nothing in these dates would only be noise.
      const used = new Set([...eggs, ...deaths, ...feed].map((r) => r.flockBatchId));
      return buildPoultrySheets({
        batches: batches.filter((b) => b.status === "ACTIVE" || used.has(b.id)).map((b) => ({
          id: b.id, code: b.code, name: b.name, farm: b.farm?.name ?? "", house: b.poultryHouse?.name ?? "Several houses", birdType: String(b.birdType),
          active: b.status === "ACTIVE", startDate: dayKey(b.startDate), openingBirds: b.openingBirdCount, liveBirds: b.status === "ACTIVE" ? live(b) : 0,
        })),
        eggs: eggs.map((r) => ({ batchId: r.flockBatchId, date: dayKey(r.recordDate), good: r.goodEggs, cracked: r.crackedEggs, dirty: r.dirtyEggs, broken: r.brokenEggs, rejected: r.rejectedEggs })),
        deaths: deaths.map((r) => ({ batchId: r.flockBatchId, date: dayKey(r.recordDate), birds: r.birdCount, culled: r.isCulling, reason: r.reason ?? "" })),
        feed: feed.map((r) => ({ batchId: r.flockBatchId, date: dayKey(r.recordDate), feed: r.feedProduct?.name ?? "", kg: num(r.quantityKg), cost: r.costAmount === null ? null : num(r.costAmount) })),
        supplies: supplies.map((r) => ({ date: dayKey(r.receiptDate), farm: r.farm.name, store: r.warehouse.name, feed: r.feedProduct.name, source: String(r.sourceType).replace(/_/g, " "), supplier: r.supplierName ?? "", kg: num(r.quantityKg), cost: r.totalCost === null ? null : num(r.totalCost) })),
      }, period, today, withMoney);
    }

    const siteId = this.narrow(user, query.productionSiteId, user.productionSiteIds, "production site");
    const site = { ...base, ...(siteId ? { productionSiteId: siteId } : {}) };

    if (module === "feed") {
      const batches = await this.prisma.feedProductionBatch.findMany({
        where: { ...site, productionDate: range },
        select: { id: true, batchNumber: true, productionDate: true, producedQuantityKg: true, wastageKg: true, status: true, finishedProductId: true, productionSite: { select: { name: true } } },
        take: LIMIT, orderBy: { productionDate: "desc" },
      });
      const ids = batches.map((b) => b.id);
      const fromSite = siteId ? { productionBatch: { productionSiteId: siteId } } : {};
      const [usage, costs, transfers, sales, stock] = await Promise.all([
        this.prisma.feedRawMaterialUsage.findMany({ where: { companyId: user.companyId, deletedAt: null, productionBatchId: { in: ids } }, select: { productionBatchId: true, quantityKg: true, wastageKg: true, unitCost: true, rawMaterial: { select: { name: true } } }, take: LIMIT }),
        this.prisma.feedProductionCost.findMany({ where: { companyId: user.companyId, deletedAt: null, productionBatchId: { in: ids } }, select: { productionBatchId: true, rawMaterialCost: true, laborCost: true, packagingCost: true, overheadCost: true } }),
        this.prisma.feedInternalTransfer.findMany({ where: { ...base, ...fromSite, transferDate: range }, select: { transferDate: true, quantityKg: true, status: true, product: { select: { name: true } }, toFarm: { select: { name: true } } }, take: LIMIT }),
        this.prisma.feedExternalSale.findMany({ where: { ...base, ...fromSite, saleDate: range }, select: { saleDate: true, productId: true, customerName: true, quantityKg: true, totalValue: true }, take: LIMIT }),
        this.prisma.finishedFeedStock.findMany({ where: { ...site, quantityKg: { gt: 0 } }, select: { quantityKg: true, product: { select: { name: true } }, productionSite: { select: { name: true } } }, take: LIMIT }),
      ]);
      const productIds = [...new Set([...batches.map((b) => b.finishedProductId), ...sales.map((s) => s.productId)])];
      const products = await this.prisma.product.findMany({ where: { companyId: user.companyId, id: { in: productIds } }, select: { id: true, name: true } });
      const productName = new Map(products.map((p) => [p.id, p.name]));
      const costOf = new Map<string, number>();
      for (const c of costs) costOf.set(c.productionBatchId, (costOf.get(c.productionBatchId) ?? 0) + num(c.rawMaterialCost) + num(c.laborCost) + num(c.packagingCost) + num(c.overheadCost));
      const held = new Map<string, { product: string; site: string; kg: number }>();
      for (const s of stock) {
        const key = `${s.product.name}|${s.productionSite.name}`;
        const row = held.get(key) ?? { product: s.product.name, site: s.productionSite.name, kg: 0 };
        row.kg += num(s.quantityKg);
        held.set(key, row);
      }
      return buildFeedSheets({
        batches: batches.map((b) => ({ id: b.id, number: b.batchNumber, date: dayKey(b.productionDate), site: b.productionSite.name, product: productName.get(b.finishedProductId) ?? "", kg: num(b.producedQuantityKg), wasteKg: num(b.wastageKg), status: String(b.status).replace(/_/g, " "), cost: costOf.get(b.id) ?? null })),
        usage: usage.map((u) => ({ batchId: u.productionBatchId, material: u.rawMaterial.name, kg: num(u.quantityKg), wasteKg: num(u.wastageKg), unitCost: num(u.unitCost) })),
        transfers: transfers.map((t) => ({ date: dayKey(t.transferDate), product: t.product.name, farm: t.toFarm?.name ?? "", kg: num(t.quantityKg), status: String(t.status).replace(/_/g, " ") })),
        sales: sales.map((s) => ({ date: dayKey(s.saleDate), product: productName.get(s.productId) ?? "", customer: s.customerName ?? "", kg: num(s.quantityKg), value: num(s.totalValue) })),
        stock: [...held.values()].sort((a, b) => a.product.localeCompare(b.product)),
      }, period, withMoney);
    }

    const batches = await this.prisma.soyaProcessingBatch.findMany({
      where: { ...site, processingDate: range },
      select: { id: true, batchNumber: true, processingDate: true, status: true, beansUsedKg: true, productionSite: { select: { name: true } } },
      take: LIMIT, orderBy: { processingDate: "desc" },
    });
    const of = { companyId: user.companyId, deletedAt: null, productionBatchId: { in: batches.map((b) => b.id) } };
    const [cake, oil, waste, intakes] = await Promise.all([
      this.prisma.soyaCakeOutput.findMany({ where: of, select: { productionBatchId: true, quantityKg: true } }),
      this.prisma.soyaOilOutput.findMany({ where: of, select: { productionBatchId: true, quantityLitres: true } }),
      this.prisma.soyaWasteRecord.findMany({ where: of, select: { productionBatchId: true, quantityKg: true, reason: true } }),
      this.prisma.soyaBeanIntake.findMany({ where: { ...site, receivedAt: range }, select: { receivedAt: true, receiptNumber: true, supplierName: true, quantityKg: true, moisturePercent: true, qualityStatus: true, totalCost: true, productionSiteId: true }, take: LIMIT }),
    ]);
    const siteNames = new Map((await this.prisma.productionSite.findMany({ where: { companyId: user.companyId }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const totalBy = <T extends { productionBatchId: string }>(rows: T[], pick: (row: T) => unknown) => {
      const map = new Map<string, number>();
      for (const row of rows) map.set(row.productionBatchId, (map.get(row.productionBatchId) ?? 0) + num(pick(row)));
      return map;
    };
    const cakeBy = totalBy(cake, (r) => r.quantityKg), oilBy = totalBy(oil, (r) => r.quantityLitres), wasteBy = totalBy(waste, (r) => r.quantityKg);
    return buildSoyaSheets({
      batches: batches.map((b) => ({ id: b.id, number: b.batchNumber, date: dayKey(b.processingDate), site: b.productionSite.name, status: String(b.status).replace(/_/g, " "), beansKg: num(b.beansUsedKg), cakeKg: cakeBy.get(b.id) ?? 0, oilL: oilBy.get(b.id) ?? 0, wasteKg: wasteBy.get(b.id) ?? 0 })),
      intakes: intakes.map((i) => ({ date: dayKey(i.receivedAt), receipt: i.receiptNumber, supplier: i.supplierName, site: siteNames.get(i.productionSiteId) ?? "", kg: num(i.quantityKg), moisture: i.moisturePercent === null ? null : num(i.moisturePercent), quality: String(i.qualityStatus).replace(/_/g, " "), cost: num(i.totalCost) })),
      waste: waste.map((w) => ({ batchId: w.productionBatchId, kg: num(w.quantityKg), reason: w.reason ?? "" })),
    }, period, withMoney);
  }


  async excel(user: AuthenticatedUser, module: string, query: BookQuery, meta: { ipAddress?: string; userAgent?: string } = {}) {
    const book = viewOf(await this.book(user, module, query), query);
    if (!book.sheets.length) throw new NotFoundException("That sheet is not in this report. Refresh and try again.");
    const part = query.sheet ? book.sheets[0].name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() : "report";
    const company = await this.prisma.company.findFirst({ where: { id: user.companyId }, select: { name: true } });
    const buffer = await writeBook(book, { company: company?.name, preparedBy: user.fullName });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "EXPORT", entityType: "ReportBook", summary: `Exported the ${book.title.toLowerCase()}${query.sheet ? `, sheet ${book.sheets[0].name}` : ""} (${book.period.from} to ${book.period.to})`, ipAddress: meta.ipAddress, userAgent: meta.userAgent });
    return { buffer, filename: `${book.module}-${part}-${book.period.from}-to-${book.period.to}.xlsx` };
  }
}

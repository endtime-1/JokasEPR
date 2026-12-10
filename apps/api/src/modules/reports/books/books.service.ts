import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { AuditService } from "../../audit/audit.service";
import { PrismaService } from "../../prisma/prisma.service";
import { Book, Period, Sheet, dayKey, num, previousPeriod } from "./book.types";
import { writeBook } from "./book.workbook";
import { buildFeedSheets } from "./feed.book";
import { buildPoultrySheets } from "./poultry.book";
import { buildSoyaSheets } from "./soya.book";

export type BookQuery = { from?: string; to?: string; branchId?: string; farmId?: string; flockBatchId?: string; productionSiteId?: string };

const MODULES = [
  { key: "poultry", title: "Poultry", permission: PERMISSIONS.POULTRY_READ },
  { key: "feed", title: "Feed mill", permission: PERMISSIONS.FEED_READ },
  { key: "soya", title: "Soya", permission: PERMISSIONS.SOYA_READ },
] as const;
type ModuleKey = (typeof MODULES)[number]["key"];

const MAX_DAYS = 400;
const LIMIT = 20_000;

@Injectable()
export class BooksService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private may(user: AuthenticatedUser, permission: string) {
    return user.hasGlobalAccess || user.permissions.includes(permission);
  }

  list(user: AuthenticatedUser) {
    return { data: MODULES.filter((m) => this.may(user, m.permission)).map(({ key, title }) => ({ key, title })) };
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

  async book(user: AuthenticatedUser, module: string, query: BookQuery): Promise<Book> {
    const found = MODULES.find((m) => m.key === module);
    if (!found) throw new NotFoundException("There is no report for that module.");
    if (!this.may(user, found.permission)) throw new ForbiddenException("You do not have permission to view this report.");

    const today = new Date().toISOString().slice(0, 10);
    const period = this.period(query, today);
    const withMoney = this.may(user, PERMISSIONS.FINANCE_READ);
    const range = { gte: new Date(`${previousPeriod(period).from}T00:00:00.000Z`), lte: new Date(`${period.to}T23:59:59.999Z`) };
    const branchId = this.narrow(user, query.branchId, user.branchIds, "branch");

    const sheets = await this.sheets(found.key, user, query, period, range, branchId, today, withMoney);
    return {
      module: found.key,
      title: `${found.title} report`,
      period,
      scope: await this.scopeLabel(user.companyId, found.key, query),
      generatedAt: new Date().toISOString(),
      sheets,
    };
  }

  private async scopeLabel(companyId: string, module: ModuleKey, query: BookQuery) {
    const [branch, farm, batch, site] = await Promise.all([
      query.branchId ? this.prisma.branch.findFirst({ where: { companyId, id: query.branchId }, select: { name: true } }) : null,
      module === "poultry" && query.farmId ? this.prisma.farm.findFirst({ where: { companyId, id: query.farmId }, select: { name: true } }) : null,
      module === "poultry" && query.flockBatchId ? this.prisma.flockBatch.findFirst({ where: { companyId, id: query.flockBatchId }, select: { code: true } }) : null,
      module !== "poultry" && query.productionSiteId ? this.prisma.productionSite.findFirst({ where: { companyId, id: query.productionSiteId }, select: { name: true } }) : null,
    ]);
    return [branch?.name ?? "All branches", farm?.name, batch ? `Batch ${batch.code}` : null, site?.name].filter(Boolean).join(", ");
  }

  private async sheets(module: ModuleKey, user: AuthenticatedUser, query: BookQuery, period: Period, range: { gte: Date; lte: Date }, branchId: string | { in: string[] } | undefined, today: string, withMoney: boolean): Promise<Sheet[]> {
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
    const book = await this.book(user, module, query);
    const company = await this.prisma.company.findFirst({ where: { id: user.companyId }, select: { name: true } });
    const buffer = await writeBook(book, { company: company?.name, preparedBy: user.fullName });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "EXPORT", entityType: "ReportBook", summary: `Exported the ${book.title.toLowerCase()} (${book.period.from} to ${book.period.to})`, ipAddress: meta.ipAddress, userAgent: meta.userAgent });
    return { buffer, filename: `${book.module}-report-${book.period.from}-to-${book.period.to}.xlsx` };
  }
}

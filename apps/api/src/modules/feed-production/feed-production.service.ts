import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { Prisma, FeedProductionOrderStatus, PaymentMethod } from "@prisma/client";
import { nextRef } from "../../common/next-ref";
import { withDbRetry } from "../../common/db-retry";
import { validateEnumFilter } from "../../common/utils/validate-enum-filter";
import { AuditService } from "../audit/audit.service";
import { LookupCacheService } from "../../common/services/lookup-cache.service";
import { WarehousePurposeService } from "../../common/services/warehouse-purpose.service";
import { PrismaService } from "../prisma/prisma.service";
import { SalesService } from "../sales/sales.service";
import { assertFeedBatchReversible, assertFeedOrdersReversible, deleteFeedOrderTx, refreshFeedOrderStatusTx, reverseFeedBatchTx } from "./feed-batch-reversal";
import {
  AddFeedFormulaIngredientDto,
  CreateFeedFormulaAlternativeDto,
  CreateFeedFormulaDto,
  CreateFeedFormulaVersionDto,
  CreateFeedInternalTransferDto,
  CreateFeedPackagingRecordDto,
  CreateFeedProductionBatchDto,
  CreateFeedProductionCostDto,
  CreateFeedProductionOrderDto,
  CreateFeedQualityCheckDto,
  CreateIngredientDto,
  FeedFormulaChoicesQueryDto,
  FeedProductionQueryDto,
  HiproPredictiveQueryDto,
  RecordExternalFeedSaleDto,
  SimulatePredictiveDto,
  UpdateFeedFormulaDto,
  UpdateFeedFormulaIngredientDto,
  ChangeFeedBatchProductDto,
  UpdateFeedProductionOrderDto,
  UpdateFeedQualityCheckStatusDto,
  UpdateIngredientDto
} from "./dto/feed-production.dto";
import { mayApproveOwnWork } from "../../common/utils/own-work";

type RequestContext = {
  ipAddress?: string;
  userAgent?: string;
};

type IngredientPlan = {
  ingredientId: string;
  productName: string;
  sku: string;
  quantityKg: number;
  unitCost: number;
  availableKg: number;
  shortageKg: number;
};

@Injectable()
export class FeedProductionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lookupCache: LookupCacheService,
    private readonly warehousePurpose: WarehousePurposeService,
    private readonly sales: SalesService
  ) {}

  // Optional period (startDate/endDate): narrows production, wastage and cost figures. With none, everything is all-time.
  async dashboard(user: AuthenticatedUser, rawQuery: FeedProductionQueryDto = {}) {
    const query: FeedProductionQueryDto = { ...rawQuery, endDate: rawQuery.endDate ? `${rawQuery.endDate.slice(0, 10)}T23:59:59.999Z` : undefined };
    const hasPeriod = !!(query.startDate || query.endDate);
    const batchRel = hasPeriod ? { productionBatch: this.dateRange(query, "productionDate") } : {};
    const [formulas, orders, batches, qualityChecks, finishedStockAgg, usageAgg, costs, stalledOrders, weekBatches, formulaStats, orderStats, systemAlerts, producedAgg, usageRows, stockRows] = await Promise.all([
      this.prisma.feedFormula.count({ where: this.formulaWhere(user, {}) }),
      this.prisma.feedProductionOrder.findMany({ where: this.orderWhere(user, {}), orderBy: { createdAt: "desc" }, take: 8 }),
      this.prisma.feedProductionBatch.findMany({
        where: this.batchWhere(user, {}),
        include: { finishedProduct: { select: { name: true, sku: true } }, productionSite: { select: { name: true, code: true } } },
        orderBy: { productionDate: "desc" },
        take: 8
      }),
      this.prisma.feedQualityCheck.count({ where: { ...this.qualityWhere(user, {}), status: "PENDING" } }),
      this.prisma.finishedFeedStock.aggregate({ where: this.finishedStockWhere(user, {}), _sum: { quantityKg: true, bag50KgCount: true } }),
      this.prisma.feedRawMaterialUsage.aggregate({ where: { ...this.usageWhere(user, {}), ...batchRel }, _sum: { quantityKg: true, wastageKg: true } }),
      this.prisma.feedProductionCost.aggregate({ where: { ...this.costWhere(user, {}), ...batchRel }, _sum: { rawMaterialCost: true, laborCost: true, packagingCost: true, overheadCost: true, expectedSalesValue: true } }),
      this.prisma.feedProductionOrder.findMany({
        where: { ...this.orderWhere(user, {}), status: { in: ["DRAFT", "APPROVED"] }, scheduledDate: { lt: new Date() } },
        select: { id: true, orderNumber: true, status: true, scheduledDate: true, plannedQuantityKg: true, formula: { select: { name: true, code: true } } },
        orderBy: { scheduledDate: "asc" },
        take: 5
      }),
      this.prisma.feedProductionBatch.findMany({
        where: { ...this.batchWhere(user, {}), ...this.dateRange(query, "productionDate") },
        select: { productionDate: true, producedQuantityKg: true, wastageKg: true },
        orderBy: { productionDate: "asc" }
      }),
      this.prisma.feedFormula.groupBy({ by: ["status"], where: { companyId: user.companyId, deletedAt: null }, _count: { status: true } }),
      this.prisma.feedProductionOrder.groupBy({ by: ["status"], where: { companyId: user.companyId, deletedAt: null }, _count: { status: true } }),
      this.prisma.dashboardAlert.findMany({
        where: { companyId: user.companyId, businessUnit: "FEED_MILL", status: "OPEN", deletedAt: null },
        select: { id: true, title: true, message: true, severity: true, occurredAt: true },
        orderBy: { occurredAt: "desc" },
        take: 10
      }),
      this.prisma.feedProductionBatch.aggregate({ where: { ...this.batchWhere(user, {}), ...this.dateRange(query, "productionDate") }, _sum: { producedQuantityKg: true } }),
      this.prisma.feedRawMaterialUsage.findMany({ where: { ...this.usageWhere(user, {}), ...batchRel }, select: { quantityKg: true, unitCost: true } }),
      this.prisma.finishedFeedStock.findMany({ where: this.finishedStockWhere(user, {}), select: { quantityKg: true, unitCost: true } })
    ]);

    // All-time totals come from aggregates — `batches` above is only the 8 most recent rows.
    const totalProducedKg = Number(producedAgg._sum.producedQuantityKg ?? 0);
    const totalFinishedKg = Number(finishedStockAgg._sum.quantityKg ?? 0);
    // Ingredient spend straight from batch usage (what was actually consumed),
    // falling back to separately-entered cost records only when there is none.
    const usageCost = usageRows.reduce((sum, row) => sum + Number(row.quantityKg) * Number(row.unitCost), 0);
    const rawMaterialCost = usageCost > 0 ? usageCost : Number(costs._sum.rawMaterialCost ?? 0);
    const stockValue = stockRows.reduce((sum, row) => sum + Number(row.quantityKg) * Number(row.unitCost), 0);
    const wastageKg = Number(usageAgg._sum.wastageKg ?? 0);
    const productionCost = rawMaterialCost + Number(costs._sum.laborCost ?? 0) + Number(costs._sum.packagingCost ?? 0) + Number(costs._sum.overheadCost ?? 0);
    const expectedSalesValue = Number(costs._sum.expectedSalesValue ?? 0);

    return {
      data: {
        formulaCount: formulas,
        openOrders: orderStats.filter((row) => ["DRAFT", "APPROVED", "IN_PROGRESS"].includes(row.status)).reduce((sum, row) => sum + row._count.status, 0),
        pendingQualityChecks: qualityChecks,
        totalProducedKg,
        producedBags: Math.round(totalProducedKg / 50),
        totalFinishedKg,
        bag50KgCount: finishedStockAgg._sum.bag50KgCount ?? 0,
        finishedValue: Number(stockValue.toFixed(2)),
        rawMaterialCost: Number(rawMaterialCost.toFixed(2)),
        wastageKg: Number(wastageKg.toFixed(2)),
        productionProfitMargin: this.margin(expectedSalesValue, productionCost),
        recentOrders: orders,
        recentBatches: batches,
        alerts: {
          stalledOrders: stalledOrders.map((o) => ({ id: o.id, orderNumber: o.orderNumber, status: o.status, scheduledDate: o.scheduledDate, plannedQuantityKg: Number(o.plannedQuantityKg), formula: o.formula })),
          pendingQC: qualityChecks,
          systemAlerts
        },
        trends: {
          production: weekBatches.map((b) => ({ date: b.productionDate, producedKg: Number(b.producedQuantityKg), wastageKg: Number(b.wastageKg) }))
        },
        formulaStats: formulaStats.map((row) => ({ status: row.status, count: row._count.status })),
        orderStats: orderStats.map((row) => ({ status: row.status, count: row._count.status }))
      }
    };
  }

  async options(user: AuthenticatedUser) {
    const cacheKey = `feed:opts:${user.companyId}:${user.hasGlobalAccess ? "g" : user.id}`;
    const cached = this.lookupCache.get<object>(cacheKey);
    if (cached) return cached;

    const [branches, productionSites, warehouses, farms, poultryHouses, rawMaterials, finishedFeeds, formulas, batches, marketTargets] = await Promise.all([
      // (readiness review 2026-08-24) Was missing entirely — the Create
      // Formula form had no way to offer a branch picker, so createFormula's
      // auto-default (single-branch companies only) was the only path
      // through, and a multi-branch company had no way to create a formula
      // at all. See createFormula's own comment for the full chain.
      this.prisma.branch.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(user.hasGlobalAccess || user.branchIds.length === 0 ? {} : { id: { in: user.branchIds } }) },
        select: { id: true, code: true, name: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.productionSite.findMany({
        where: {
          companyId: user.companyId,
          deletedAt: null,
          type: { in: ["FEED_PRODUCTION", "MIXED"] },
          ...(user.hasGlobalAccess || user.productionSiteIds.length === 0 ? {} : { id: { in: user.productionSiteIds } })
        },
        select: { id: true, branchId: true, code: true, name: true, type: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.warehouse.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(user.hasGlobalAccess || user.warehouseIds.length === 0 ? {} : { id: { in: user.warehouseIds } }) },
        select: { id: true, branchId: true, farmId: true, productionSiteId: true, code: true, name: true, type: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.farm.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(user.hasGlobalAccess || user.farmIds.length === 0 ? {} : { id: { in: user.farmIds } }) },
        select: { id: true, branchId: true, code: true, name: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.poultryHouse.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(user.hasGlobalAccess || user.farmIds.length === 0 ? {} : { farmId: { in: user.farmIds } }) },
        select: { id: true, farmId: true, code: true, name: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.product.findMany({
        where: { companyId: user.companyId, deletedAt: null, type: { in: ["RAW_MATERIAL", "SEMI_FINISHED", "CONSUMABLE"] } },
        select: { id: true, branchId: true, sku: true, name: true, uomId: true, feedForm: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.product.findMany({
        where: { companyId: user.companyId, deletedAt: null, type: "FINISHED_GOOD" },
        select: { id: true, branchId: true, sku: true, name: true, uomId: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.feedFormula.findMany({
        where: this.formulaWhere(user, {}),
        select: { id: true, branchId: true, code: true, name: true, feedType: true, finishedProductId: true, currentVersionNo: true, isDefault: true, alternativeOfId: true },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }]
      }),
      this.prisma.feedProductionBatch.findMany({
        where: this.batchWhere(user, {}),
        select: { id: true, batchNumber: true, finishedProductId: true, producedQuantityKg: true, status: true },
        orderBy: { productionDate: "desc" },
        take: 50
      }),
      // For the optional "produce for a market demand target" link on the
      // order form — only targets that are live enough to produce against.
      this.prisma.marketTarget.findMany({
        where: { companyId: user.companyId, deletedAt: null, status: "APPROVED", ...(user.hasGlobalAccess || user.branchIds.length === 0 ? {} : { OR: [{ branchId: null }, { branchId: { in: user.branchIds } }] }) },
        select: { id: true, targetNumber: true, title: true },
        orderBy: { periodStart: "desc" },
        take: 100
      })
    ]);

    // Every warehouse picker in this module is feed-related (raw materials,
    // finished feed, feed sales, feed transfers) — when purpose enforcement is
    // on, narrow the list to Feed Store / General so the wrong warehouse can't
    // be picked. Off: unchanged.
    const scopedWarehouses = await this.warehousePurpose.filterForOperation(user.companyId, warehouses, "feed-production.raw-materials");

    const result = {
      data: {
        branches, productionSites, warehouses: scopedWarehouses, farms, poultryHouses, rawMaterials, finishedFeeds, formulas, batches,
        marketTargets: marketTargets.map((t) => ({ id: t.id, name: `${t.targetNumber} · ${t.title}` }))
      }
    };
    this.lookupCache.set(cacheKey, result);
    return result;
  }

  async listFormulas(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.feedFormula.findMany({
      where: this.formulaWhere(user, query),
      include: {
        finishedProduct: { select: { id: true, name: true, sku: true } },
        ingredients: { where: { deletedAt: null }, include: { ingredient: { select: { id: true, name: true, sku: true } } }, orderBy: { sortOrder: "asc" } },
        versions: { orderBy: { versionNo: "desc" }, take: 1 }
      },
      orderBy: { createdAt: "desc" },
      take: query.limit ?? 200
    });
    return { data: data.map((formula) => ({ ...formula, costing: this.costFormula(formula) })) };
  }

  async getFormula(user: AuthenticatedUser, id: string) {
    const data = await this.prisma.feedFormula.findFirst({
      where: { ...this.formulaWhere(user, {}), id },
      include: {
        finishedProduct: { select: { id: true, name: true, sku: true } },
        ingredients: { where: { deletedAt: null }, include: { ingredient: { select: { id: true, name: true, sku: true } } }, orderBy: { sortOrder: "asc" } },
        versions: { orderBy: { versionNo: "desc" } },
        productionOrders: { orderBy: { createdAt: "desc" }, take: 20 }
      }
    });
    if (!data) {
      throw new NotFoundException("Feed formula was not found.");
    }
    return { data: { ...data, costing: this.costFormula(data) } };
  }

  async createFormula(user: AuthenticatedUser, dto: CreateFeedFormulaDto, context: RequestContext) {
    const finishedProduct = await this.getProduct(user.companyId, dto.finishedProductId);
    let branchId = dto.branchId ?? finishedProduct.branchId ?? user.branchIds[0];
    if (!branchId) {
      // (readiness review 2026-08-24) The formula-create form has no branch
      // field, and Settings → Products has no branch field either, so
      // finishedProduct.branchId is null for virtually every product in
      // practice — leaving user.branchIds[0] as the only fallback, which is
      // also empty for any global-access admin (empty means unrestricted,
      // not "no access"). That failed the common case of a single-branch
      // company outright with a confusing error instead of just using the
      // company's only branch.
      const branches = await this.prisma.branch.findMany({ where: { companyId: user.companyId, deletedAt: null }, select: { id: true } });
      if (branches.length === 1) branchId = branches[0].id;
    }
    if (!branchId) {
      throw new BadRequestException("A branch is required for this feed formula — this company has multiple branches, so one couldn't be picked automatically.");
    }
    this.assertBranchAccess(user, branchId);

    // M5: check for duplicate formula code before hitting the DB unique constraint
    const codeUpper = dto.code.toUpperCase();
    const existing = await this.prisma.feedFormula.findFirst({ where: { companyId: user.companyId, code: codeUpper, deletedAt: null } });
    if (existing) throw new ConflictException(`Formula code "${codeUpper}" is already in use.`);

    // The first formula for a product becomes its default; a later one for
    // the same product is an extra recipe until someone marks it default.
    const productHasDefault = await this.prisma.feedFormula.count({ where: { companyId: user.companyId, finishedProductId: finishedProduct.id, isDefault: true, deletedAt: null } });

    const formula = await this.prisma.feedFormula.create({
      data: {
        companyId: user.companyId,
        branchId,
        finishedProductId: finishedProduct.id,
        code: codeUpper,
        name: dto.name,
        feedType: dto.feedType,
        targetBatchKg: dto.targetBatchKg,
        status: dto.status ?? "DRAFT",
        isDefault: productHasDefault === 0,
        createdById: user.id,
        ingredients: dto.ingredients?.length
          ? {
              create: dto.ingredients.map((ingredient, index) => ({
                companyId: user.companyId,
                ingredientId: ingredient.ingredientId,
                quantityKg: ingredient.quantityKg,
                unitCost: ingredient.unitCost,
                sortOrder: ingredient.sortOrder ?? index + 1
              }))
            }
          : undefined
      },
      include: { ingredients: true }
    });

    // M8: invalidate options cache so new formula appears in dropdowns immediately
    this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);

    await this.writeAudit(user, "CREATE", "FeedFormula", formula.id, `Created feed formula ${formula.code}`, context, { branchId });
    return { data: formula };
  }

  // Another recipe for the same finished product — e.g. Chick Mash from local
  // soya next to the HiPro soya one. Product, branch and feed type are copied
  // from the formula it's made from, so it can never stock a different
  // product. Ingredients start as a copy unless the caller sends its own.
  async createAlternativeFormula(user: AuthenticatedUser, baseId: string, dto: CreateFeedFormulaAlternativeDto, context: RequestContext) {
    const base = await this.prisma.feedFormula.findFirst({
      where: { ...this.formulaWhere(user, {}), id: baseId },
      include: { ingredients: { where: { deletedAt: null }, orderBy: { sortOrder: "asc" } }, finishedProduct: { select: { name: true } } }
    });
    if (!base) throw new NotFoundException("Feed formula was not found.");
    this.assertBranchAccess(user, base.branchId);

    const codeUpper = dto.code.toUpperCase();
    const existing = await this.prisma.feedFormula.findFirst({ where: { companyId: user.companyId, code: codeUpper, deletedAt: null } });
    if (existing) throw new ConflictException(`Formula code "${codeUpper}" is already in use.`);

    const ingredients = dto.ingredients?.length
      ? dto.ingredients.map((ingredient, index) => ({ ingredientId: ingredient.ingredientId, quantityKg: ingredient.quantityKg, unitCost: ingredient.unitCost, sortOrder: ingredient.sortOrder ?? index + 1 }))
      : base.ingredients.map((ingredient) => ({ ingredientId: ingredient.ingredientId, quantityKg: ingredient.quantityKg, unitCost: ingredient.unitCost, sortOrder: ingredient.sortOrder }));
    if (!ingredients.length) throw new BadRequestException("Add at least one ingredient to the alternative formula.");

    const formula = await this.prisma.feedFormula.create({
      data: {
        companyId: user.companyId,
        branchId: base.branchId,
        finishedProductId: base.finishedProductId,
        // Always point at the group's original formula, so a chain of
        // alternatives still has one formula that owns the product.
        alternativeOfId: base.alternativeOfId ?? base.id,
        code: codeUpper,
        name: dto.name,
        feedType: base.feedType,
        targetBatchKg: dto.targetBatchKg ?? base.targetBatchKg,
        status: dto.status ?? "ACTIVE",
        isDefault: false,
        createdById: user.id,
        ingredients: { create: ingredients.map((ingredient) => ({ companyId: user.companyId, ...ingredient })) }
      },
      include: { ingredients: true }
    });
    this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);
    await this.writeAudit(user, "CREATE", "FeedFormula", formula.id, `Created feed formula ${formula.code} as an alternative of ${base.code} (makes ${base.finishedProduct.name})`, context, { branchId: base.branchId });
    return { data: formula };
  }

  // Marks the formula the system uses when it picks one for this product by
  // itself (sales shortfall orders, Market Planning). One per product.
  async setDefaultFormula(user: AuthenticatedUser, id: string, context: RequestContext) {
    const formula = await this.requireFormula(user, id);
    if (formula.status !== "ACTIVE") throw new BadRequestException("Only an active formula can be the default — set it to Active first.");
    await this.prisma.$transaction([
      this.prisma.feedFormula.updateMany({ where: { companyId: user.companyId, finishedProductId: formula.finishedProductId, isDefault: true, id: { not: id } }, data: { isDefault: false } }),
      this.prisma.feedFormula.update({ where: { id }, data: { isDefault: true, updatedById: user.id } })
    ]);
    this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);
    await this.writeAudit(user, "UPDATE", "FeedFormula", id, `Made ${formula.code} the default formula for its product`, context, { branchId: formula.branchId });
    return { data: { id, isDefault: true } };
  }

  // Every active formula that makes one product, with its cost and — given a
  // raw-material warehouse and quantity — whether that warehouse can cover it.
  async formulaChoices(user: AuthenticatedUser, query: FeedFormulaChoicesQueryDto) {
    const formulas = await this.prisma.feedFormula.findMany({
      where: { ...this.formulaWhere(user, {}), finishedProductId: query.productId, status: "ACTIVE" },
      include: { ingredients: { where: { deletedAt: null }, include: { ingredient: { select: { name: true, sku: true } } }, orderBy: { sortOrder: "asc" } } },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }]
    });
    const data = await Promise.all(formulas.map(async (formula) => {
      const costing = this.costFormula(formula);
      const availability = query.warehouseId && query.quantityKg && formula.ingredients.length
        ? await this.materialAvailability(user, formula.id, query.warehouseId, query.quantityKg)
        : null;
      return {
        id: formula.id,
        code: formula.code,
        name: formula.name,
        branchId: formula.branchId,
        isDefault: formula.isDefault,
        costPer100Kg: costing.costPer100Kg,
        costPer50KgBag: costing.costPer50KgBag,
        ingredientCount: formula.ingredients.length,
        availability: availability && {
          canProduce: availability.canProduce,
          shortages: availability.ingredients.filter((i) => i.shortageKg > 0).map((i) => ({ name: i.productName, neededKg: i.quantityKg, availableKg: i.availableKg, shortageKg: i.shortageKg }))
        }
      };
    }));
    return { data };
  }

  async addIngredient(user: AuthenticatedUser, formulaId: string, dto: AddFeedFormulaIngredientDto, context: RequestContext) {
    const formula = await this.requireFormula(user, formulaId);
    await this.getProduct(user.companyId, dto.ingredientId);
    const data = await this.prisma.feedFormulaIngredient.create({
      data: {
        companyId: user.companyId,
        formulaId,
        ingredientId: dto.ingredientId,
        quantityKg: dto.quantityKg,
        unitCost: dto.unitCost,
        sortOrder: dto.sortOrder ?? 0
      }
    });
    await this.writeAudit(user, "UPDATE", "FeedFormula", formula.id, `Added ingredient to feed formula ${formula.code}`, context, { branchId: formula.branchId });
    return { data };
  }

  // The finished product is what a batch posted from this formula puts into
  // the finished-goods store. It used to be fixed at creation — and the
  // create form pre-selected the first finished feed, so a formula saved
  // without touching that box (e.g. a concentrate saved as a mash) could
  // never be corrected. Changing it also moves the formula's orders that
  // haven't produced anything yet; batches already posted keep the product
  // they were stocked as (delete and re-post them to move that stock).
  async updateFormula(user: AuthenticatedUser, id: string, dto: UpdateFeedFormulaDto, context: RequestContext) {
    const formula = await this.requireFormula(user, id);
    const productChanged = dto.finishedProductId !== undefined && dto.finishedProductId !== formula.finishedProductId;
    // An alternative formula makes whatever its original formula makes —
    // change the product there and the whole group moves together.
    if (productChanged && formula.alternativeOfId) {
      const original = await this.prisma.feedFormula.findFirst({ where: { id: formula.alternativeOfId, companyId: user.companyId, deletedAt: null }, select: { code: true, name: true } });
      if (original) throw new BadRequestException(`"${formula.name}" is an alternative of ${original.code} (${original.name}) and always makes the same product. Change the finished product on ${original.code} instead — its alternatives follow it.`);
    }
    const newProduct = productChanged ? await this.getProduct(user.companyId, dto.finishedProductId as string) : null;
    // A formula can only be ordered at a production site in its own branch.
    // The branch was taken from the finished product at creation and could
    // never be changed, so a formula that landed in the wrong branch was
    // unusable.
    const branchChanged = dto.branchId !== undefined && dto.branchId !== formula.branchId;
    if (branchChanged) {
      const branch = await this.prisma.branch.findFirst({ where: { id: dto.branchId, companyId: user.companyId, deletedAt: null }, select: { id: true } });
      if (!branch) throw new NotFoundException("Branch was not found.");
      this.assertBranchAccess(user, branch.id);
    }
    let movedOrders = 0;
    let movedAlternatives = 0;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.feedFormula.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.targetBatchKg !== undefined && { targetBatchKg: dto.targetBatchKg }),
          ...(dto.status !== undefined && { status: dto.status }),
          ...(newProduct && { finishedProductId: newProduct.id }),
          ...(branchChanged && { branchId: dto.branchId }),
          updatedById: user.id,
        },
      });
      if (newProduct) {
        // The formula's alternatives move with it, so the group keeps
        // making one product.
        const alternatives = await tx.feedFormula.findMany({ where: { companyId: user.companyId, alternativeOfId: id, deletedAt: null }, select: { id: true } });
        const groupIds = [id, ...alternatives.map((a) => a.id)];
        if (alternatives.length) {
          await tx.feedFormula.updateMany({ where: { id: { in: alternatives.map((a) => a.id) } }, data: { finishedProductId: newProduct.id, updatedById: user.id } });
          movedAlternatives = alternatives.length;
        }
        // One default per product: if the product being moved into already
        // has one, it stays the default and the moved group's steps down.
        const targetHasDefault = await tx.feedFormula.count({ where: { companyId: user.companyId, finishedProductId: newProduct.id, isDefault: true, deletedAt: null, id: { notIn: groupIds } } });
        if (targetHasDefault) await tx.feedFormula.updateMany({ where: { id: { in: groupIds }, isDefault: true }, data: { isDefault: false } });
        const moved = await tx.feedProductionOrder.updateMany({
          where: { companyId: user.companyId, formulaId: { in: groupIds }, deletedAt: null, status: { in: ["DRAFT", "PENDING_STOCK_APPROVAL", "APPROVED"] }, batches: { none: { deletedAt: null } } },
          data: { finishedProductId: newProduct.id, updatedById: user.id }
        });
        movedOrders = moved.count;
      }
      return row;
    });
    if (newProduct) this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);
    const productNote = newProduct
      ? ` — finished product changed to ${newProduct.name}${movedAlternatives ? ` with its ${movedAlternatives} alternative formula(s)` : ""}${movedOrders ? ` (${movedOrders} unproduced order(s) updated)` : ""}`
      : "";
    await this.writeAudit(user, "UPDATE", "FeedFormula", id, `Updated feed formula ${formula.code}${productNote}`, context, { branchId: formula.branchId });
    return { data: updated };
  }

  async deleteFormula(user: AuthenticatedUser, id: string, context: RequestContext) {
    const formula = await this.requireFormula(user, id);
    const activeOrders = await this.prisma.feedProductionOrder.count({
      where: { companyId: user.companyId, formulaId: id, status: { in: ["DRAFT", "APPROVED", "IN_PROGRESS"] }, deletedAt: null }
    });
    if (activeOrders > 0) throw new BadRequestException("Cannot delete a formula with active production orders. Archive it first.");
    // @@unique([companyId, code]) isn't deletedAt-aware — without rewriting
    // the code here, deleting a formula and recreating one with the same
    // code fails the create with a unique-constraint error.
    await this.prisma.$transaction(async (tx) => {
      await tx.feedFormula.update({ where: { id }, data: { code: `${formula.code}__deleted_${id}`, deletedAt: new Date(), isDefault: false, updatedById: user.id } });
      // Deleting a group's original formula: its oldest alternative becomes
      // the new original, so the rest stay locked to the same product.
      const alternatives = await tx.feedFormula.findMany({ where: { companyId: user.companyId, alternativeOfId: id, deletedAt: null }, select: { id: true }, orderBy: { createdAt: "asc" } });
      if (alternatives.length) {
        const [heir, ...rest] = alternatives;
        await tx.feedFormula.update({ where: { id: heir.id }, data: { alternativeOfId: null } });
        if (rest.length) await tx.feedFormula.updateMany({ where: { id: { in: rest.map((r) => r.id) } }, data: { alternativeOfId: heir.id } });
      }
      // Deleting the default: the most recently updated active formula for
      // the product takes over — the one the system picked before defaults existed.
      if (formula.isDefault) {
        const next = await tx.feedFormula.findFirst({ where: { companyId: user.companyId, finishedProductId: formula.finishedProductId, status: "ACTIVE", deletedAt: null }, orderBy: { updatedAt: "desc" }, select: { id: true } });
        if (next) await tx.feedFormula.update({ where: { id: next.id }, data: { isDefault: true } });
      }
    });
    this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);
    await this.writeAudit(user, "DELETE", "FeedFormula", id, `Deleted formula ${formula.code}`, context, { branchId: formula.branchId });
    return { data: { ok: true } };
  }

  async updateFormulaIngredient(user: AuthenticatedUser, formulaId: string, ingredientId: string, dto: UpdateFeedFormulaIngredientDto, context: RequestContext) {
    const formula = await this.requireFormula(user, formulaId);
    const row = await this.prisma.feedFormulaIngredient.findFirst({ where: { id: ingredientId, formulaId, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Ingredient not found");
    const updated = await this.prisma.feedFormulaIngredient.update({
      where: { id: ingredientId },
      data: {
        ...(dto.quantityKg !== undefined && { quantityKg: dto.quantityKg }),
        ...(dto.unitCost !== undefined && { unitCost: dto.unitCost }),
      },
    });
    await this.writeAudit(user, "UPDATE", "FeedFormula", formulaId, `Updated ingredient in formula ${formula.code}`, context, { branchId: formula.branchId });
    return { data: updated };
  }

  async deleteFormulaIngredient(user: AuthenticatedUser, formulaId: string, ingredientId: string, context: RequestContext) {
    const formula = await this.requireFormula(user, formulaId);
    const row = await this.prisma.feedFormulaIngredient.findFirst({ where: { id: ingredientId, formulaId, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Ingredient not found");
    // H4: soft delete to preserve formula history and audit trail
    await this.prisma.feedFormulaIngredient.update({ where: { id: ingredientId }, data: { deletedAt: new Date() } });
    await this.writeAudit(user, "UPDATE", "FeedFormula", formulaId, `Removed ingredient from formula ${formula.code}`, context, { branchId: formula.branchId });
    return { data: { id: ingredientId } };
  }

  async createVersion(user: AuthenticatedUser, formulaId: string, dto: CreateFeedFormulaVersionDto, context: RequestContext) {
    const formula = await this.getFormulaForCosting(user, formulaId);
    // M7: prevent snapshotting a DRAFT formula — it would silently promote it to ACTIVE
    if (formula.status === "DRAFT") {
      throw new BadRequestException("Formula must be set to ACTIVE before a version snapshot can be taken. Update the formula status first.");
    }
    const costing = this.costFormula(formula);
    const latest = await this.prisma.feedFormulaVersion.findFirst({ where: { companyId: user.companyId, formulaId }, orderBy: { versionNo: "desc" } });
    const versionNo = (latest?.versionNo ?? 0) + 1;
    const data = await this.prisma.feedFormulaVersion.create({
      data: {
        companyId: user.companyId,
        formulaId,
        versionNo,
        status: dto.status ?? "ACTIVE",
        ingredientSnapshot: formula.ingredients.map((ingredient) => ({
          sku: ingredient.ingredient.sku,
          name: ingredient.ingredient.name,
          quantityKg: Number(ingredient.quantityKg),
          unitCost: Number(ingredient.unitCost)
        })),
        costPer100Kg: costing.costPer100Kg,
        costPer50KgBag: costing.costPer50KgBag,
        notes: dto.notes,
        createdById: user.id
      }
    });
    await this.prisma.feedFormula.update({ where: { id: formulaId }, data: { currentVersionNo: versionNo, status: dto.status ?? "ACTIVE", updatedById: user.id } });
    await this.writeAudit(user, "UPDATE", "FeedFormulaVersion", data.id, `Created formula version ${versionNo} for ${formula.code}`, context, { branchId: formula.branchId });
    return { data };
  }

  async formulaCosting(user: AuthenticatedUser, formulaId: string) {
    const formula = await this.getFormulaForCosting(user, formulaId);
    return { data: this.costFormula(formula) };
  }

  async listFormulaVersions(user: AuthenticatedUser, formulaId: string) {
    await this.requireFormula(user, formulaId);
    const data = await this.prisma.feedFormulaVersion.findMany({ where: { companyId: user.companyId, formulaId }, orderBy: { versionNo: "desc" } });
    return { data };
  }

  async listOrders(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.feedProductionOrder.findMany({
      where: this.orderWhere(user, query),
      include: {
        productionSite: { select: { id: true, code: true, name: true } },
        formula: { select: { id: true, code: true, name: true, feedType: true } },
        finishedProduct: { select: { id: true, name: true, sku: true } },
        batches: { where: { deletedAt: null }, select: { id: true, batchNumber: true, status: true, producedQuantityKg: true } }
      },
      orderBy: { scheduledDate: "desc" },
      take: query.limit ?? 200
    });
    return { data };
  }

  // One order with its formula, finished product, production site and batches (the
  // mobile app's order detail screen calls this; the route did not exist before).
  async getOrder(user: AuthenticatedUser, id: string) {
    const data = await this.prisma.feedProductionOrder.findFirst({
      where: { ...this.orderWhere(user, {} as FeedProductionQueryDto), id },
      include: {
        productionSite: { select: { id: true, code: true, name: true } },
        formula: { select: { id: true, code: true, name: true, feedType: true } },
        finishedProduct: { select: { id: true, name: true, sku: true } },
        batches: { where: { deletedAt: null }, select: { id: true, batchNumber: true, status: true, producedQuantityKg: true } }
      }
    });
    if (!data) throw new NotFoundException("Production order not found.");
    return { data };
  }

  async createOrder(user: AuthenticatedUser, dto: CreateFeedProductionOrderDto, context: RequestContext) {
    this.assertProductionSiteAccess(user, dto.productionSiteId);
    const [site, formula] = await Promise.all([
      this.getProductionSite(user.companyId, dto.productionSiteId),
      this.getFormulaForCosting(user, dto.formulaId)
    ]);
    if (site.branchId !== formula.branchId) {
      const branches = await this.prisma.branch.findMany({ where: { id: { in: [site.branchId, formula.branchId] } }, select: { id: true, name: true } });
      const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? "another branch";
      throw new BadRequestException(
        `Production site "${site.name}" is in ${branchName(site.branchId)}, but formula "${formula.name}" is in ${branchName(formula.branchId)}. ` +
          "Pick a production site in the formula's branch, or change the formula's branch under Feed Mill → Formulas → Edit."
      );
    }
    if (dto.marketTargetId) {
      const target = await this.prisma.marketTarget.findFirst({
        where: { id: dto.marketTargetId, companyId: user.companyId, deletedAt: null },
        select: { id: true }
      });
      if (!target) throw new BadRequestException("The linked market target was not found.");
    }

    const latestVersion = await this.prisma.feedFormulaVersion.findFirst({
      where: { companyId: user.companyId, formulaId: formula.id, status: "ACTIVE" },
      orderBy: { versionNo: "desc" }
    });
    const orderNumber = await nextRef(this.prisma, user.companyId, "FPO");
    const data = await this.prisma.feedProductionOrder.create({
      data: {
        companyId: user.companyId,
        branchId: site.branchId,
        productionSiteId: site.id,
        formulaId: formula.id,
        formulaVersionId: latestVersion?.id,
        finishedProductId: formula.finishedProductId,
        marketTargetId: dto.marketTargetId,
        orderNumber,
        plannedQuantityKg: dto.plannedQuantityKg,
        scheduledDate: new Date(dto.scheduledDate),
        status: "DRAFT",
        notes: dto.notes,
        createdById: user.id
      } as Prisma.FeedProductionOrderUncheckedCreateInput
    });

    // M6: check raw material availability and flag the order if stock is insufficient
    const availability = dto.rawMaterialWarehouseId
      ? await this.materialAvailability(user, formula.id, dto.rawMaterialWarehouseId, dto.plannedQuantityKg)
      : null;

    if (availability && !availability.canProduce) {
      await this.prisma.feedProductionOrder.update({ where: { id: data.id }, data: { status: "PENDING_STOCK_APPROVAL" } });
      await this.writeAudit(user, "CREATE", "FeedProductionOrder", data.id, `Created feed production order ${orderNumber} (awaiting stock)`, context, { branchId: site.branchId, productionSiteId: site.id });
      return { data: { ...data, status: "PENDING_STOCK_APPROVAL", availability } };
    }

    await this.writeAudit(user, "CREATE", "FeedProductionOrder", data.id, `Created feed production order ${orderNumber}`, context, { branchId: site.branchId, productionSiteId: site.id });
    return { data: { ...data, availability } };
  }

  async approveOrder(user: AuthenticatedUser, id: string, context: RequestContext) {
    const order = await this.requireOrder(user, id);
    // M1: block self-approval — committing production stock should require
    // segregation of duties. A single-operator operation turns this off under
    // Settings → User Access ("require a separate production approver").
    // Mill-originated orders (not raised from a sales order, market target or
    // production plan) are exempt: the Feed Mill manager plans their own
    // stock runs and must be able to approve and start them without waiting
    // for a demand signal from Sales or Market Planning.
    const millOriginated = !order.salesOrderId && !order.marketTargetId && !order.productionPlanId && !order.productionPlanItemId;
    if (order.createdById === user.id && !mayApproveOwnWork(user) && !millOriginated && (await this.requiresSeparateApprover(user.companyId))) {
      throw new ForbiddenException(
        "You cannot approve a production order you created — a different manager must approve it. " +
          "If you run production single-handed, an admin can turn off \"require a separate production approver\" under Settings → User Access."
      );
    }
    if (!["DRAFT", "PENDING_STOCK_APPROVAL"].includes(order.status)) {
      throw new BadRequestException(`Order cannot be approved from status "${order.status}".`);
    }
    const data = await this.prisma.feedProductionOrder.update({
      where: { id },
      data: { status: "APPROVED", approvedById: user.id, approvedAt: new Date(), updatedById: user.id }
    });
    await this.writeAudit(user, "APPROVE", "FeedProductionOrder", id, `Approved feed production order ${order.orderNumber}`, context, { branchId: order.branchId, productionSiteId: order.productionSiteId });
    return { data };
  }

  async updateOrder(user: AuthenticatedUser, id: string, dto: UpdateFeedProductionOrderDto, context: RequestContext) {
    const order = await this.requireOrder(user, id);
    if (!["DRAFT", "PENDING_STOCK_APPROVAL"].includes(order.status)) {
      throw new BadRequestException(`Only DRAFT or PENDING_STOCK_APPROVAL orders can be edited. Current status: "${order.status}".`);
    }
    const data = await this.prisma.feedProductionOrder.update({
      where: { id },
      data: {
        ...(dto.plannedQuantityKg !== undefined && { plannedQuantityKg: dto.plannedQuantityKg }),
        ...(dto.scheduledDate !== undefined && { scheduledDate: new Date(dto.scheduledDate) }),
        ...(dto.notes !== undefined && { notes: dto.notes }),
        updatedById: user.id
      }
    });
    await this.writeAudit(user, "UPDATE", "FeedProductionOrder", id, `Edited feed production order ${order.orderNumber}`, context, { branchId: order.branchId, productionSiteId: order.productionSiteId });
    return { data };
  }

  async cancelOrder(user: AuthenticatedUser, id: string, context: RequestContext) {
    const order = await this.requireOrder(user, id);
    // Approval doesn't reserve or move any stock, so an approved order that
    // hasn't posted a batch yet is still safe to cancel.
    if (!["DRAFT", "PENDING_STOCK_APPROVAL", "APPROVED"].includes(order.status)) {
      throw new BadRequestException(`Only draft, pending or approved orders can be cancelled. Current status: "${order.status}".`);
    }
    const hasBatches = await this.prisma.feedProductionBatch.count({ where: { companyId: user.companyId, productionOrderId: id, deletedAt: null } });
    if (hasBatches > 0) throw new BadRequestException("Cannot cancel an order that already has posted batches.");
    const data = await this.prisma.feedProductionOrder.update({
      where: { id },
      data: { status: "CANCELLED", updatedById: user.id }
    });
    await this.writeAudit(user, "UPDATE", "FeedProductionOrder", id, `Cancelled feed production order ${order.orderNumber}`, context, { branchId: order.branchId, productionSiteId: order.productionSiteId });
    return { data };
  }

  // Close an order short. Posting batches only auto-completes an order once
  // the full planned kg is produced; a run that comes in under plan (the
  // usual case) otherwise sits IN_PROGRESS forever.
  async completeOrder(user: AuthenticatedUser, id: string, context: RequestContext) {
    const order = await this.requireOrder(user, id);
    if (order.status !== "IN_PROGRESS") {
      throw new BadRequestException(`Only an in-progress order can be marked complete. Current status: "${order.status}".`);
    }
    const produced = await this.prisma.feedProductionBatch.aggregate({
      where: { companyId: user.companyId, productionOrderId: id, deletedAt: null },
      _sum: { producedQuantityKg: true }
    });
    const producedKg = Number(produced._sum.producedQuantityKg ?? 0);
    if (producedKg <= 0) throw new BadRequestException("Post at least one batch before marking the order complete.");
    const data = await this.prisma.feedProductionOrder.update({
      where: { id },
      data: { status: "COMPLETED", updatedById: user.id }
    });
    await this.writeAudit(user, "UPDATE", "FeedProductionOrder", id, `Marked feed production order ${order.orderNumber} complete at ${producedKg} of ${Number(order.plannedQuantityKg)} kg`, context, { branchId: order.branchId, productionSiteId: order.productionSiteId });
    return { data };
  }

  // Soft delete, at any stage. Every batch still live on the order is
  // reversed first (see reverseBatchTx): raw materials go back to the store
  // they were issued from and the finished feed comes back out of stock. The
  // whole thing is one transaction — if any batch's feed has already been
  // sold, transferred or dispatched, nothing is deleted.
  async deleteOrder(user: AuthenticatedUser, id: string, context: RequestContext) {
    const order = await this.requireOrder(user, id);
    await assertFeedOrdersReversible(this.prisma, user.companyId, [id]);
    let reversedCount = 0;
    const data = await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      reversedCount = await deleteFeedOrderTx(tx, user, id);
      return tx.feedProductionOrder.findUniqueOrThrow({ where: { id } });
    }), { label: "FeedProductionService.deleteOrder" });
    if (reversedCount > 0) this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);
    const reversed = reversedCount > 0 ? ` and reversed ${reversedCount} posted batch(es)` : "";
    await this.writeAudit(user, "DELETE", "FeedProductionOrder", id, `Deleted feed production order ${order.orderNumber}${reversed}`, context, { branchId: order.branchId, productionSiteId: order.productionSiteId });
    return { data };
  }

  // Deletes one posted batch and undoes its stock effect (see reverseBatchTx).
  // The order it belongs to drops back to APPROVED / IN_PROGRESS to match
  // what is still produced against it.
  async deleteBatch(user: AuthenticatedUser, id: string, context: RequestContext) {
    const batch = await this.assertBatchReversible(user, id);
    await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM FeedProductionOrder WHERE id = ${batch.productionOrderId} FOR UPDATE`;
      await reverseFeedBatchTx(tx, user, id);
      await refreshFeedOrderStatusTx(tx, user, batch.productionOrderId);
    }), { label: "FeedProductionService.deleteBatch" });
    this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);
    await this.writeAudit(user, "DELETE", "FeedProductionBatch", id, `Deleted feed production batch ${batch.batchNumber} — raw materials returned to store, finished feed removed`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data: { id } };
  }

  // Re-stocks a posted batch as a different finished product, in the same
  // warehouse — for feed that went in under the wrong product (e.g. a Layer 1
  // Concentrate run credited to Layer 1 Mash because the formula or the
  // market target line pointed at the wrong product). The raw-material side
  // is untouched. The batch's own lot moves as a whole, so it's only allowed
  // while none of that feed has been sold, transferred or used; the output
  // movement is rewritten rather than reversed, so the warehouse log shows
  // the batch under the right product instead of an entry plus an undo.
  async changeBatchProduct(user: AuthenticatedUser, id: string, dto: ChangeFeedBatchProductDto, context: RequestContext) {
    const batch = await this.prisma.feedProductionBatch.findFirst({ where: { ...this.batchWhere(user, {}), id } });
    if (!batch) throw new NotFoundException("Feed production batch was not found.");
    if (batch.finishedProductId === dto.finishedProductId) throw new BadRequestException("The batch is already stocked as that product.");
    const [oldProduct, newProduct] = await Promise.all([
      this.getProduct(user.companyId, batch.finishedProductId),
      this.getProduct(user.companyId, dto.finishedProductId)
    ]);
    await assertFeedBatchReversible(this.prisma, user.companyId, batch);
    const refs: Prisma.StockMovementWhereInput[] = [{ referenceType: "FeedProductionBatch", referenceId: id }];
    if (batch.productionExecutionId) refs.push({ referenceType: "ProductionExecution", referenceId: batch.productionExecutionId });
    const movedMsg = `Batch ${batch.batchNumber} can't be moved — some of its feed has already been sold, transferred or used as ${oldProduct.name}.`;

    await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      const outputs = await tx.stockMovement.findMany({ where: { companyId: user.companyId, OR: refs, movementType: "PRODUCTION_OUTPUT", deletedAt: null } });
      if (!outputs.length) throw new BadRequestException(`No finished-goods entry was found for batch ${batch.batchNumber}.`);
      for (const output of outputs) {
        const qty = Number(output.quantity);
        const warehouseId = output.toWarehouseId ?? output.warehouseId;
        if (!warehouseId || !output.inventoryItemId) throw new BadRequestException(movedMsg);
        const oldLot = output.stockBatchId ? await tx.stockBatch.findFirst({ where: { id: output.stockBatchId, deletedAt: null } }) : null;
        if (oldLot) {
          const lotUpdate = await tx.stockBatch.updateMany({
            where: { id: oldLot.id, quantityRemaining: { gte: qty } },
            data: { quantityRemaining: { decrement: qty }, deletedAt: new Date(), batchNumber: `${oldLot.batchNumber}__MOVED_${oldLot.id}` }
          });
          if (lotUpdate.count === 0) throw new BadRequestException(movedMsg);
        }
        const oldInv = await tx.inventoryItem.updateMany({
          where: { id: output.inventoryItemId, quantityOnHand: { gte: qty } },
          data: { quantityOnHand: { decrement: qty }, updatedById: user.id }
        });
        if (oldInv.count === 0) throw new BadRequestException(movedMsg);

        const newInv = await tx.inventoryItem.upsert({
          where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId, productId: newProduct.id } },
          update: { deletedAt: null, quantityOnHand: { increment: qty }, updatedById: user.id },
          create: {
            companyId: user.companyId,
            branchId: batch.branchId,
            warehouseId,
            productionSiteId: batch.productionSiteId,
            productId: newProduct.id,
            uomId: newProduct.uomId,
            quantityOnHand: qty,
            createdById: user.id
          }
        });
        const newLot = await tx.stockBatch.create({
          data: {
            companyId: user.companyId,
            branchId: batch.branchId,
            warehouseId,
            productionSiteId: batch.productionSiteId,
            productId: newProduct.id,
            inventoryItemId: newInv.id,
            uomId: newProduct.uomId,
            batchNumber: batch.batchNumber,
            status: oldLot?.status ?? "AVAILABLE",
            quantityReceived: qty,
            quantityRemaining: qty,
            unitCost: oldLot?.unitCost ?? output.unitCost ?? 0,
            manufactureDate: oldLot?.manufactureDate ?? batch.productionDate,
            createdById: user.id
          } as Prisma.StockBatchUncheckedCreateInput
        });
        await tx.stockMovement.update({
          where: { id: output.id },
          data: { productId: newProduct.id, inventoryItemId: newInv.id, stockBatchId: newLot.id, uomId: newProduct.uomId }
        });
      }
      await tx.finishedFeedStock.updateMany({ where: { companyId: user.companyId, productionBatchId: id, deletedAt: null }, data: { productId: newProduct.id } });
      await tx.feedProductionBatch.update({ where: { id }, data: { finishedProductId: newProduct.id, updatedById: user.id } });
      // Keep the order in step once every batch on it is the new product,
      // so its next batch is stocked correctly too.
      const stillOld = await tx.feedProductionBatch.count({ where: { companyId: user.companyId, productionOrderId: batch.productionOrderId, deletedAt: null, finishedProductId: { not: newProduct.id } } });
      if (stillOld === 0) {
        await tx.feedProductionOrder.update({ where: { id: batch.productionOrderId }, data: { finishedProductId: newProduct.id, updatedById: user.id } });
      }
    }), { label: "FeedProductionService.changeBatchProduct" });

    this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);
    await this.writeAudit(user, "UPDATE", "FeedProductionBatch", id, `Moved batch ${batch.batchNumber} (${Number(batch.producedQuantityKg)} kg) from ${oldProduct.name} to ${newProduct.name}`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data: { id, finishedProductId: newProduct.id } };
  }

  // Pre-flight for a batch delete, outside the transaction so the user gets
  // a clear reason. The finished-goods guards inside reverseBatchTx are the
  // race-safe backstop.
  private async assertBatchReversible(user: AuthenticatedUser, id: string) {
    const batch = await this.prisma.feedProductionBatch.findFirst({ where: { ...this.batchWhere(user, {}), id } });
    if (!batch) throw new NotFoundException("Feed production batch was not found.");
    await assertFeedBatchReversible(this.prisma, user.companyId, batch);
    return batch;
  }

  async orderAvailability(user: AuthenticatedUser, id: string, warehouseId: string) {
    const order = await this.requireOrder(user, id);
    return { data: await this.materialAvailability(user, order.formulaId, warehouseId, Number(order.plannedQuantityKg)) };
  }

  async createBatch(user: AuthenticatedUser, dto: CreateFeedProductionBatchDto, context: RequestContext) {
    // Idempotency (DB stability audit, 2026-08-16): mirrors the existing
    // Payment/SalesOrder/CustomerPayment pattern — a client retry after a
    // dropped response used to post the same production run twice, each one
    // consuming raw materials and crediting finished goods a second time.
    if (dto.idempotencyKey) {
      const existing = await this.findBatchByIdempotencyKey(user.companyId, dto.idempotencyKey);
      if (existing) return { data: existing };
    }
    this.assertWarehouseAccess(user, dto.rawMaterialWarehouseId);
    this.assertWarehouseAccess(user, dto.finishedWarehouseId);
    const [rawWh, finWh] = await Promise.all([
      this.prisma.warehouse.findFirst({ where: { id: dto.rawMaterialWarehouseId, companyId: user.companyId, deletedAt: null }, select: { id: true, type: true, name: true, code: true, branchId: true } }),
      this.prisma.warehouse.findFirst({ where: { id: dto.finishedWarehouseId, companyId: user.companyId, deletedAt: null }, select: { id: true, type: true, name: true, code: true, branchId: true } }),
    ]);
    if (!rawWh || !finWh) throw new NotFoundException("Warehouse not found.");
    await this.warehousePurpose.assert(user, rawWh, "feed-production.raw-materials", { overrideReason: dto.purposeOverrideReason, context });
    await this.warehousePurpose.assert(user, finWh, "feed-production.finished", { overrideReason: dto.purposeOverrideReason, context });
    const order = await this.getOrderForBatch(user, dto.productionOrderId);
    const formula = order.formula;
    const inputQuantityKg = dto.producedQuantityKg + (dto.wastageKg ?? 0);

    // H7: enforce planned quantity cap — prevent unlimited batches from one
    // order. Fast-fail UX check only, so an obviously-over-cap request
    // doesn't waste the material-availability check below — the real,
    // race-safe guard is the locked re-check inside the transaction further
    // down (DB stability audit, 2026-08-16).
    const produced = await this.prisma.feedProductionBatch.aggregate({
      where: { companyId: user.companyId, productionOrderId: order.id, deletedAt: null },
      _sum: { producedQuantityKg: true }
    });
    const alreadyProducedKg = Number(produced._sum.producedQuantityKg ?? 0);
    if (alreadyProducedKg + dto.producedQuantityKg > Number(order.plannedQuantityKg)) {
      throw new BadRequestException(
        `Batch would exceed the planned quantity of ${Number(order.plannedQuantityKg)} kg. Already produced: ${alreadyProducedKg} kg.`
      );
    }

    // H3: batch-load availability (one query vs N) for the pre-flight check
    const ingredientPlan = await this.materialAvailability(user, formula.id, dto.rawMaterialWarehouseId, inputQuantityKg);
    if (!ingredientPlan.canProduce) {
      const shortages = ingredientPlan.ingredients.filter((item) => item.shortageKg > 0);
      throw new BadRequestException({ message: await this.shortageMessage(user.companyId, rawWh, shortages, inputQuantityKg, dto.wastageKg ?? 0), shortages });
    }

    // Pre-load inventory records in one query for use inside the transaction
    const ingredientIds = ingredientPlan.ingredients.map((i) => i.ingredientId);
    const inventoryRecords = await this.prisma.inventoryItem.findMany({
      where: { companyId: user.companyId, warehouseId: dto.rawMaterialWarehouseId, productId: { in: ingredientIds }, deletedAt: null },
      select: { id: true, productId: true, uomId: true }
    });
    const inventoryMap = new Map(inventoryRecords.map((r) => [r.productId, r]));

    const batchNumber = dto.batchNumber?.toUpperCase() ?? (await nextRef(this.prisma, user.companyId, "FB"));
    const rawMaterialCost = ingredientPlan.ingredients.reduce((sum, ingredient) => sum + ingredient.quantityKg * ingredient.unitCost, 0);
    const totalCost = rawMaterialCost + (dto.laborCost ?? 0) + (dto.packagingCost ?? 0) + (dto.overheadCost ?? 0);
    const unitCost = totalCost / Math.max(dto.producedQuantityKg, 1);
    // Expected sales value drives the profitability margin. If the producer
    // didn't type one in, derive it from the finished feed's active price
    // list entry rather than defaulting to zero (which reads as a 0% margin).
    const expectedSalesValue =
      dto.expectedSalesValue ??
      (await this.priceListValue(user.companyId, order.finishedProductId, order.branchId, dto.producedQuantityKg));

    // Lock order (DB stability audit, 2026-08-16): the raw-material
    // consumption loop below now locks StockBatch lots before InventoryItem,
    // matching inventory.service.ts's own consumeFifoTx. The finished-goods
    // side still upserts InventoryItem before creating a brand-new StockBatch
    // row, which doesn't contend with any existing StockBatch lock. Retry
    // remains as a backstop for whatever transient DB errors remain.
    let data;
    try {
      data = await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      // High (DB stability audit, 2026-08-16): the planned-quantity cap
      // above is a plain read-then-compare outside any lock — two concurrent
      // createBatch calls against the same order could both read the same
      // alreadyProducedKg, both pass the check, and jointly overshoot the
      // plan (raw materials stay protected by their own floor-guarded
      // decrements below; only this soft plan/costing cap was bypassable).
      // Locking the order row for the rest of this transaction and
      // re-checking against a fresh sum closes the race — the same
      // SELECT...FOR UPDATE idiom already used for poultry's live-bird-count
      // and HR's leave-balance races.
      await tx.$queryRaw`SELECT id FROM FeedProductionOrder WHERE id = ${order.id} FOR UPDATE`;
      const lockedProduced = await tx.feedProductionBatch.aggregate({
        where: { companyId: user.companyId, productionOrderId: order.id, deletedAt: null },
        _sum: { producedQuantityKg: true }
      });
      const lockedAlreadyProducedKg = Number(lockedProduced._sum.producedQuantityKg ?? 0);
      if (lockedAlreadyProducedKg + dto.producedQuantityKg > Number(order.plannedQuantityKg)) {
        throw new BadRequestException(
          `Batch would exceed the planned quantity of ${Number(order.plannedQuantityKg)} kg. Already produced: ${lockedAlreadyProducedKg} kg.`
        );
      }
      const batch = await tx.feedProductionBatch.create({
        data: {
          companyId: user.companyId,
          branchId: order.branchId,
          productionSiteId: order.productionSiteId,
          productionOrderId: order.id,
          finishedProductId: order.finishedProductId,
          marketTargetId: order.marketTargetId,
          productionPlanId: order.productionPlanId,
          batchNumber,
          producedQuantityKg: dto.producedQuantityKg,
          wastageKg: dto.wastageKg ?? 0,
          productionDate: dto.productionDate ? new Date(dto.productionDate) : new Date(),
          status: "POSTED",
          idempotencyKey: dto.idempotencyKey,
          createdById: user.id
        } as Prisma.FeedProductionBatchUncheckedCreateInput
      });

      for (const ingredient of ingredientPlan.ingredients) {
        const inv = inventoryMap.get(ingredient.ingredientId);
        if (!inv) throw new BadRequestException(`Inventory record not found for ingredient "${ingredient.productName}".`);

        // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
        // then InventoryItem — matches inventory.service.ts's own
        // consumeFifoTx, the canonical FIFO consumer, closing a cross-module
        // deadlock risk from the previous (opposite) order.
        //
        // H6/H2 (High-tier): FIFO — consume from oldest StockBatch records first
        // to maintain lot traceability. Each per-lot decrement is floor-guarded
        // the same way the inventoryItem decrement below it is — a plain update
        // here let a concurrent consumer of the same lot drive quantityRemaining
        // negative even though quantityOnHand was correctly protected. And if
        // the lots on hand sum to less than what's needed (data already out of
        // sync with quantityOnHand, or a lot expired/was voided mid-loop), the
        // loop used to just stop with `remaining > 0` and no error — silently
        // letting inventory and its batch-level lot records drift apart with
        // nothing logged. Both now fail loudly and roll back the whole batch.
        let remaining = ingredient.quantityKg;
        // Which lots this batch drew from, so a later delete can put the
        // quantity back on exactly those lots (one movement per lot below).
        const drawnLots: Array<{ stockBatchId: string; quantity: number }> = [];
        // H-BUG-2: status: "AVAILABLE" excludes lots Quality has rejected or
        // quarantined — see quality.service.ts's approve/reject/quarantineBatch.
        const stockBatches = await tx.stockBatch.findMany({
          where: { companyId: user.companyId, warehouseId: dto.rawMaterialWarehouseId, productId: ingredient.ingredientId, quantityRemaining: { gt: 0 }, status: "AVAILABLE", deletedAt: null },
          orderBy: { createdAt: "asc" }
        });
        for (const sb of stockBatches) {
          if (remaining <= 0) break;
          const consumed = Math.min(remaining, Number(sb.quantityRemaining));
          const batchUpdate = await tx.stockBatch.updateMany({
            where: { id: sb.id, quantityRemaining: { gte: consumed } },
            data: { quantityRemaining: { decrement: consumed } }
          });
          if (batchUpdate.count === 0) {
            throw new BadRequestException(`Stock batch for "${ingredient.productName}" was consumed concurrently. Please retry.`);
          }
          drawnLots.push({ stockBatchId: sb.id, quantity: consumed });
          remaining -= consumed;
        }
        if (remaining > 0) {
          throw new BadRequestException(`Stock batches on hand for "${ingredient.productName}" cover only ${(ingredient.quantityKg - remaining).toFixed(2)}kg of the required ${ingredient.quantityKg}kg — inventory and lot records are out of sync. Please investigate before retrying.`);
        }

        // H2: floor-guarded updateMany prevents concurrent overdraw at the DB level
        const invUpdate = await tx.inventoryItem.updateMany({
          where: { id: inv.id, quantityOnHand: { gte: ingredient.quantityKg }, deletedAt: null },
          data: { quantityOnHand: { decrement: ingredient.quantityKg }, updatedById: user.id }
        });
        if (invUpdate.count === 0) {
          throw new BadRequestException(`Insufficient stock for "${ingredient.productName}" — possibly consumed concurrently. Please retry.`);
        }

        await tx.feedRawMaterialUsage.create({
          data: {
            companyId: user.companyId,
            branchId: order.branchId,
            productionSiteId: order.productionSiteId,
            productionBatchId: batch.id,
            rawMaterialId: ingredient.ingredientId,
            quantityKg: ingredient.quantityKg,
            unitCost: ingredient.unitCost,
            wastageKg: ingredient.quantityKg * ((dto.wastageKg ?? 0) / Math.max(inputQuantityKg, 1)),
            createdById: user.id
          }
        });
        for (const lot of drawnLots) {
          await tx.stockMovement.create({
            data: {
              companyId: user.companyId,
              branchId: order.branchId,
              productId: ingredient.ingredientId,
              inventoryItemId: inv.id,
              stockBatchId: lot.stockBatchId,
              fromWarehouseId: dto.rawMaterialWarehouseId,
              productionSiteId: order.productionSiteId,
              uomId: inv.uomId,
              movementType: "PRODUCTION_INPUT",
              quantity: lot.quantity,
              unitCost: ingredient.unitCost,
              referenceType: "FeedProductionBatch",
              referenceId: batch.id,
              notes: `Raw material issued for ${batch.batchNumber}`,
              createdById: user.id
            }
          });
        }
      }

      const finishedInventory = await tx.inventoryItem.upsert({
        where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId: dto.finishedWarehouseId, productId: order.finishedProductId } },
        update: { deletedAt: null, quantityOnHand: { increment: dto.producedQuantityKg }, updatedById: user.id },
        create: {
          companyId: user.companyId,
          branchId: order.branchId,
          warehouseId: dto.finishedWarehouseId,
          productionSiteId: order.productionSiteId,
          productId: order.finishedProductId,
          uomId: order.finishedProduct.uomId,
          quantityOnHand: dto.producedQuantityKg,
          createdById: user.id
        }
      });
      const stockBatch = await tx.stockBatch.create({
        data: {
          companyId: user.companyId,
          branchId: order.branchId,
          warehouseId: dto.finishedWarehouseId,
          productionSiteId: order.productionSiteId,
          productId: order.finishedProductId,
          inventoryItemId: finishedInventory.id,
          uomId: order.finishedProduct.uomId,
          batchNumber,
          quantityReceived: dto.producedQuantityKg,
          quantityRemaining: dto.producedQuantityKg,
          unitCost,
          manufactureDate: dto.productionDate ? new Date(dto.productionDate) : new Date(),
          createdById: user.id
        }
      });
      await tx.finishedFeedStock.create({
        data: {
          companyId: user.companyId,
          branchId: order.branchId,
          productionSiteId: order.productionSiteId,
          warehouseId: dto.finishedWarehouseId,
          productionBatchId: batch.id,
          productId: order.finishedProductId,
          quantityKg: dto.producedQuantityKg,
          bag50KgCount: Math.floor(dto.producedQuantityKg / 50),
          unitCost
        }
      });
      await tx.stockMovement.create({
        data: {
          companyId: user.companyId,
          branchId: order.branchId,
          productId: order.finishedProductId,
          inventoryItemId: finishedInventory.id,
          stockBatchId: stockBatch.id,
          toWarehouseId: dto.finishedWarehouseId,
          warehouseId: dto.finishedWarehouseId,
          productionSiteId: order.productionSiteId,
          uomId: order.finishedProduct.uomId,
          movementType: "PRODUCTION_OUTPUT",
          quantity: dto.producedQuantityKg,
          unitCost,
          referenceType: "FeedProductionBatch",
          referenceId: batch.id,
          notes: `Finished feed received from ${batch.batchNumber}`,
          createdById: user.id
        }
      });
      await tx.feedProductionCost.create({
        data: {
          companyId: user.companyId,
          branchId: order.branchId,
          productionSiteId: order.productionSiteId,
          productionBatchId: batch.id,
          rawMaterialCost,
          laborCost: dto.laborCost ?? 0,
          packagingCost: dto.packagingCost ?? 0,
          overheadCost: dto.overheadCost ?? 0,
          expectedSalesValue,
          createdById: user.id
        }
      });
      // Posting a batch doesn't mean the order is finished — only that
      // production has run against it. It's COMPLETED only once the planned
      // quantity has actually been produced (cumulative), otherwise it stays
      // IN_PROGRESS so the mill knows there's more to make. Same rule the
      // linked production plan item follows below.
      const cumulativeProducedKg = lockedAlreadyProducedKg + dto.producedQuantityKg;
      await tx.feedProductionOrder.update({
        where: { id: order.id },
        data: { status: cumulativeProducedKg >= Number(order.plannedQuantityKg) ? "COMPLETED" : "IN_PROGRESS", updatedById: user.id }
      });

      // Market-led orders (opened by MarketPlanningService.approveTarget) can
      // be posted from here — the normal Feed Mill screen — just as well as
      // from Market Planning's own "Production Execution" shortcut. Either
      // way, the plan item this order was opened for needs to see the
      // progress, or Market Planning would show 0% produced forever for
      // anything the mill posted through its own Orders page.
      if (order.productionPlanItemId) {
        const planItem = await tx.productionPlanItem.findUnique({
          where: { id: order.productionPlanItemId },
          select: { id: true, productionPlanId: true, plannedQuantityKg: true, producedQuantityKg: true }
        });
        if (planItem) {
          const newProducedKg = Number(planItem.producedQuantityKg) + dto.producedQuantityKg;
          await tx.productionPlanItem.update({
            where: { id: planItem.id },
            data: { producedQuantityKg: newProducedKg, status: newProducedKg >= Number(planItem.plannedQuantityKg) ? "COMPLETED" : "IN_PROGRESS", updatedById: user.id }
          });
          const remaining = await tx.productionPlanItem.count({
            where: { companyId: user.companyId, productionPlanId: planItem.productionPlanId, deletedAt: null, status: { not: "COMPLETED" } }
          });
          await tx.productionPlan.update({ where: { id: planItem.productionPlanId }, data: { status: remaining === 0 ? "COMPLETED" : "IN_PROGRESS", updatedById: user.id } });
        }
      }
      return batch;
      }), { label: "FeedProductionService.postProduction" });
    } catch (err: unknown) {
      if (dto.idempotencyKey && (err as { code?: string })?.code === "P2002") {
        const existing = await this.findBatchByIdempotencyKey(user.companyId, dto.idempotencyKey);
        if (existing) return { data: existing };
      }
      throw err;
    }

    // M8: invalidate options cache so new batch appears in form dropdowns immediately
    this.lookupCache.invalidate(`feed:opts:${user.companyId}:`);

    await this.writeAudit(user, "CREATE", "FeedProductionBatch", data.id, `Posted feed production batch ${batchNumber}`, context, { branchId: order.branchId, warehouseId: dto.finishedWarehouseId, productionSiteId: order.productionSiteId });
    return { data: { ...data, costing: { rawMaterialCost, totalCost, unitCost, expectedSalesValue, margin: this.margin(expectedSalesValue, totalCost) } } };
  }

  private async findBatchByIdempotencyKey(companyId: string, idempotencyKey: string) {
    const batch = await this.prisma.feedProductionBatch.findFirst({ where: { companyId, idempotencyKey, deletedAt: null } });
    if (!batch) return null;
    const cost = await this.prisma.feedProductionCost.findFirst({ where: { companyId, productionBatchId: batch.id }, orderBy: { createdAt: "desc" } });
    const rawMaterialCost = Number(cost?.rawMaterialCost ?? 0);
    const totalCost = rawMaterialCost + Number(cost?.laborCost ?? 0) + Number(cost?.packagingCost ?? 0) + Number(cost?.overheadCost ?? 0);
    const unitCost = totalCost / Math.max(Number(batch.producedQuantityKg), 1);
    return { ...batch, costing: { rawMaterialCost, totalCost, unitCost, margin: this.margin(Number(cost?.expectedSalesValue ?? 0), totalCost) } };
  }

  async listBatches(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.feedProductionBatch.findMany({
      where: this.batchWhere(user, query),
      include: {
        productionOrder: { select: { orderNumber: true, plannedQuantityKg: true } },
        productionSite: { select: { code: true, name: true } },
        finishedProduct: { select: { sku: true, name: true } },
        qualityChecks: { orderBy: { checkedAt: "desc" }, take: 1 },
        costs: { orderBy: { createdAt: "desc" }, take: 1 }
      },
      orderBy: { productionDate: "desc" },
      take: query.limit ?? 200
    });
    return { data: data.map((batch) => ({ ...batch, metrics: this.batchMetrics(batch) })) };
  }

  async getBatch(user: AuthenticatedUser, id: string) {
    const data = await this.prisma.feedProductionBatch.findFirst({
      where: { ...this.batchWhere(user, {}), id },
      include: {
        productionOrder: true,
        productionSite: true,
        finishedProduct: true,
        rawMaterialUsages: { include: { rawMaterial: true } },
        qualityChecks: { orderBy: { checkedAt: "desc" } },
        finishedFeedStocks: { include: { warehouse: true } },
        packagingRecords: { orderBy: { packagedAt: "desc" } },
        costs: { orderBy: { createdAt: "desc" } },
        internalTransfers: { include: { fromWarehouse: true, toFarm: true, toPoultryHouse: true } }
      }
    });
    if (!data) {
      throw new NotFoundException("Feed production batch was not found.");
    }
    return { data: { ...data, metrics: this.batchMetrics(data) } };
  }

  async listRawMaterialUsage(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.feedRawMaterialUsage.findMany({
      where: this.usageWhere(user, query),
      include: { rawMaterial: { select: { name: true, sku: true } }, productionBatch: { select: { batchNumber: true } }, productionSite: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: query.limit ?? 200
    });
    return { data };
  }

  async listQualityChecks(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.feedQualityCheck.findMany({
      where: this.qualityWhere(user, query),
      include: { productionBatch: { select: { batchNumber: true } }, productionSite: { select: { name: true } } },
      orderBy: { checkedAt: "desc" },
      take: query.limit ?? 200
    });
    return { data };
  }

  async createQualityCheck(user: AuthenticatedUser, dto: CreateFeedQualityCheckDto, context: RequestContext) {
    const batch = await this.requireBatch(user, dto.productionBatchId);
    const data = await this.prisma.feedQualityCheck.create({
      data: {
        companyId: user.companyId,
        branchId: batch.branchId,
        productionSiteId: batch.productionSiteId,
        productionBatchId: batch.id,
        moisturePercent: dto.moisturePercent,
        proteinPercent: dto.proteinPercent,
        textureNotes: dto.textureNotes,
        status: "PENDING",
        checkedById: user.id,
      }
    });
    await this.writeAudit(user, "CREATE", "FeedQualityCheck", data.id, `Recorded quality check for ${batch.batchNumber}`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data };
  }

  async approveQualityCheck(user: AuthenticatedUser, id: string, dto: UpdateFeedQualityCheckStatusDto, context: RequestContext) {
    const check = await this.prisma.feedQualityCheck.findFirst({
      where: { companyId: user.companyId, id, deletedAt: null },
      include: { productionBatch: { select: { batchNumber: true, finishedProductId: true } } }
    });
    if (!check) {
      throw new NotFoundException("Quality check was not found.");
    }
    this.assertProductionSiteAccess(user, check.productionSiteId);
    // M2: the same person who performed the check cannot approve their own work
    if (check.checkedById === user.id && !mayApproveOwnWork(user)) {
      throw new ForbiddenException("You cannot approve a quality check you performed. A different user must review and sign off.");
    }
    // H-BACK-2: the quality-check status update and its corresponding
    // production-batch status update used to be two separate, unguarded
    // calls. If anything interrupted the process between them — a DB
    // connection blip, realistic given this exact database's connection
    // pool has needed tuning under load — the check could end up
    // APPROVED/FAILED while the batch itself never moved off its pre-check
    // status, silently blocking or wrongly permitting the batch's release.
    // quality.service.ts's own approveBatch/rejectBatch already fixed this
    // exact pattern with $transaction; applying the same fix here.
    const data = await this.prisma.$transaction(async (tx) => {
      const updatedCheck = await tx.feedQualityCheck.update({
        where: { id },
        data: { status: dto.status, approvedById: ["APPROVED", "FAILED"].includes(dto.status) ? user.id : undefined, approvedAt: ["APPROVED", "FAILED"].includes(dto.status) ? new Date() : undefined }
      });
      await tx.feedProductionBatch.update({ where: { id: check.productionBatchId }, data: { status: dto.status === "FAILED" ? "REJECTED" : dto.status === "APPROVED" || dto.status === "PASSED" ? "APPROVED" : "QUALITY_HOLD", updatedById: user.id } });
      // H-BUG-2 pattern (see quality.service.ts's approve/reject/quarantineBatch):
      // this quality decision must also gate the actual sellable stock lot, or
      // Sales' consumeFifoTx (which filters status: "AVAILABLE") will happily
      // sell a batch this check just failed. The finished-goods StockBatch has
      // no direct FK back to FeedProductionBatch, but createBatch stamps both
      // records with the exact same batchNumber, so that + product is how the
      // right lot(s) are found.
      const stockStatus = dto.status === "APPROVED" || dto.status === "PASSED" ? "AVAILABLE" : "QUARANTINED";
      await tx.stockBatch.updateMany({
        where: { companyId: user.companyId, productId: check.productionBatch.finishedProductId, batchNumber: check.productionBatch.batchNumber, deletedAt: null },
        data: { status: stockStatus, updatedById: user.id }
      });
      return updatedCheck;
    });
    await this.writeAudit(user, dto.status === "FAILED" ? "REJECT" : "APPROVE", "FeedQualityCheck", id, `Updated feed quality check to ${dto.status}`, context, { branchId: check.branchId, productionSiteId: check.productionSiteId });
    return { data };
  }

  async listFinishedFeedStock(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.finishedFeedStock.findMany({
      where: this.finishedStockWhere(user, query),
      include: { product: { select: { name: true, sku: true } }, warehouse: { select: { name: true, code: true } }, productionBatch: { select: { batchNumber: true } } },
      orderBy: { createdAt: "desc" },
      take: query.limit ?? 200
    });
    return { data };
  }

  async createPackagingRecord(user: AuthenticatedUser, dto: CreateFeedPackagingRecordDto, context: RequestContext) {
    const batch = await this.requireBatch(user, dto.productionBatchId);
    const data = await this.prisma.feedPackagingRecord.create({
      data: {
        companyId: user.companyId,
        branchId: batch.branchId,
        productionSiteId: batch.productionSiteId,
        productionBatchId: batch.id,
        packageSizeKg: dto.packageSizeKg,
        packageCount: dto.packageCount,
        labelPrinted: false, // L3: label has not been printed yet at record creation time
        packagedAt: dto.packagedAt ? new Date(dto.packagedAt) : new Date(),
        createdById: user.id
      }
    });
    await this.writeAudit(user, "CREATE", "FeedPackagingRecord", data.id, `Recorded packaging for ${batch.batchNumber}`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data };
  }

  async listPackagingRecords(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.feedPackagingRecord.findMany({
      where: this.packagingWhere(user, query),
      include: { productionBatch: { select: { batchNumber: true } }, productionSite: { select: { name: true } } },
      orderBy: { packagedAt: "desc" },
      take: query.limit ?? 200
    });
    return { data };
  }

  async createProductionCost(user: AuthenticatedUser, dto: CreateFeedProductionCostDto, context: RequestContext) {
    const batch = await this.requireBatch(user, dto.productionBatchId);
    const rawMaterialRows = await this.prisma.feedRawMaterialUsage.findMany({
      where: { companyId: user.companyId, productionBatchId: batch.id, deletedAt: null },
      select: { quantityKg: true, unitCost: true }
    });
    const rawMaterialCost = rawMaterialRows.reduce((sum, row) => sum + Number(row.quantityKg) * Number(row.unitCost), 0);

    // H5: update the existing cost record (created automatically at batch time) rather than creating a duplicate
    const existing = await this.prisma.feedProductionCost.findFirst({
      where: { companyId: user.companyId, productionBatchId: batch.id, deletedAt: null }
    });

    const data = existing
      ? await this.prisma.feedProductionCost.update({
          where: { id: existing.id },
          data: { rawMaterialCost, laborCost: dto.laborCost, packagingCost: dto.packagingCost, overheadCost: dto.overheadCost, expectedSalesValue: dto.expectedSalesValue }
        })
      : await this.prisma.feedProductionCost.create({
          data: {
            companyId: user.companyId,
            branchId: batch.branchId,
            productionSiteId: batch.productionSiteId,
            productionBatchId: batch.id,
            rawMaterialCost,
            laborCost: dto.laborCost,
            packagingCost: dto.packagingCost,
            overheadCost: dto.overheadCost,
            expectedSalesValue: dto.expectedSalesValue,
            createdById: user.id
          }
        });

    await this.writeAudit(user, "CREATE", "FeedProductionCost", data.id, `Recorded feed production cost for ${batch.batchNumber}`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data: { ...data, profitMargin: this.margin(dto.expectedSalesValue, Number(data.rawMaterialCost) + dto.laborCost + dto.packagingCost + dto.overheadCost) } };
  }

  async createInternalTransfer(user: AuthenticatedUser, dto: CreateFeedInternalTransferDto, context: RequestContext) {
    this.assertWarehouseAccess(user, dto.fromWarehouseId);
    this.assertFarmAccess(user, dto.toFarmId);
    const batch = await this.requireBatch(user, dto.productionBatchId);
    if (dto.toPoultryHouseId) {
      const house = await this.prisma.poultryHouse.findFirst({ where: { companyId: user.companyId, id: dto.toPoultryHouseId, farmId: dto.toFarmId, deletedAt: null } });
      if (!house) {
        throw new BadRequestException("Destination poultry house does not belong to the selected farm.");
      }
    }

    const data = await this.moveFinishedFeed(user, {
      batch,
      fromWarehouseId: dto.fromWarehouseId,
      quantityKg: dto.quantityKg,
      movementType: "TRANSFER",
      referenceType: "FeedInternalTransfer",
      transferData: { toFarmId: dto.toFarmId, toPoultryHouseId: dto.toPoultryHouseId, notes: dto.notes },
      context
    });
    return { data };
  }

  async listTransfers(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const data = await this.prisma.feedInternalTransfer.findMany({
      where: this.transferWhere(user, query),
      include: { productionBatch: { select: { batchNumber: true } }, product: { select: { name: true, sku: true } }, fromWarehouse: { select: { name: true, code: true } }, toFarm: { select: { name: true, code: true } }, toPoultryHouse: { select: { name: true, code: true } } },
      orderBy: { transferDate: "desc" },
      take: query.limit ?? 200
    });
    return { data };
  }

  async recordExternalSale(user: AuthenticatedUser, dto: RecordExternalFeedSaleDto, context: RequestContext) {
    this.assertWarehouseAccess(user, dto.fromWarehouseId);
    const batch = await this.requireBatch(user, dto.productionBatchId);
    const product = await this.getProduct(user.companyId, batch.finishedProductId);
    const data = await this.moveFinishedFeed(user, {
      batch,
      fromWarehouseId: dto.fromWarehouseId,
      quantityKg: dto.quantityKg,
      movementType: "SALE_DISPATCH",
      referenceType: "FeedExternalSale",
      transferData: { customerName: dto.customerName, unitPrice: dto.unitPrice, paymentMethod: dto.paymentMethod, productName: product.name },
      context
    });
    return { data };
  }

  async batchLabel(user: AuthenticatedUser, id: string) {
    const batch = await this.prisma.feedProductionBatch.findFirst({
      where: { ...this.batchWhere(user, {}), id },
      include: { productionSite: true, finishedProduct: true, productionOrder: { include: { formula: true } }, packagingRecords: { orderBy: { packagedAt: "desc" }, take: 1 } }
    });
    if (!batch) {
      throw new NotFoundException("Feed production batch was not found.");
    }
    return {
      data: {
        title: "Finished Feed Batch Label",
        batchNumber: batch.batchNumber,
        product: batch.finishedProduct.name,
        feedType: batch.productionOrder.formula.feedType,
        productionSite: batch.productionSite.name,
        productionDate: batch.productionDate,
        producedQuantityKg: Number(batch.producedQuantityKg),
        packageSizeKg: Number(batch.packagingRecords[0]?.packageSizeKg ?? 50),
        packageCount: batch.packagingRecords[0]?.packageCount ?? Math.floor(Number(batch.producedQuantityKg) / 50),
        status: batch.status
      }
    };
  }

  async reportCsv(user: AuthenticatedUser, query: FeedProductionQueryDto, context: RequestContext) {
    const batches = await this.listBatches(user, query);
    const rows = [
      ["batch", "site", "product", "status", "produced_kg", "wastage_kg", "total_cost", "expected_sales_value", "profit_margin"],
      ...batches.data.map((batch) => [
        batch.batchNumber,
        batch.productionSite.name,
        batch.finishedProduct.name,
        batch.status,
        String(Number(batch.producedQuantityKg)),
        String(Number(batch.wastageKg)),
        String(batch.metrics.totalCost),
        String(batch.metrics.expectedSalesValue),
        String(batch.metrics.profitMargin)
      ])
    ];
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "EXPORT", entityType: "Report", entityId: "feed-production.summary", summary: "Exported feed production summary report", ipAddress: context.ipAddress, userAgent: context.userAgent });
    return rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\n");
  }

  // Period report (weekly by default): raw materials used / received / left in
  // store, production output, finished feed, quality, costs, daily trend and a
  // comparison against the previous period of the same length.
  async weeklyReport(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const { start, endExclusive, days, startStr, endStr } = this.reportPeriod(query);
    const spanMs = endExclusive.getTime() - start.getTime();
    const prevStart = new Date(start.getTime() - spanMs);
    const range = { gte: start, lt: endExclusive };
    const scope = { branchId: query.branchId, productionSiteId: query.productionSiteId, warehouseId: query.warehouseId };

    const warehouseId = user.hasGlobalAccess || user.warehouseIds.length === 0
      ? query.warehouseId
      : (query.warehouseId && user.warehouseIds.includes(query.warehouseId) ? query.warehouseId : { in: user.warehouseIds });

    const [usageRows, batches, prevBatchAgg, prevUsageAgg, inventoryItems, finishedStock, transfers, externalSales, qcGroups] = await Promise.all([
      this.prisma.feedRawMaterialUsage.findMany({
        where: { ...this.usageWhere(user, scope), productionBatch: { deletedAt: null, productionDate: range } },
        select: { rawMaterialId: true, quantityKg: true, unitCost: true, wastageKg: true, rawMaterial: { select: { name: true, sku: true, uom: { select: { symbol: true } } } }, productionBatch: { select: { productionDate: true } } }
      }),
      this.prisma.feedProductionBatch.findMany({
        where: { ...this.batchWhere(user, scope), productionDate: range },
        select: {
          id: true, batchNumber: true, status: true, producedQuantityKg: true, wastageKg: true, productionDate: true, finishedProductId: true,
          finishedProduct: { select: { name: true, sku: true } },
          productionSite: { select: { name: true } },
          costs: { select: { rawMaterialCost: true, laborCost: true, packagingCost: true, overheadCost: true, expectedSalesValue: true } }
        },
        orderBy: { productionDate: "asc" }
      }),
      this.prisma.feedProductionBatch.aggregate({
        where: { ...this.batchWhere(user, scope), productionDate: { gte: prevStart, lt: start } },
        _sum: { producedQuantityKg: true, wastageKg: true },
        _count: { _all: true }
      }),
      this.prisma.feedRawMaterialUsage.aggregate({
        where: { ...this.usageWhere(user, scope), productionBatch: { deletedAt: null, productionDate: { gte: prevStart, lt: start } } },
        _sum: { quantityKg: true }
      }),
      this.prisma.inventoryItem.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), warehouseId, product: { type: "RAW_MATERIAL", deletedAt: null } },
        select: { productId: true, warehouseId: true, quantityOnHand: true, reorderLevel: true, product: { select: { name: true, sku: true, uom: { select: { symbol: true } } } } }
      }),
      this.prisma.finishedFeedStock.findMany({
        where: this.finishedStockWhere(user, scope),
        select: { productId: true, quantityKg: true, bag50KgCount: true, unitCost: true, product: { select: { name: true, sku: true } } }
      }),
      this.prisma.feedInternalTransfer.findMany({
        where: { ...this.transferWhere(user, scope), transferDate: range },
        select: { quantityKg: true, toFarm: { select: { name: true } } }
      }),
      this.prisma.feedExternalSale.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), saleDate: range },
        select: { quantityKg: true, totalValue: true, customerName: true }
      }),
      this.prisma.feedQualityCheck.groupBy({
        by: ["status"],
        where: { ...this.qualityWhere(user, scope), checkedAt: range },
        _count: { _all: true }
      })
    ]);

    // ── Raw material movements, to rebuild opening / closing balances ──────────
    const rawIds = [...new Set(inventoryItems.map((i) => i.productId))];
    const whIds = new Set(inventoryItems.map((i) => i.warehouseId));
    const [movements, stockLots] = rawIds.length
      ? await Promise.all([
          this.prisma.stockMovement.findMany({
            where: {
              companyId: user.companyId, deletedAt: null, productId: { in: rawIds }, movementDate: { gte: start },
              OR: [{ warehouseId: { in: [...whIds] } }, { toWarehouseId: { in: [...whIds] } }, { fromWarehouseId: { in: [...whIds] } }]
            },
            select: { productId: true, movementType: true, quantity: true, movementDate: true, warehouseId: true, toWarehouseId: true, fromWarehouseId: true }
          }),
          this.prisma.stockBatch.findMany({
            where: { companyId: user.companyId, deletedAt: null, productId: { in: rawIds }, quantityRemaining: { gt: 0 }, warehouseId: { in: [...whIds] } },
            select: { productId: true, quantityRemaining: true, unitCost: true }
          })
        ])
      : [[], []];

    type Flow = { received: number; adjIn: number; adjOut: number; used: number; afterEnd: number };
    const flows = new Map<string, Flow>();
    const flowOf = (id: string): Flow => {
      let f = flows.get(id);
      if (!f) { f = { received: 0, adjIn: 0, adjOut: 0, used: 0, afterEnd: 0 }; flows.set(id, f); }
      return f;
    };
    for (const m of movements) {
      const qty = Number(m.quantity);
      const type = m.movementType as string;
      let direction = 0;
      if (["PURCHASE_RECEIPT", "OPENING_BALANCE", "ADJUSTMENT_IN", "RETURN_IN", "PRODUCTION_OUTPUT"].includes(type)) {
        direction = whIds.has((m.toWarehouseId ?? m.warehouseId) as string) ? 1 : 0;
      } else if (["PRODUCTION_INPUT", "SALE_DISPATCH", "ADJUSTMENT_OUT", "WASTE", "RETURN_OUT"].includes(type)) {
        direction = whIds.has((m.fromWarehouseId ?? m.warehouseId) as string) ? -1 : 0;
      } else if (type === "TRANSFER") {
        const into = m.toWarehouseId ? whIds.has(m.toWarehouseId) : false;
        const out = m.fromWarehouseId ? whIds.has(m.fromWarehouseId) : false;
        direction = into && !out ? 1 : out && !into ? -1 : 0;
      }
      if (!direction) continue;
      const f = flowOf(m.productId);
      if (m.movementDate >= endExclusive) { f.afterEnd += direction * qty; continue; }
      if (type === "PURCHASE_RECEIPT" || type === "OPENING_BALANCE") f.received += qty;
      else if (type === "PRODUCTION_INPUT") f.used += qty;
      else if (direction > 0) f.adjIn += qty;
      else f.adjOut += qty;
    }

    const lotCost = new Map<string, { qty: number; value: number }>();
    for (const lot of stockLots) {
      const c = lotCost.get(lot.productId) ?? { qty: 0, value: 0 };
      c.qty += Number(lot.quantityRemaining);
      c.value += Number(lot.quantityRemaining) * Number(lot.unitCost ?? 0);
      lotCost.set(lot.productId, c);
    }

    // ── Per-material usage (from the batch usage records) ──────────────────────
    const usage = new Map<string, { name: string; sku: string; uom: string; usedKg: number; wastageKg: number; cost: number }>();
    for (const r of usageRows) {
      const u = usage.get(r.rawMaterialId) ?? { name: r.rawMaterial.name, sku: r.rawMaterial.sku, uom: r.rawMaterial.uom?.symbol ?? "kg", usedKg: 0, wastageKg: 0, cost: 0 };
      u.usedKg += Number(r.quantityKg);
      u.wastageKg += Number(r.wastageKg);
      u.cost += Number(r.quantityKg) * Number(r.unitCost);
      usage.set(r.rawMaterialId, u);
    }

    const stock = new Map<string, { name: string; sku: string; uom: string; onHand: number; reorder: number }>();
    for (const i of inventoryItems) {
      const s = stock.get(i.productId) ?? { name: i.product.name, sku: i.product.sku, uom: i.product.uom?.symbol ?? "kg", onHand: 0, reorder: 0 };
      s.onHand += Number(i.quantityOnHand);
      s.reorder += Number(i.reorderLevel);
      stock.set(i.productId, s);
    }

    const totalUsedKg = [...usage.values()].reduce((s, u) => s + u.usedKg, 0);
    const round = (n: number, d = 2) => Number(n.toFixed(d));
    const materialIds = new Set([...stock.keys(), ...usage.keys()]);
    const rawMaterials = [...materialIds].map((id) => {
      const s = stock.get(id);
      const u = usage.get(id);
      const f = flows.get(id) ?? { received: 0, adjIn: 0, adjOut: 0, used: 0, afterEnd: 0 };
      const onHandNow = s?.onHand ?? 0;
      const closing = onHandNow - f.afterEnd;
      const opening = closing - (f.received + f.adjIn - f.used - f.adjOut);
      const usedKg = u?.usedKg ?? 0;
      const avgDailyUse = usedKg / days;
      const daysCover = avgDailyUse > 0 ? closing / avgDailyUse : null;
      const lot = lotCost.get(id);
      const unitCost = lot && lot.qty > 0 ? lot.value / lot.qty : usedKg > 0 ? (u?.cost ?? 0) / usedKg : 0;
      const reorderLevel = s?.reorder ?? 0;
      const status = closing <= 0 ? "OUT" : (reorderLevel > 0 && closing <= reorderLevel) || (daysCover !== null && daysCover < 7) ? "LOW" : "OK";
      return {
        productId: id, name: s?.name ?? u?.name ?? "-", sku: s?.sku ?? u?.sku ?? "", uom: s?.uom ?? u?.uom ?? "kg",
        openingKg: round(opening), receivedKg: round(f.received), adjustmentsInKg: round(f.adjIn), usedKg: round(usedKg), adjustmentsOutKg: round(f.adjOut),
        wastageKg: round(u?.wastageKg ?? 0), closingKg: round(closing), reorderLevelKg: round(reorderLevel),
        avgDailyUseKg: round(avgDailyUse), daysCover: daysCover === null ? null : round(daysCover, 1),
        unitCost: round(unitCost), usedCost: round(u?.cost ?? 0), stockValue: round(Math.max(closing, 0) * unitCost),
        usageSharePct: totalUsedKg > 0 ? round((usedKg / totalUsedKg) * 100, 1) : 0, status
      };
    }).sort((a, b) => b.usedKg - a.usedKg || a.name.localeCompare(b.name));

    // ── Production ──────────────────────────────────────────────────────────────
    const dayKeys: string[] = [];
    for (let i = 0; i < days; i++) dayKeys.push(new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10));
    const daily = new Map(dayKeys.map((d) => [d, { date: d, producedKg: 0, rawUsedKg: 0, wastageKg: 0, batches: 0 }]));
    const byProduct = new Map<string, { productId: string; name: string; sku: string; batches: number; producedKg: number; wastageKg: number; cost: number; salesValue: number }>();
    const cost = { rawMaterial: 0, labor: 0, packaging: 0, overhead: 0, expectedSales: 0 };
    let producedKg = 0;
    let batchWastageKg = 0;
    for (const b of batches) {
      const kg = Number(b.producedQuantityKg);
      const waste = Number(b.wastageKg);
      producedKg += kg;
      batchWastageKg += waste;
      const d = daily.get(b.productionDate.toISOString().slice(0, 10));
      if (d) { d.producedKg += kg; d.wastageKg += waste; d.batches += 1; }
      const p = byProduct.get(b.finishedProductId) ?? { productId: b.finishedProductId, name: b.finishedProduct.name, sku: b.finishedProduct.sku, batches: 0, producedKg: 0, wastageKg: 0, cost: 0, salesValue: 0 };
      p.batches += 1; p.producedKg += kg; p.wastageKg += waste;
      for (const c of b.costs) {
        const total = Number(c.rawMaterialCost) + Number(c.laborCost) + Number(c.packagingCost) + Number(c.overheadCost);
        cost.rawMaterial += Number(c.rawMaterialCost); cost.labor += Number(c.laborCost); cost.packaging += Number(c.packagingCost); cost.overhead += Number(c.overheadCost); cost.expectedSales += Number(c.expectedSalesValue);
        p.cost += total; p.salesValue += Number(c.expectedSalesValue);
      }
      byProduct.set(b.finishedProductId, p);
    }
    for (const r of usageRows) {
      const d = daily.get(r.productionBatch.productionDate.toISOString().slice(0, 10));
      if (d) d.rawUsedKg += Number(r.quantityKg);
    }
    const totalCost = cost.rawMaterial + cost.labor + cost.packaging + cost.overhead;

    // ── Finished feed, dispatch, quality ────────────────────────────────────────
    const finished = new Map<string, { name: string; sku: string; quantityKg: number; bags: number; value: number }>();
    for (const s of finishedStock) {
      const f = finished.get(s.productId) ?? { name: s.product.name, sku: s.product.sku, quantityKg: 0, bags: 0, value: 0 };
      f.quantityKg += Number(s.quantityKg); f.bags += s.bag50KgCount; f.value += Number(s.quantityKg) * Number(s.unitCost);
      finished.set(s.productId, f);
    }
    const transferredKg = transfers.reduce((s, t) => s + Number(t.quantityKg), 0);
    const transferDest = new Map<string, number>();
    for (const t of transfers) { const k = t.toFarm?.name ?? "Other"; transferDest.set(k, (transferDest.get(k) ?? 0) + Number(t.quantityKg)); }
    const soldKg = externalSales.reduce((s, x) => s + Number(x.quantityKg), 0);
    const soldValue = externalSales.reduce((s, x) => s + Number(x.totalValue), 0);
    const qc = { passed: 0, failed: 0, pending: 0, total: 0 };
    for (const g of qcGroups) {
      const n = g._count._all;
      qc.total += n;
      if (["APPROVED", "PASSED"].includes(g.status as string)) qc.passed += n;
      else if (["FAILED", "REJECTED"].includes(g.status as string)) qc.failed += n;
      else qc.pending += n;
    }

    // ── Totals, comparison and insights ─────────────────────────────────────────
    const prevProducedKg = Number(prevBatchAgg._sum.producedQuantityKg ?? 0);
    const prevUsedKg = Number(prevUsageAgg._sum.quantityKg ?? 0);
    const prevWastageKg = Number(prevBatchAgg._sum.wastageKg ?? 0);
    const prevBatches = prevBatchAgg._count._all;
    const delta = (cur: number, prev: number) => (prev > 0 ? round(((cur - prev) / prev) * 100, 1) : null);
    const stockValue = rawMaterials.reduce((s, r) => s + r.stockValue, 0);
    const wastagePct = producedKg + batchWastageKg > 0 ? round((batchWastageKg / (producedKg + batchWastageKg)) * 100, 1) : 0;

    const insights: Array<{ level: "critical" | "warning" | "info" | "good"; text: string }> = [];
    for (const r of rawMaterials.filter((m) => m.status === "OUT")) insights.push({ level: "critical", text: `${r.name} is out of stock.` });
    for (const r of rawMaterials.filter((m) => m.status === "LOW")) {
      insights.push({ level: "warning", text: `${r.name} is running low — ${r.closingKg.toLocaleString("en-US")} kg left${r.daysCover !== null ? ` (about ${r.daysCover} days at this week's rate)` : ""}.` });
    }
    if (wastagePct > 3) insights.push({ level: "warning", text: `Wastage was ${wastagePct}% of output this period — above the 3% target.` });
    if (qc.pending > 0) insights.push({ level: "warning", text: `${qc.pending} quality check${qc.pending > 1 ? "s are" : " is"} still pending approval.` });
    if (qc.failed > 0) insights.push({ level: "critical", text: `${qc.failed} quality check${qc.failed > 1 ? "s" : ""} failed this period.` });
    const dp = delta(producedKg, prevProducedKg);
    if (dp !== null) insights.push({ level: dp >= 0 ? "good" : "info", text: `Production is ${dp >= 0 ? "up" : "down"} ${Math.abs(dp)}% on the previous period.` });
    if (batches.length === 0) insights.push({ level: "info", text: "No production batches were posted in this period." });

    return {
      data: {
        period: { startDate: startStr, endDate: endStr, days },
        summary: {
          batches: batches.length,
          producedKg: round(producedKg),
          bags50Kg: Math.floor(producedKg / 50),
          rawUsedKg: round(totalUsedKg),
          rawWastageKg: round(rawMaterials.reduce((s, r) => s + r.wastageKg, 0)),
          batchWastageKg: round(batchWastageKg),
          wastagePct,
          yieldPct: totalUsedKg > 0 ? round((producedKg / totalUsedKg) * 100, 1) : 0,
          rawStockKg: round(rawMaterials.reduce((s, r) => s + Math.max(r.closingKg, 0), 0)),
          rawStockValue: round(stockValue),
          finishedStockKg: round([...finished.values()].reduce((s, f) => s + f.quantityKg, 0)),
          lowStockCount: rawMaterials.filter((r) => r.status !== "OK").length,
          transferredKg: round(transferredKg),
          soldKg: round(soldKg),
          soldValue: round(soldValue),
          avgDailyProducedKg: round(producedKg / days)
        },
        comparison: {
          producedKgChangePct: dp,
          rawUsedKgChangePct: delta(totalUsedKg, prevUsedKg),
          wastageKgChangePct: delta(batchWastageKg, prevWastageKg),
          batchesChangePct: delta(batches.length, prevBatches),
          previous: { producedKg: round(prevProducedKg), rawUsedKg: round(prevUsedKg), wastageKg: round(prevWastageKg), batches: prevBatches }
        },
        rawMaterials,
        production: {
          daily: [...daily.values()].map((d) => ({ ...d, producedKg: round(d.producedKg), rawUsedKg: round(d.rawUsedKg), wastageKg: round(d.wastageKg) })),
          byProduct: [...byProduct.values()].map((p) => ({ ...p, producedKg: round(p.producedKg), wastageKg: round(p.wastageKg), cost: round(p.cost), salesValue: round(p.salesValue), costPerKg: p.producedKg > 0 ? round(p.cost / p.producedKg) : 0 })).sort((a, b) => b.producedKg - a.producedKg),
          batches: batches.map((b) => ({ id: b.id, batchNumber: b.batchNumber, status: b.status, productionDate: b.productionDate, product: b.finishedProduct.name, site: b.productionSite.name, producedKg: round(Number(b.producedQuantityKg)), wastageKg: round(Number(b.wastageKg)) }))
        },
        finishedFeed: {
          stock: [...finished.entries()].map(([productId, f]) => ({ productId, ...f, quantityKg: round(f.quantityKg), value: round(f.value) })).sort((a, b) => b.quantityKg - a.quantityKg),
          transferredKg: round(transferredKg),
          transfersByFarm: [...transferDest.entries()].map(([farm, kg]) => ({ farm, quantityKg: round(kg) })).sort((a, b) => b.quantityKg - a.quantityKg),
          soldKg: round(soldKg),
          soldValue: round(soldValue)
        },
        quality: { ...qc, passRatePct: qc.passed + qc.failed > 0 ? round((qc.passed / (qc.passed + qc.failed)) * 100, 1) : null },
        costs: {
          rawMaterial: round(cost.rawMaterial), labor: round(cost.labor), packaging: round(cost.packaging), overhead: round(cost.overhead),
          total: round(totalCost), expectedSales: round(cost.expectedSales),
          costPerKg: producedKg > 0 ? round(totalCost / producedKg) : 0,
          profitMarginPct: this.margin(cost.expectedSales, totalCost)
        },
        insights
      }
    };
  }

  async weeklyReportCsv(user: AuthenticatedUser, query: FeedProductionQueryDto, context: RequestContext) {
    const { data } = await this.weeklyReport(user, query);
    const s = data.summary;
    const rows: Array<Array<string | number>> = [
      ["Feed Mill Report", `${data.period.startDate} to ${data.period.endDate}`],
      [],
      ["SUMMARY"],
      ["Batches", s.batches], ["Produced (kg)", s.producedKg], ["50kg bags", s.bags50Kg], ["Raw materials used (kg)", s.rawUsedKg],
      ["Yield %", s.yieldPct], ["Wastage (kg)", s.batchWastageKg], ["Wastage %", s.wastagePct],
      ["Raw material in store (kg)", s.rawStockKg], ["Raw material stock value", s.rawStockValue], ["Finished feed in stock (kg)", s.finishedStockKg],
      ["Transferred to farms (kg)", s.transferredKg], ["Sold externally (kg)", s.soldKg], ["External sales value", s.soldValue],
      [],
      ["RAW MATERIALS"],
      ["Material", "SKU", "Opening kg", "Received kg", "Used kg", "Adjust in kg", "Adjust out kg", "Wastage kg", "Closing kg", "Reorder level kg", "Avg daily use kg", "Days cover", "Unit cost", "Cost of usage", "Stock value", "Status"],
      ...data.rawMaterials.map((r) => [r.name, r.sku, r.openingKg, r.receivedKg, r.usedKg, r.adjustmentsInKg, r.adjustmentsOutKg, r.wastageKg, r.closingKg, r.reorderLevelKg, r.avgDailyUseKg, r.daysCover ?? "", r.unitCost, r.usedCost, r.stockValue, r.status]),
      [],
      ["PRODUCTION BY PRODUCT"],
      ["Product", "SKU", "Batches", "Produced kg", "Wastage kg", "Cost", "Cost per kg", "Expected sales"],
      ...data.production.byProduct.map((p) => [p.name, p.sku, p.batches, p.producedKg, p.wastageKg, p.cost, p.costPerKg, p.salesValue]),
      [],
      ["DAILY"],
      ["Date", "Batches", "Produced kg", "Raw used kg", "Wastage kg"],
      ...data.production.daily.map((d) => [d.date, d.batches, d.producedKg, d.rawUsedKg, d.wastageKg]),
      [],
      ["FINISHED FEED IN STOCK"],
      ["Product", "SKU", "Quantity kg", "50kg bags", "Value"],
      ...data.finishedFeed.stock.map((f) => [f.name, f.sku, f.quantityKg, f.bags, f.value])
    ];
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "EXPORT", entityType: "Report", entityId: "feed-production.weekly", summary: `Exported feed mill report ${data.period.startDate} to ${data.period.endDate}`, ipAddress: context.ipAddress, userAgent: context.userAgent });
    return rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\n");
  }

  private reportPeriod(query: FeedProductionQueryDto) {
    const DAY = 86400000;
    const endStr = (query.endDate ?? new Date().toISOString()).slice(0, 10);
    const end = new Date(`${endStr}T00:00:00.000Z`);
    const startStr = (query.startDate ?? new Date(end.getTime() - 6 * DAY).toISOString()).slice(0, 10);
    const start = new Date(`${startStr}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new BadRequestException("Invalid report dates.");
    if (start > end) throw new BadRequestException("Start date must be on or before the end date.");
    const days = Math.round((end.getTime() - start.getTime()) / DAY) + 1;
    if (days > 366) throw new BadRequestException("Report period cannot be longer than one year.");
    return { start, endExclusive: new Date(end.getTime() + DAY), days, startStr, endStr };
  }

  async hiproPredictive(user: AuthenticatedUser, warehouseId?: string) {
    const formulas = await this.prisma.feedFormula.findMany({
      where: this.formulaWhere(user, {}),
      include: {
        finishedProduct: { select: { name: true, sku: true } },
        ingredients: { where: { deletedAt: null }, include: { ingredient: { select: { id: true, name: true, sku: true } } }, orderBy: { sortOrder: "asc" } }
      },
      orderBy: { name: "asc" }
    });

    const ingredientIds = [...new Set(formulas.flatMap((f) => f.ingredients.map((i) => i.ingredientId)))];

    const inventoryItems = await this.prisma.inventoryItem.findMany({
      where: { companyId: user.companyId, productId: { in: ingredientIds }, deletedAt: null, ...(warehouseId ? { warehouseId } : user.hasGlobalAccess || user.warehouseIds.length === 0 ? {} : { warehouseId: { in: user.warehouseIds } }) },
      select: { productId: true, quantityOnHand: true }
    });

    const stockMap = new Map<string, number>();
    for (const item of inventoryItems) {
      stockMap.set(item.productId, (stockMap.get(item.productId) ?? 0) + Number(item.quantityOnHand));
    }

    const consumedRows = await this.prisma.feedRawMaterialUsage.groupBy({
      by: ["rawMaterialId"],
      where: { companyId: user.companyId, deletedAt: null },
      _sum: { quantityKg: true }
    });
    const consumedMap = new Map(consumedRows.map((r) => [r.rawMaterialId, Number(r._sum.quantityKg ?? 0)]));

    const formulaData = formulas.map((formula) => {
      const targetBatchKg = Number(formula.targetBatchKg);
      const ingredientRows = formula.ingredients.map((ing) => {
        const availableKg = stockMap.get(ing.ingredientId) ?? 0;
        const kgsPerTon = targetBatchKg > 0 ? (Number(ing.quantityKg) / targetBatchKg) * 1000 : 0;
        const maxProducibleKg = kgsPerTon > 0 ? (availableKg / kgsPerTon) * 1000 : null;
        return {
          ingredientId: ing.ingredientId,
          name: ing.ingredient.name,
          sku: ing.ingredient.sku,
          kgsPerTon: Number(kgsPerTon.toFixed(2)),
          unitCost: Number(ing.unitCost ?? 0),
          availableKg: Number(availableKg.toFixed(3)),
          bagsOnHand: Math.floor(availableKg / 50),
          tonsOnHand: Number((availableKg / 1000).toFixed(3)),
          maxProducibleKg: maxProducibleKg !== null ? Number(maxProducibleKg.toFixed(0)) : null,
          maxProducibleTons: maxProducibleKg !== null ? Number((maxProducibleKg / 1000).toFixed(3)) : null,
          feedConsumedKg: Number((consumedMap.get(ing.ingredientId) ?? 0).toFixed(3))
        };
      });

      const finite = ingredientRows.filter((r) => r.maxProducibleKg !== null);
      const limiting = finite.length > 0 ? finite.reduce((min, r) => (r.maxProducibleKg! < min.maxProducibleKg! ? r : min)) : null;

      return {
        formulaId: formula.id,
        formulaCode: formula.code,
        formulaName: formula.name,
        feedType: formula.feedType,
        finishedProduct: formula.finishedProduct,
        targetBatchKg,
        maxProducibleKg: limiting?.maxProducibleKg ?? null,
        maxProducibleTons: limiting?.maxProducibleTons ?? null,
        maxProducibleBags: limiting?.maxProducibleKg != null ? Math.floor(limiting.maxProducibleKg / 50) : null,
        limitingIngredient: limiting ? { name: limiting.name, sku: limiting.sku } : null,
        ingredients: ingredientRows
      };
    });

    const ingredientMap = new Map<string, { ingredientId: string; name: string; sku: string; unitCost: number; availableKg: number; bagsOnHand: number; tonsOnHand: number; feedConsumedKg: number; formulaUsages: { formulaId: string; formulaName: string; feedType: string; kgsPerTon: number; maxProducibleKg: number | null }[] }>();
    for (const formula of formulaData) {
      for (const ing of formula.ingredients) {
        if (!ingredientMap.has(ing.ingredientId)) {
          ingredientMap.set(ing.ingredientId, { ingredientId: ing.ingredientId, name: ing.name, sku: ing.sku, unitCost: ing.unitCost, availableKg: ing.availableKg, bagsOnHand: ing.bagsOnHand, tonsOnHand: ing.tonsOnHand, feedConsumedKg: ing.feedConsumedKg, formulaUsages: [] });
        }
        ingredientMap.get(ing.ingredientId)!.formulaUsages.push({ formulaId: formula.formulaId, formulaName: formula.formulaName, feedType: formula.feedType, kgsPerTon: ing.kgsPerTon, maxProducibleKg: ing.maxProducibleKg });
      }
    }

    return { data: { asOf: new Date(), warehouseId: warehouseId ?? null, formulas: formulaData, ingredientView: Array.from(ingredientMap.values()) } };
  }

  async simulatePredictive(user: AuthenticatedUser, dto: SimulatePredictiveDto) {
    this.assertWarehouseAccess(user, dto.warehouseId);

    // Load all formulas in parallel instead of sequentially
    const formulaResults = await Promise.all(dto.plans.map((plan) => this.getFormulaForCosting(user, plan.formulaId)));
    const formulaMap = new Map(dto.plans.map((plan, i) => [plan.formulaId, formulaResults[i]!]));

    // Batch-load all inventory for this warehouse in one query instead of N×M findFirst calls
    const allIngredientIds = [...new Set(formulaResults.flatMap((f) => f.ingredients.map((i) => i.ingredientId)))];
    const inventoryRows = await this.prisma.inventoryItem.findMany({
      where: { companyId: user.companyId, warehouseId: dto.warehouseId, productId: { in: allIngredientIds }, deletedAt: null },
      select: { productId: true, quantityOnHand: true }
    });
    const stockMap = new Map(inventoryRows.map((r) => [r.productId, Number(r.quantityOnHand)]));

    const runningStock = new Map<string, number>();
    const plans = [];
    for (const plan of dto.plans) {
      const formula = formulaMap.get(plan.formulaId)!;
      const targetBatchKg = Number(formula.targetBatchKg);
      const scale = (plan.plannedTons * 1000) / Math.max(targetBatchKg, 1);

      const ingredients = [];
      let canProduce = true;
      for (const ing of formula.ingredients) {
        const totalAvailable = stockMap.get(ing.ingredientId) ?? 0;
        const alreadyAllocated = runningStock.get(ing.ingredientId) ?? 0;
        const effectiveAvailable = Math.max(0, totalAvailable - alreadyAllocated);
        const required = Number((Number(ing.quantityKg) * scale).toFixed(4));
        const shortageKg = Number(Math.max(0, required - effectiveAvailable).toFixed(4));
        if (shortageKg > 0) canProduce = false;
        ingredients.push({ ingredientId: ing.ingredientId, productName: ing.ingredient.name, sku: ing.ingredient.sku, quantityKg: required, availableKg: effectiveAvailable, shortageKg, unitCost: Number(ing.unitCost), bagsRequired: Math.ceil(required / 50), tonsRequired: Number((required / 1000).toFixed(3)), bagsAvailable: Math.floor(effectiveAvailable / 50), tonsAvailable: Number((effectiveAvailable / 1000).toFixed(3)) });
        runningStock.set(ing.ingredientId, alreadyAllocated + required);
      }
      plans.push({ formulaId: plan.formulaId, formulaName: formula.name, formulaCode: formula.code, feedType: formula.feedType, plannedTons: plan.plannedTons, plannedKg: plan.plannedTons * 1000, canProduce, ingredients });
    }

    const summaryMap = new Map<string, { ingredientId: string; name: string; sku: string; totalRequired: number; totalAvailable: number; shortfall: number }>();
    for (const plan of plans) {
      for (const ing of plan.ingredients) {
        const existing = summaryMap.get(ing.ingredientId);
        if (!existing) {
          summaryMap.set(ing.ingredientId, { ingredientId: ing.ingredientId, name: ing.productName, sku: ing.sku, totalRequired: ing.quantityKg, totalAvailable: ing.availableKg + (runningStock.get(ing.ingredientId) ?? 0), shortfall: ing.shortageKg });
        } else {
          existing.totalRequired += ing.quantityKg;
          existing.shortfall += ing.shortageKg;
        }
      }
    }

    return { data: { plans, ingredientSummary: Array.from(summaryMap.values()), allCanProduce: plans.every((p) => p.canProduce) } };
  }

  // ── Ingredient (Raw Material) Management ─────────────────────────────────────

  async listIngredients(user: AuthenticatedUser) {
    const items = await this.prisma.product.findMany({
      where: { companyId: user.companyId, deletedAt: null, type: "RAW_MATERIAL" },
      select: { id: true, name: true, sku: true, description: true, status: true, uom: { select: { id: true, name: true, symbol: true } } },
      orderBy: { name: "asc" }
    });
    return { data: items };
  }

  async createIngredient(user: AuthenticatedUser, dto: CreateIngredientDto, context: RequestContext) {
    const sku = dto.sku.toUpperCase();
    const conflict = await this.prisma.product.findUnique({ where: { companyId_sku: { companyId: user.companyId, sku } } });
    if (conflict) throw new ConflictException(`SKU "${sku}" is already in use.`);

    const uom = await this.prisma.unitOfMeasure.findFirst({ where: { id: dto.uomId, companyId: user.companyId, deletedAt: null } });
    if (!uom) throw new NotFoundException("Unit of measure not found.");

    const item = await this.prisma.product.create({
      data: { companyId: user.companyId, name: dto.name, sku, type: "RAW_MATERIAL", status: "ACTIVE", uomId: dto.uomId, description: dto.description },
      select: { id: true, name: true, sku: true, description: true, status: true, uom: { select: { id: true, name: true, symbol: true } } }
    });
    // L5: audit ingredient creation
    await this.writeAudit(user, "CREATE", "Ingredient", item.id, `Created raw material ingredient "${item.name}" (${item.sku})`, context, {});
    return { data: item };
  }

  async updateIngredient(user: AuthenticatedUser, id: string, dto: UpdateIngredientDto, context: RequestContext) {
    const item = await this.prisma.product.findFirst({ where: { id, companyId: user.companyId, deletedAt: null, type: "RAW_MATERIAL" } });
    if (!item) throw new NotFoundException("Ingredient not found.");

    if (dto.sku) {
      const sku = dto.sku.toUpperCase();
      if (sku !== item.sku) {
        const conflict = await this.prisma.product.findUnique({ where: { companyId_sku: { companyId: user.companyId, sku } } });
        if (conflict) throw new ConflictException(`SKU "${sku}" is already in use.`);
      }
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        ...(dto.name && { name: dto.name }),
        ...(dto.sku && { sku: dto.sku.toUpperCase() }),
        ...(dto.uomId && { uomId: dto.uomId }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.status && { status: dto.status })
      },
      select: { id: true, name: true, sku: true, description: true, status: true, uom: { select: { id: true, name: true, symbol: true } } }
    });
    // L5: audit ingredient update
    await this.writeAudit(user, "UPDATE", "Ingredient", id, `Updated raw material ingredient "${updated.name}" (${updated.sku})`, context, {});
    return { data: updated };
  }

  async deleteIngredient(user: AuthenticatedUser, id: string, context: RequestContext) {
    const item = await this.prisma.product.findFirst({ where: { id, companyId: user.companyId, deletedAt: null, type: "RAW_MATERIAL" } });
    if (!item) throw new NotFoundException("Ingredient not found.");

    // L4: block deletion if the ingredient is referenced by active formula ingredients
    const formulaUsageCount = await this.prisma.feedFormulaIngredient.count({ where: { ingredientId: id, deletedAt: null } });
    if (formulaUsageCount > 0) {
      throw new BadRequestException(`Cannot delete this ingredient — it is used in ${formulaUsageCount} active formula(s). Remove it from all formulas first.`);
    }

    // @@unique([companyId, sku]) isn't deletedAt-aware — without rewriting
    // the sku here, deleting an ingredient and recreating one with the same
    // sku fails the create with a unique-constraint error.
    await this.prisma.product.update({ where: { id }, data: { sku: `${item.sku}__deleted_${id}`, deletedAt: new Date() } });
    // L5: audit ingredient deletion
    await this.writeAudit(user, "DELETE", "Ingredient", id, `Deleted raw material ingredient "${item.name}" (${item.sku})`, context, {});
    return { data: { ok: true } };
  }

  private async materialAvailability(user: AuthenticatedUser, formulaId: string, warehouseId: string, totalQuantityKg: number) {
    this.assertWarehouseAccess(user, warehouseId);
    const formula = await this.getFormulaForCosting(user, formulaId);
    const scale = totalQuantityKg / Math.max(Number(formula.targetBatchKg), 1);

    // H3: batch-load all ingredient inventory in one query instead of N findFirst calls
    const ingredientIds = formula.ingredients.map((i) => i.ingredientId);
    const inventoryItems = await this.prisma.inventoryItem.findMany({
      where: { companyId: user.companyId, warehouseId, productId: { in: ingredientIds }, deletedAt: null },
      select: { productId: true, quantityOnHand: true }
    });
    const stockMap = new Map(inventoryItems.map((item) => [item.productId, Number(item.quantityOnHand)]));

    const ingredients: IngredientPlan[] = formula.ingredients.map((ingredient) => {
      const quantityKg = Number((Number(ingredient.quantityKg) * scale).toFixed(4));
      const availableKg = stockMap.get(ingredient.ingredientId) ?? 0;
      return {
        ingredientId: ingredient.ingredientId,
        productName: ingredient.ingredient.name,
        sku: ingredient.ingredient.sku,
        quantityKg,
        unitCost: Number(ingredient.unitCost),
        availableKg,
        shortageKg: Number(Math.max(0, quantityKg - availableKg).toFixed(4))
      };
    });

    return {
      canProduce: ingredients.every((i) => i.shortageKg <= 0),
      targetQuantityKg: totalQuantityKg,
      warehouseId,
      ingredients,
      estimatedRawMaterialCost: Number(ingredients.reduce((sum, i) => sum + i.quantityKg * i.unitCost, 0).toFixed(2))
    };
  }

  // Spells out a raw-material shortage: which ingredient, how much is needed
  // versus what the chosen warehouse holds, and where else it's sitting.
  // Posting a batch draws from ONE warehouse, while the Hi-Pro planner's
  // default view adds up every warehouse — without this the two looked
  // contradictory ("Hi-Pro says I can produce it, the batch says I can't").
  private async shortageMessage(companyId: string, warehouse: { id: string; name: string }, shortages: IngredientPlan[], inputKg: number, wastageKg: number) {
    const elsewhere = await this.prisma.inventoryItem.findMany({
      where: { companyId, productId: { in: shortages.map((s) => s.ingredientId) }, warehouseId: { not: warehouse.id }, quantityOnHand: { gt: 0 }, deletedAt: null },
      select: { productId: true, quantityOnHand: true, warehouse: { select: { name: true } } }
    });
    const kg = (n: number) => `${Number(n.toFixed(2)).toLocaleString("en-US")} kg`;
    const lines = shortages.map((s) => {
      const other = elsewhere.filter((e) => e.productId === s.ingredientId).map((e) => `${kg(Number(e.quantityOnHand))} in ${e.warehouse.name}`);
      return `${s.productName}: needs ${kg(s.quantityKg)}, ${warehouse.name} has ${kg(s.availableKg)} (short ${kg(s.shortageKg)})${other.length ? ` — also ${other.join(", ")}` : ""}`;
    });
    const basis = wastageKg > 0 ? ` (${kg(inputKg)} = produced + ${kg(wastageKg)} wastage)` : "";
    return `Not enough raw material in ${warehouse.name} for this batch${basis}. ${lines.join("; ")}. ` +
      "A batch draws only from the raw material warehouse selected on the form — pick the warehouse that holds the stock, or transfer it there first.";
  }

  // Takes dispatched feed off the stock lots, which stock value and later
  // sales releases read: the batch's own lot first, then the oldest. If the
  // lots hold less than the quantity (already out of step with on-hand), takes
  // what is there rather than block a dispatch the on-hand figure allows.
  private async drawFeedLotsTx(tx: Prisma.TransactionClient, companyId: string, inventoryItemId: string, batchNumber: string, quantityKg: number) {
    const lots = await tx.stockBatch.findMany({
      where: { companyId, inventoryItemId, quantityRemaining: { gt: 0 }, status: "AVAILABLE", deletedAt: null },
      orderBy: { createdAt: "asc" }
    });
    const ordered = [...lots.filter((l) => l.batchNumber === batchNumber), ...lots.filter((l) => l.batchNumber !== batchNumber)];
    let remaining = quantityKg;
    for (const lot of ordered) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Number(lot.quantityRemaining));
      const updated = await tx.stockBatch.updateMany({
        where: { id: lot.id, quantityRemaining: { gte: take } },
        data: { quantityRemaining: { decrement: take } }
      });
      if (updated.count === 0) {
        throw new BadRequestException("Stock lot was modified concurrently — please retry.");
      }
      await tx.stockBatch.updateMany({ where: { id: lot.id, quantityRemaining: 0 }, data: { status: "CONSUMED" } });
      remaining -= take;
    }
  }

  private async moveFinishedFeed(
    user: AuthenticatedUser,
    input: {
      batch: { id: string; companyId: string; branchId: string; productionSiteId: string; finishedProductId: string; batchNumber: string; status: string };
      fromWarehouseId: string;
      quantityKg: number;
      movementType: "TRANSFER" | "SALE_DISPATCH";
      referenceType: "FeedInternalTransfer" | "FeedExternalSale";
      transferData: Record<string, unknown>;
      context: RequestContext;
    }
  ) {
    // M3: block dispatch for batches that failed QC or are on quality hold
    if (["REJECTED", "QUALITY_HOLD"].includes(input.batch.status)) {
      throw new BadRequestException(`Batch "${input.batch.batchNumber}" cannot be dispatched with status "${input.batch.status}". Resolve the quality check first.`);
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // H1: read inside transaction for TOCTOU safety — prevents concurrent requests from both passing the sufficiency check
      const stock = await tx.finishedFeedStock.findFirst({
        where: { companyId: user.companyId, productionBatchId: input.batch.id, warehouseId: input.fromWarehouseId, deletedAt: null },
        orderBy: { createdAt: "asc" }
      });

      if (!stock || Number(stock.quantityKg) < input.quantityKg) {
        throw new BadRequestException("Finished feed stock is not sufficient for this movement.");
      }

      // H1: floor-guarded updateMany — only succeeds if stock hasn't been consumed concurrently
      const stockUpdate = await tx.finishedFeedStock.updateMany({
        where: { id: stock.id, quantityKg: { gte: input.quantityKg } },
        data: {
          quantityKg: { decrement: input.quantityKg },
          bag50KgCount: Math.max(0, Math.floor((Number(stock.quantityKg) - input.quantityKg) / 50))
        }
      });
      if (stockUpdate.count === 0) {
        throw new BadRequestException("Finished feed stock was modified concurrently — please retry.");
      }

      const inventory = await tx.inventoryItem.findFirst({
        where: { companyId: user.companyId, warehouseId: input.fromWarehouseId, productId: input.batch.finishedProductId, deletedAt: null },
        select: { id: true, uomId: true, quantityOnHand: true }
      });
      if (!inventory || Number(inventory.quantityOnHand) < input.quantityKg) {
        throw new BadRequestException("Warehouse inventory is not sufficient for this movement.");
      }

      // Lots before the inventory row, the same lock order as every other
      // consumer of stock.
      await this.drawFeedLotsTx(tx, user.companyId, inventory.id, input.batch.batchNumber, input.quantityKg);

      const invUpdate = await tx.inventoryItem.updateMany({
        where: { id: inventory.id, quantityOnHand: { gte: input.quantityKg } },
        data: { quantityOnHand: { decrement: input.quantityKg }, updatedById: user.id }
      });
      if (invUpdate.count === 0) {
        throw new BadRequestException("Warehouse inventory was modified concurrently — please retry.");
      }

      if (input.referenceType === "FeedInternalTransfer") {
        const transfer = await tx.feedInternalTransfer.create({
          data: {
            companyId: user.companyId,
            branchId: input.batch.branchId,
            productionBatchId: input.batch.id,
            productId: input.batch.finishedProductId,
            fromWarehouseId: input.fromWarehouseId,
            toFarmId: input.transferData.toFarmId as string,
            toPoultryHouseId: input.transferData.toPoultryHouseId as string | undefined,
            quantityKg: input.quantityKg,
            status: "COMPLETED",
            notes: input.transferData.notes as string | undefined,
            createdById: user.id
          }
        });
        await tx.stockMovement.create({
          data: {
            companyId: user.companyId,
            branchId: input.batch.branchId,
            productId: input.batch.finishedProductId,
            inventoryItemId: inventory.id,
            fromWarehouseId: input.fromWarehouseId,
            toFarmId: input.transferData.toFarmId as string,
            farmId: input.transferData.toFarmId as string,
            uomId: inventory.uomId,
            movementType: input.movementType,
            quantity: input.quantityKg,
            unitCost: stock.unitCost,
            referenceType: input.referenceType,
            referenceId: transfer.id,
            notes: `Internal feed transfer from ${input.batch.batchNumber}`,
            createdById: user.id
          }
        });
        return transfer;
      }

      // M4: create a persisted FeedExternalSale record (was previously a dangling randomUUID)
      const unitPrice = input.transferData.unitPrice as number;
      // The dispatch is a cash-and-carry sale: book it in the Sales module
      // (FULFILLED order + PAID invoice + settled payment + Finance revenue)
      // so it actually shows up in Sales and the P&L, instead of being a
      // ledger-blind FeedExternalSale row. Stock is already moved above, so
      // this only creates the money records — inside the same transaction.
      const cashSale = await this.sales.recordCashSaleForExternalDispatch(tx, user, {
        branchId: input.batch.branchId,
        warehouseId: input.fromWarehouseId,
        productId: input.batch.finishedProductId,
        productName: (input.transferData.productName as string) ?? "Finished feed",
        quantity: input.quantityKg,
        unitPrice,
        customerName: input.transferData.customerName as string | undefined,
        paymentMethod: input.transferData.paymentMethod as PaymentMethod | undefined,
        saleDate: new Date(),
        sourceLabel: `feed batch ${input.batch.batchNumber}`
      });
      const sale = await tx.feedExternalSale.create({
        data: {
          companyId: user.companyId,
          branchId: input.batch.branchId,
          productionBatchId: input.batch.id,
          productId: input.batch.finishedProductId,
          fromWarehouseId: input.fromWarehouseId,
          quantityKg: input.quantityKg,
          unitPrice,
          totalValue: input.quantityKg * unitPrice,
          customerName: input.transferData.customerName as string | undefined,
          salesOrderId: cashSale.salesOrderId,
          invoiceId: cashSale.invoiceId,
          createdById: user.id
        }
      });
      await tx.stockMovement.create({
        data: {
          companyId: user.companyId,
          branchId: input.batch.branchId,
          productId: input.batch.finishedProductId,
          inventoryItemId: inventory.id,
          fromWarehouseId: input.fromWarehouseId,
          warehouseId: input.fromWarehouseId,
          uomId: inventory.uomId,
          movementType: input.movementType,
          quantity: input.quantityKg,
          unitCost: unitPrice,
          referenceType: input.referenceType,
          referenceId: sale.id,
          notes: `External feed sale to ${input.transferData.customerName ?? "customer"}`,
          createdById: user.id
        }
      });
      return sale;
    });

    await this.writeAudit(user, input.referenceType === "FeedInternalTransfer" ? "TRANSFER" : "CREATE", input.referenceType, result.id, `${input.referenceType} posted for ${input.batch.batchNumber}`, input.context, { branchId: input.batch.branchId, warehouseId: input.fromWarehouseId, productionSiteId: input.batch.productionSiteId });
    return result;
  }

  private costFormula(formula: { targetBatchKg: Prisma.Decimal | number; ingredients: Array<{ quantityKg: Prisma.Decimal | number; unitCost: Prisma.Decimal | number; ingredient?: { name: string; sku: string } }> }) {
    const targetBatchKg = Number(formula.targetBatchKg);
    const ingredientCost = formula.ingredients.reduce((sum, ingredient) => sum + Number(ingredient.quantityKg) * Number(ingredient.unitCost), 0);
    const costPer100Kg = (ingredientCost / Math.max(targetBatchKg, 1)) * 100;
    return {
      targetBatchKg,
      ingredientCost: Number(ingredientCost.toFixed(2)),
      costPer100Kg: Number(costPer100Kg.toFixed(2)),
      costPer50KgBag: Number((costPer100Kg / 2).toFixed(2)),
      ingredients: formula.ingredients.map((ingredient) => ({
        name: ingredient.ingredient?.name ?? "",
        sku: ingredient.ingredient?.sku ?? "",
        quantityKg: Number(ingredient.quantityKg),
        unitCost: Number(ingredient.unitCost),
        lineCost: Number((Number(ingredient.quantityKg) * Number(ingredient.unitCost)).toFixed(2))
      }))
    };
  }

  private batchMetrics(batch: { costs?: Array<{ rawMaterialCost: Prisma.Decimal | number; laborCost: Prisma.Decimal | number; packagingCost: Prisma.Decimal | number; overheadCost: Prisma.Decimal | number; expectedSalesValue: Prisma.Decimal | number }> }) {
    const costRows = batch.costs ?? [];
    const totalCost = costRows.reduce((sum, cost) => sum + Number(cost.rawMaterialCost) + Number(cost.laborCost) + Number(cost.packagingCost) + Number(cost.overheadCost), 0);
    const expectedSalesValue = costRows.reduce((sum, cost) => sum + Number(cost.expectedSalesValue), 0);
    return {
      totalCost: Number(totalCost.toFixed(2)),
      expectedSalesValue: Number(expectedSalesValue.toFixed(2)),
      profitMargin: this.margin(expectedSalesValue, totalCost)
    };
  }

  private margin(expectedSalesValue: number, totalCost: number) {
    if (expectedSalesValue <= 0) {
      return 0;
    }
    return Number((((expectedSalesValue - totalCost) / expectedSalesValue) * 100).toFixed(2));
  }

  // Segregation-of-duties toggle. Default ON (a separate manager must approve).
  // A single-operator operation turns it off under Settings → User Access.
  private async requiresSeparateApprover(companyId: string): Promise<boolean> {
    const row = await this.prisma.systemSetting.findFirst({
      where: { companyId, key: "user-access.settings", deletedAt: null },
      select: { value: true }
    });
    const value = (row?.value ?? {}) as { requireSeparateProductionApprover?: boolean };
    return value.requireSeparateProductionApprover !== false;
  }

  // The active price-list value for a finished feed product, in company
  // currency, for the given quantity. Branch-specific entries win over
  // company-wide ones; returns 0 when nothing is priced.
  private async priceListValue(companyId: string, productId: string, branchId: string | null, quantityKg: number): Promise<number> {
    if (quantityKg <= 0) return 0;
    const now = new Date();
    const price = await this.prisma.priceList.findFirst({
      where: {
        companyId,
        productId,
        status: "ACTIVE",
        deletedAt: null,
        validFrom: { lte: now },
        AND: [
          { OR: [{ validTo: null }, { validTo: { gte: now } }] },
          ...(branchId ? [{ OR: [{ branchId: null }, { branchId }] }] : [{ branchId: null }])
        ]
      },
      orderBy: [{ branchId: "desc" }, { validFrom: "desc" }],
      select: { unitPrice: true }
    });
    return price ? Number(price.unitPrice) * quantityKg : 0;
  }

  private async getProduct(companyId: string, productId: string) {
    const product = await this.prisma.product.findFirst({ where: { companyId, id: productId, deletedAt: null } });
    if (!product) {
      throw new NotFoundException("Product was not found.");
    }
    return product;
  }

  private async getProductionSite(companyId: string, productionSiteId: string) {
    const site = await this.prisma.productionSite.findFirst({ where: { companyId, id: productionSiteId, deletedAt: null } });
    if (!site) {
      throw new NotFoundException("Production site was not found.");
    }
    return site;
  }

  private async getInventory(companyId: string, warehouseId: string, productId: string) {
    return this.prisma.inventoryItem.findFirst({ where: { companyId, warehouseId, productId, deletedAt: null } });
  }

  private async requireFormula(user: AuthenticatedUser, formulaId: string) {
    const formula = await this.prisma.feedFormula.findFirst({ where: { ...this.formulaWhere(user, {}), id: formulaId } });
    if (!formula) {
      throw new NotFoundException("Feed formula was not found.");
    }
    return formula;
  }

  private async getFormulaForCosting(user: AuthenticatedUser, formulaId: string) {
    const formula = await this.prisma.feedFormula.findFirst({
      where: { ...this.formulaWhere(user, {}), id: formulaId },
      include: { ingredients: { where: { deletedAt: null }, include: { ingredient: { select: { name: true, sku: true } } }, orderBy: { sortOrder: "asc" } } }
    });
    if (!formula) {
      throw new NotFoundException("Feed formula was not found.");
    }
    if (!formula.ingredients.length) {
      throw new BadRequestException("Feed formula has no ingredients.");
    }
    return formula;
  }

  private async requireOrder(user: AuthenticatedUser, id: string) {
    const order = await this.prisma.feedProductionOrder.findFirst({ where: { ...this.orderWhere(user, {}), id } });
    if (!order) {
      throw new NotFoundException("Feed production order was not found.");
    }
    return order;
  }

  private async getOrderForBatch(user: AuthenticatedUser, id: string) {
    const order = await this.prisma.feedProductionOrder.findFirst({
      where: { ...this.orderWhere(user, {}), id },
      include: {
        formula: { include: { ingredients: { where: { deletedAt: null }, include: { ingredient: { select: { name: true, sku: true } } } } } },
        finishedProduct: { select: { id: true, uomId: true } }
      }
    });
    if (!order) {
      throw new NotFoundException("Feed production order was not found.");
    }
    if (!["APPROVED", "IN_PROGRESS", "COMPLETED"].includes(order.status)) {
      throw new BadRequestException("Production order must be approved before posting a batch.");
    }
    return order;
  }

  private async requireBatch(user: AuthenticatedUser, id: string) {
    const batch = await this.prisma.feedProductionBatch.findFirst({ where: { ...this.batchWhere(user, {}), id } });
    if (!batch) {
      throw new NotFoundException("Feed production batch was not found.");
    }
    return batch;
  }

  private formulaWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const branchId = user.hasGlobalAccess || user.branchIds.length === 0
      ? query.branchId
      : (query.branchId && user.branchIds.includes(query.branchId) ? query.branchId : { in: user.branchIds });
    return { companyId: user.companyId, deletedAt: null, branchId };
  }

  private orderWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const productionSiteId = user.hasGlobalAccess || user.productionSiteIds.length === 0
      ? query.productionSiteId
      : (query.productionSiteId && user.productionSiteIds.includes(query.productionSiteId) ? query.productionSiteId : { in: user.productionSiteIds });
    return {
      companyId: user.companyId,
      deletedAt: null,
      ...(query.branchId ? { branchId: query.branchId } : {}),
      productionSiteId,
      formulaId: query.formulaId,
      ...(query.status ? { status: validateEnumFilter(query.status, Object.values(FeedProductionOrderStatus)) as never } : {}),
      ...(this.dateRange(query, "scheduledDate"))
    };
  }

  private batchWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const productionSiteId = user.hasGlobalAccess || user.productionSiteIds.length === 0
      ? query.productionSiteId
      : (query.productionSiteId && user.productionSiteIds.includes(query.productionSiteId) ? query.productionSiteId : { in: user.productionSiteIds });
    return {
      companyId: user.companyId,
      deletedAt: null,
      ...(query.branchId ? { branchId: query.branchId } : {}),
      productionSiteId,
      id: query.productionBatchId,
      ...(this.dateRange(query, "productionDate"))
    };
  }

  private usageWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const productionSiteId = user.hasGlobalAccess || user.productionSiteIds.length === 0
      ? query.productionSiteId
      : (query.productionSiteId && user.productionSiteIds.includes(query.productionSiteId) ? query.productionSiteId : { in: user.productionSiteIds });
    return { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), productionSiteId, productionBatchId: query.productionBatchId };
  }

  private qualityWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const productionSiteId = user.hasGlobalAccess || user.productionSiteIds.length === 0
      ? query.productionSiteId
      : (query.productionSiteId && user.productionSiteIds.includes(query.productionSiteId) ? query.productionSiteId : { in: user.productionSiteIds });
    return { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), productionSiteId, productionBatchId: query.productionBatchId };
  }

  private finishedStockWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const warehouseId = user.hasGlobalAccess || user.warehouseIds.length === 0
      ? query.warehouseId
      : (query.warehouseId && user.warehouseIds.includes(query.warehouseId) ? query.warehouseId : { in: user.warehouseIds });
    return { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), productionSiteId: query.productionSiteId, warehouseId, productionBatchId: query.productionBatchId };
  }

  private packagingWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const productionSiteId = user.hasGlobalAccess || user.productionSiteIds.length === 0
      ? query.productionSiteId
      : (query.productionSiteId && user.productionSiteIds.includes(query.productionSiteId) ? query.productionSiteId : { in: user.productionSiteIds });
    return { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), productionSiteId, productionBatchId: query.productionBatchId, ...(this.dateRange(query, "packagedAt")) };
  }

  private costWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const productionSiteId = user.hasGlobalAccess || user.productionSiteIds.length === 0
      ? query.productionSiteId
      : (query.productionSiteId && user.productionSiteIds.includes(query.productionSiteId) ? query.productionSiteId : { in: user.productionSiteIds });
    return { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), productionSiteId, productionBatchId: query.productionBatchId };
  }

  private transferWhere(user: AuthenticatedUser, query: FeedProductionQueryDto) {
    const fromWarehouseId = user.hasGlobalAccess || user.warehouseIds.length === 0
      ? query.warehouseId
      : (query.warehouseId && user.warehouseIds.includes(query.warehouseId) ? query.warehouseId : { in: user.warehouseIds });
    return { companyId: user.companyId, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}), productionBatchId: query.productionBatchId, fromWarehouseId, ...(this.dateRange(query, "transferDate")) };
  }

  private dateRange(query: FeedProductionQueryDto, field: string) {
    return query.startDate || query.endDate
      ? {
          [field]: {
            gte: query.startDate ? new Date(query.startDate) : undefined,
            lte: query.endDate ? new Date(query.endDate) : undefined
          }
        }
      : {};
  }

  // (readiness review 2026-08-24) An empty branchIds/productionSiteIds array
  // means "not restricted to specific ones" everywhere else this convention
  // is used (platform.service.ts's branchWhere/farmWhere, hr.service.ts's
  // employeeScope, identity.service.ts's assertActorHasScopeAccess) — this
  // pair used to treat an empty array as "access to nothing" instead, since
  // `[].includes(id)` is always false. A non-global user whose account was
  // never assigned a specific branch/production site (the common case for
  // e.g. a Feed Mill Manager) was wrongly blocked from every branch/site.
  private assertBranchAccess(user: AuthenticatedUser, branchId: string) {
    if (!user.hasGlobalAccess && user.branchIds.length > 0 && !user.branchIds.includes(branchId)) {
      throw new ForbiddenException("You do not have access to this branch.");
    }
  }

  private assertProductionSiteAccess(user: AuthenticatedUser, productionSiteId: string) {
    if (!user.hasGlobalAccess && user.productionSiteIds.length > 0 && !user.productionSiteIds.includes(productionSiteId)) {
      throw new ForbiddenException("You do not have access to this production site.");
    }
  }

  // (2026-08-26) Same empty-array-means-unrestricted gap as the sibling
  // assertBranchAccess/assertProductionSiteAccess just above already had
  // fixed — these two were missed in that pass.
  private assertWarehouseAccess(user: AuthenticatedUser, warehouseId: string) {
    if (!user.hasGlobalAccess && user.warehouseIds.length > 0 && !user.warehouseIds.includes(warehouseId)) {
      throw new ForbiddenException("You do not have access to this warehouse.");
    }
  }

  private assertFarmAccess(user: AuthenticatedUser, farmId: string) {
    if (!user.hasGlobalAccess && user.farmIds.length > 0 && !user.farmIds.includes(farmId)) {
      throw new ForbiddenException("You do not have access to this farm.");
    }
  }

  private async writeAudit(
    user: AuthenticatedUser,
    action: "CREATE" | "UPDATE" | "DELETE" | "TRANSFER" | "APPROVE" | "REJECT",
    entityType: string,
    entityId: string,
    summary: string,
    context: RequestContext,
    scope: { branchId?: string; warehouseId?: string; productionSiteId?: string }
  ) {
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action, entityType, entityId, summary, branchId: scope.branchId, warehouseId: scope.warehouseId, productionSiteId: scope.productionSiteId, ipAddress: context.ipAddress, userAgent: context.userAgent });
  }
}

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { LookupCacheService } from "../../common/services/lookup-cache.service";
import { WarehousePurposeService } from "../../common/services/warehouse-purpose.service";
import { nextRef } from "../../common/next-ref";
import { withDbRetry } from "../../common/db-retry";
import {
  CreateSoyaBeanIntakeDto,
  CreateSoyaInternalTransferDto,
  CreateSoyaProcessingBatchDto,
  CreateSoyaQualityCheckDto,
  CreateSoyaSaleDto,
  RecordSoyaMoistureDto,
  SoyaIntakeDecisionDto,
  SoyaQueryDto,
  UpdateSoyaBeanIntakeDto,
  UpdateSoyaInternalTransferDto,
  UpdateSoyaProcessingBatchDto,
  UpdateSoyaQualityCheckDto,
  UpdateSoyaQualityStatusDto,
  UpdateSoyaSaleDto,
  UpdateSoyaSettingsDto
} from "./dto/soya-processing.dto";

type RequestContext = {
  ipAddress?: string;
  userAgent?: string;
};

// Deliveries above this average moisture are held until a manager decides (the owner can change it).
export const DEFAULT_MAX_MOISTURE_PERCENT = 13;
// Oil allocated for every kg of beans processed (12.75%). It is the setting "expectedOilYieldPct" and can be changed per company.
export const DEFAULT_EXPECTED_OIL_YIELD_PCT = 12.75;

/** Oil (litres) a run is credited with when nobody measured it: the yield % of the beans used, to 3 decimals. */
export function allocatedOilLitres(beansKg: number, yieldPct: number): number {
  return Math.round(beansKg * yieldPct * 10) / 1000;
}

export type MoistureState = "NOT_TESTED" | "WITHIN_LIMIT" | "HELD" | "APPROVED_OVER_LIMIT" | "REJECTED";

export function averageMoisture(readings: number[]): number | null {
  const good = readings.filter((r) => Number.isFinite(r) && r > 0);
  if (good.length === 0) return null;
  return Math.round((good.reduce((a, b) => a + b, 0) / good.length) * 100) / 100;
}

// REJECTED and an over-limit APPROVED are manager decisions; everything else follows the readings.
export function moistureState(avg: number | null, status: string, limit: number): MoistureState {
  if (status === "REJECTED") return "REJECTED";
  if (avg === null) return "NOT_TESTED";
  if (avg <= limit) return "WITHIN_LIMIT";
  return status === "APPROVED" ? "APPROVED_OVER_LIMIT" : "HELD";
}

@Injectable()
export class SoyaProcessingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lookupCache: LookupCacheService,
    private readonly warehousePurpose: WarehousePurposeService
  ) {}

  private async assertSoyaWarehousePurpose(
    user: AuthenticatedUser,
    warehouseId: string,
    op: "soya.bean-intake" | "soya.output",
    overrideReason?: string,
    context?: RequestContext
  ) {
    const wh = await this.prisma.warehouse.findFirst({
      where: { id: warehouseId, companyId: user.companyId, deletedAt: null },
      select: { id: true, type: true, name: true, code: true, branchId: true },
    });
    if (!wh) return;
    await this.warehousePurpose.assert(user, wh, op, { overrideReason, context });
  }

  async dashboard(user: AuthenticatedUser, rawQuery: SoyaQueryDto = {}) {
    // Period selector: every figure is scoped to startDate..endDate (whole end day included).
    // With no period the dashboard shows all time (trend charts cover every batch).
    const query: SoyaQueryDto = { ...rawQuery, endDate: rawQuery.endDate ? `${rawQuery.endDate.slice(0, 10)}T23:59:59.999Z` : undefined };
    const hasPeriod = !!(query.startDate || query.endDate);
    const batchRel = hasPeriod ? { productionBatch: this.dateRange(query, "processingDate") } : {};
    const trendFrom = {};
    const [intakes, batches, oilOutputs, cakeOutputs, wastes, costs, pendingQc, sales, weekBatches, batchStats, recentIntakes, intakeStats, transferStats, pendingTransferQty, recentTransfers, processed, batchCount, periodTransfers, stockNow] = await Promise.all([
      this.prisma.soyaBeanIntake.findMany({ where: this.intakeWhere(user, query), select: { quantityKg: true, totalCost: true, receivedAt: true } }),
      this.prisma.soyaProcessingBatch.findMany({ where: this.batchWhere(user, query), include: { oilOutputs: true, cakeOutputs: true, wasteRecords: true, costs: true }, orderBy: { processingDate: "desc" }, take: 8 }),
      this.prisma.soyaOilOutput.findMany({ where: { ...this.outputWhere(user, query), ...batchRel }, select: { quantityLitres: true, unitCost: true } }),
      this.prisma.soyaCakeOutput.findMany({ where: { ...this.outputWhere(user, query), ...batchRel }, select: { quantityKg: true, unitCost: true } }),
      this.prisma.soyaWasteRecord.findMany({ where: { ...this.outputWhere(user, query), ...batchRel }, select: { quantityKg: true } }),
      this.prisma.soyaProductionCost.findMany({ where: { ...this.outputWhere(user, query), ...batchRel }, select: { rawBeanCost: true, laborCost: true, packagingCost: true, overheadCost: true, expectedOilSalesValue: true, expectedCakeSalesValue: true } }),
      // Pending sign-offs are a to-do list, not a period figure, so they stay all-time.
      this.prisma.soyaQualityCheck.count({ where: { ...this.outputWhere(user, {}), status: "PENDING" } }),
      this.prisma.soyaSalesLink.findMany({ where: { ...this.salesWhere(user, query), ...this.dateRange(query, "saleDate") }, select: { totalAmount: true, outputType: true, quantity: true, customerName: true, saleDate: true } }),
      this.prisma.soyaProcessingBatch.findMany({
        where: { ...this.batchWhere(user, query), ...trendFrom },
        include: { oilOutputs: { select: { quantityLitres: true } }, cakeOutputs: { select: { quantityKg: true } }, wasteRecords: { select: { quantityKg: true } } },
        orderBy: { processingDate: "asc" }
      }),
      this.prisma.soyaProcessingBatch.groupBy({ by: ["status"], where: this.batchWhere(user, query), _count: { status: true } }),
      this.prisma.soyaBeanIntake.findMany({ where: this.intakeWhere(user, query), include: { warehouse: { select: { name: true, code: true } }, productionSite: { select: { name: true } } }, orderBy: { receivedAt: "desc" }, take: 5 }),
      this.prisma.soyaBeanIntake.groupBy({ by: ["qualityStatus"], where: this.intakeWhere(user, query), _count: { qualityStatus: true } }),
      this.prisma.soyaInternalTransfer.groupBy({ by: ["status"], where: this.transferWhere(user, query), _count: { status: true } }),
      this.prisma.soyaInternalTransfer.groupBy({ by: ["outputType"], where: { ...this.transferWhere(user, {}), status: "PENDING" }, _sum: { quantity: true } }),
      this.prisma.soyaInternalTransfer.findMany({
        where: this.transferWhere(user, query),
        include: {
          product: { select: { name: true } },
          fromWarehouse: { select: { name: true } },
          toWarehouse: { select: { name: true } },
          toProductionSite: { select: { name: true } }
        },
        orderBy: { transferDate: "desc" },
        take: 5
      }),
      this.prisma.soyaProcessingBatch.findMany({ where: this.batchWhere(user, query), select: { beansUsedKg: true } }),
      this.prisma.soyaProcessingBatch.count({ where: this.batchWhere(user, query) }),
      // Every transfer in the period (cancelled ones excluded), with where it went.
      this.prisma.soyaInternalTransfer.findMany({
        where: { ...this.transferWhere(user, query), status: { not: "CANCELLED" } },
        select: { outputType: true, quantity: true, transferDate: true, toWarehouse: { select: { id: true, name: true, type: true } } }
      }),
      this.stockNowSnapshot(user)
    ]);
    const round1 = (n: number) => Math.round(n * 10) / 10;
    const kindOf = (w: { name?: string | null; type?: string | null }) => this.warehouseKind(w);
    const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
    // Where the oil and cake went in this period. 1 litre of oil = 1 kg, so both are shown in one unit family.
    const destMap = new Map<string, { warehouseId: string; warehouseName: string; kind: string; oilL: number; cakeKg: number; count: number }>();
    const flowTotals = { OIL: { feedRoom: 0, other: 0 }, CAKE: { feedRoom: 0, other: 0 } };
    for (const t of periodTransfers) {
      const kind = kindOf(t.toWarehouse);
      const qty = Number(t.quantity);
      const d = destMap.get(t.toWarehouse.id) ?? { warehouseId: t.toWarehouse.id, warehouseName: t.toWarehouse.name, kind, oilL: 0, cakeKg: 0, count: 0 };
      if (t.outputType === "OIL") d.oilL += qty; else d.cakeKg += qty;
      d.count += 1;
      destMap.set(t.toWarehouse.id, d);
      flowTotals[t.outputType][kind === "FEED_ROOM" ? "feedRoom" : "other"] += qty;
    }
    const salesBy = (type: "OIL" | "CAKE") => {
      const rows = sales.filter((s) => s.outputType === type);
      const qty = rows.reduce((s, r) => s + Number(r.quantity), 0);
      const amount = rows.reduce((s, r) => s + Number(r.totalAmount), 0);
      return { qty: round1(qty), amount: Math.round(amount * 100) / 100, avgPrice: qty > 0 ? Math.round((amount / qty) * 100) / 100 : 0, count: rows.length };
    };
    const customerMap = new Map<string, { name: string; amount: number; oilL: number; cakeKg: number }>();
    for (const s of sales) {
      const c = customerMap.get(s.customerName) ?? { name: s.customerName, amount: 0, oilL: 0, cakeKg: 0 };
      c.amount += Number(s.totalAmount);
      if (s.outputType === "OIL") c.oilL += Number(s.quantity); else c.cakeKg += Number(s.quantity);
      customerMap.set(s.customerName, c);
    }
    const totalCost = costs.reduce((sum, cost) => sum + this.totalCost(cost), 0);
    const expectedSalesValue = costs.reduce((sum, cost) => sum + Number(cost.expectedOilSalesValue) + Number(cost.expectedCakeSalesValue), 0);
    const beansKg = this.sum(intakes, "quantityKg");
    const oilLitres = this.sum(oilOutputs, "quantityLitres");
    const cakeKg = this.sum(cakeOutputs, "quantityKg");
    const processedKg = this.sum(processed ?? [], "beansUsedKg");
    // Expected oil is worked out from the beans processed so far, so it moves with every batch
    // instead of waiting for a whole delivery to be used up.
    const expectedOilPct = await this.expectedOilYieldPct(user.companyId);
    const expectedOilLitres = Math.round(processedKg * expectedOilPct) / 100;
    // Lifetime bean account: independent of the period picker. Beans not yet processed are stock, never waste.
    const [ltIn, ltProc, ltOil, ltCake, ltWaste] = await Promise.all([
      this.prisma.soyaBeanIntake.aggregate({ where: this.intakeWhere(user, {}), _sum: { quantityKg: true }, _count: { _all: true } }),
      this.prisma.soyaProcessingBatch.aggregate({ where: this.batchWhere(user, {}), _sum: { beansUsedKg: true }, _count: { _all: true } }),
      this.prisma.soyaOilOutput.aggregate({ where: this.outputWhere(user, {}), _sum: { quantityLitres: true } }),
      this.prisma.soyaCakeOutput.aggregate({ where: this.outputWhere(user, {}), _sum: { quantityKg: true } }),
      this.prisma.soyaWasteRecord.aggregate({ where: this.outputWhere(user, {}), _sum: { quantityKg: true } })
    ]);
    const ltDelivered = Number(ltIn._sum.quantityKg ?? 0);
    const ltProcessed = Number(ltProc._sum.beansUsedKg ?? 0);
    const ltOilL = Number(ltOil._sum.quantityLitres ?? 0);
    const ltCakeKg = Number(ltCake._sum.quantityKg ?? 0);
    const ltWasteKg = Number(ltWaste._sum.quantityKg ?? 0);
    const lifetime = {
      deliveries: ltIn._count._all,
      batches: ltProc._count._all,
      deliveredKg: round1(ltDelivered),
      processedKg: round1(ltProcessed),
      // Delivered minus processed: beans still waiting to be processed (stock, not a loss).
      toProcessKg: round1(ltDelivered - ltProcessed),
      oilL: round1(ltOilL),
      cakeKg: round1(ltCakeKg),
      wasteKg: round1(ltWasteKg),
      // Processed beans that came out as none of oil, cake or recorded waste (moisture, dust, shrinkage).
      processLossKg: round1(Math.max(ltProcessed - ltOilL - ltCakeKg - ltWasteKg, 0)),
      oilYieldPct: ltProcessed > 0 ? Math.round((ltOilL / ltProcessed) * 1000) / 10 : 0,
      cakeYieldPct: ltProcessed > 0 ? Math.round((ltCakeKg / ltProcessed) * 1000) / 10 : 0
    };
    return {
      data: {
        lifetime,
        beansProcessedKg: processedKg,
        expectedOilYieldPct: expectedOilPct,
        expectedOilLitres,
        oilVarianceLitres: Math.round((oilLitres - expectedOilLitres) * 100) / 100,
        beansReceivedKg: beansKg,
        beansReceivedCost: this.sum(intakes, "totalCost"),
        activeBatches: batchCount,
        oilProducedLitres: oilLitres,
        cakeProducedKg: cakeKg,
        wasteKg: this.sum(wastes, "quantityKg"),
        oilStockValue: oilOutputs.reduce((sum, row) => sum + Number(row.quantityLitres) * Number(row.unitCost), 0),
        cakeStockValue: cakeOutputs.reduce((sum, row) => sum + Number(row.quantityKg) * Number(row.unitCost), 0),
        pendingQualityChecks: pendingQc,
        externalSalesValue: this.sum(sales, "totalAmount"),
        profitabilityMargin: this.margin(expectedSalesValue, totalCost),
        oilYieldPct: processedKg > 0 ? Math.round((oilLitres / processedKg) * 1000) / 10 : 0,
        cakeYieldPct: processedKg > 0 ? Math.round((cakeKg / processedKg) * 1000) / 10 : 0,
        recentBatches: batches.map((batch) => ({ ...batch, expectedOilLitres: Math.round(Number(batch.beansUsedKg) * expectedOilPct) / 100, metrics: this.batchMetrics(batch) })),
        recentIntakes,
        // Oil and cake after production: sold, sent to the feed room, sent elsewhere, and what is in store right now.
        flow: {
          oil: { producedL: round1(oilLitres), soldL: salesBy("OIL").qty, soldAmount: salesBy("OIL").amount, toFeedRoomL: round1(flowTotals.OIL.feedRoom), toOtherStoresL: round1(flowTotals.OIL.other), inStoreL: stockNow.oil.total },
          cake: { producedKg: round1(cakeKg), soldKg: salesBy("CAKE").qty, soldAmount: salesBy("CAKE").amount, toFeedRoomKg: round1(flowTotals.CAKE.feedRoom), toOtherStoresKg: round1(flowTotals.CAKE.other), inStoreKg: stockNow.cake.total }
        },
        sales: {
          oil: salesBy("OIL"),
          cake: salesBy("CAKE"),
          totalAmount: Math.round(this.sum(sales, "totalAmount") * 100) / 100,
          topCustomers: [...customerMap.values()].sort((a, b) => b.amount - a.amount).slice(0, 5).map((c) => ({ ...c, amount: Math.round(c.amount * 100) / 100, oilL: round1(c.oilL), cakeKg: round1(c.cakeKg) }))
        },
        transferDestinations: [...destMap.values()].sort((a, b) => (b.oilL + b.cakeKg) - (a.oilL + a.cakeKg)).map((d) => ({ ...d, oilL: round1(d.oilL), cakeKg: round1(d.cakeKg) })),
        stockNow,
        trends: {
          deliveries: intakes.map((i) => ({ date: day(i.receivedAt), kg: Number(i.quantityKg) })),
          sales: sales.map((s) => ({ date: day(s.saleDate), oilKg: s.outputType === "OIL" ? Number(s.quantity) : 0, cakeKg: s.outputType === "CAKE" ? Number(s.quantity) : 0, amountOil: s.outputType === "OIL" ? Number(s.totalAmount) : 0, amountCake: s.outputType === "CAKE" ? Number(s.totalAmount) : 0 })),
          toFeedRoom: periodTransfers.filter((t) => kindOf(t.toWarehouse) === "FEED_ROOM").map((t) => ({ date: day(t.transferDate), oilKg: t.outputType === "OIL" ? Number(t.quantity) : 0, cakeKg: t.outputType === "CAKE" ? Number(t.quantity) : 0 })),
          processing: weekBatches.map((b) => ({
            date: b.processingDate,
            beansKg: Number(b.beansUsedKg),
            oilLitres: b.oilOutputs.reduce((s, o) => s + Number(o.quantityLitres), 0),
            cakeKg: b.cakeOutputs.reduce((s, c) => s + Number(c.quantityKg), 0),
            wasteKg: b.wasteRecords.reduce((s, w) => s + Number(w.quantityKg), 0)
          }))
        },
        batchStats: batchStats.map((row) => ({ status: row.status, count: row._count.status })),
        intakeStats: intakeStats.map((r) => ({ status: r.qualityStatus, count: r._count.qualityStatus })),
        transfers: {
          byStatus: transferStats.map((row) => ({ status: row.status, count: row._count.status })),
          pendingOilQty: Number(pendingTransferQty.find((r) => r.outputType === "OIL")?._sum.quantity ?? 0),
          pendingCakeQty: Number(pendingTransferQty.find((r) => r.outputType === "CAKE")?._sum.quantity ?? 0),
          recent: recentTransfers.map((t) => ({
            id: t.id,
            outputType: t.outputType,
            quantity: Number(t.quantity),
            status: t.status,
            transferDate: t.transferDate,
            productName: t.product.name,
            fromWarehouseName: t.fromWarehouse.name,
            toWarehouseName: t.toWarehouse.name,
            toProductionSiteName: t.toProductionSite?.name ?? null
          }))
        }
      }
    };
  }

  // Where a transfer's destination sits: the feed room (raw material for feed production), or any other store.
  private warehouseKind(w: { name?: string | null; type?: string | null }): "FEED_ROOM" | "STORE" {
    return w.type === "FEED_STORE" || /feed/i.test(w.name ?? "") ? "FEED_ROOM" : "STORE";
  }

  // What is physically in store right now (not period-based): beans, oil and cake, per warehouse. 1 L of oil = 1 kg.
  private async stockNowSnapshot(user: AuthenticatedUser) {
    const co = { companyId: user.companyId, deletedAt: null };
    const [beanIds, oilIds, cakeIds] = await Promise.all([
      this.prisma.soyaBeanIntake.groupBy({ by: ["productId"], where: co }),
      this.prisma.soyaOilOutput.groupBy({ by: ["productId"], where: co }),
      this.prisma.soyaCakeOutput.groupBy({ by: ["productId"], where: co })
    ]);
    const kindByProduct = new Map<string, "beans" | "oil" | "cake">();
    beanIds.forEach((r) => kindByProduct.set(r.productId, "beans"));
    cakeIds.forEach((r) => kindByProduct.set(r.productId, "cake"));
    oilIds.forEach((r) => kindByProduct.set(r.productId, "oil"));
    const empty = () => ({ total: 0, byWarehouse: [] as { warehouseId: string; name: string; kind: string; qty: number }[] });
    const result = { beans: empty(), oil: empty(), cake: empty() };
    if (kindByProduct.size === 0) return result;
    const items = await this.prisma.inventoryItem.findMany({
      where: {
        ...co, productId: { in: [...kindByProduct.keys()] }, quantityOnHand: { gt: 0 },
        ...(user.hasGlobalAccess || user.warehouseIds.length === 0 ? {} : { warehouseId: { in: user.warehouseIds } })
      },
      select: { warehouseId: true, productId: true, quantityOnHand: true, warehouse: { select: { name: true, type: true } } }
    });
    for (const it of items) {
      const bucket = result[kindByProduct.get(it.productId)!];
      const qty = Number(it.quantityOnHand);
      bucket.total += qty;
      const existing = bucket.byWarehouse.find((w) => w.warehouseId === it.warehouseId);
      if (existing) existing.qty += qty;
      else bucket.byWarehouse.push({ warehouseId: it.warehouseId, name: it.warehouse.name, kind: this.warehouseKind(it.warehouse), qty });
    }
    for (const k of ["beans", "oil", "cake"] as const) {
      result[k].total = Math.round(result[k].total * 10) / 10;
      result[k].byWarehouse = result[k].byWarehouse.map((w) => ({ ...w, qty: Math.round(w.qty * 10) / 10 })).sort((a, b) => b.qty - a.qty);
    }
    return result;
  }

  async options(user: AuthenticatedUser) {
    const cacheKey = `soya:opts:${user.companyId}:${user.hasGlobalAccess ? "g" : user.id}`;
    const cached = this.lookupCache.get<{ data: Record<string, unknown> }>(cacheKey);
    // The delivery list changes with every intake and processing run (kg left), so it is never cached.
    if (cached) return { data: { ...cached.data, intakes: await this.intakeOptions(user), beanLots: await this.beanLotOptions(user) } };

    const [productionSites, warehouses, products, batches] = await Promise.all([
      this.prisma.productionSite.findMany({
        where: { companyId: user.companyId, deletedAt: null, type: { in: ["SOYA_PROCESSING", "MIXED"] }, ...(user.hasGlobalAccess || user.productionSiteIds.length === 0 ? {} : { id: { in: user.productionSiteIds } }) },
        select: { id: true, branchId: true, code: true, name: true, type: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.warehouse.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(user.hasGlobalAccess || user.warehouseIds.length === 0 ? {} : { id: { in: user.warehouseIds } }) },
        select: { id: true, branchId: true, productionSiteId: true, code: true, name: true, type: true },
        orderBy: { name: "asc" }
      }),
      // Soya pickers only ever deal in soya products (beans in; oil and the
      // local soya cake out) — offering the whole catalog let a Soya manager
      // pick unrelated items. Collation is case-insensitive, so "soy" also
      // matches "Soya"/"SOYA".
      this.prisma.product.findMany({
        where: { companyId: user.companyId, deletedAt: null, OR: [{ name: { contains: "soy" } }, { sku: { contains: "soy" } }] },
        select: { id: true, branchId: true, sku: true, name: true, type: true, uomId: true, piecesPerUnit: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.soyaProcessingBatch.findMany({ where: this.batchWhere(user, {}), select: { id: true, batchNumber: true, status: true }, orderBy: { processingDate: "desc" }, take: 50 })
    ]);
    // Every warehouse picker in this module is soya (beans in, oil/cake out) —
    // narrow to Soya Store / General when purpose enforcement is on.
    const scopedWarehouses = await this.warehousePurpose.filterForOperation(user.companyId, warehouses, "soya.bean-intake");
    const result = { data: { productionSites, warehouses: scopedWarehouses, products, batches } };
    this.lookupCache.set(cacheKey, result);
    return { data: { ...result.data, intakes: await this.intakeOptions(user), beanLots: await this.beanLotOptions(user) } };
  }

  // Bean stock that has no delivery record of its own (moved in by a transfer, adjusted in, or
  // received into another store and moved on). Offered so every kg in the store can be processed.
  private async beanLotOptions(user: AuthenticatedUser) {
    const soyaProducts = await this.prisma.product.findMany({ where: { companyId: user.companyId, deletedAt: null, OR: [{ name: { contains: "soy" } }, { sku: { contains: "soy" } }] }, select: { id: true } });
    if (!soyaProducts.length) return [];
    const lots = await this.prisma.stockBatch.findMany({
      where: {
        companyId: user.companyId, deletedAt: null, status: "AVAILABLE", quantityRemaining: { gt: 0 }, productId: { in: soyaProducts.map((p) => p.id) },
        ...(user.hasGlobalAccess || user.warehouseIds.length === 0 ? {} : { warehouseId: { in: user.warehouseIds } }),
      },
      select: { id: true, batchNumber: true, warehouseId: true, productId: true, quantityRemaining: true, createdAt: true },
      orderBy: { createdAt: "asc" }, take: 200,
    });
    const own = lots.filter((l) => !/-(OIL|CAKE)$/i.test(l.batchNumber ?? ""));
    const receipts = [...new Set(own.map((l) => (l.batchNumber ?? "").toUpperCase()))];
    const intakes = receipts.length ? await this.prisma.soyaBeanIntake.findMany({ where: { companyId: user.companyId, deletedAt: null, receiptNumber: { in: receipts } }, select: { receiptNumber: true, warehouseId: true, productId: true } }) : [];
    return own
      .filter((l) => !intakes.some((i) => i.receiptNumber.toUpperCase() === (l.batchNumber ?? "").toUpperCase() && i.warehouseId === l.warehouseId && i.productId === l.productId))
      .map((l) => ({ id: l.id, batchNumber: l.batchNumber as string, warehouseId: l.warehouseId, productId: l.productId, remainingKg: Number(l.quantityRemaining), receivedAt: l.createdAt }));
  }

  // Bean deliveries for the pickers: how many kg are left in each, and whether it is on hold.
  private async intakeOptions(user: AuthenticatedUser) {
    const intakes = await this.prisma.soyaBeanIntake.findMany({
      where: this.intakeWhere(user, {}),
      select: { id: true, receiptNumber: true, supplierName: true, quantityKg: true, productId: true, warehouseId: true, receivedAt: true, qualityStatus: true, moisturePercent: true },
      orderBy: { receivedAt: "desc" }, take: 50,
    });
    const receipts = intakes.map((i) => i.receiptNumber.toUpperCase());
    const lots = receipts.length
      ? await this.prisma.stockBatch.findMany({ where: { companyId: user.companyId, batchNumber: { in: receipts }, deletedAt: null }, select: { batchNumber: true, quantityRemaining: true, status: true, warehouseId: true, productId: true } })
      : [];
    const limit = await this.maxMoisture(user.companyId);
    return intakes.map((i) => {
      const lot = lots.find((l) => l.batchNumber === i.receiptNumber.toUpperCase() && l.warehouseId === i.warehouseId && l.productId === i.productId);
      const avg = Number(i.moisturePercent) > 0 ? Number(i.moisturePercent) : null;
      return {
        id: i.id, receiptNumber: i.receiptNumber, supplierName: i.supplierName, quantityKg: i.quantityKg, productId: i.productId, warehouseId: i.warehouseId, receivedAt: i.receivedAt,
        // null = no stock lot on record (older delivery): the form falls back to the oldest stock
        remainingKg: lot ? Number(lot.quantityRemaining) : null,
        onHold: lot ? lot.status === "QUARANTINED" : false,
        analysisState: moistureState(avg, i.qualityStatus, limit),
      };
    });
  }

  private async maxMoisture(companyId: string): Promise<number> {
    const row = await this.prisma.systemSetting.findFirst({ where: { companyId, key: "soya.settings", deletedAt: null }, select: { value: true } });
    const v = Number(((row?.value ?? {}) as { maxMoisturePercent?: number }).maxMoisturePercent);
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_MAX_MOISTURE_PERCENT;
  }

  private async expectedOilYieldPct(companyId: string): Promise<number> {
    const row = await this.prisma.systemSetting.findFirst({ where: { companyId, key: "soya.settings", deletedAt: null }, select: { value: true } });
    const v = Number(((row?.value ?? {}) as { expectedOilYieldPct?: number }).expectedOilYieldPct);
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_EXPECTED_OIL_YIELD_PCT;
  }

  async getSettings(user: AuthenticatedUser) {
    return { data: { maxMoisturePercent: await this.maxMoisture(user.companyId), expectedOilYieldPct: await this.expectedOilYieldPct(user.companyId) } };
  }

  async updateSettings(user: AuthenticatedUser, dto: UpdateSoyaSettingsDto, context: RequestContext) {
    const existing = await this.prisma.systemSetting.findFirst({ where: { companyId: user.companyId, key: "soya.settings", deletedAt: null } });
    const value = { ...((existing?.value ?? {}) as Record<string, unknown>), maxMoisturePercent: dto.maxMoisturePercent, ...(dto.expectedOilYieldPct !== undefined ? { expectedOilYieldPct: dto.expectedOilYieldPct } : {}) };
    if (existing) await this.prisma.systemSetting.update({ where: { id: existing.id }, data: { value: value as never, updatedById: user.id } });
    else await this.prisma.systemSetting.create({ data: { companyId: user.companyId, key: "soya.settings", value: value as never, description: "Soya processing settings", createdById: user.id } });
    await this.writeAudit(user, "UPDATE", "SystemSetting", existing?.id ?? "soya.settings", `Set the soya bean moisture limit to ${dto.maxMoisturePercent}%`, context, {});
    return { data: value };
  }

  private withMoisture<T extends { moisturePercent: unknown; qualityStatus: string; moistureReadings?: { moisturePercent: unknown; readAt: Date }[] }>(row: T, limit: number) {
    const avg = row.moisturePercent !== null && row.moisturePercent !== undefined && Number(row.moisturePercent) > 0 ? Number(row.moisturePercent) : null;
    return { ...row, maxMoisturePercent: limit, analysisState: moistureState(avg, row.qualityStatus, limit) };
  }

  async getIntake(user: AuthenticatedUser, id: string) {
    const data = await this.prisma.soyaBeanIntake.findFirst({
      where: { ...this.intakeWhere(user, {}), id },
      include: { product: { select: { name: true, sku: true } }, warehouse: { select: { name: true, code: true } }, productionSite: { select: { name: true, code: true } }, moistureReadings: { where: { deletedAt: null }, orderBy: { readAt: "asc" } } }
    });
    if (!data) throw new NotFoundException("Soya bean intake was not found.");
    return { data: this.withMoisture(data, await this.maxMoisture(user.companyId)) };
  }

  async listIntakes(user: AuthenticatedUser, query: SoyaQueryDto) {
    const [rows, limit] = await Promise.all([
      this.prisma.soyaBeanIntake.findMany({
        where: this.intakeWhere(user, query),
        include: { product: { select: { name: true, sku: true, piecesPerUnit: true } }, warehouse: { select: { name: true, code: true } }, productionSite: { select: { name: true, code: true } }, moistureReadings: { where: { deletedAt: null }, orderBy: { readAt: "asc" } } },
        orderBy: { receivedAt: "desc" }
      }),
      this.maxMoisture(user.companyId),
    ]);
    // One bag of soya beans is 50 kg unless the product says otherwise (piecesPerUnit of 1 is just the column default).
    return { data: rows.map((r) => ({ ...this.withMoisture(r, limit), kgPerBag: Number(r.product?.piecesPerUnit) > 1 ? Number(r.product?.piecesPerUnit) : 50 })) };
  }

  // Quarantines (held = true) or releases the stock lot a delivery created. A held lot is
  // skipped by FIFO consumption, so held beans can't be processed until a manager decides.
  private async setLotHeld(db: Prisma.TransactionClient | PrismaService, companyId: string, intake: { warehouseId: string; productId: string; receiptNumber: string }, held: boolean) {
    await db.stockBatch.updateMany({
      where: { companyId, warehouseId: intake.warehouseId, productId: intake.productId, batchNumber: intake.receiptNumber.toUpperCase(), deletedAt: null, status: held ? "AVAILABLE" : "QUARANTINED" },
      data: { status: held ? "QUARANTINED" : "AVAILABLE" },
    });
  }

  // Adds one moisture reading to a delivery, re-averages, and applies the limit
  // (unless a manager already accepted or rejected it).
  async recordMoisture(user: AuthenticatedUser, id: string, dto: RecordSoyaMoistureDto, context: RequestContext) {
    const intake = await this.prisma.soyaBeanIntake.findFirst({ where: { ...this.intakeWhere(user, {}), id } });
    if (!intake) throw new NotFoundException("Soya bean intake was not found.");
    this.assertProductionSiteAccess(user, intake.productionSiteId);
    this.assertWarehouseAccess(user, intake.warehouseId);
    const limit = await this.maxMoisture(user.companyId);
    await this.prisma.$transaction(async (tx) => {
      await tx.soyaMoistureReading.create({ data: { companyId: user.companyId, intakeId: id, moisturePercent: dto.moisturePercent, recordedById: user.id } });
      const readings = await tx.soyaMoistureReading.findMany({ where: { intakeId: id, deletedAt: null }, select: { moisturePercent: true } });
      const avg = averageMoisture(readings.map((r) => Number(r.moisturePercent)));
      const manual = intake.qualityStatus === "REJECTED" || intake.qualityStatus === "APPROVED";
      const status = manual ? intake.qualityStatus : avg !== null && avg <= limit ? "ACCEPTED" : "PENDING";
      await tx.soyaBeanIntake.update({ where: { id }, data: { moisturePercent: avg ?? undefined, qualityStatus: status, updatedById: user.id } });
      if (!manual && avg !== null) await this.setLotHeld(tx, user.companyId, intake, avg > limit);
    });
    await this.writeAudit(user, "UPDATE", "SoyaBeanIntake", id, `Recorded moisture ${dto.moisturePercent}% on ${intake.receiptNumber}`, context, { branchId: intake.branchId, warehouseId: intake.warehouseId, productionSiteId: intake.productionSiteId });
    return this.getIntake(user, id);
  }

  // A manager accepts a held delivery (e.g. after drying) or rejects it. The reason is kept.
  async decideIntake(user: AuthenticatedUser, id: string, dto: SoyaIntakeDecisionDto, context: RequestContext) {
    const intake = await this.prisma.soyaBeanIntake.findFirst({ where: { ...this.intakeWhere(user, {}), id } });
    if (!intake) throw new NotFoundException("Soya bean intake was not found.");
    this.assertProductionSiteAccess(user, intake.productionSiteId);
    this.assertWarehouseAccess(user, intake.warehouseId);
    const approve = dto.decision === "APPROVE";
    await this.prisma.$transaction(async (tx) => {
      await tx.soyaBeanIntake.update({ where: { id }, data: { qualityStatus: approve ? "APPROVED" : "REJECTED", decisionNote: dto.note, decidedById: user.id, decidedAt: new Date(), updatedById: user.id } });
      await this.setLotHeld(tx, user.companyId, intake, !approve);
    });
    await this.writeAudit(user, approve ? "APPROVE" : "REJECT", "SoyaBeanIntake", id, `${approve ? "Accepted" : "Rejected"} bean delivery ${intake.receiptNumber}: ${dto.note}`, context, { branchId: intake.branchId, warehouseId: intake.warehouseId, productionSiteId: intake.productionSiteId });
    return this.getIntake(user, id);
  }

  // Per-delivery analysis: moisture, how much has been processed, and the oil and cake that
  // delivery actually yielded (each run's output shared out by the kg it took from the delivery).
  async intakeAnalysis(user: AuthenticatedUser, query: SoyaQueryDto) {
    const limit = await this.maxMoisture(user.companyId);
    const intakes = await this.prisma.soyaBeanIntake.findMany({
      where: this.intakeWhere(user, query),
      include: { moistureReadings: { where: { deletedAt: null }, orderBy: { readAt: "asc" } } },
      orderBy: { receivedAt: "desc" },
      take: 300,
    });
    const ids = intakes.map((i) => i.id);
    const lots = ids.length ? await this.prisma.soyaBatchLot.findMany({ where: { companyId: user.companyId, deletedAt: null, intakeId: { in: ids } } }) : [];
    const batchIds = [...new Set(lots.map((l) => l.productionBatchId))];
    const batches = batchIds.length
      ? await this.prisma.soyaProcessingBatch.findMany({
          where: { id: { in: batchIds }, deletedAt: null },
          select: { id: true, beansUsedKg: true, oilOutputs: { where: { deletedAt: null }, select: { quantityLitres: true } }, cakeOutputs: { where: { deletedAt: null }, select: { quantityKg: true } } },
        })
      : [];
    const batchById = new Map(batches.map((b) => [b.id, b]));
    const rows = intakes.map((i) => {
      let processedKg = 0, oilLitres = 0, cakeKg = 0;
      for (const lot of lots.filter((l) => l.intakeId === i.id)) {
        const b = batchById.get(lot.productionBatchId);
        if (!b) continue;
        const kg = Number(lot.quantityKg);
        const share = Number(b.beansUsedKg) > 0 ? kg / Number(b.beansUsedKg) : 0;
        processedKg += kg;
        oilLitres += share * b.oilOutputs.reduce((a, o) => a + Number(o.quantityLitres), 0);
        cakeKg += share * b.cakeOutputs.reduce((a, o) => a + Number(o.quantityKg), 0);
      }
      const qty = Number(i.quantityKg);
      const avg = Number(i.moisturePercent) > 0 ? Number(i.moisturePercent) : null;
      return {
        id: i.id, receiptNumber: i.receiptNumber, supplierName: i.supplierName, receivedAt: i.receivedAt, quantityKg: qty, unitCost: Number(i.unitCost),
        moisturePercent: avg, readings: i.moistureReadings.map((r) => Number(r.moisturePercent)), qualityStatus: i.qualityStatus,
        analysisState: moistureState(avg, i.qualityStatus, limit), decisionNote: i.decisionNote,
        processedKg: Math.round(processedKg * 100) / 100, remainingKg: Math.max(0, Math.round((qty - processedKg) * 100) / 100),
        oilLitres: Math.round(oilLitres * 100) / 100, cakeKg: Math.round(cakeKg * 100) / 100,
        oilPer100Kg: processedKg > 0 ? Math.round((oilLitres / processedKg) * 10000) / 100 : null,
        cakeYieldPercent: processedKg > 0 ? Math.round((cakeKg / processedKg) * 10000) / 100 : null,
      };
    });
    const bySupplier = new Map<string, { supplierName: string; deliveries: number; quantityKg: number; moistureSum: number; moistureN: number; held: number; rejected: number; processedKg: number; oilLitres: number; cakeKg: number }>();
    for (const r of rows) {
      const k = r.supplierName.trim().toLowerCase();
      const s = bySupplier.get(k) ?? { supplierName: r.supplierName, deliveries: 0, quantityKg: 0, moistureSum: 0, moistureN: 0, held: 0, rejected: 0, processedKg: 0, oilLitres: 0, cakeKg: 0 };
      s.deliveries += 1; s.quantityKg += r.quantityKg;
      if (r.moisturePercent !== null) { s.moistureSum += r.moisturePercent; s.moistureN += 1; }
      if (r.analysisState === "HELD" || r.analysisState === "APPROVED_OVER_LIMIT") s.held += 1;
      if (r.analysisState === "REJECTED") s.rejected += 1;
      s.processedKg += r.processedKg; s.oilLitres += r.oilLitres; s.cakeKg += r.cakeKg;
      bySupplier.set(k, s);
    }
    const suppliers = [...bySupplier.values()].map((s) => ({
      supplierName: s.supplierName, deliveries: s.deliveries, quantityKg: Math.round(s.quantityKg),
      avgMoisturePercent: s.moistureN ? Math.round((s.moistureSum / s.moistureN) * 100) / 100 : null,
      overLimitOrHeld: s.held, rejected: s.rejected,
      oilPer100Kg: s.processedKg > 0 ? Math.round((s.oilLitres / s.processedKg) * 10000) / 100 : null,
      cakeYieldPercent: s.processedKg > 0 ? Math.round((s.cakeKg / s.processedKg) * 10000) / 100 : null,
    }));
    return { data: { maxMoisturePercent: limit, deliveries: rows, suppliers } };
  }

  async createIntake(user: AuthenticatedUser, dto: CreateSoyaBeanIntakeDto, context: RequestContext) {
    this.assertProductionSiteAccess(user, dto.productionSiteId);
    this.assertWarehouseAccess(user, dto.warehouseId);
    await this.assertSoyaWarehousePurpose(user, dto.warehouseId, "soya.bean-intake", dto.purposeOverrideReason, context);
    // Mobile parity audit (2026-08-17): mirrors createBatch's idempotencyKey
    // handling below — a mobile offline-queue resend (or a client retry
    // after a dropped response) carrying the same idempotencyKey replays the
    // original intake instead of creating a second one.
    if (dto.idempotencyKey) {
      const existing = await this.findIntakeByIdempotencyKey(user.companyId, dto.idempotencyKey);
      if (existing) return { data: existing };
    }
    const site = await this.getProductionSite(user.companyId, dto.productionSiteId);
    const product = await this.getProduct(user.companyId, dto.productId);
    const totalCost = dto.quantityKg * dto.unitCost;
    // The delivery's moisture is the average of the readings taken on it. A blank or 0
    // reading means "not tested" (it used to be saved as 0%).
    const readings = (dto.moistureReadings ?? (dto.moisturePercent !== undefined ? [dto.moisturePercent] : [])).filter((r) => r > 0);
    const avgMoisture = averageMoisture(readings);
    const moistureLimit = await this.maxMoisture(user.companyId);
    const held = avgMoisture !== null && avgMoisture > moistureLimit;
    const derivedStatus = avgMoisture === null ? "PENDING" : held ? "PENDING" : "ACCEPTED";
    let data;
    try {
      data = await this.prisma.$transaction(async (tx) => {
      const inventory = await tx.inventoryItem.upsert({
        where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId: dto.warehouseId, productId: dto.productId } },
        update: { deletedAt: null, quantityOnHand: { increment: dto.quantityKg }, updatedById: user.id },
        create: { companyId: user.companyId, branchId: site.branchId, warehouseId: dto.warehouseId, productionSiteId: dto.productionSiteId, productId: dto.productId, uomId: product.uomId, quantityOnHand: dto.quantityKg, createdById: user.id }
      });
      const intake = await tx.soyaBeanIntake.create({
        data: {
          companyId: user.companyId,
          branchId: site.branchId,
          productionSiteId: dto.productionSiteId,
          warehouseId: dto.warehouseId,
          productId: dto.productId,
          receiptNumber: dto.receiptNumber.toUpperCase(),
          supplierName: dto.supplierName,
          quantityKg: dto.quantityKg,
          unitCost: dto.unitCost,
          totalCost,
          moisturePercent: avgMoisture ?? undefined,
          qualityStatus: derivedStatus,
          receivedAt: dto.receivedAt ? new Date(dto.receivedAt) : new Date(),
          notes: dto.notes,
          idempotencyKey: dto.idempotencyKey,
          createdById: user.id
        }
      });
      // H3: soya never wrote StockBatch rows at all — valuation and
      // expiry-alert logic both derive entirely from summing StockBatch, so
      // every soya SKU reported $0 valuation and could never trigger an
      // expiry alert regardless of real stock level or age. Recording one
      // here (and on the oil/cake outputs in createBatch below) closes that.
      // A delivery over the moisture limit is created held (QUARANTINED) so it can't be processed
      // until a manager accepts it.
      await tx.stockBatch.create({ data: { companyId: user.companyId, branchId: site.branchId, farmId: null, warehouseId: dto.warehouseId, productionSiteId: dto.productionSiteId, productId: dto.productId, inventoryItemId: inventory.id, uomId: product.uomId, batchNumber: dto.receiptNumber.toUpperCase(), quantityReceived: dto.quantityKg, quantityRemaining: dto.quantityKg, unitCost: dto.unitCost, status: held ? "QUARANTINED" : undefined, createdById: user.id } });
      if (readings.length) await tx.soyaMoistureReading.createMany({ data: readings.map((r) => ({ companyId: user.companyId, intakeId: intake.id, moisturePercent: r, recordedById: user.id })) });
      await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: site.branchId, productId: dto.productId, inventoryItemId: inventory.id, toWarehouseId: dto.warehouseId, warehouseId: dto.warehouseId, productionSiteId: dto.productionSiteId, uomId: product.uomId, movementType: "PURCHASE_RECEIPT", quantity: dto.quantityKg, unitCost: dto.unitCost, referenceType: "SoyaBeanIntake", referenceId: intake.id, notes: `Soya beans received from ${dto.supplierName}`, createdById: user.id } });
      return intake;
      });
    } catch (err: unknown) {
      if (dto.idempotencyKey && (err as { code?: string })?.code === "P2002") {
        const existing = await this.findIntakeByIdempotencyKey(user.companyId, dto.idempotencyKey);
        if (existing) return { data: existing };
      }
      throw err;
    }
    await this.writeAudit(user, "CREATE", "SoyaBeanIntake", data.id, `Recorded soya bean intake ${data.receiptNumber}`, context, { branchId: site.branchId, warehouseId: dto.warehouseId, productionSiteId: dto.productionSiteId });
    return { data };
  }

  private async findIntakeByIdempotencyKey(companyId: string, idempotencyKey: string) {
    return this.prisma.soyaBeanIntake.findFirst({ where: { companyId, idempotencyKey, deletedAt: null } });
  }

  // Metadata-only — see UpdateSoyaBeanIntakeDto for why quantityKg/unitCost/
  // totalCost are excluded.
  async updateIntake(user: AuthenticatedUser, id: string, dto: UpdateSoyaBeanIntakeDto, context: RequestContext) {
    const intake = await this.prisma.soyaBeanIntake.findFirst({ where: { ...this.intakeWhere(user, {}), id } });
    if (!intake) throw new NotFoundException("Soya bean intake was not found.");
    this.assertProductionSiteAccess(user, intake.productionSiteId);
    this.assertWarehouseAccess(user, intake.warehouseId);
    const newReceipt = dto.receiptNumber?.toUpperCase();
    if (newReceipt && newReceipt !== intake.receiptNumber.toUpperCase()) {
      await this.prisma.stockBatch.updateMany({ where: { companyId: user.companyId, productId: intake.productId, batchNumber: intake.receiptNumber.toUpperCase(), deletedAt: null }, data: { batchNumber: newReceipt } });
    }
    const data = await this.prisma.soyaBeanIntake.update({
      where: { id },
      data: {
        receiptNumber: dto.receiptNumber ? dto.receiptNumber.toUpperCase() : undefined,
        supplierName: dto.supplierName,
        // moisture and status are NOT edited here any more: add readings (POST intakes/:id/moisture)
        // and the accept / reject decision (POST intakes/:id/decision) so the history is kept.
        receivedAt: dto.receivedAt ? new Date(dto.receivedAt) : undefined,
        notes: dto.notes,
        updatedById: user.id
      }
    });
    await this.writeAudit(user, "UPDATE", "SoyaBeanIntake", id, `Updated soya bean intake ${data.receiptNumber}`, context, { branchId: intake.branchId, warehouseId: intake.warehouseId, productionSiteId: intake.productionSiteId });
    return { data };
  }

  async deleteIntake(user: AuthenticatedUser, id: string, context: RequestContext) {
    const intake = await this.prisma.soyaBeanIntake.findFirst({ where: { ...this.intakeWhere(user, {}), id } });
    if (!intake) throw new NotFoundException("Soya bean intake was not found.");
    this.assertProductionSiteAccess(user, intake.productionSiteId);
    this.assertWarehouseAccess(user, intake.warehouseId);
    const quantityKg = Number(intake.quantityKg);
    // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
    // then InventoryItem — matches inventory.service.ts's own consumeFifoTx,
    // the canonical FIFO consumer, closing a cross-module deadlock risk from
    // the previous (opposite) order. Retry still covers whatever risk
    // remains from other transient DB errors.
    await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      const lots = (await tx.stockBatch.findMany({ where: { companyId: user.companyId, productId: intake.productId, batchNumber: intake.receiptNumber.toUpperCase(), deletedAt: null } })) ?? [];
      if (lots.some((l) => Number(l.quantityRemaining) + 0.0001 < Number(l.quantityReceived))) {
        throw new BadRequestException("Cannot delete this intake: some of its beans have already been used (processed, moved or sold). Delete those records first.");
      }
      const inventory = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: intake.warehouseId, productId: intake.productId, deletedAt: null } });
      if (inventory) {
        // Best-effort retirement of the StockBatch lot this intake created
        // (H3) — floor-guarded on quantityRemaining but not a hard blocker on
        // the delete itself; StockBatch tracking is deliberately best-effort
        // in this file (see consumeStockBatchesFifo), so if the lot was
        // already partially consumed we just leave it as-is.
        await tx.stockBatch.updateMany({ where: { companyId: user.companyId, warehouseId: intake.warehouseId, productId: intake.productId, batchNumber: intake.receiptNumber.toUpperCase(), quantityRemaining: { gte: quantityKg } }, data: { deletedAt: new Date(), quantityRemaining: { decrement: quantityKg } } });
        // Guarded like every decrement in this file: if the beans this intake
        // added have already moved on (processed into a batch, transferred,
        // sold) there may not be enough left to give back — block the delete
        // rather than drive quantityOnHand negative.
        const guarded = await tx.inventoryItem.updateMany({ where: { id: inventory.id, quantityOnHand: { gte: quantityKg } }, data: { quantityOnHand: { decrement: quantityKg }, updatedById: user.id } });
        if (guarded.count === 0) {
          throw new BadRequestException("Cannot delete this intake — its stock has already been used downstream (processed, transferred, or sold), so reversing it would drive inventory negative.");
        }
      }
      // Soft delete keeps the row, so free its unique keys (the receipt number
      // and the lot it named) — otherwise re-entering the same receipt after a
      // delete fails with "already exists". Same `__deleted_<id>` convention
      // as every other soft-deleted coded record.
      await tx.stockBatch.updateMany({ where: { companyId: user.companyId, productId: intake.productId, batchNumber: intake.receiptNumber.toUpperCase() }, data: { batchNumber: `${intake.receiptNumber.toUpperCase()}__DELETED_${id}` } });
      // Retire this record's own stock movements rather than posting
      // "Reversal" movements on top: the warehouse log then shows the
      // deleted record as gone, not as an entry plus its undo. Quantities are
      // corrected above; the delete itself is kept in the audit log.
      await tx.stockMovement.updateMany({ where: { companyId: user.companyId, referenceType: "SoyaBeanIntake", referenceId: id, deletedAt: null }, data: { deletedAt: new Date() } });
      await tx.soyaBeanIntake.update({ where: { id }, data: { receiptNumber: `${intake.receiptNumber}__deleted_${id}`, deletedAt: new Date(), updatedById: user.id } });
    }), { label: "SoyaProcessingService.deleteIntake" });
    await this.writeAudit(user, "DELETE", "SoyaBeanIntake", id, `Deleted soya bean intake ${intake.receiptNumber}`, context, { branchId: intake.branchId, warehouseId: intake.warehouseId, productionSiteId: intake.productionSiteId });
    return { data: { id } };
  }

  async getBatch(user: AuthenticatedUser, id: string) {
    const data = await this.prisma.soyaProcessingBatch.findFirst({
      where: { ...this.batchWhere(user, {}), id },
      include: { productionSite: { select: { name: true, code: true } }, intake: { select: { receiptNumber: true, supplierName: true } }, oilOutputs: { include: { warehouse: { select: { name: true } } } }, cakeOutputs: { include: { warehouse: { select: { name: true } } } }, wasteRecords: true, qualityChecks: true, costs: true }
    });
    if (!data) throw new NotFoundException("Soya processing batch was not found.");
    return { data: { ...data, metrics: this.batchMetrics(data) } };
  }

  async listBatches(user: AuthenticatedUser, query: SoyaQueryDto) {
    const data = await this.prisma.soyaProcessingBatch.findMany({
      where: this.batchWhere(user, query),
      include: { productionSite: { select: { name: true, code: true } }, intake: { select: { receiptNumber: true, supplierName: true } }, oilOutputs: true, cakeOutputs: true, wasteRecords: true, qualityChecks: { orderBy: { checkedAt: "desc" }, take: 1 }, costs: { orderBy: { createdAt: "desc" }, take: 1 } },
      orderBy: { processingDate: "desc" }
    });
    return { data: data.map((batch) => ({ ...batch, metrics: this.batchMetrics(batch) })) };
  }

  async createBatch(user: AuthenticatedUser, dto: CreateSoyaProcessingBatchDto, context: RequestContext) {
    // Idempotency (DB stability audit, 2026-08-16): mirrors the existing
    // Payment/SalesOrder/CustomerPayment pattern — a client retry after a
    // dropped response used to post the same processing run twice, each one
    // consuming beans and crediting oil/cake output a second time.
    if (dto.idempotencyKey) {
      const existing = await this.prisma.soyaProcessingBatch.findFirst({ where: { companyId: user.companyId, idempotencyKey: dto.idempotencyKey, deletedAt: null } });
      if (existing) return { data: existing };
    }
    this.assertProductionSiteAccess(user, dto.productionSiteId);
    // No measured oil: allocate the expected yield of the beans used (12.75% unless the company changed it).
    const oilMeasured = dto.oilProducedLitres !== undefined && dto.oilProducedLitres !== null;
    const oilYieldPct = await this.expectedOilYieldPct(user.companyId);
    const oilProducedLitres = oilMeasured ? dto.oilProducedLitres! : allocatedOilLitres(dto.beansUsedKg, oilYieldPct);
    this.assertWarehouseAccess(user, dto.rawWarehouseId);
    this.assertWarehouseAccess(user, dto.oilWarehouseId);
    this.assertWarehouseAccess(user, dto.cakeWarehouseId);
    await this.assertSoyaWarehousePurpose(user, dto.rawWarehouseId, "soya.bean-intake", dto.purposeOverrideReason, context);
    await this.assertSoyaWarehousePurpose(user, dto.oilWarehouseId, "soya.output", dto.purposeOverrideReason, context);
    await this.assertSoyaWarehousePurpose(user, dto.cakeWarehouseId, "soya.output", dto.purposeOverrideReason, context);
    const site = await this.getProductionSite(user.companyId, dto.productionSiteId);
    const [beanProduct, oilProduct, cakeProduct] = await Promise.all([this.getProduct(user.companyId, dto.beanProductId), this.getProduct(user.companyId, dto.oilProductId), this.getProduct(user.companyId, dto.cakeProductId)]);
    // Cake our own plant produces is "Local Soya". Hipro Soya is a PURCHASED soya
    // meal, never an output of this process. The cake picker used to pre-select the
    // first soya product alphabetically (Hipro), so unchanged forms posted tens of
    // thousands of kg of local cake as Hipro (2026-10-19). Refuse it outright.
    if (/hi-?pro/i.test(`${cakeProduct.name ?? ""} ${cakeProduct.sku ?? ""}`)) {
      throw new BadRequestException("Cake from our own soya processing is recorded as Local Soya. Hipro Soya is a purchased product and can't be chosen as the cake product.");
    }
    if (dto.cakeProductId === dto.beanProductId || dto.cakeProductId === dto.oilProductId || dto.oilProductId === dto.beanProductId) {
      throw new BadRequestException("The beans, the oil and the cake must be three different products.");
    }
    const beanInventory = await this.getInventory(user.companyId, dto.rawWarehouseId, dto.beanProductId);
    if (!beanInventory || Number(beanInventory.quantityOnHand) < dto.beansUsedKg) {
      throw new BadRequestException("Soya bean stock is not sufficient for this processing batch.");
    }
    // M10: intakeId previously had no ownership check at all — a cross-tenant
    // or nonexistent id would be stored on the batch with no error.
    let preferredReceipt: string | undefined;
    if (dto.intakeId) {
      const intake = await this.prisma.soyaBeanIntake.findFirst({ where: { id: dto.intakeId, companyId: user.companyId, deletedAt: null } });
      if (!intake) throw new NotFoundException("Soya bean intake was not found.");
      if (intake.qualityStatus === "REJECTED") throw new BadRequestException(`Delivery ${intake.receiptNumber} was rejected and can't be processed.`);
      preferredReceipt = intake.receiptNumber?.toUpperCase();
    } else if (dto.beanLotNumber) {
      preferredReceipt = dto.beanLotNumber.toUpperCase();
    }
    const batchNumber = dto.batchNumber?.toUpperCase() ?? (await nextRef(this.prisma, user.companyId, "SPB"));
    // M10: previously always costed from the most-recently-received intake
    // regardless of dto.intakeId, so a batch linked to an older/cheaper (or
    // pricier) intake got the wrong COGS whenever multiple intakes existed
    // at different prices.
    const estimatedBeanCost = await this.rawBeanCost(user.companyId, dto.rawWarehouseId, dto.beanProductId, dto.beansUsedKg, dto.intakeId);
    // These are re-worked inside the transaction from the deliveries actually used.
    let rawBeanCost = estimatedBeanCost;
    let totalCost = rawBeanCost + (dto.laborCost ?? 0) + (dto.packagingCost ?? 0) + (dto.overheadCost ?? 0);
    let oilCost = totalCost * 0.42;
    let cakeCost = totalCost * 0.58;

    let data;
    try {
      data = await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
      // then InventoryItem — matches inventory.service.ts's own
      // consumeFifoTx, the canonical FIFO consumer, closing a cross-module
      // deadlock risk from the previous (opposite) order.
      // H3: best-effort FIFO consumption of bean StockBatch lots — see
      // consumeStockBatchesFifo for why this doesn't hard-block on shortfall.
      const consumed = await this.consumeBeanLots(tx, user.companyId, dto.rawWarehouseId, dto.beanProductId, dto.beansUsedKg, preferredReceipt);
      // Cost the beans from the deliveries really used (when the lots cover the whole quantity).
      if (consumed.costedQty >= dto.beansUsedKg * 0.9999) {
        rawBeanCost = consumed.costTotal;
        totalCost = rawBeanCost + (dto.laborCost ?? 0) + (dto.packagingCost ?? 0) + (dto.overheadCost ?? 0);
        oilCost = totalCost * 0.42;
        cakeCost = totalCost * 0.58;
      }
      // M10: floor-guarded updateMany prevents concurrent overdraw at the DB
      // level — the pre-check above is a plain read, so a race between two
      // concurrent requests could otherwise both pass it and both decrement.
      const invUpdate = await tx.inventoryItem.updateMany({
        where: { id: beanInventory.id, quantityOnHand: { gte: dto.beansUsedKg } },
        data: { quantityOnHand: { decrement: dto.beansUsedKg }, updatedById: user.id }
      });
      if (invUpdate.count === 0) {
        throw new BadRequestException("Soya bean stock was modified concurrently — please retry.");
      }
      const batch = await tx.soyaProcessingBatch.create({ data: { companyId: user.companyId, branchId: site.branchId, productionSiteId: site.id, intakeId: dto.intakeId, beanProductId: dto.beanProductId, batchNumber, beansUsedKg: dto.beansUsedKg, processingDate: dto.processingDate ? new Date(dto.processingDate) : new Date(), status: dto.status ?? "POSTED", notes: oilMeasured ? undefined : `Oil allocated at ${oilYieldPct}% of the beans (not measured)`, idempotencyKey: dto.idempotencyKey, createdById: user.id } });
      await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: site.branchId, productId: dto.beanProductId, inventoryItemId: beanInventory.id, fromWarehouseId: dto.rawWarehouseId, productionSiteId: site.id, uomId: beanProduct.uomId, movementType: "PRODUCTION_INPUT", quantity: dto.beansUsedKg, unitCost: rawBeanCost / dto.beansUsedKg, referenceType: "SoyaProcessingBatch", referenceId: batch.id, notes: `Soya beans issued for ${batch.batchNumber}`, createdById: user.id } });
      // Remember exactly which deliveries this run used, so yield can be reported per delivery.
      if (consumed.lots.length) {
        const receipts = [...new Set(consumed.lots.map((l) => l.batchNumber).filter((n): n is string => !!n))];
        const intakes = receipts.length ? await tx.soyaBeanIntake.findMany({ where: { companyId: user.companyId, productId: dto.beanProductId, warehouseId: dto.rawWarehouseId, receiptNumber: { in: receipts }, deletedAt: null }, select: { id: true, receiptNumber: true } }) : [];
        const intakeByReceipt = new Map(intakes.map((i) => [i.receiptNumber.toUpperCase(), i.id]));
        await tx.soyaBatchLot.createMany({ data: consumed.lots.map((l) => ({ companyId: user.companyId, productionBatchId: batch.id, intakeId: l.batchNumber ? intakeByReceipt.get(l.batchNumber.toUpperCase()) : undefined, stockBatchId: l.stockBatchId, receiptNumber: l.batchNumber, quantityKg: l.kg, unitCost: l.unitCost })) });
      }

      const oilInventory = await tx.inventoryItem.upsert({ where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId: dto.oilWarehouseId, productId: dto.oilProductId } }, update: { deletedAt: null, quantityOnHand: { increment: oilProducedLitres }, updatedById: user.id }, create: { companyId: user.companyId, branchId: site.branchId, warehouseId: dto.oilWarehouseId, productionSiteId: site.id, productId: dto.oilProductId, uomId: oilProduct.uomId, quantityOnHand: oilProducedLitres, createdById: user.id } });
      const cakeInventory = await tx.inventoryItem.upsert({ where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId: dto.cakeWarehouseId, productId: dto.cakeProductId } }, update: { deletedAt: null, quantityOnHand: { increment: dto.cakeProducedKg }, updatedById: user.id }, create: { companyId: user.companyId, branchId: site.branchId, warehouseId: dto.cakeWarehouseId, productionSiteId: site.id, productId: dto.cakeProductId, uomId: cakeProduct.uomId, quantityOnHand: dto.cakeProducedKg, createdById: user.id } });
      await tx.soyaOilOutput.create({ data: { companyId: user.companyId, branchId: site.branchId, productionSiteId: site.id, productionBatchId: batch.id, warehouseId: dto.oilWarehouseId, productId: dto.oilProductId, quantityLitres: oilProducedLitres, unitCost: (oilProducedLitres > 0 ? oilCost / oilProducedLitres : 0), createdById: user.id } });
      await tx.soyaCakeOutput.create({ data: { companyId: user.companyId, branchId: site.branchId, productionSiteId: site.id, productionBatchId: batch.id, warehouseId: dto.cakeWarehouseId, productId: dto.cakeProductId, quantityKg: dto.cakeProducedKg, unitCost: (dto.cakeProducedKg > 0 ? cakeCost / dto.cakeProducedKg : 0), createdById: user.id } });
      // H3: soya never wrote StockBatch rows for its outputs — valuation and
      // expiry-alert logic both derive entirely from summing StockBatch, so
      // every soya oil/cake SKU reported $0 valuation and could never
      // trigger an expiry alert regardless of real stock level or age.
      await tx.stockBatch.create({ data: { companyId: user.companyId, branchId: site.branchId, warehouseId: dto.oilWarehouseId, productionSiteId: site.id, productId: dto.oilProductId, inventoryItemId: oilInventory.id, uomId: oilProduct.uomId, batchNumber: `${batchNumber}-OIL`, quantityReceived: oilProducedLitres, quantityRemaining: oilProducedLitres, unitCost: (oilProducedLitres > 0 ? oilCost / oilProducedLitres : 0), createdById: user.id } });
      await tx.stockBatch.create({ data: { companyId: user.companyId, branchId: site.branchId, warehouseId: dto.cakeWarehouseId, productionSiteId: site.id, productId: dto.cakeProductId, inventoryItemId: cakeInventory.id, uomId: cakeProduct.uomId, batchNumber: `${batchNumber}-CAKE`, quantityReceived: dto.cakeProducedKg, quantityRemaining: dto.cakeProducedKg, unitCost: (dto.cakeProducedKg > 0 ? cakeCost / dto.cakeProducedKg : 0), createdById: user.id } });
      await tx.soyaWasteRecord.create({ data: { companyId: user.companyId, branchId: site.branchId, productionSiteId: site.id, productionBatchId: batch.id, quantityKg: dto.wasteKg ?? Math.max(0, dto.beansUsedKg - dto.cakeProducedKg), reason: "Processing loss", createdById: user.id } });
      await tx.soyaProductionCost.create({ data: { companyId: user.companyId, branchId: site.branchId, productionSiteId: site.id, productionBatchId: batch.id, rawBeanCost, laborCost: dto.laborCost ?? 0, packagingCost: dto.packagingCost ?? 0, overheadCost: dto.overheadCost ?? 0, expectedOilSalesValue: dto.expectedOilSalesValue ?? 0, expectedCakeSalesValue: dto.expectedCakeSalesValue ?? 0, createdById: user.id } });
      await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: site.branchId, productId: dto.oilProductId, inventoryItemId: oilInventory.id, toWarehouseId: dto.oilWarehouseId, warehouseId: dto.oilWarehouseId, productionSiteId: site.id, uomId: oilProduct.uomId, movementType: "PRODUCTION_OUTPUT", quantity: oilProducedLitres, unitCost: (oilProducedLitres > 0 ? oilCost / oilProducedLitres : 0), referenceType: "SoyaProcessingBatch", referenceId: batch.id, notes: `Soya oil output from ${batch.batchNumber}`, createdById: user.id } });
      await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: site.branchId, productId: dto.cakeProductId, inventoryItemId: cakeInventory.id, toWarehouseId: dto.cakeWarehouseId, warehouseId: dto.cakeWarehouseId, productionSiteId: site.id, uomId: cakeProduct.uomId, movementType: "PRODUCTION_OUTPUT", quantity: dto.cakeProducedKg, unitCost: (dto.cakeProducedKg > 0 ? cakeCost / dto.cakeProducedKg : 0), referenceType: "SoyaProcessingBatch", referenceId: batch.id, notes: `Soya cake output from ${batch.batchNumber}`, createdById: user.id } });
      return batch;
      }), { label: "SoyaProcessingService.createBatch" });
    } catch (err: unknown) {
      if (dto.idempotencyKey && (err as { code?: string })?.code === "P2002") {
        const existing = await this.prisma.soyaProcessingBatch.findFirst({ where: { companyId: user.companyId, idempotencyKey: dto.idempotencyKey, deletedAt: null } });
        if (existing) return { data: existing };
      }
      throw err;
    }
    await this.writeAudit(user, "CREATE", "SoyaProcessingBatch", data.id, `Posted soya processing batch ${batchNumber}`, context, { branchId: site.branchId, productionSiteId: site.id });
    return { data };
  }

  // Metadata-only — see UpdateSoyaProcessingBatchDto for why beansUsedKg /
  // oilProducedLitres / cakeProducedKg / wasteKg / costs / status are excluded.
  async updateBatch(user: AuthenticatedUser, id: string, dto: UpdateSoyaProcessingBatchDto, context: RequestContext) {
    const batch = await this.requireBatch(user, id);
    this.assertProductionSiteAccess(user, batch.productionSiteId);
    const data = await this.prisma.soyaProcessingBatch.update({
      where: { id },
      data: {
        batchNumber: dto.batchNumber ? dto.batchNumber.toUpperCase() : undefined,
        processingDate: dto.processingDate ? new Date(dto.processingDate) : undefined,
        notes: dto.notes,
        updatedById: user.id
      }
    });
    await this.writeAudit(user, "UPDATE", "SoyaProcessingBatch", id, `Updated soya processing batch ${data.batchNumber}`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data };
  }

  // Reverses every inventory effect createBatch posted: gives the consumed
  // beans back (always a safe increment) and takes back each oil/cake output
  // (floor-guarded — an output may already have moved on via transfer/sale by
  // the time the batch is deleted, in which case the delete is blocked rather
  // than driving inventory negative). SoyaProcessingBatch itself doesn't
  // persist the raw-bean warehouse, so it's recovered from the PRODUCTION_INPUT
  // StockMovement this same batch posted at create time. Quantity-editing this
  // batch was deliberately not implemented (see UpdateSoyaProcessingBatchDto) —
  // deletion is tractable here specifically because it reverses the exact
  // posted effect rather than needing to recompute a new one.
  async deleteBatch(user: AuthenticatedUser, id: string, context: RequestContext) {
    const batch = await this.prisma.soyaProcessingBatch.findFirst({
      where: { ...this.batchWhere(user, {}), id },
      include: { oilOutputs: { where: { deletedAt: null } }, cakeOutputs: { where: { deletedAt: null } }, wasteRecords: { where: { deletedAt: null } }, costs: { where: { deletedAt: null } } }
    });
    if (!batch) throw new NotFoundException("Soya processing batch was not found.");
    this.assertProductionSiteAccess(user, batch.productionSiteId);
    const beanMovement = await this.prisma.stockMovement.findFirst({ where: { companyId: user.companyId, referenceType: "SoyaProcessingBatch", referenceId: batch.id, movementType: "PRODUCTION_INPUT" } });
    const beansUsedKg = Number(batch.beansUsedKg);

    // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
    // then InventoryItem — see deleteIntake above for why.
    await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      if (beanMovement?.fromWarehouseId) {
        const beanInventory = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: beanMovement.fromWarehouseId, productId: batch.beanProductId, deletedAt: null } });
        if (beanInventory) {
          await tx.inventoryItem.update({ where: { id: beanInventory.id }, data: { quantityOnHand: { increment: beansUsedKg }, updatedById: user.id } });
        }
      }
      // Put the beans back into the exact delivery lots they came from.
      const usedLots = await tx.soyaBatchLot.findMany({ where: { productionBatchId: batch.id, deletedAt: null } });
      for (const lot of usedLots) {
        if (lot.stockBatchId) await tx.stockBatch.updateMany({ where: { id: lot.stockBatchId, companyId: user.companyId }, data: { quantityRemaining: { increment: Number(lot.quantityKg) } } });
        await tx.soyaBatchLot.update({ where: { id: lot.id }, data: { deletedAt: new Date() } });
      }

      for (const output of batch.oilOutputs) {
        const qty = Number(output.quantityLitres);
        const inv = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: output.warehouseId, productId: output.productId, deletedAt: null } });
        // Lock order: StockBatch lot first, then the guarded InventoryItem
        // decrement — see createBatch above for why.
        await this.withdrawFromLotsTx(tx, user.companyId, output.warehouseId, output.productId, `${batch.batchNumber}-OIL`, qty);
        const guarded = inv ? await tx.inventoryItem.updateMany({ where: { id: inv.id, quantityOnHand: { gte: qty } }, data: { quantityOnHand: { decrement: qty }, updatedById: user.id } }) : { count: 0 };
        if (guarded.count === 0) throw new BadRequestException("Cannot delete this batch — its oil output has already moved on (transferred or sold), so reversing it would drive inventory negative.");
        await tx.soyaOilOutput.update({ where: { id: output.id }, data: { deletedAt: new Date() } });
      }

      for (const output of batch.cakeOutputs) {
        const qty = Number(output.quantityKg);
        const inv = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: output.warehouseId, productId: output.productId, deletedAt: null } });
        // Lock order: StockBatch lot first, then the guarded InventoryItem
        // decrement — see createBatch above for why.
        await this.withdrawFromLotsTx(tx, user.companyId, output.warehouseId, output.productId, `${batch.batchNumber}-CAKE`, qty);
        const guarded = inv ? await tx.inventoryItem.updateMany({ where: { id: inv.id, quantityOnHand: { gte: qty } }, data: { quantityOnHand: { decrement: qty }, updatedById: user.id } }) : { count: 0 };
        if (guarded.count === 0) throw new BadRequestException("Cannot delete this batch — its cake output has already moved on (transferred or sold), so reversing it would drive inventory negative.");
        await tx.soyaCakeOutput.update({ where: { id: output.id }, data: { deletedAt: new Date() } });
      }

      // Waste records and cost estimates carry no inventory effect of their
      // own — soft-delete them alongside the batch so they stop appearing as
      // active records for a batch that no longer exists.
      for (const waste of batch.wasteRecords) await tx.soyaWasteRecord.update({ where: { id: waste.id }, data: { deletedAt: new Date() } });
      for (const cost of batch.costs) await tx.soyaProductionCost.update({ where: { id: cost.id }, data: { deletedAt: new Date() } });

      // Free the batch number and its -OIL/-CAKE lot numbers so the same
      // batch can be re-entered after a delete (see deleteIntake).
      for (const suffix of ["-OIL", "-CAKE"]) {
        await tx.stockBatch.updateMany({ where: { companyId: user.companyId, batchNumber: `${batch.batchNumber}${suffix}` }, data: { batchNumber: `${batch.batchNumber}${suffix}__DELETED_${id}` } });
      }
      // Retire this record's own stock movements rather than posting
      // "Reversal" movements on top: the warehouse log then shows the
      // deleted record as gone, not as an entry plus its undo. Quantities are
      // corrected above; the delete itself is kept in the audit log.
      await tx.stockMovement.updateMany({ where: { companyId: user.companyId, referenceType: "SoyaProcessingBatch", referenceId: batch.id, deletedAt: null }, data: { deletedAt: new Date() } });
      await tx.soyaProcessingBatch.update({ where: { id }, data: { batchNumber: `${batch.batchNumber}__deleted_${id}`, deletedAt: new Date(), updatedById: user.id } });
    }), { label: "SoyaProcessingService.deleteBatch" });
    await this.writeAudit(user, "DELETE", "SoyaProcessingBatch", id, `Deleted soya processing batch ${batch.batchNumber}`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data: { id } };
  }

  async listOilStock(user: AuthenticatedUser, query: SoyaQueryDto) {
    return { data: await this.prisma.soyaOilOutput.findMany({ where: this.outputWhere(user, query), include: { product: true, warehouse: true, productionBatch: { select: { batchNumber: true } } }, orderBy: { createdAt: "desc" } }) };
  }

  async listCakeStock(user: AuthenticatedUser, query: SoyaQueryDto) {
    return { data: await this.prisma.soyaCakeOutput.findMany({ where: this.outputWhere(user, query), include: { product: true, warehouse: true, productionBatch: { select: { batchNumber: true } } }, orderBy: { createdAt: "desc" } }) };
  }

  async listQualityChecks(user: AuthenticatedUser, query: SoyaQueryDto) {
    return { data: await this.prisma.soyaQualityCheck.findMany({ where: this.outputWhere(user, query), include: { productionBatch: { select: { batchNumber: true } }, productionSite: { select: { name: true } } }, orderBy: { checkedAt: "desc" } }) };
  }

  async createQualityCheck(user: AuthenticatedUser, dto: CreateSoyaQualityCheckDto, context: RequestContext) {
    const batch = await this.requireBatch(user, dto.productionBatchId);
    const data = await this.prisma.soyaQualityCheck.create({ data: { companyId: user.companyId, branchId: batch.branchId, productionSiteId: batch.productionSiteId, productionBatchId: batch.id, moisturePercent: dto.moisturePercent, oilPurityPercent: dto.oilPurityPercent, cakeProteinPercent: dto.cakeProteinPercent, status: dto.status ?? "PENDING", notes: dto.notes, checkedById: user.id, approvedById: dto.status === "APPROVED" ? user.id : undefined, approvedAt: dto.status === "APPROVED" ? new Date() : undefined } });
    await this.writeAudit(user, "CREATE", "SoyaQualityCheck", data.id, `Recorded soya quality check for ${batch.batchNumber}`, context, { branchId: batch.branchId, productionSiteId: batch.productionSiteId });
    return { data };
  }

  async updateQualityStatus(user: AuthenticatedUser, id: string, dto: UpdateSoyaQualityStatusDto, context: RequestContext) {
    const check = await this.prisma.soyaQualityCheck.findFirst({ where: { companyId: user.companyId, id, deletedAt: null } });
    if (!check) throw new NotFoundException("Soya quality check was not found.");
    this.assertProductionSiteAccess(user, check.productionSiteId);
    // H-BACK-2: same fix as feed-production.service.ts's approveQualityCheck
    // — the check-status update and the batch-status update were two
    // separate, unguarded calls; wrapped in one transaction so a failure
    // between them can't leave the check finalized while the batch it
    // belongs to never moves off its pre-check status.
    const data = await this.prisma.$transaction(async (tx) => {
      const updatedCheck = await tx.soyaQualityCheck.update({ where: { id }, data: { status: dto.status, approvedById: ["APPROVED", "REJECTED"].includes(dto.status) ? user.id : undefined, approvedAt: ["APPROVED", "REJECTED"].includes(dto.status) ? new Date() : undefined } });
      await tx.soyaProcessingBatch.update({ where: { id: check.productionBatchId }, data: { status: dto.status === "REJECTED" ? "REJECTED" : dto.status === "APPROVED" || dto.status === "ACCEPTED" ? "APPROVED" : "QUALITY_HOLD", updatedById: user.id } });
      return updatedCheck;
    });
    await this.writeAudit(user, dto.status === "REJECTED" ? "REJECT" : "APPROVE", "SoyaQualityCheck", id, `Updated soya quality check to ${dto.status}`, context, { branchId: check.branchId, productionSiteId: check.productionSiteId });
    return { data };
  }

  // Metadata-only, and only while the check is still open. No inventory
  // effect to protect (quality checks never touch stock) — the thing worth
  // protecting here is the finalized decision itself.
  async updateQualityCheck(user: AuthenticatedUser, id: string, dto: UpdateSoyaQualityCheckDto, context: RequestContext) {
    const check = await this.prisma.soyaQualityCheck.findFirst({ where: { companyId: user.companyId, id, deletedAt: null } });
    if (!check) throw new NotFoundException("Soya quality check was not found.");
    this.assertProductionSiteAccess(user, check.productionSiteId);
    // approvedAt is only ever set by updateQualityStatus's APPROVED/REJECTED
    // branch — treat it as the "finalized" signal so an audited decision
    // can't be silently rewritten through the metadata-edit route.
    if (check.approvedAt) throw new BadRequestException("This quality check has already been finalized and cannot be edited.");
    const data = await this.prisma.soyaQualityCheck.update({ where: { id }, data: { moisturePercent: dto.moisturePercent, oilPurityPercent: dto.oilPurityPercent, cakeProteinPercent: dto.cakeProteinPercent, notes: dto.notes } });
    await this.writeAudit(user, "UPDATE", "SoyaQualityCheck", id, "Updated soya quality check", context, { branchId: check.branchId, productionSiteId: check.productionSiteId });
    return { data };
  }

  async deleteQualityCheck(user: AuthenticatedUser, id: string, context: RequestContext) {
    const check = await this.prisma.soyaQualityCheck.findFirst({ where: { companyId: user.companyId, id, deletedAt: null } });
    if (!check) throw new NotFoundException("Soya quality check was not found.");
    this.assertProductionSiteAccess(user, check.productionSiteId);
    if (check.approvedAt) throw new BadRequestException("This quality check has already been finalized (approved/rejected) and cannot be deleted.");
    await this.prisma.soyaQualityCheck.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.writeAudit(user, "DELETE", "SoyaQualityCheck", id, "Deleted soya quality check", context, { branchId: check.branchId, productionSiteId: check.productionSiteId });
    return { data: { id } };
  }

  async createTransfer(user: AuthenticatedUser, dto: CreateSoyaInternalTransferDto, context: RequestContext) {
    this.assertWarehouseAccess(user, dto.fromWarehouseId);
    this.assertWarehouseAccess(user, dto.toWarehouseId);
    const batch = await this.requireBatch(user, dto.productionBatchId);
    const product = await this.getProduct(user.companyId, dto.productId);
    const source = await this.requireStock(user.companyId, dto.fromWarehouseId, dto.productId, dto.quantity);
    // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
    // then InventoryItem — see createBatch above for why.
    const data = await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      // H3: best-effort FIFO consumption at the source, and a fresh
      // StockBatch at the destination carrying the consumed lots' weighted
      // cost forward — see consumeStockBatchesFifo for why source
      // consumption doesn't hard-block on shortfall.
      const consumedSource = await this.consumeStockBatchesFifo(tx, user.companyId, dto.fromWarehouseId, dto.productId, dto.quantity);
      // C1: floor-guarded updateMany prevents concurrent overdraw at the DB
      // level — requireStock above is a plain read, so a race between two
      // concurrent transfers could otherwise both pass it and both decrement.
      const invUpdate = await tx.inventoryItem.updateMany({
        where: { id: source.id, quantityOnHand: { gte: dto.quantity } },
        data: { quantityOnHand: { decrement: dto.quantity }, updatedById: user.id }
      });
      if (invUpdate.count === 0) {
        throw new BadRequestException("Soya stock was modified concurrently — please retry.");
      }
      const destination = await tx.inventoryItem.upsert({ where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId: dto.toWarehouseId, productId: dto.productId } }, update: { deletedAt: null, quantityOnHand: { increment: dto.quantity }, updatedById: user.id }, create: { companyId: user.companyId, branchId: batch.branchId, warehouseId: dto.toWarehouseId, productionSiteId: dto.toProductionSiteId, productId: dto.productId, uomId: product.uomId, quantityOnHand: dto.quantity, createdById: user.id } });
      const transfer = await tx.soyaInternalTransfer.create({ data: { companyId: user.companyId, branchId: batch.branchId, productionSiteId: batch.productionSiteId, productionBatchId: batch.id, productId: dto.productId, outputType: dto.outputType, fromWarehouseId: dto.fromWarehouseId, toWarehouseId: dto.toWarehouseId, toProductionSiteId: dto.toProductionSiteId, quantity: dto.quantity, status: "COMPLETED", notes: dto.notes, createdById: user.id } });
      await tx.stockBatch.create({ data: { companyId: user.companyId, branchId: batch.branchId, warehouseId: dto.toWarehouseId, productionSiteId: dto.toProductionSiteId, productId: dto.productId, inventoryItemId: destination.id, uomId: product.uomId, batchNumber: `${transfer.id}-TRF`, quantityReceived: dto.quantity, quantityRemaining: dto.quantity, unitCost: consumedSource.unitCost, createdById: user.id } });
      await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: batch.branchId, productId: dto.productId, inventoryItemId: source.id, fromWarehouseId: dto.fromWarehouseId, toWarehouseId: dto.toWarehouseId, toProductionSiteId: dto.toProductionSiteId, uomId: product.uomId, movementType: "TRANSFER", quantity: dto.quantity, referenceType: "SoyaInternalTransfer", referenceId: transfer.id, notes: "Soya internal transfer dispatched", createdById: user.id } });
      await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: batch.branchId, productId: dto.productId, inventoryItemId: destination.id, toWarehouseId: dto.toWarehouseId, warehouseId: dto.toWarehouseId, toProductionSiteId: dto.toProductionSiteId, uomId: product.uomId, movementType: "TRANSFER", quantity: dto.quantity, referenceType: "SoyaInternalTransfer", referenceId: transfer.id, notes: "Soya internal transfer received", createdById: user.id } });
      return transfer;
    }), { label: "SoyaProcessingService.createTransfer" });
    await this.writeAudit(user, "TRANSFER", "SoyaInternalTransfer", data.id, "Transferred soya output internally", context, { branchId: batch.branchId, warehouseId: dto.fromWarehouseId, productionSiteId: batch.productionSiteId });
    return { data };
  }

  // Metadata-only — see UpdateSoyaInternalTransferDto for why quantity/
  // warehouse fields are excluded.
  async updateTransfer(user: AuthenticatedUser, id: string, dto: UpdateSoyaInternalTransferDto, context: RequestContext) {
    const transfer = await this.prisma.soyaInternalTransfer.findFirst({ where: { ...this.transferWhere(user, {}), id } });
    if (!transfer) throw new NotFoundException("Soya internal transfer was not found.");
    this.assertWarehouseAccess(user, transfer.fromWarehouseId);
    const data = await this.prisma.soyaInternalTransfer.update({ where: { id }, data: { notes: dto.notes, updatedById: user.id } });
    await this.writeAudit(user, "UPDATE", "SoyaInternalTransfer", id, "Updated soya internal transfer", context, { branchId: transfer.branchId, warehouseId: transfer.fromWarehouseId, productionSiteId: transfer.productionSiteId });
    return { data };
  }

  // Reverses both legs createTransfer posted: gives the source warehouse its
  // stock back (always a safe increment) and takes the stock back out of the
  // destination warehouse (floor-guarded — it may already have moved on via a
  // further transfer/sale, in which case the delete is blocked rather than
  // driving inventory negative).
  async deleteTransfer(user: AuthenticatedUser, id: string, context: RequestContext) {
    const transfer = await this.prisma.soyaInternalTransfer.findFirst({ where: { ...this.transferWhere(user, {}), id } });
    if (!transfer) throw new NotFoundException("Soya internal transfer was not found.");
    this.assertWarehouseAccess(user, transfer.fromWarehouseId);
    this.assertWarehouseAccess(user, transfer.toWarehouseId);
    const quantity = Number(transfer.quantity);
    // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
    // then InventoryItem — see deleteIntake above for why.
    await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      const destination = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: transfer.toWarehouseId, productId: transfer.productId, deletedAt: null } });
      // Take the stock back off the destination's lots, retiring the lot this
      // transfer created (H3).
      await this.withdrawFromLotsTx(tx, user.companyId, transfer.toWarehouseId, transfer.productId, `${transfer.id}-TRF`, quantity);
      const guarded = destination ? await tx.inventoryItem.updateMany({ where: { id: destination.id, quantityOnHand: { gte: quantity } }, data: { quantityOnHand: { decrement: quantity }, updatedById: user.id } }) : { count: 0 };
      if (guarded.count === 0) {
        throw new BadRequestException("Cannot delete this transfer — the destination stock has already moved on, so reversing it would drive inventory negative.");
      }

      const source = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: transfer.fromWarehouseId, productId: transfer.productId, deletedAt: null } });
      if (source) {
        await tx.inventoryItem.update({ where: { id: source.id }, data: { quantityOnHand: { increment: quantity }, updatedById: user.id } });
      }
      await this.returnToLots(tx, user.companyId, transfer.fromWarehouseId, transfer.productId, quantity);

      // Retire this record's own movements instead of posting reversals —
      // see deleteIntake.
      await tx.stockMovement.updateMany({ where: { companyId: user.companyId, referenceType: "SoyaInternalTransfer", referenceId: id, deletedAt: null }, data: { deletedAt: new Date() } });
      await tx.soyaInternalTransfer.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id, status: "CANCELLED" } });
    }), { label: "SoyaProcessingService.deleteTransfer" });
    await this.writeAudit(user, "DELETE", "SoyaInternalTransfer", id, "Deleted soya internal transfer", context, { branchId: transfer.branchId, warehouseId: transfer.fromWarehouseId, productionSiteId: transfer.productionSiteId });
    return { data: { id } };
  }

  async listTransfers(user: AuthenticatedUser, query: SoyaQueryDto) {
    return { data: await this.prisma.soyaInternalTransfer.findMany({ where: this.transferWhere(user, query), include: { product: true, fromWarehouse: true, toWarehouse: true, productionBatch: { select: { batchNumber: true } } }, orderBy: { transferDate: "desc" } }) };
  }

  async listSales(user: AuthenticatedUser, query: SoyaQueryDto) {
    const data = await this.prisma.soyaSalesLink.findMany({
      where: this.salesWhere(user, query),
      include: { product: { select: { name: true, sku: true } }, productionBatch: { select: { batchNumber: true } } },
      orderBy: { createdAt: "desc" }
    });
    return { data };
  }

  async findSale(user: AuthenticatedUser, id: string) {
    const sale = await this.prisma.soyaSalesLink.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null },
      include: { product: { select: { name: true, sku: true } }, productionBatch: { select: { batchNumber: true } } }
    });
    if (!sale) throw new NotFoundException("Soya sale was not found.");
    return { data: sale };
  }

  async createSale(user: AuthenticatedUser, dto: CreateSoyaSaleDto, context: RequestContext) {
    this.assertWarehouseAccess(user, dto.warehouseId);
    const batch = await this.requireBatch(user, dto.productionBatchId);
    const product = await this.getProduct(user.companyId, dto.productId);
    const source = await this.requireStock(user.companyId, dto.warehouseId, dto.productId, dto.quantity);
    const totalAmount = dto.quantity * dto.unitPrice;
    // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
    // then InventoryItem — see createBatch above for why.
    const data = await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      // H3: best-effort FIFO consumption of the sold lots — see
      // consumeStockBatchesFifo for why this doesn't hard-block on shortfall.
      await this.consumeStockBatchesFifo(tx, user.companyId, dto.warehouseId, dto.productId, dto.quantity);
      // C1: floor-guarded updateMany prevents concurrent overdraw at the DB
      // level — requireStock above is a plain read, so a race between two
      // concurrent sales could otherwise both pass it and both decrement,
      // overselling the last of a physical lot.
      const invUpdate = await tx.inventoryItem.updateMany({
        where: { id: source.id, quantityOnHand: { gte: dto.quantity } },
        data: { quantityOnHand: { decrement: dto.quantity }, updatedById: user.id }
      });
      if (invUpdate.count === 0) {
        throw new BadRequestException("Soya stock was modified concurrently — please retry.");
      }
      const sale = await tx.soyaSalesLink.create({ data: { companyId: user.companyId, branchId: batch.branchId, productionSiteId: batch.productionSiteId, productionBatchId: batch.id, productId: dto.productId, warehouseId: dto.warehouseId, outputType: dto.outputType, customerName: dto.customerName, quantity: dto.quantity, unitPrice: dto.unitPrice, totalAmount, status: "POSTED", createdById: user.id } });
      await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: batch.branchId, productId: dto.productId, inventoryItemId: source.id, fromWarehouseId: dto.warehouseId, warehouseId: dto.warehouseId, productionSiteId: batch.productionSiteId, uomId: product.uomId, movementType: "SALE_DISPATCH", quantity: dto.quantity, unitCost: dto.unitPrice, referenceType: "SoyaSalesLink", referenceId: sale.id, notes: `Soya ${dto.outputType.toLowerCase()} sale to ${dto.customerName}`, createdById: user.id } });
      return sale;
    }), { label: "SoyaProcessingService.createSale" });
    await this.writeAudit(user, "CREATE", "SoyaSalesLink", data.id, "Recorded external soya sale", context, { branchId: batch.branchId, warehouseId: dto.warehouseId, productionSiteId: batch.productionSiteId });
    return { data };
  }

  // Metadata-only — see UpdateSoyaSaleDto for why quantity/unitPrice/
  // totalAmount are excluded.
  async updateSale(user: AuthenticatedUser, id: string, dto: UpdateSoyaSaleDto, context: RequestContext) {
    const sale = await this.prisma.soyaSalesLink.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!sale) throw new NotFoundException("Soya sale was not found.");
    this.assertWarehouseAccess(user, sale.warehouseId);
    const data = await this.prisma.soyaSalesLink.update({ where: { id }, data: { customerName: dto.customerName, saleDate: dto.saleDate ? new Date(dto.saleDate) : undefined, updatedById: user.id } });
    await this.writeAudit(user, "UPDATE", "SoyaSalesLink", id, "Updated soya sale", context, { branchId: sale.branchId, warehouseId: sale.warehouseId, productionSiteId: sale.productionSiteId });
    return { data };
  }

  // A sale only ever decremented one inventory item — reversing it is always
  // a safe increment (no floor guard needed; there's no "downstream" a sale's
  // stock could have moved on to — it left on the sale itself).
  async deleteSale(user: AuthenticatedUser, id: string, context: RequestContext) {
    const sale = await this.prisma.soyaSalesLink.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!sale) throw new NotFoundException("Soya sale was not found.");
    this.assertWarehouseAccess(user, sale.warehouseId);
    const quantity = Number(sale.quantity);
    await this.prisma.$transaction(async (tx) => {
      const inventory = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: sale.warehouseId, productId: sale.productId, deletedAt: null } });
      if (inventory) {
        await tx.inventoryItem.update({ where: { id: inventory.id }, data: { quantityOnHand: { increment: quantity }, updatedById: user.id } });
      }
      await this.returnToLots(tx, user.companyId, sale.warehouseId, sale.productId, quantity);
      // Retire this record's own movements instead of posting reversals —
      // see deleteIntake.
      await tx.stockMovement.updateMany({ where: { companyId: user.companyId, referenceType: "SoyaSalesLink", referenceId: id, deletedAt: null }, data: { deletedAt: new Date() } });
      await tx.soyaSalesLink.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id, status: "CANCELLED" } });
    });
    await this.writeAudit(user, "DELETE", "SoyaSalesLink", id, `Deleted soya sale to ${sale.customerName}`, context, { branchId: sale.branchId, warehouseId: sale.warehouseId, productionSiteId: sale.productionSiteId });
    return { data: { id } };
  }

  // Weekly (or any period) production & stock report for soya: beans in, beans processed, oil and cake out,
  // where the output went, what is in store, quality and cost. Same idea as the feed mill report.
  // 1 litre of oil = 1 kg, so oil and cake can be added together as kg.
  async weeklyReport(user: AuthenticatedUser, rawQuery: SoyaQueryDto) {
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const addDays = (s: string, n: number) => iso(new Date(new Date(`${s.slice(0, 10)}T00:00:00Z`).getTime() + n * 86400000));
    const now = iso(new Date());
    const monday = addDays(now, -((new Date(`${now}T00:00:00Z`).getUTCDay() + 6) % 7));
    const startDate = (rawQuery.startDate ?? monday).slice(0, 10);
    const endDate = (rawQuery.endDate ?? addDays(monday, 6)).slice(0, 10);
    const days = Math.max(1, Math.round((new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) / 86400000) + 1);
    const periodQuery = (s: string, e: string): SoyaQueryDto => ({ branchId: rawQuery.branchId, productionSiteId: rawQuery.productionSiteId, startDate: s, endDate: `${e}T23:59:59.999Z` });
    const q = periodQuery(startDate, endDate);
    const prevQ = periodQuery(addDays(startDate, -days), addDays(startDate, -1));
    const r1 = (n: number) => Math.round(n * 10) / 10;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const pct = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

    const totalsFor = async (pq: SoyaQueryDto) => {
      const rel = { productionBatch: this.dateRange(pq, "processingDate") };
      const [dl, pr, oil, cake, waste, sal] = await Promise.all([
        this.prisma.soyaBeanIntake.aggregate({ where: this.intakeWhere(user, pq), _sum: { quantityKg: true, totalCost: true } }),
        this.prisma.soyaProcessingBatch.aggregate({ where: this.batchWhere(user, pq), _sum: { beansUsedKg: true }, _count: { _all: true } }),
        this.prisma.soyaOilOutput.aggregate({ where: { ...this.outputWhere(user, pq), ...rel }, _sum: { quantityLitres: true } }),
        this.prisma.soyaCakeOutput.aggregate({ where: { ...this.outputWhere(user, pq), ...rel }, _sum: { quantityKg: true } }),
        this.prisma.soyaWasteRecord.aggregate({ where: { ...this.outputWhere(user, pq), ...rel }, _sum: { quantityKg: true } }),
        this.prisma.soyaSalesLink.aggregate({ where: { ...this.salesWhere(user, pq), ...this.dateRange(pq, "saleDate") }, _sum: { totalAmount: true } })
      ]);
      return {
        deliveredKg: Number(dl._sum.quantityKg ?? 0), deliveredCost: Number(dl._sum.totalCost ?? 0), processedKg: Number(pr._sum.beansUsedKg ?? 0), batches: pr._count._all,
        oilL: Number(oil._sum.quantityLitres ?? 0), cakeKg: Number(cake._sum.quantityKg ?? 0), wasteKg: Number(waste._sum.quantityKg ?? 0), salesAmount: Number(sal._sum.totalAmount ?? 0)
      };
    };

    const rel = { productionBatch: this.dateRange(q, "processingDate") };
    const [cur, prev, expectedPct, deliveries, batches, sales, transfers, costs, qcGroups, stockNow, pendingTransfers] = await Promise.all([
      totalsFor(q),
      totalsFor(prevQ),
      this.expectedOilYieldPct(user.companyId),
      this.prisma.soyaBeanIntake.findMany({ where: this.intakeWhere(user, q), include: { warehouse: { select: { name: true } } }, orderBy: { receivedAt: "asc" } }),
      this.prisma.soyaProcessingBatch.findMany({ where: this.batchWhere(user, q), include: { oilOutputs: { select: { quantityLitres: true } }, cakeOutputs: { select: { quantityKg: true } }, wasteRecords: { select: { quantityKg: true } }, costs: true }, orderBy: { processingDate: "asc" } }),
      this.prisma.soyaSalesLink.findMany({ where: { ...this.salesWhere(user, q), ...this.dateRange(q, "saleDate") }, select: { outputType: true, quantity: true, unitPrice: true, totalAmount: true, customerName: true, saleDate: true } }),
      this.prisma.soyaInternalTransfer.findMany({ where: { ...this.transferWhere(user, q), status: { not: "CANCELLED" } }, select: { outputType: true, quantity: true, transferDate: true, toWarehouse: { select: { id: true, name: true, type: true } } } }),
      this.prisma.soyaProductionCost.findMany({ where: { ...this.outputWhere(user, q), ...rel }, select: { rawBeanCost: true, laborCost: true, packagingCost: true, overheadCost: true, expectedOilSalesValue: true, expectedCakeSalesValue: true } }),
      this.prisma.soyaQualityCheck.groupBy({ by: ["status"], where: { ...this.outputWhere(user, {}), ...this.dateRange(q, "checkedAt") }, _count: { status: true } }),
      this.stockNowSnapshot(user),
      this.prisma.soyaInternalTransfer.count({ where: { ...this.transferWhere(user, {}), status: "PENDING" } })
    ]);

    // Daily rows for every day of the period.
    const daily = Array.from({ length: days }, (_, i) => addDays(startDate, i)).map((date) => ({ date, deliveredKg: 0, processedKg: 0, oilL: 0, cakeKg: 0, wasteKg: 0, soldOilL: 0, soldCakeKg: 0, salesAmount: 0, batches: 0 }));
    const dayRow = (d: Date) => daily.find((r) => r.date === iso(d));
    for (const i of deliveries) { const r = dayRow(i.receivedAt); if (r) r.deliveredKg += Number(i.quantityKg); }
    for (const b of batches) {
      const r = dayRow(b.processingDate); if (!r) continue;
      r.batches += 1; r.processedKg += Number(b.beansUsedKg);
      r.oilL += b.oilOutputs.reduce((s, o) => s + Number(o.quantityLitres), 0);
      r.cakeKg += b.cakeOutputs.reduce((s, c) => s + Number(c.quantityKg), 0);
      r.wasteKg += b.wasteRecords.reduce((s, w) => s + Number(w.quantityKg), 0);
    }
    for (const s of sales) { const r = dayRow(s.saleDate); if (!r) continue; if (s.outputType === "OIL") r.soldOilL += Number(s.quantity); else r.soldCakeKg += Number(s.quantity); r.salesAmount += Number(s.totalAmount); }

    // Where the output went.
    const destMap = new Map<string, { warehouseId: string; warehouseName: string; kind: string; oilL: number; cakeKg: number; count: number }>();
    const sent = { OIL: { feedRoom: 0, other: 0 }, CAKE: { feedRoom: 0, other: 0 } };
    for (const t of transfers) {
      const kind = this.warehouseKind(t.toWarehouse);
      const qty = Number(t.quantity);
      const d = destMap.get(t.toWarehouse.id) ?? { warehouseId: t.toWarehouse.id, warehouseName: t.toWarehouse.name, kind, oilL: 0, cakeKg: 0, count: 0 };
      if (t.outputType === "OIL") d.oilL += qty; else d.cakeKg += qty;
      d.count += 1; destMap.set(t.toWarehouse.id, d);
      sent[t.outputType][kind === "FEED_ROOM" ? "feedRoom" : "other"] += qty;
    }
    const soldBy = (type: "OIL" | "CAKE") => {
      const rows = sales.filter((s) => s.outputType === type);
      const qty = rows.reduce((a, r) => a + Number(r.quantity), 0);
      const amount = rows.reduce((a, r) => a + Number(r.totalAmount), 0);
      return { qty: r1(qty), amount: r2(amount), avgPrice: qty > 0 ? r2(amount / qty) : 0, count: rows.length };
    };
    const customers = new Map<string, { customer: string; oilL: number; cakeKg: number; amount: number; sales: number }>();
    for (const s of sales) {
      const c = customers.get(s.customerName) ?? { customer: s.customerName, oilL: 0, cakeKg: 0, amount: 0, sales: 0 };
      if (s.outputType === "OIL") c.oilL += Number(s.quantity); else c.cakeKg += Number(s.quantity);
      c.amount += Number(s.totalAmount); c.sales += 1; customers.set(s.customerName, c);
    }

    const costSum = (k: "rawBeanCost" | "laborCost" | "packagingCost" | "overheadCost") => costs.reduce((a, c) => a + Number(c[k]), 0);
    const totalCost = costSum("rawBeanCost") + costSum("laborCost") + costSum("packagingCost") + costSum("overheadCost");
    const expectedSales = costs.reduce((a, c) => a + Number(c.expectedOilSalesValue) + Number(c.expectedCakeSalesValue), 0);
    const qc = { passed: 0, pending: 0, failed: 0 };
    for (const g of qcGroups) { if (g.status === "PENDING") qc.pending += g._count.status; else if (g.status === "REJECTED") qc.failed += g._count.status; else qc.passed += g._count.status; }
    const deliveryQuality = { accepted: 0, pending: 0, rejected: 0 };
    for (const d of deliveries) { if (d.qualityStatus === "PENDING") deliveryQuality.pending++; else if (d.qualityStatus === "REJECTED") deliveryQuality.rejected++; else deliveryQuality.accepted++; }

    const expectedOilL = r1((cur.processedKg * expectedPct) / 100);
    const oilVariancePct = expectedOilL > 0 ? r1(((cur.oilL - expectedOilL) / expectedOilL) * 100) : null;
    const wastePct = cur.processedKg > 0 ? r1((cur.wasteKg / cur.processedKg) * 100) : 0;
    const avgDailyProcessed = cur.processedKg / days;
    const daysOfBeans = avgDailyProcessed > 0 ? r1(stockNow.beans.total / avgDailyProcessed) : null;

    const insights: Array<{ level: "critical" | "warning" | "info" | "good"; text: string }> = [];
    if (cur.batches === 0) insights.push({ level: "info", text: "No beans were processed in this period." });
    if (oilVariancePct !== null) {
      if (oilVariancePct < -5) insights.push({ level: "warning", text: `Oil is ${Math.abs(oilVariancePct)}% below the ${expectedPct}% expectation (${r1(cur.oilL)} L against ${expectedOilL} L expected).` });
      else insights.push({ level: "good", text: `Oil is on target: ${r1(cur.oilL)} L against ${expectedOilL} L expected at ${expectedPct}% of beans processed.` });
    }
    if (deliveryQuality.pending > 0) insights.push({ level: "warning", text: `${deliveryQuality.pending} bean deliver${deliveryQuality.pending === 1 ? "y is" : "ies are"} still waiting for a moisture decision.` });
    if (wastePct > 3) insights.push({ level: "warning", text: `Waste is ${wastePct}% of the beans processed.` });
    if (daysOfBeans !== null && daysOfBeans < 7) insights.push({ level: daysOfBeans < 3 ? "critical" : "warning", text: `Beans in store cover about ${daysOfBeans} days at this period's processing rate.` });
    if (pendingTransfers > 0) insights.push({ level: "info", text: `${pendingTransfers} transfer${pendingTransfers === 1 ? " is" : "s are"} still pending.` });
    if (qc.pending > 0) insights.push({ level: "info", text: `${qc.pending} quality check${qc.pending === 1 ? "" : "s"} awaiting sign-off.` });

    return {
      data: {
        period: { startDate, endDate, days },
        expectedOilYieldPct: expectedPct,
        summary: {
          deliveries: deliveries.length, deliveredKg: r1(cur.deliveredKg), deliveredCost: r2(cur.deliveredCost), batches: cur.batches, processedKg: r1(cur.processedKg),
          oilL: r1(cur.oilL), expectedOilL, oilVarianceL: r1(cur.oilL - expectedOilL), oilVariancePct, oilYieldPct: cur.processedKg > 0 ? r1((cur.oilL / cur.processedKg) * 100) : 0,
          cakeKg: r1(cur.cakeKg), cakeYieldPct: cur.processedKg > 0 ? r1((cur.cakeKg / cur.processedKg) * 100) : 0, wasteKg: r1(cur.wasteKg), wastePct,
          beansInStoreKg: stockNow.beans.total, oilInStoreL: stockNow.oil.total, cakeInStoreKg: stockNow.cake.total,
          salesAmount: r2(cur.salesAmount), avgDailyProcessedKg: r1(avgDailyProcessed), daysOfBeans
        },
        comparison: {
          deliveredKgChangePct: pct(cur.deliveredKg, prev.deliveredKg), processedKgChangePct: pct(cur.processedKg, prev.processedKg), oilChangePct: pct(cur.oilL, prev.oilL),
          cakeChangePct: pct(cur.cakeKg, prev.cakeKg), wasteChangePct: pct(cur.wasteKg, prev.wasteKg), salesChangePct: pct(cur.salesAmount, prev.salesAmount)
        },
        flow: {
          oil: { producedL: r1(cur.oilL), soldL: soldBy("OIL").qty, soldAmount: soldBy("OIL").amount, toFeedRoomL: r1(sent.OIL.feedRoom), toOtherStoresL: r1(sent.OIL.other), inStoreL: stockNow.oil.total },
          cake: { producedKg: r1(cur.cakeKg), soldKg: soldBy("CAKE").qty, soldAmount: soldBy("CAKE").amount, toFeedRoomKg: r1(sent.CAKE.feedRoom), toOtherStoresKg: r1(sent.CAKE.other), inStoreKg: stockNow.cake.total }
        },
        sales: { oil: soldBy("OIL"), cake: soldBy("CAKE"), totalAmount: r2(cur.salesAmount), customers: [...customers.values()].sort((a, b) => b.amount - a.amount).map((c) => ({ ...c, oilL: r1(c.oilL), cakeKg: r1(c.cakeKg), amount: r2(c.amount) })) },
        transferDestinations: [...destMap.values()].sort((a, b) => (b.oilL + b.cakeKg) - (a.oilL + a.cakeKg)).map((d) => ({ ...d, oilL: r1(d.oilL), cakeKg: r1(d.cakeKg) })),
        stockNow,
        daily: daily.map((d) => ({ ...d, deliveredKg: r1(d.deliveredKg), processedKg: r1(d.processedKg), oilL: r1(d.oilL), cakeKg: r1(d.cakeKg), wasteKg: r1(d.wasteKg), soldOilL: r1(d.soldOilL), soldCakeKg: r1(d.soldCakeKg), salesAmount: r2(d.salesAmount) })),
        deliveries: deliveries.map((d) => ({ id: d.id, receivedAt: d.receivedAt, receiptNumber: d.receiptNumber, supplierName: d.supplierName, warehouse: d.warehouse.name, quantityKg: Number(d.quantityKg), unitCost: Number(d.unitCost), totalCost: Number(d.totalCost), moisturePercent: d.moisturePercent === null ? null : Number(d.moisturePercent), qualityStatus: d.qualityStatus })),
        batches: batches.map((b) => {
          const oil = b.oilOutputs.reduce((s, o) => s + Number(o.quantityLitres), 0);
          const used = Number(b.beansUsedKg);
          const expected = (used * expectedPct) / 100;
          return { id: b.id, batchNumber: b.batchNumber, processingDate: b.processingDate, status: b.status, beansUsedKg: r1(used), oilL: r1(oil), expectedOilL: r1(expected), oilVarianceL: r1(oil - expected), cakeKg: r1(b.cakeOutputs.reduce((s, c) => s + Number(c.quantityKg), 0)), wasteKg: r1(b.wasteRecords.reduce((s, w) => s + Number(w.quantityKg), 0)) };
        }),
        quality: { deliveries: deliveryQuality, batchChecks: { ...qc, total: qc.passed + qc.pending + qc.failed, passRatePct: qc.passed + qc.failed > 0 ? Math.round((qc.passed / (qc.passed + qc.failed)) * 100) : null } },
        costs: { beans: r2(costSum("rawBeanCost")), labor: r2(costSum("laborCost")), packaging: r2(costSum("packagingCost")), overhead: r2(costSum("overheadCost")), total: r2(totalCost), expectedSales: r2(expectedSales), profitMarginPct: this.margin(expectedSales, totalCost) },
        insights
      }
    };
  }

  async weeklyReportCsv(user: AuthenticatedUser, query: SoyaQueryDto, context: RequestContext) {
    const { data } = await this.weeklyReport(user, query);
    const s = data.summary;
    const r = (n: number) => Math.round(n * 10) / 10;
    const rows: Array<Array<string | number>> = [
      ["Soya Processing Report", `${data.period.startDate} to ${data.period.endDate}`],
      [],
      ["SUMMARY (1 bag = 50 kg, 1 litre of oil = 1 kg)"],
      ["Beans delivered (kg)", s.deliveredKg], ["Beans delivered (bags)", r(s.deliveredKg / 50)], ["Bean cost (GHS)", s.deliveredCost],
      ["Beans processed (kg)", s.processedKg], ["Batches", s.batches],
      ["Oil produced (L)", s.oilL], [`Expected oil at ${data.expectedOilYieldPct}% (L)`, s.expectedOilL], ["Oil variance (L)", s.oilVarianceL], ["Oil yield %", s.oilYieldPct],
      ["Cake produced (kg)", s.cakeKg], ["Cake produced (bags)", r(s.cakeKg / 50)], ["Cake yield %", s.cakeYieldPct], ["Waste (kg)", s.wasteKg], ["Waste %", s.wastePct],
      ["Beans in store now (kg)", s.beansInStoreKg], ["Oil in store now (L)", s.oilInStoreL], ["Cake in store now (kg)", s.cakeInStoreKg], ["Sales (GHS)", s.salesAmount],
      [],
      ["WHERE THE OUTPUT WENT"],
      ["", "Produced", "Sold", "Sold GHS", "To feed room", "To other stores", "In store now"],
      ["Oil (L)", data.flow.oil.producedL, data.flow.oil.soldL, data.flow.oil.soldAmount, data.flow.oil.toFeedRoomL, data.flow.oil.toOtherStoresL, data.flow.oil.inStoreL],
      ["Cake (kg)", data.flow.cake.producedKg, data.flow.cake.soldKg, data.flow.cake.soldAmount, data.flow.cake.toFeedRoomKg, data.flow.cake.toOtherStoresKg, data.flow.cake.inStoreKg],
      [],
      ["TRANSFERS BY DESTINATION"], ["Warehouse", "Type", "Oil L", "Cake kg", "Transfers"],
      ...data.transferDestinations.map((d) => [d.warehouseName, d.kind === "FEED_ROOM" ? "Feed room" : "Store", d.oilL, d.cakeKg, d.count]),
      [],
      ["SALES BY CUSTOMER"], ["Customer", "Oil L", "Cake kg", "Amount GHS", "Sales"],
      ...data.sales.customers.map((c) => [c.customer, c.oilL, c.cakeKg, c.amount, c.sales]),
      [],
      ["BEAN DELIVERIES"], ["Date", "Receipt", "Supplier", "Warehouse", "Bags", "Kg", "Cost per bag", "Cost per kg", "Total cost", "Moisture %", "Status"],
      ...data.deliveries.map((d) => [String(d.receivedAt).slice(0, 10), d.receiptNumber, d.supplierName, d.warehouse, r(d.quantityKg / 50), d.quantityKg, r(d.unitCost * 50), d.unitCost, d.totalCost, d.moisturePercent ?? "", d.qualityStatus]),
      [],
      ["BATCHES"], ["Batch", "Date", "Beans used kg", "Oil L", "Expected oil L", "Variance L", "Cake kg", "Waste kg", "Status"],
      ...data.batches.map((b) => [b.batchNumber, String(b.processingDate).slice(0, 10), b.beansUsedKg, b.oilL, b.expectedOilL, b.oilVarianceL, b.cakeKg, b.wasteKg, b.status]),
      [],
      ["DAILY"], ["Date", "Delivered kg", "Processed kg", "Oil L", "Cake kg", "Waste kg", "Oil sold L", "Cake sold kg", "Sales GHS"],
      ...data.daily.map((d) => [d.date, d.deliveredKg, d.processedKg, d.oilL, d.cakeKg, d.wasteKg, d.soldOilL, d.soldCakeKg, d.salesAmount])
    ];
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "EXPORT", entityType: "Report", entityId: "soya-processing.weekly", summary: `Exported soya report ${data.period.startDate} to ${data.period.endDate}`, ipAddress: context.ipAddress, userAgent: context.userAgent });
    return rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\n");
  }

  async reportCsv(user: AuthenticatedUser, query: SoyaQueryDto, context: RequestContext) {
    const batches = await this.listBatches(user, query);
    const rows = [
      ["batch", "site", "beans_used_kg", "oil_litres", "cake_kg", "waste_kg", "oil_yield_percent", "cake_yield_percent", "production_loss_percent", "cost_per_litre_oil", "cost_per_kg_cake", "profit_margin"],
      ...batches.data.map((batch) => [batch.batchNumber, batch.productionSite.name, String(Number(batch.beansUsedKg)), String(batch.metrics.oilProducedLitres), String(batch.metrics.cakeProducedKg), String(batch.metrics.wasteKg), String(batch.metrics.oilYieldPercent), String(batch.metrics.cakeYieldPercent), String(batch.metrics.productionLossPercent), String(batch.metrics.costPerLitreOil), String(batch.metrics.costPerKgCake), String(batch.metrics.profitMargin)])
    ];
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "EXPORT", entityType: "Report", entityId: "soya-processing.summary", summary: "Exported soya profitability report", ipAddress: context.ipAddress, userAgent: context.userAgent });
    return rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\n");
  }

  private batchMetrics(batch: { beansUsedKg: Prisma.Decimal | number; oilOutputs?: Array<{ quantityLitres: Prisma.Decimal | number }>; cakeOutputs?: Array<{ quantityKg: Prisma.Decimal | number }>; wasteRecords?: Array<{ quantityKg: Prisma.Decimal | number }>; costs?: Array<{ rawBeanCost: Prisma.Decimal | number; laborCost: Prisma.Decimal | number; packagingCost: Prisma.Decimal | number; overheadCost: Prisma.Decimal | number; expectedOilSalesValue: Prisma.Decimal | number; expectedCakeSalesValue: Prisma.Decimal | number }> }) {
    const beansUsedKg = Number(batch.beansUsedKg);
    const oilProducedLitres = this.sum(batch.oilOutputs ?? [], "quantityLitres");
    const cakeProducedKg = this.sum(batch.cakeOutputs ?? [], "quantityKg");
    const wasteKg = this.sum(batch.wasteRecords ?? [], "quantityKg");
    const totalCost = (batch.costs ?? []).reduce((sum, cost) => sum + this.totalCost(cost), 0);
    const expectedSalesValue = (batch.costs ?? []).reduce((sum, cost) => sum + Number(cost.expectedOilSalesValue) + Number(cost.expectedCakeSalesValue), 0);
    return {
      oilProducedLitres,
      cakeProducedKg,
      wasteKg,
      oilYieldPercent: Number(((oilProducedLitres / Math.max(beansUsedKg, 1)) * 100).toFixed(2)),
      cakeYieldPercent: Number(((cakeProducedKg / Math.max(beansUsedKg, 1)) * 100).toFixed(2)),
      productionLossPercent: Number(((wasteKg / Math.max(beansUsedKg, 1)) * 100).toFixed(2)),
      costPerLitreOil: Number(((totalCost * 0.42) / Math.max(oilProducedLitres, 1)).toFixed(2)),
      costPerKgCake: Number(((totalCost * 0.58) / Math.max(cakeProducedKg, 1)).toFixed(2)),
      profitMargin: this.margin(expectedSalesValue, totalCost)
    };
  }

  private totalCost(cost: { rawBeanCost: Prisma.Decimal | number; laborCost: Prisma.Decimal | number; packagingCost: Prisma.Decimal | number; overheadCost: Prisma.Decimal | number }) {
    return Number(cost.rawBeanCost) + Number(cost.laborCost) + Number(cost.packagingCost) + Number(cost.overheadCost);
  }

  private sum<T extends Record<string, unknown>>(rows: T[], key: keyof T) {
    return Number(rows.reduce((total, row) => total + Number(row[key] ?? 0), 0).toFixed(2));
  }

  private margin(expectedSalesValue: number, totalCost: number) {
    if (expectedSalesValue <= 0) return 0;
    return Number((((expectedSalesValue - totalCost) / expectedSalesValue) * 100).toFixed(2));
  }

  private async rawBeanCost(companyId: string, warehouseId: string, productId: string, quantityKg: number, intakeId?: string) {
    // M10: cost from the specific intake the batch is actually linked to
    // when one is given; only fall back to "most recent intake" when the
    // caller didn't specify one.
    const intake = intakeId
      ? await this.prisma.soyaBeanIntake.findFirst({ where: { id: intakeId, companyId, deletedAt: null } })
      : await this.prisma.soyaBeanIntake.findFirst({ where: { companyId, warehouseId, productId, deletedAt: null }, orderBy: { receivedAt: "desc" } });
    return quantityKg * Number(intake?.unitCost ?? 0);
  }

  private intakeWhere(user: AuthenticatedUser, query: SoyaQueryDto) {
    const siteScope = !user.hasGlobalAccess && user.productionSiteIds.length > 0 ? { productionSiteId: { in: user.productionSiteIds } } : {};
    return { companyId: user.companyId, deletedAt: null, branchId: query.branchId || undefined, productionSiteId: query.productionSiteId || undefined, warehouseId: query.warehouseId || undefined, ...(this.dateRange(query, "receivedAt")), ...siteScope };
  }

  private batchWhere(user: AuthenticatedUser, query: SoyaQueryDto) {
    const siteScope = !user.hasGlobalAccess && user.productionSiteIds.length > 0 ? { productionSiteId: { in: user.productionSiteIds } } : {};
    return { companyId: user.companyId, deletedAt: null, branchId: query.branchId || undefined, productionSiteId: query.productionSiteId || undefined, id: query.productionBatchId || undefined, ...(this.dateRange(query, "processingDate")), ...siteScope };
  }

  private outputWhere(user: AuthenticatedUser, query: SoyaQueryDto) {
    const siteScope = !user.hasGlobalAccess && user.productionSiteIds.length > 0 ? { productionSiteId: { in: user.productionSiteIds } } : {};
    return { companyId: user.companyId, deletedAt: null, branchId: query.branchId || undefined, productionSiteId: query.productionSiteId || undefined, productionBatchId: query.productionBatchId || undefined, warehouseId: query.warehouseId || undefined, ...siteScope };
  }

  private salesWhere(user: AuthenticatedUser, query: SoyaQueryDto) {
    const siteScope = !user.hasGlobalAccess && user.productionSiteIds.length > 0 ? { productionSiteId: { in: user.productionSiteIds } } : {};
    return { companyId: user.companyId, deletedAt: null, branchId: query.branchId || undefined, productionSiteId: query.productionSiteId || undefined, productionBatchId: query.productionBatchId || undefined, warehouseId: query.warehouseId || undefined, ...siteScope };
  }

  private transferWhere(user: AuthenticatedUser, query: SoyaQueryDto) {
    const warehouseScope = !user.hasGlobalAccess && user.warehouseIds.length > 0 ? { fromWarehouseId: { in: user.warehouseIds } } : {};
    return { companyId: user.companyId, deletedAt: null, branchId: query.branchId || undefined, productionSiteId: query.productionSiteId || undefined, productionBatchId: query.productionBatchId || undefined, fromWarehouseId: query.warehouseId || undefined, ...(this.dateRange(query, "transferDate")), ...warehouseScope };
  }

  private dateRange(query: SoyaQueryDto, field: string) {
    return query.startDate || query.endDate ? { [field]: { gte: query.startDate ? new Date(query.startDate) : undefined, lte: query.endDate ? new Date(query.endDate) : undefined } } : {};
  }

  private async getProductionSite(companyId: string, id: string) {
    const site = await this.prisma.productionSite.findFirst({ where: { companyId, id, deletedAt: null } });
    if (!site) throw new NotFoundException("Production site was not found.");
    return site;
  }

  private async getProduct(companyId: string, id: string) {
    const product = await this.prisma.product.findFirst({ where: { companyId, id, deletedAt: null } });
    if (!product) throw new NotFoundException("Product was not found.");
    return product;
  }

  private async getInventory(companyId: string, warehouseId: string, productId: string) {
    return this.prisma.inventoryItem.findFirst({ where: { companyId, warehouseId, productId, deletedAt: null } });
  }

  private async requireStock(companyId: string, warehouseId: string, productId: string, quantity: number) {
    const inventory = await this.getInventory(companyId, warehouseId, productId);
    if (!inventory || Number(inventory.quantityOnHand) < quantity) throw new BadRequestException("Stock is not sufficient for this operation.");
    return inventory;
  }

  // H3: soya only started writing StockBatch rows in this fix (intake,
  // createBatch's oil/cake outputs) — every SKU's stock predating it has no
  // lot data, so unlike inventory/feed-production's FIFO consumption this is
  // deliberately best-effort: it consumes whatever batch data actually
  // exists and does not block a transfer/sale if it falls short. The
  // authoritative "is there enough to sell" check remains the floor-guarded
  // inventoryItem.quantityOnHand decrement each caller already performs in
  // the same transaction; this only keeps batch-level valuation/expiry data
  // as accurate as the lot history it has, which improves automatically as
  // older un-batched stock sells through and is replaced by batched stock.
  // Like consumeStockBatchesFifo but returns WHICH lot (bean delivery) was used and how many kg.
  // All usable beans in the store are one pool, so no delivery is left with a stranded remainder:
  //  - oldest delivery first, carrying straight on into the next one until the run is covered;
  //  - a delivery chosen on the form is used first, then the others oldest-first if it is not enough;
  //  - nothing is ever written off: whatever is left stays in the store for the next run.
  // Lots on hold (moisture above the limit, or rejected) are never used.
  private async consumeBeanLots(tx: Prisma.TransactionClient, companyId: string, warehouseId: string, productId: string, quantity: number, chosenReceipt?: string) {
    // Stock is kept to 4 decimals: rounding each step stops floating point dust being left behind on a lot.
    const exact = (n: number) => Math.round(n * 10_000) / 10_000;
    let remaining = exact(quantity);
    let costTotal = 0;
    let costedQty = 0;
    const used: { stockBatchId: string; batchNumber?: string; kg: number; unitCost: number }[] = [];
    // A lot that still holds beans is usable even if an earlier reversal left it marked as used up.
    let batches = await tx.stockBatch.findMany({
      where: { companyId, warehouseId, productId, quantityRemaining: { gt: 0 }, status: { in: ["AVAILABLE", "CONSUMED"] }, deletedAt: null },
      orderBy: { createdAt: "asc" }
    });

    if (chosenReceipt) {
      const mine = (l: { batchNumber: string | null }) => (l.batchNumber ?? "").toUpperCase() === chosenReceipt;
      const own = await tx.stockBatch.findMany({ where: { companyId, warehouseId, productId, batchNumber: chosenReceipt, deletedAt: null } });
      const onHold = own.some((l) => l.status === "QUARANTINED" && Number(l.quantityRemaining) > 0);
      if (onHold && !batches.some(mine)) {
        throw new BadRequestException(`Delivery ${chosenReceipt} is on hold (moisture above the limit, or rejected). Accept or reject it under Soya, Delivery analysis first.`);
      }
      batches = [...batches.filter(mine), ...batches.filter((l) => !mine(l))];
    }

    for (const sb of batches) {
      if (remaining <= 0) break;
      const consumed = exact(Math.min(remaining, Number(sb.quantityRemaining)));
      if (consumed <= 0) continue;
      const batchUpdate = await tx.stockBatch.updateMany({ where: { id: sb.id, quantityRemaining: { gte: consumed } }, data: { quantityRemaining: { decrement: consumed } } });
      if (batchUpdate.count === 0) continue;
      costTotal += consumed * Number(sb.unitCost);
      costedQty += consumed;
      remaining = exact(remaining - consumed);
      used.push({ stockBatchId: sb.id, batchNumber: sb.batchNumber ?? undefined, kg: consumed, unitCost: Number(sb.unitCost ?? 0) });
    }
    if (remaining > 0.0001) {
      const held = await tx.stockBatch.aggregate({ where: { companyId, warehouseId, productId, status: "QUARANTINED", quantityRemaining: { gt: 0 }, deletedAt: null }, _sum: { quantityRemaining: true } });
      const heldKg = Number(held?._sum?.quantityRemaining ?? 0);
      if (heldKg > 0 && remaining <= heldKg + 0.0001) {
        throw new BadRequestException(`${Math.round(remaining)} kg of the beans you need are on hold (a delivery with moisture above the limit, or rejected). Accept or reject that delivery under Soya, Delivery analysis, or use fewer beans.`);
      }
    }
    return { costTotal, costedQty, lots: used };
  }

  /** Puts stock back on the lots it was taken from: the most recently drawn-down first, never above what each received. */
  private async returnToLots(tx: Prisma.TransactionClient, companyId: string, warehouseId: string, productId: string, quantity: number) {
    const exact = (n: number) => Math.round(n * 10_000) / 10_000;
    let left = exact(quantity);
    const lots = (await tx.stockBatch.findMany({ where: { companyId, warehouseId, productId, deletedAt: null }, orderBy: { createdAt: "desc" } })) ?? [];
    for (const lot of lots) {
      if (left <= 0) break;
      const back = exact(Math.min(left, Number(lot.quantityReceived) - Number(lot.quantityRemaining)));
      if (!(back > 0)) continue;
      await tx.stockBatch.updateMany({ where: { id: lot.id }, data: { quantityRemaining: { increment: back }, ...(lot.status === "CONSUMED" ? { status: "AVAILABLE" as const } : {}) } });
      left = exact(left - back);
    }
  }

  // Undoing an entry takes its quantity off the stock lots: its own lot first,
  // then the oldest others for any part already moved on. Without that last step
  // the on-hand figure dropped while the lots did not. Takes what there is; the
  // caller's on-hand guard decides whether the delete is allowed at all.
  private async withdrawFromLotsTx(tx: Prisma.TransactionClient, companyId: string, warehouseId: string, productId: string, ownLotNumber: string, quantity: number) {
    const exact = (n: number) => Math.round(n * 10_000) / 10_000;
    const lots = await tx.stockBatch.findMany({ where: { companyId, warehouseId, productId, deletedAt: null }, orderBy: { createdAt: "asc" } });
    const own = lots.find((l) => l.batchNumber === ownLotNumber);
    const others = lots.filter((l) => l !== own && (l.status === "AVAILABLE" || l.status === "CONSUMED"));
    let left = exact(quantity);
    for (const lot of own ? [own, ...others] : others) {
      const take = exact(Math.min(left, Number(lot.quantityRemaining)));
      if (take > 0) {
        const updated = await tx.stockBatch.updateMany({ where: { id: lot.id, quantityRemaining: { gte: take } }, data: { quantityRemaining: { decrement: take } } });
        if (updated.count === 0) throw new BadRequestException("Soya stock was modified concurrently — please retry.");
        left = exact(left - take);
      }
    }
    if (own) await tx.stockBatch.updateMany({ where: { id: own.id }, data: { deletedAt: new Date() } });
  }

  private async consumeStockBatchesFifo(tx: Prisma.TransactionClient, companyId: string, warehouseId: string, productId: string, quantity: number) {
    let remaining = quantity;
    let costTotal = 0;
    let costedQty = 0;
    // H-BUG-2: status: "AVAILABLE" excludes lots Quality has rejected or
    // quarantined — see quality.service.ts's approve/reject/quarantineBatch.
    const batches = await tx.stockBatch.findMany({
      where: { companyId, warehouseId, productId, quantityRemaining: { gt: 0 }, status: "AVAILABLE", deletedAt: null },
      orderBy: { createdAt: "asc" }
    });
    for (const sb of batches) {
      if (remaining <= 0) break;
      const consumed = Math.min(remaining, Number(sb.quantityRemaining));
      const batchUpdate = await tx.stockBatch.updateMany({
        where: { id: sb.id, quantityRemaining: { gte: consumed } },
        data: { quantityRemaining: { decrement: consumed } }
      });
      if (batchUpdate.count === 0) continue; // raced with another consumer of this lot — move on, best-effort
      costTotal += consumed * Number(sb.unitCost);
      costedQty += consumed;
      remaining -= consumed;
    }
    return { unitCost: costedQty > 0 ? costTotal / costedQty : 0 };
  }

  private async requireBatch(user: AuthenticatedUser, id: string) {
    const batch = await this.prisma.soyaProcessingBatch.findFirst({ where: { ...this.batchWhere(user, {}), id } });
    if (!batch) throw new NotFoundException("Soya processing batch was not found.");
    return batch;
  }

  // (2026-08-26) Missing the "empty array means unrestricted" check used
  // elsewhere in this codebase — a user with no explicit production
  // site/warehouse restrictions (the normal, common case) was blocked from
  // every scoped write, since an empty array can never .includes() anything.
  private assertProductionSiteAccess(user: AuthenticatedUser, productionSiteId: string) {
    if (!user.hasGlobalAccess && user.productionSiteIds.length > 0 && !user.productionSiteIds.includes(productionSiteId)) throw new ForbiddenException("You do not have access to this production site.");
  }

  private assertWarehouseAccess(user: AuthenticatedUser, warehouseId: string) {
    if (!user.hasGlobalAccess && user.warehouseIds.length > 0 && !user.warehouseIds.includes(warehouseId)) throw new ForbiddenException("You do not have access to this warehouse.");
  }

  private async writeAudit(user: AuthenticatedUser, action: "CREATE" | "UPDATE" | "DELETE" | "TRANSFER" | "APPROVE" | "REJECT", entityType: string, entityId: string, summary: string, context: RequestContext, scope: { branchId?: string; warehouseId?: string; productionSiteId?: string }) {
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action, entityType, entityId, summary, branchId: scope.branchId, warehouseId: scope.warehouseId, productionSiteId: scope.productionSiteId, ipAddress: context.ipAddress, userAgent: context.userAgent });
  }
}

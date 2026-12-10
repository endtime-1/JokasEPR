import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import {
  Prisma,
  MarketPlanningStatus,
  ProductionPlanStatus,
  MaterialRequirementPlanStatus,
  ProcurementRecommendationStatus,
} from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { nextRef } from "../../common/next-ref";
import { withDbRetry } from "../../common/db-retry";
import { validateEnumFilter } from "../../common/utils/validate-enum-filter";
import { assertFeedBatchReversible, assertFeedOrdersReversible, deleteFeedOrderTx, refreshFeedOrderStatusTx, reverseFeedBatchTx } from "../feed-production/feed-batch-reversal";
import {
  AdjustTargetItemDto,
  ApproveMarketTargetDto,
  CalculateMrpDto,
  ConvertRecommendationDto,
  AssignMarketCustomersDto,
  CreateMarketDto,
  CreateMarketTargetDto,
  CreateProductionExecutionDto,
  GenerateProcurementRecommendationsDto,
  MarketPlanningQueryDto,
  RejectMarketTargetDto,
  UpdateMarketDto,
  UpdateMarketTargetDto
} from "./dto/market-planning.dto";
import { mayApproveOwnWork } from "../../common/utils/own-work";

type RequestContext = { ipAddress?: string; userAgent?: string };
type Tx = Prisma.TransactionClient;

type IngredientNeed = {
  productionPlanItemId: string;
  finishedProductId: string;
  rawMaterialId: string;
  formulaId: string;
  formulaVersionId?: string | null;
  requiredQuantityKg: number;
  unitCost: number;
};

function num(value: unknown) {
  return Number(value ?? 0);
}

function pct(numerator: number, denominator: number) {
  if (!denominator) return 0;
  return Number(((numerator / denominator) * 100).toFixed(2));
}

@Injectable()
export class MarketPlanningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async dashboard(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    // Optional period: narrows targets, plans, material checks, buying advice, production and sales to that window.
    const win = query.startDate || query.endDate
      ? { gte: query.startDate ? new Date(query.startDate) : undefined, lte: query.endDate ? new Date(`${query.endDate.slice(0, 10)}T23:59:59.999Z`) : undefined }
      : undefined;
    const created = win ? { createdAt: win } : {};
    const targetWhere = { ...this.targetWhere(user, query), ...(win ? { periodStart: { lte: win.lte }, periodEnd: { gte: win.gte } } : {}) };
    const [targets, plans, mrps, recommendations, batches, finishedInventory, sales, openShortages, targetStats, planStats] = await Promise.all([
      this.prisma.marketTarget.findMany({ where: targetWhere, orderBy: { periodStart: "desc" }, take: 8 }),
      this.prisma.productionPlan.findMany({ where: { ...this.productionPlanWhere(user, query), ...created }, orderBy: { createdAt: "desc" }, take: 20 }),
      this.prisma.materialRequirementPlan.findMany({ where: { ...this.mrpWhere(user, query), ...created }, orderBy: { createdAt: "desc" }, take: 20 }),
      this.prisma.procurementRecommendation.findMany({ where: { ...this.recommendationWhere(user, query), ...created }, orderBy: { createdAt: "desc" }, take: 20 }),
      this.prisma.feedProductionBatch.findMany({
        where: { companyId: user.companyId, deletedAt: null, marketTargetId: { not: null }, ...(win ? { productionDate: win } : {}), ...(query.productionSiteId ? { productionSiteId: query.productionSiteId } : {}) },
        select: { producedQuantityKg: true, status: true, marketTargetId: true }
      }),
      this.prisma.inventoryItem.findMany({
        where: {
          companyId: user.companyId,
          deletedAt: null,
          product: { type: "FINISHED_GOOD" },
          // A FEED_STORE warehouse can sit at the mill (a real dispatch-ready
          // store) OR on a farm (see requiredParentForWarehouseType in
          // warehouse-purpose.ts) — a farm's feed store holds stock already
          // delivered there for the birds to eat, drawn down by feed-
          // consumption records, not stock available to sell. Counting it
          // here overstated "ready for dispatch" by whatever's currently
          // sitting at every farm. Egg/soya stores are farm-tied by design
          // (that's genuinely where dispatch happens for those goods), so
          // only the feed case needs excluding.
          NOT: { warehouse: { is: { type: "FEED_STORE", farmId: { not: null } } } },
          ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
          ...(user.hasGlobalAccess || user.warehouseIds.length === 0 ? {} : { warehouseId: { in: user.warehouseIds } })
        },
        select: { quantityOnHand: true }
      }),
      // Medium (DB stability audit, 2026-08-16): this used to load every
      // SalesOrder ever linked to any market target, with nested line items,
      // just to sum quantities — unbounded, grows with the company's full
      // sales history. Only the sum is ever used (salesKg below), so
      // aggregating on the line-item table directly is both the fix and a
      // smaller query than the thing it replaces.
      this.prisma.salesOrderItem.aggregate({
        where: { salesOrder: { companyId: user.companyId, deletedAt: null, marketTargetId: { not: null }, ...(win ? { orderDate: win } : {}) } },
        _sum: { quantity: true }
      }),
      this.prisma.materialRequirementPlan.findMany({
        where: { ...this.mrpWhere(user, query), ...created, totalShortageKg: { gt: 0 } },
        select: { id: true, mrpNumber: true, totalShortageKg: true, status: true, createdAt: true },
        orderBy: { totalShortageKg: "desc" },
        take: 5
      }),
      this.prisma.marketTarget.groupBy({ by: ["status"], where: { companyId: user.companyId, deletedAt: null }, _count: { status: true } }),
      this.prisma.productionPlan.groupBy({ by: ["status"], where: { companyId: user.companyId, deletedAt: null }, _count: { status: true } })
    ]);

    const currentTarget = targets[0];
    const targetIds = targets.map((target) => target.id);
    const targetItems = targetIds.length
      ? await this.prisma.marketTargetItem.findMany({ where: { companyId: user.companyId, deletedAt: null, marketTargetId: { in: targetIds } } })
      : [];
    const targetKg = targetItems.reduce((sum, item) => sum + num(item.targetQuantityKg), 0);
    const adjustedBags = targetItems.reduce((sum, item) => sum + num(item.finalTargetQuantity), 0);
    const requiredRawMaterials = mrps.reduce((sum, mrp) => sum + num(mrp.totalRequiredKg), 0);
    const availableRawMaterials = mrps.reduce((sum, mrp) => sum + num(mrp.totalAvailableKg), 0);
    const shortageMaterials = mrps.reduce((sum, mrp) => sum + num(mrp.totalShortageKg), 0);
    const producedKg = batches.reduce((sum, batch) => sum + num(batch.producedQuantityKg), 0);
    const salesKg = num(sales._sum.quantity ?? 0);
    const finishedGoodsKg = finishedInventory.reduce((sum, row) => sum + num(row.quantityOnHand), 0);

    return {
      data: {
        currentWeekTarget: currentTarget ?? null,
        adjustedTarget: adjustedBags,
        targetKg,
        requiredRawMaterials,
        availableRawMaterials,
        shortageMaterials,
        procurementPending: recommendations.filter((row) => row.status === "OPEN").length,
        productionPending: plans.filter((row) => ["DRAFT", "READY_FOR_APPROVAL", "APPROVED", "BLOCKED", "IN_PROGRESS"].includes(row.status)).length,
        productionCompleted: plans.filter((row) => row.status === "COMPLETED").length,
        finishedGoodsInventory: finishedGoodsKg,
        salesAchieved: salesKg,
        targetAchievementPercentage: pct(producedKg, targetKg),
        recentTargets: targets,
        recentPlans: plans,
        recentMrps: mrps,
        recentRecommendations: recommendations,
        alerts: {
          openShortages: openShortages.map((m) => ({ id: m.id, mrpNumber: m.mrpNumber, totalShortageKg: Number(m.totalShortageKg), status: m.status })),
          procurementPendingCount: recommendations.filter((row) => row.status === "OPEN").length
        },
        targetStats: targetStats.map((row) => ({ status: row.status, count: row._count.status })),
        planStats: planStats.map((row) => ({ status: row.status, count: row._count.status }))
      }
    };
  }

  async options(user: AuthenticatedUser) {
    const [branches, productionSites, warehouses, finishedFeeds, formulas, rawMaterials] = await Promise.all([
      this.prisma.branch.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(user.hasGlobalAccess || user.branchIds.length === 0 ? {} : { id: { in: user.branchIds } }) },
        select: { id: true, code: true, name: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.productionSite.findMany({
        where: { companyId: user.companyId, deletedAt: null, type: { in: ["FEED_PRODUCTION", "MIXED"] }, ...(user.hasGlobalAccess || user.productionSiteIds.length === 0 ? {} : { id: { in: user.productionSiteIds } }) },
        select: { id: true, branchId: true, code: true, name: true, type: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.warehouse.findMany({
        where: { companyId: user.companyId, deletedAt: null, ...(user.hasGlobalAccess || user.warehouseIds.length === 0 ? {} : { id: { in: user.warehouseIds } }) },
        select: { id: true, branchId: true, productionSiteId: true, code: true, name: true, type: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.product.findMany({
        where: { companyId: user.companyId, deletedAt: null, type: "FINISHED_GOOD" },
        select: { id: true, branchId: true, sku: true, name: true, uomId: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.feedFormula.findMany({
        where: { companyId: user.companyId, deletedAt: null, status: "ACTIVE" },
        select: { id: true, branchId: true, finishedProductId: true, code: true, name: true, targetBatchKg: true, currentVersionNo: true, isDefault: true },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }]
      }),
      this.prisma.product.findMany({
        where: { companyId: user.companyId, deletedAt: null, type: { in: ["RAW_MATERIAL", "SEMI_FINISHED", "CONSUMABLE"] } },
        select: { id: true, sku: true, name: true, uomId: true },
        orderBy: { name: "asc" }
      })
    ]);
    return { data: { branches, productionSites, warehouses, finishedFeeds, formulas, rawMaterials } };
  }

  // ── Markets — a marketer's territory, and who owns it ─────────────────────────
  // Marketer onboarding (2026-09-14): companies with several marketers each
  // running their own weekly plan needed something a plan is FOR (a named
  // market/territory) and someone that market belongs to (assignedUserId) —
  // neither existed before. Read is open to anyone with market-planning.read
  // (a marketer should be able to see the full list, not just their own);
  // create/update/delete require .manage, same as everything else here.

  async listMarkets(user: AuthenticatedUser) {
    const rows = await this.prisma.market.findMany({
      where: { companyId: user.companyId, deletedAt: null },
      orderBy: { name: "asc" }
    });
    const assignees = await this.userMap(user.companyId, rows.map((r) => r.assignedUserId).filter((id): id is string => !!id));
    const counts = await this.prisma.customer.groupBy({
      by: ["marketId"],
      where: { companyId: user.companyId, deletedAt: null, marketId: { not: null } },
      _count: { _all: true }
    });
    const customerCount = new Map(counts.map((c) => [c.marketId as string, c._count._all]));
    return { data: rows.map((r) => ({ ...r, customerCount: customerCount.get(r.id) ?? 0, assignedUser: r.assignedUserId ? assignees.get(r.assignedUserId) : undefined })) };
  }

  // Roles a market can be assigned to. A manager picking a marketer should only
  // ever see (and be able to pick) sales-side accounts — not admins, finance,
  // etc. Enforced on create/update as well as in this picker list.
  private static readonly ASSIGNABLE_ROLES = ["Marketer", "Sales Officer", "Sales Manager"];

  async listAssignableMarketers(user: AuthenticatedUser) {
    const users = await this.prisma.user.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        status: "ACTIVE",
        roles: { some: { role: { name: { in: MarketPlanningService.ASSIGNABLE_ROLES } } } }
      },
      select: { id: true, fullName: true, email: true, roles: { select: { role: { select: { name: true } } } } },
      orderBy: { fullName: "asc" }
    });
    return { data: users.map((u) => ({ id: u.id, fullName: u.fullName, email: u.email, roles: u.roles.map((r) => r.role.name) })) };
  }

  // Customers grouped under this market (its destination list).
  async listMarketCustomers(user: AuthenticatedUser, marketId: string) {
    const market = await this.prisma.market.findFirst({ where: { id: marketId, companyId: user.companyId, deletedAt: null }, select: { id: true } });
    if (!market) throw new NotFoundException("Market was not found.");
    const data = await this.prisma.customer.findMany({
      where: { companyId: user.companyId, deletedAt: null, marketId },
      select: { id: true, code: true, name: true, phone: true, address: true, status: true },
      orderBy: { name: "asc" }
    });
    return { data };
  }

  async assignMarketCustomers(user: AuthenticatedUser, marketId: string, dto: AssignMarketCustomersDto, context: RequestContext) {
    const market = await this.prisma.market.findFirst({ where: { id: marketId, companyId: user.companyId, deletedAt: null } });
    if (!market) throw new NotFoundException("Market was not found.");
    const add = [...new Set(dto.add ?? [])];
    const remove = [...new Set(dto.remove ?? [])];
    const [added, removed] = await this.prisma.$transaction([
      this.prisma.customer.updateMany({ where: { companyId: user.companyId, deletedAt: null, id: { in: add } }, data: { marketId, updatedById: user.id } }),
      // Only detach customers that really belong to this market.
      this.prisma.customer.updateMany({ where: { companyId: user.companyId, deletedAt: null, marketId, id: { in: remove } }, data: { marketId: null, updatedById: user.id } })
    ]);
    await this.writeAudit(user, "UPDATE", "Market", marketId, `Customers for market ${market.name}: +${added.count} / -${removed.count}`, context, { branchId: market.branchId ?? undefined });
    return { data: { added: added.count, removed: removed.count } };
  }

  // What a Marketer's own "my market(s)" UI reads — also used internally by
  // resolveMarketForCreate.
  async myMarkets(user: AuthenticatedUser) {
    const rows = await this.prisma.market.findMany({
      where: { companyId: user.companyId, assignedUserId: user.id, isActive: true, deletedAt: null },
      orderBy: { name: "asc" }
    });
    return { data: rows };
  }

  async createMarket(user: AuthenticatedUser, dto: CreateMarketDto, context: RequestContext) {
    if (dto.branchId) this.assertBranchAccess(user, dto.branchId);
    if (dto.assignedUserId) await this.requireCompanyUser(user.companyId, dto.assignedUserId);
    const market = await this.prisma.market.create({
      data: { companyId: user.companyId, branchId: dto.branchId, name: dto.name, code: dto.code, assignedUserId: dto.assignedUserId, notes: dto.notes, createdById: user.id }
    });
    await this.writeAudit(user, "CREATE", "Market", market.id, `Created market ${market.name}`, context, { branchId: dto.branchId });
    return { data: market };
  }

  async updateMarket(user: AuthenticatedUser, id: string, dto: UpdateMarketDto, context: RequestContext) {
    const market = await this.prisma.market.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!market) throw new NotFoundException("Market was not found.");
    if (dto.branchId) this.assertBranchAccess(user, dto.branchId);
    if (dto.assignedUserId) await this.requireCompanyUser(user.companyId, dto.assignedUserId);
    const updated = await this.prisma.market.update({
      where: { id },
      data: {
        name: dto.name,
        code: dto.code,
        branchId: dto.branchId,
        assignedUserId: dto.assignedUserId === null ? null : dto.assignedUserId,
        isActive: dto.isActive,
        notes: dto.notes,
        updatedById: user.id
      }
    });
    await this.writeAudit(user, "UPDATE", "Market", id, `Edited market ${updated.name}`, context, { branchId: updated.branchId ?? undefined });
    return { data: updated };
  }

  async deleteMarket(user: AuthenticatedUser, id: string, context: RequestContext) {
    const market = await this.prisma.market.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!market) throw new NotFoundException("Market was not found.");
    const openTargets = await this.prisma.marketTarget.count({ where: { companyId: user.companyId, marketId: id, deletedAt: null, status: { in: ["DRAFT", "SUBMITTED", "APPROVED"] } } });
    if (openTargets > 0) {
      throw new BadRequestException(`Cannot delete "${market.name}" — it has ${openTargets} open market target(s). Reject, cancel, or reassign them first.`);
    }
    await this.prisma.market.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
    await this.writeAudit(user, "DELETE", "Market", id, `Deleted market ${market.name}`, context, { branchId: market.branchId ?? undefined });
    return { data: { id } };
  }

  private async requireCompanyUser(companyId: string, userId: string) {
    const found = await this.prisma.user.findFirst({
      where: { id: userId, companyId, deletedAt: null, roles: { some: { role: { name: { in: MarketPlanningService.ASSIGNABLE_ROLES } } } } },
      select: { id: true }
    });
    if (!found) throw new BadRequestException("A market can only be assigned to a sales account (Marketer, Sales Officer or Sales Manager).");
    return found;
  }

  private async userMap(companyId: string, userIds: string[]) {
    if (!userIds.length) return new Map<string, { id: string; fullName: string; email: string }>();
    const users = await this.prisma.user.findMany({ where: { companyId, id: { in: userIds } }, select: { id: true, fullName: true, email: true } });
    return new Map(users.map((u) => [u.id, u]));
  }

  async listTargets(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    const rows = await this.prisma.marketTarget.findMany({
      where: this.targetWhere(user, query),
      orderBy: { periodStart: "desc" }
    });
    const items = rows.length
      ? await this.prisma.marketTargetItem.findMany({ where: { companyId: user.companyId, deletedAt: null, marketTargetId: { in: rows.map((row) => row.id) } } })
      : [];
    return {
      data: rows.map((row) => ({
        ...row,
        itemCount: items.filter((item) => item.marketTargetId === row.id).length,
        targetKg: items.filter((item) => item.marketTargetId === row.id).reduce((sum, item) => sum + num(item.targetQuantityKg), 0)
      }))
    };
  }

  async getTarget(user: AuthenticatedUser, id: string) {
    const target = await this.prisma.marketTarget.findFirst({ where: { ...this.targetWhere(user, {}), id } });
    if (!target) throw new NotFoundException("Market target was not found.");
    const [items, productionPlans, mrps, recommendations] = await Promise.all([
      this.prisma.marketTargetItem.findMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, orderBy: { createdAt: "asc" } }),
      this.prisma.productionPlan.findMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, orderBy: { createdAt: "desc" } }),
      this.prisma.materialRequirementPlan.findMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, orderBy: { createdAt: "desc" } }),
      this.prisma.procurementRecommendation.findMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, orderBy: { createdAt: "desc" } })
    ]);
    const productMap = await this.productMap(user.companyId, items.map((item) => item.productId));
    return { data: { ...target, items: items.map((item) => ({ ...item, product: productMap.get(item.productId) })), productionPlans, mrps, recommendations } };
  }

  async createTarget(user: AuthenticatedUser, dto: CreateMarketTargetDto, context: RequestContext) {
    if (!dto.items.length) throw new BadRequestException("At least one target item is required.");
    if (new Date(dto.periodEnd) < new Date(dto.periodStart)) throw new BadRequestException("Target end date must be after start date.");
    if (dto.branchId) this.assertBranchAccess(user, dto.branchId);
    if (dto.productionSiteId) this.assertProductionSiteAccess(user, dto.productionSiteId);

    // Marketer onboarding (2026-09-14): someone with only market-planning.submit
    // (not .manage) can only ever plan for a market they're actually assigned
    // to — resolves/validates marketId against Market.assignedUserId rather
    // than trusting whatever the client sent, the same way other modules never
    // trust a client-supplied scope for a restricted user.
    const market = await this.resolveMarketForCreate(user, dto.marketId);
    const branchId = dto.branchId ?? market?.branchId ?? undefined;
    if (branchId) this.assertBranchAccess(user, branchId);

    const targetNumber = await nextRef(this.prisma, user.companyId, "MT");
    const warnings: string[] = [];
    if (market) {
      const overlapping = await this.prisma.marketTarget.findFirst({
        where: {
          companyId: user.companyId,
          marketId: market.id,
          deletedAt: null,
          status: { in: ["DRAFT", "SUBMITTED", "APPROVED"] },
          periodStart: { lte: new Date(dto.periodEnd) },
          periodEnd: { gte: new Date(dto.periodStart) }
        },
        select: { targetNumber: true, status: true, periodStart: true, periodEnd: true }
      });
      if (overlapping) {
        warnings.push(
          `${market.name} already has ${overlapping.targetNumber} (${overlapping.status.toLowerCase()}) covering an overlapping period (${overlapping.periodStart.toISOString().slice(0, 10)} to ${overlapping.periodEnd.toISOString().slice(0, 10)}) — the manager reviewing this should check they're not duplicating it.`
        );
      }
    }
    const items = await Promise.all(
      dto.items.map(async (item) => {
        const product = await this.getProduct(user.companyId, item.productId);
        const formula = await this.resolveFormula(user.companyId, item.productId, item.formulaId);
        const version = item.formulaVersionId
          ? await this.getFormulaVersion(user.companyId, item.formulaVersionId, formula.id)
          : await this.activeFormulaVersion(user.companyId, formula.id);
        const finalTargetQuantity = item.baseQuantity * (1 + (item.adjustmentPercent ?? 0) / 100);
        const bagSizeKg = item.bagSizeKg ?? 50;
        const targetQuantityKg = finalTargetQuantity * bagSizeKg;
        // M-BUG (2026-08-13): baseQuantity is silently treated as a BAG
        // count and multiplied by bagSizeKg — nothing stops someone from
        // typing a kg figure directly into it, which inflates the computed
        // target by up to 50x with no warning. Can't reliably tell intent
        // from the number alone, so this doesn't block the request (a
        // genuinely large operation may mean it) — it just surfaces a
        // clear, checkable warning back to the caller instead of staying
        // silent.
        if (targetQuantityKg > 100000) {
          warnings.push(`"${product.name}": ${item.baseQuantity} bags × ${bagSizeKg}kg computes to ${targetQuantityKg.toLocaleString()}kg — please confirm this quantity is really in BAGS, not kg.`);
        }
        return {
          companyId: user.companyId,
          productId: product.id,
          formulaId: formula.id,
          formulaVersionId: version?.id,
          baseQuantity: item.baseQuantity,
          adjustmentPercent: item.adjustmentPercent ?? 0,
          finalTargetQuantity,
          bagSizeKg,
          targetQuantityKg,
          adjustmentReason: item.adjustmentReason,
          demandEstimateNotes: item.demandEstimateNotes,
          createdById: user.id
        };
      })
    );

    const target = await this.prisma.$transaction(async (tx) => {
      const created = await tx.marketTarget.create({
        data: {
          companyId: user.companyId,
          branchId,
          productionSiteId: dto.productionSiteId,
          marketId: market?.id,
          targetNumber,
          title: dto.title,
          period: dto.period,
          periodStart: new Date(dto.periodStart),
          periodEnd: new Date(dto.periodEnd),
          notes: dto.notes,
          createdById: user.id
        }
      });
      await tx.marketTargetItem.createMany({
        data: items.map((item) => ({ ...item, marketTargetId: created.id }))
      });
      const createdItems = await tx.marketTargetItem.findMany({ where: { companyId: user.companyId, marketTargetId: created.id, deletedAt: null } });
      return { ...created, items: createdItems };
    });
    await this.writeAudit(user, "CREATE", "MarketTarget", target.id, `Created market target ${targetNumber}`, context, { branchId: dto.branchId, productionSiteId: dto.productionSiteId });
    return { data: target, warnings: warnings.length ? warnings : undefined };
  }

  async submitTarget(user: AuthenticatedUser, id: string, context: RequestContext) {
    const target = await this.requireTarget(user, id);
    this.assertOwnTargetOrManage(user, target);
    // C3: submitTarget previously had no status guard at all.
    if (target.status !== "DRAFT") {
      throw new BadRequestException(`Market target is already ${target.status.toLowerCase()} and cannot be submitted again.`);
    }
    const updated = await this.prisma.marketTarget.update({ where: { id }, data: { status: "SUBMITTED", updatedById: user.id } });
    await this.prisma.marketTargetItem.updateMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, data: { approvalStatus: "SUBMITTED", updatedById: user.id } });
    await this.writeAudit(user, "UPDATE", "MarketTarget", id, `Submitted market target ${target.targetNumber}`, context, { branchId: target.branchId ?? undefined, productionSiteId: target.productionSiteId ?? undefined });
    return { data: updated };
  }

  // H-CRUD-1: targets could be created, submitted, and approved, but never
  // edited or deleted — a typo'd title or a mistakenly-created draft had no
  // fix path short of direct database access. Restricted to DRAFT only:
  // once SUBMITTED, item-level corrections go through adjustTargetItem's
  // own audit trail instead, and once APPROVED, downstream production
  // plans/MRP/recommendations already depend on this target's values.
  async updateTarget(user: AuthenticatedUser, id: string, dto: UpdateMarketTargetDto, context: RequestContext) {
    const target = await this.requireTarget(user, id);
    this.assertOwnTargetOrManage(user, target);
    if (target.status !== "DRAFT") {
      throw new BadRequestException(`Only DRAFT targets can be edited directly — this target is ${target.status.toLowerCase()}.`);
    }
    if (dto.periodStart || dto.periodEnd) {
      const newStart = new Date(dto.periodStart ?? target.periodStart);
      const newEnd = new Date(dto.periodEnd ?? target.periodEnd);
      if (newEnd < newStart) throw new BadRequestException("Target end date must be after start date.");
    }
    if (dto.branchId) this.assertBranchAccess(user, dto.branchId);
    if (dto.productionSiteId) this.assertProductionSiteAccess(user, dto.productionSiteId);
    // A submit-only marketer can only ever re-point a target at a market
    // they're assigned to, same rule as creating one.
    const market = dto.marketId !== undefined ? await this.resolveMarketForCreate(user, dto.marketId) : undefined;

    const updated = await this.prisma.marketTarget.update({
      where: { id },
      data: {
        title: dto.title,
        period: dto.period,
        periodStart: dto.periodStart ? new Date(dto.periodStart) : undefined,
        periodEnd: dto.periodEnd ? new Date(dto.periodEnd) : undefined,
        branchId: dto.branchId,
        productionSiteId: dto.productionSiteId,
        marketId: market !== undefined ? market?.id ?? null : undefined,
        notes: dto.notes,
        updatedById: user.id
      }
    });
    await this.writeAudit(user, "UPDATE", "MarketTarget", id, `Edited market target ${target.targetNumber}`, context, { branchId: updated.branchId ?? undefined, productionSiteId: updated.productionSiteId ?? undefined });
    return { data: updated };
  }

  // DRAFT/SUBMITTED targets have nothing built on them yet — a plain soft
  // delete. An approved target is deleted together with everything its
  // approval created (production plans, Feed Mill orders, MRP runs,
  // recommendations) and any production already posted is reversed; blocked
  // while an open purchase request depends on it (see planCascadePrecheck).
  async deleteTarget(user: AuthenticatedUser, id: string, context: RequestContext) {
    const target = await this.requireTarget(user, id);
    this.assertOwnTargetOrManage(user, target);
    if (["DRAFT", "SUBMITTED"].includes(target.status)) {
      await this.prisma.$transaction(async (tx) => {
        await tx.marketTarget.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
        await tx.marketTargetItem.updateMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, data: { deletedAt: new Date(), updatedById: user.id } });
      });
      await this.writeAudit(user, "DELETE", "MarketTarget", id, `Deleted market target ${target.targetNumber}`, context, { branchId: target.branchId ?? undefined, productionSiteId: target.productionSiteId ?? undefined });
      return { success: true };
    }

    // Past approval the target has its own production plans, Feed Mill
    // orders and possibly MRP runs / production built on it — deleting it
    // unwinds all of that (see deletePlansTx), so it's a manager action.
    if (!this.canManageTargets(user)) {
      throw new ForbiddenException("Only a market planning manager can delete a target that has been approved.");
    }
    const plans = await this.prisma.productionPlan.findMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, select: { id: true } });
    const cascade = await this.planCascadePrecheck(user, plans.map((plan) => plan.id), id);
    const reversedBatches = await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      const reversed = await this.deletePlansTx(tx, user, cascade);
      await tx.marketTarget.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
      await tx.marketTargetItem.updateMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, data: { deletedAt: new Date(), updatedById: user.id } });
      return reversed;
    }), { label: "MarketPlanningService.deleteTarget" });
    await this.writeAudit(user, "DELETE", "MarketTarget", id, `Deleted ${target.status.toLowerCase()} market target ${target.targetNumber}${this.cascadeSummary(cascade, reversedBatches)}`, context, { branchId: target.branchId ?? undefined, productionSiteId: target.productionSiteId ?? undefined });
    return { success: true };
  }

  async adjustTargetItem(user: AuthenticatedUser, targetId: string, itemId: string, dto: AdjustTargetItemDto, context: RequestContext) {
    const target = await this.requireTarget(user, targetId);
    const item = await this.prisma.marketTargetItem.findFirst({ where: { id: itemId, companyId: user.companyId, marketTargetId: targetId, deletedAt: null } });
    if (!item) throw new NotFoundException("Market target item was not found.");
    const previousBaseQuantity = num(item.baseQuantity);
    const adjustedQuantity = previousBaseQuantity * (1 + dto.adjustmentPercent / 100);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.targetAdjustment.create({
        data: {
          companyId: user.companyId,
          marketTargetId: targetId,
          marketTargetItemId: itemId,
          previousBaseQuantity,
          adjustmentPercent: dto.adjustmentPercent,
          adjustedQuantity,
          reason: dto.reason,
          status: "APPROVED",
          requestedById: user.id,
          approvedById: user.id,
          approvedAt: new Date()
        }
      });
      return tx.marketTargetItem.update({
        where: { id: itemId },
        data: {
          adjustmentPercent: dto.adjustmentPercent,
          finalTargetQuantity: adjustedQuantity,
          targetQuantityKg: adjustedQuantity * num(item.bagSizeKg),
          adjustmentReason: dto.reason,
          approvalStatus: "APPROVED",
          approvedById: user.id,
          approvedAt: new Date(),
          updatedById: user.id
        }
      });
    });
    await this.writeAudit(user, "UPDATE", "MarketTargetItem", itemId, `Adjusted market target ${target.targetNumber}`, context, { branchId: target.branchId ?? undefined, productionSiteId: target.productionSiteId ?? undefined });
    return { data: updated };
  }

  async approveTarget(user: AuthenticatedUser, id: string, dto: ApproveMarketTargetDto, context: RequestContext) {
    const target = await this.requireTarget(user, id);
    // Marketer onboarding (2026-09-14): matches the same rule already used
    // for Stock Adjustment/Payroll approval elsewhere — a manager can't
    // approve their own submission, a different manager has to.
    if (target.createdById === user.id && !mayApproveOwnWork(user)) {
      throw new ForbiddenException("You cannot approve a market target you created yourself — a different manager must approve it.");
    }
    const site = await this.requireProductionSite(user, dto.productionSiteId);
    const warehouse = await this.requireWarehouse(user, dto.centralWarehouseId);
    const branchId = target.branchId ?? site.branchId ?? warehouse.branchId;
    if (!branchId) throw new BadRequestException("A branch is required before a production plan can be approved.");
    this.assertBranchAccess(user, branchId);

    const items = await this.prisma.marketTargetItem.findMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null } });
    if (!items.length) throw new BadRequestException("Cannot approve a target without target items.");
    const planNumber = await nextRef(this.prisma, user.companyId, "PP");
    const totalPlannedKg = items.reduce((sum, item) => sum + num(item.targetQuantityKg), 0);

    // Audit M4: pre-allocate the Feed Mill order references outside the
    // transaction so the transaction itself does no per-item nextRef
    // round-trips. A rolled-back transaction leaves a small gap in the FPO
    // sequence, which is fine — document numbers are allowed to skip.
    const millableCount = items.filter((item) => item.formulaId).length;
    const fpoRefs: string[] = [];
    for (let i = 0; i < millableCount; i++) fpoRefs.push(await nextRef(this.prisma, user.companyId, "FPO"));

    const plan = await this.prisma.$transaction(async (tx) => {
      // C3: previously an unguarded update with no status check at all — a
      // double-click or retry on approveTarget re-approved an already-
      // approved target and ran every downstream step (MRP, procurement
      // recommendations, production execution) a second time, physically
      // double-consuming raw materials and creating a second batch of
      // finished goods. The guarded updateMany makes only the first request
      // to see status: SUBMITTED able to advance it — a concurrent second
      // request now sees count: 0 and is rejected instead of proceeding.
      const advanced = await tx.marketTarget.updateMany({
        where: { id, status: "SUBMITTED" },
        data: { status: "APPROVED", branchId, productionSiteId: site.id, approvedById: user.id, approvedAt: new Date(), updatedById: user.id }
      });
      if (advanced.count === 0) {
        throw new BadRequestException(`Market target is not in SUBMITTED status and cannot be approved.`);
      }
      await tx.marketTargetItem.updateMany({
        where: { companyId: user.companyId, marketTargetId: id, deletedAt: null },
        data: { approvalStatus: "APPROVED", approvedById: user.id, approvedAt: new Date(), updatedById: user.id }
      });
      const created = await tx.productionPlan.create({
        data: {
          companyId: user.companyId,
          branchId,
          marketTargetId: id,
          productionSiteId: site.id,
          centralWarehouseId: warehouse.id,
          planNumber,
          plannedStartDate: dto.plannedStartDate ? new Date(dto.plannedStartDate) : undefined,
          plannedEndDate: dto.plannedEndDate ? new Date(dto.plannedEndDate) : undefined,
          totalPlannedKg,
          status: "APPROVED",
          approvedById: user.id,
          approvedAt: new Date(),
          notes: dto.notes,
          createdById: user.id
        }
      });
      // Audit M4: was one round-trip per item for the plan items, then another
      // per item for the Feed Mill orders, each with its own nextRef — a market
      // target with a dozen lines held locks for 30+ sequential statements
      // inside this transaction. Now: one createMany for the plan items, one
      // findMany to recover their ids (MySQL createMany returns no rows), one
      // createMany for the Feed Mill orders with references pre-allocated
      // outside the transaction.
      await tx.productionPlanItem.createMany({
        data: items.map((item) => ({
          companyId: user.companyId,
          productionPlanId: created.id,
          marketTargetItemId: item.id,
          productId: item.productId,
          formulaId: item.formulaId,
          formulaVersionId: item.formulaVersionId,
          plannedQuantityKg: item.targetQuantityKg,
          status: "APPROVED" as const,
          createdById: user.id
        }))
      });
      const planItems = await tx.productionPlanItem.findMany({
        where: { companyId: user.companyId, productionPlanId: created.id, deletedAt: null }
      });
      // The gap this closes: approving a target used to only create records
      // inside Market Planning — Feed Mill (where production actually happens)
      // had no idea the plan existed until someone separately used the
      // "Production Execution" shortcut. Opening a normal, APPROVED
      // FeedProductionOrder per plan item here means it shows up in Feed Mill
      // → Orders like any other approved order, ready for "Post batch".
      // createBatch already carries marketTargetId/productionPlanId onto the
      // resulting batch, so target-vs-actual counts it either way it's
      // produced. createProductionExecution (below) reuses this same order
      // instead of minting a second one for the same plan item.
      const millableItems = planItems.filter((item) => item.formulaId);
      if (millableItems.length) {
        const scheduledDate = dto.plannedStartDate ? new Date(dto.plannedStartDate) : new Date();
        await tx.feedProductionOrder.createMany({
          data: millableItems.map((item, i) => ({
            companyId: user.companyId,
            branchId,
            productionSiteId: site.id,
            formulaId: item.formulaId as string,
            formulaVersionId: item.formulaVersionId ?? undefined,
            finishedProductId: item.productId,
            marketTargetId: id,
            productionPlanId: created.id,
            productionPlanItemId: item.id,
            orderNumber: fpoRefs[i],
            plannedQuantityKg: item.plannedQuantityKg,
            scheduledDate,
            status: "APPROVED" as const,
            approvedById: user.id,
            approvedAt: new Date(),
            notes: `Market-led — target ${target.targetNumber}`,
            createdById: user.id
          }))
        });
      }
      return created;
    });
    await this.writeAudit(user, "APPROVE", "MarketTarget", id, `Approved market target ${target.targetNumber} into production plan ${planNumber}`, context, { branchId, productionSiteId: site.id, warehouseId: warehouse.id });
    return { data: plan };
  }

  // Marketer onboarding (2026-09-14): the REJECTED status, rejectedById, and
  // rejectionReason columns have existed on MarketTarget since it was first
  // built, but nothing ever set them — a manager who wanted to turn down a
  // plan had no way to do it other than leaving it sitting SUBMITTED forever
  // or approving it anyway. Mirrors submitTarget/approveTarget's shape:
  // status-guarded, and self-rejection is blocked for the same reason
  // self-approval is.
  async rejectTarget(user: AuthenticatedUser, id: string, dto: RejectMarketTargetDto, context: RequestContext) {
    const target = await this.requireTarget(user, id);
    if (target.createdById === user.id && !mayApproveOwnWork(user)) {
      throw new ForbiddenException("You cannot reject a market target you created yourself — a different manager must review it.");
    }
    const updated = await this.prisma.marketTarget.updateMany({
      where: { id, status: "SUBMITTED" },
      data: { status: "REJECTED", rejectedById: user.id, rejectionReason: dto.reason, updatedById: user.id }
    });
    if (updated.count === 0) {
      throw new BadRequestException(`Market target is not in SUBMITTED status and cannot be rejected.`);
    }
    await this.prisma.marketTargetItem.updateMany({ where: { companyId: user.companyId, marketTargetId: id, deletedAt: null }, data: { approvalStatus: "REJECTED", updatedById: user.id } });
    await this.writeAudit(user, "REJECT", "MarketTarget", id, `Rejected market target ${target.targetNumber}: ${dto.reason}`, context, { branchId: target.branchId ?? undefined, productionSiteId: target.productionSiteId ?? undefined });
    return { data: await this.prisma.marketTarget.findUniqueOrThrow({ where: { id } }) };
  }

  async listProductionPlans(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    const rows = await this.prisma.productionPlan.findMany({ where: this.productionPlanWhere(user, query), orderBy: { createdAt: "desc" } });
    const items = rows.length ? await this.prisma.productionPlanItem.findMany({ where: { companyId: user.companyId, productionPlanId: { in: rows.map((row) => row.id) }, deletedAt: null } }) : [];
    return {
      data: rows.map((row) => ({
        ...row,
        items: items.filter((item) => item.productionPlanId === row.id),
        producedQuantityKg: items.filter((item) => item.productionPlanId === row.id).reduce((sum, item) => sum + num(item.producedQuantityKg), 0)
      }))
    };
  }

  async getProductionPlan(user: AuthenticatedUser, id: string) {
    const plan = await this.requireProductionPlan(user, id);
    const [items, mrps, executions] = await Promise.all([
      this.prisma.productionPlanItem.findMany({ where: { companyId: user.companyId, productionPlanId: id, deletedAt: null }, orderBy: { createdAt: "asc" } }),
      this.prisma.materialRequirementPlan.findMany({ where: { companyId: user.companyId, productionPlanId: id, deletedAt: null }, orderBy: { createdAt: "desc" } }),
      this.prisma.productionExecution.findMany({ where: { companyId: user.companyId, productionPlanId: id, deletedAt: null }, orderBy: { createdAt: "desc" } })
    ]);
    const products = await this.productMap(user.companyId, items.map((item) => item.productId));
    return { data: { ...plan, items: items.map((item) => ({ ...item, product: products.get(item.productId) })), mrps, executions } };
  }

  // H-CRUD-1: production plans, MRP runs, and procurement recommendations
  // are computed artifacts (generated from an approved target), so a
  // free-form edit screen would let displayed numbers drift from the
  // calculation that produced them — the correct "fix" for a wrong number
  // is recalculating, which calculateMrp/generateProcurementRecommendations
  // already support. Delete is allowed at any stage: it takes the plan's
  // MRP runs, recommendations and Feed Mill orders with it and reverses any
  // production already posted (see deletePlansTx).
  async deleteProductionPlan(user: AuthenticatedUser, id: string, context: RequestContext) {
    const plan = await this.requireProductionPlan(user, id);
    const cascade = await this.planCascadePrecheck(user, [id]);
    const reversedBatches = await withDbRetry(() => this.prisma.$transaction((tx) => this.deletePlansTx(tx, user, cascade)), { label: "MarketPlanningService.deleteProductionPlan" });
    await this.writeAudit(user, "DELETE", "ProductionPlan", id, `Deleted production plan ${plan.planNumber}${this.cascadeSummary(cascade, reversedBatches)}`, context, { branchId: plan.branchId, productionSiteId: plan.productionSiteId });
    return { success: true };
  }

  async calculateMrp(user: AuthenticatedUser, productionPlanId: string, dto: CalculateMrpDto, context: RequestContext) {
    const plan = await this.requireProductionPlan(user, productionPlanId);
    const warehouseId = dto.centralWarehouseId ?? plan.centralWarehouseId;
    await this.requireWarehouse(user, warehouseId);
    const planItems = await this.prisma.productionPlanItem.findMany({ where: { companyId: user.companyId, productionPlanId, deletedAt: null } });
    if (!planItems.length) throw new BadRequestException("Production plan has no items to calculate.");
    const needs = await this.calculateIngredientNeeds(user.companyId, planItems);
    const availability = await this.inventoryAvailability(user.companyId, warehouseId, needs.map((need) => need.rawMaterialId));
    const mrpNumber = await nextRef(this.prisma, user.companyId, "MRP");

    const itemRows = needs.map((need) => {
      const availableQuantityKg = availability.get(need.rawMaterialId)?.quantityOnHand ?? 0;
      const shortageQuantityKg = Math.max(need.requiredQuantityKg - availableQuantityKg, 0);
      return { ...need, availableQuantityKg, shortageQuantityKg, estimatedShortageCost: shortageQuantityKg * need.unitCost };
    });
    const totalRequiredKg = itemRows.reduce((sum, item) => sum + item.requiredQuantityKg, 0);
    const totalAvailableKg = itemRows.reduce((sum, item) => sum + Math.min(item.availableQuantityKg, item.requiredQuantityKg), 0);
    const totalShortageKg = itemRows.reduce((sum, item) => sum + item.shortageQuantityKg, 0);

    const mrp = await this.prisma.$transaction(async (tx) => {
      const created = await tx.materialRequirementPlan.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          marketTargetId: plan.marketTargetId,
          productionPlanId: plan.id,
          centralWarehouseId: warehouseId,
          mrpNumber,
          totalRequiredKg,
          totalAvailableKg,
          totalShortageKg,
          status: totalShortageKg > 0 ? "SHORTAGE" : "READY_FOR_PRODUCTION",
          calculatedAt: new Date(),
          createdById: user.id
        }
      });
      // Low (DB stability audit, 2026-08-16): this used to create rows one
      // at a time in a sequential loop — the very next block already
      // correctly batches inventoryAvailabilityCheck via createMany.
      // MySQL's createMany doesn't return the created rows, so the ids
      // createdItems needs below (for the availability-check link and the
      // response payload) come from one findMany scoped to this freshly
      // created plan right after.
      await tx.materialRequirementItem.createMany({
        data: itemRows.map((item) => ({
          companyId: user.companyId,
          materialRequirementPlanId: created.id,
          productionPlanItemId: item.productionPlanItemId,
          finishedProductId: item.finishedProductId,
          rawMaterialId: item.rawMaterialId,
          formulaId: item.formulaId,
          formulaVersionId: item.formulaVersionId,
          requiredQuantityKg: item.requiredQuantityKg,
          availableQuantityKg: item.availableQuantityKg,
          shortageQuantityKg: item.shortageQuantityKg,
          unitCost: item.unitCost,
          estimatedShortageCost: item.estimatedShortageCost
        }))
      });
      const createdItems = await tx.materialRequirementItem.findMany({ where: { materialRequirementPlanId: created.id } });
      await tx.inventoryAvailabilityCheck.createMany({
        data: itemRows.map((item) => ({
          companyId: user.companyId,
          materialRequirementPlanId: created.id,
          materialRequirementItemId: createdItems.find((row) => row.rawMaterialId === item.rawMaterialId && row.productionPlanItemId === item.productionPlanItemId)?.id,
          warehouseId,
          rawMaterialId: item.rawMaterialId,
          requiredQuantityKg: item.requiredQuantityKg,
          availableQuantityKg: item.availableQuantityKg,
          shortageQuantityKg: item.shortageQuantityKg,
          status: item.shortageQuantityKg <= 0 ? "AVAILABLE" : item.availableQuantityKg > 0 ? "PARTIAL" : "SHORTAGE",
          createdById: user.id
        }))
      });
      return { ...created, items: createdItems };
    });
    await this.writeAudit(user, "CREATE", "MaterialRequirementPlan", mrp.id, `Calculated MRP ${mrpNumber}`, context, { branchId: plan.branchId, productionSiteId: plan.productionSiteId, warehouseId });
    return { data: mrp };
  }

  async listMrpRuns(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    const data = await this.prisma.materialRequirementPlan.findMany({
      where: this.mrpWhere(user, query),
      orderBy: { createdAt: "desc" },
      take: 50
    });
    return { data };
  }

  async getMrp(user: AuthenticatedUser, id: string) {
    const mrp = await this.prisma.materialRequirementPlan.findFirst({ where: { ...this.mrpWhere(user, {}), id } });
    if (!mrp) throw new NotFoundException("Material requirement plan was not found.");
    const [items, checks, recommendations] = await Promise.all([
      this.prisma.materialRequirementItem.findMany({ where: { companyId: user.companyId, materialRequirementPlanId: id, deletedAt: null } }),
      this.prisma.inventoryAvailabilityCheck.findMany({ where: { companyId: user.companyId, materialRequirementPlanId: id, deletedAt: null } }),
      this.prisma.procurementRecommendation.findMany({ where: { companyId: user.companyId, materialRequirementPlanId: id, deletedAt: null } })
    ]);
    const products = await this.productMap(user.companyId, [...items.map((item) => item.rawMaterialId), ...items.map((item) => item.finishedProductId)]);
    return { data: { ...mrp, items: items.map((item) => ({ ...item, rawMaterial: products.get(item.rawMaterialId), finishedProduct: products.get(item.finishedProductId) })), checks, recommendations } };
  }

  // Delete-only (same reasoning as deleteProductionPlan above). Its
  // recommendations go with it; blocked while a purchase request raised
  // from one of them is still open.
  async deleteMrp(user: AuthenticatedUser, id: string, context: RequestContext) {
    const mrp = await this.requireMrp(user, id);
    const recommendations = await this.prisma.procurementRecommendation.findMany({
      where: { companyId: user.companyId, materialRequirementPlanId: id, deletedAt: null },
      select: { id: true, purchaseRequestId: true }
    });
    await this.assertNoOpenPurchaseRequests(user.companyId, { mrpIds: [id], recommendations });
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.procurementRecommendation.updateMany({ where: { companyId: user.companyId, materialRequirementPlanId: id, deletedAt: null }, data: { deletedAt: now, updatedById: user.id } });
      await tx.materialRequirementItem.updateMany({ where: { companyId: user.companyId, materialRequirementPlanId: id, deletedAt: null }, data: { deletedAt: now } });
      await tx.materialRequirementPlan.update({ where: { id }, data: { deletedAt: now, updatedById: user.id } });
    });
    await this.writeAudit(user, "DELETE", "MaterialRequirementPlan", id, `Deleted MRP run ${mrp.mrpNumber}${recommendations.length ? ` and its ${recommendations.length} recommendation(s)` : ""}`, context, { branchId: mrp.branchId });
    return { success: true };
  }

  async generateProcurementRecommendations(user: AuthenticatedUser, mrpId: string, dto: GenerateProcurementRecommendationsDto, context: RequestContext) {
    const mrp = await this.requireMrp(user, mrpId);
    const shortageItems = await this.prisma.materialRequirementItem.findMany({
      where: { companyId: user.companyId, materialRequirementPlanId: mrpId, deletedAt: null, shortageQuantityKg: { gt: 0 } }
    });
    if (!shortageItems.length) throw new BadRequestException("No material shortage exists for this MRP.");
    const recommendations = await this.prisma.$transaction(async (tx) => {
      const created = [];
      for (const item of shortageItems) {
        // M-BUG (2026-08-13): calculateMrp always creates a brand-new
        // MaterialRequirementPlan row on every "recalculate" — this dedup
        // check used to be scoped to materialRequirementPlanId: mrp.id, so
        // it only ever looked within the CURRENT run, which is always fresh
        // and therefore never has any recommendations of its own yet.
        // Recalculating then generating recommendations twice for the same
        // target created two separate OPEN recommendations for the same
        // shortage. marketTargetId is the one thing that stays stable
        // across recalculations, so dedupe against it instead.
        const exists = await tx.procurementRecommendation.findFirst({
          where: { companyId: user.companyId, marketTargetId: mrp.marketTargetId, rawMaterialId: item.rawMaterialId, status: "OPEN", deletedAt: null }
        });
        if (exists) {
          created.push(exists);
          continue;
        }
        created.push(
          await tx.procurementRecommendation.create({
            data: {
              companyId: user.companyId,
              branchId: mrp.branchId,
              marketTargetId: mrp.marketTargetId,
              materialRequirementPlanId: mrp.id,
              materialRequirementItemId: item.id,
              rawMaterialId: item.rawMaterialId,
              recommendedQuantityKg: item.shortageQuantityKg,
              estimatedUnitCost: item.unitCost,
              estimatedTotalCost: item.estimatedShortageCost,
              notes: dto.notes,
              createdById: user.id
            }
          })
        );
      }
      await tx.materialRequirementPlan.update({ where: { id: mrp.id }, data: { status: "PROCUREMENT_RECOMMENDED", updatedById: user.id } });
      return created;
    });
    await this.writeAudit(user, "CREATE", "ProcurementRecommendation", mrp.id, `Generated procurement recommendations for ${mrp.mrpNumber}`, context, { branchId: mrp.branchId, warehouseId: mrp.centralWarehouseId });
    return { data: recommendations };
  }

  async listRecommendations(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    const rows = await this.prisma.procurementRecommendation.findMany({ where: this.recommendationWhere(user, query), orderBy: { createdAt: "desc" } });
    const products = await this.productMap(user.companyId, rows.map((row) => row.rawMaterialId));
    return { data: rows.map((row) => ({ ...row, rawMaterial: products.get(row.rawMaterialId) })) };
  }

  // H-CRUD-1: same reasoning as deleteProductionPlan/deleteMrp above, but
  // using status: CANCELLED rather than deletedAt — this table already
  // distinguishes "actionable" (OPEN) from "no longer relevant"
  // (CONVERTED_TO_PR / CANCELLED), and keeping a cancelled recommendation
  // visible in list/history (rather than hiding it via soft-delete) matches
  // how rejected purchase orders/requests behave elsewhere in this codebase.
  async cancelRecommendation(user: AuthenticatedUser, id: string, context: RequestContext) {
    const recommendation = await this.prisma.procurementRecommendation.findFirst({ where: { ...this.recommendationWhere(user, {}), id } });
    if (!recommendation) throw new NotFoundException("Procurement recommendation was not found.");
    if (recommendation.status !== "OPEN") {
      throw new BadRequestException(`Cannot cancel a recommendation that is already ${recommendation.status.toLowerCase().replace(/_/g, " ")}.`);
    }
    const updated = await this.prisma.procurementRecommendation.update({ where: { id }, data: { status: "CANCELLED", updatedById: user.id } });
    await this.writeAudit(user, "UPDATE", "ProcurementRecommendation", id, "Cancelled procurement recommendation", context, { branchId: recommendation.branchId });
    return { data: updated };
  }

  async convertRecommendationToPurchaseRequest(user: AuthenticatedUser, id: string, dto: ConvertRecommendationDto, context: RequestContext) {
    const recommendation = await this.prisma.procurementRecommendation.findFirst({ where: { ...this.recommendationWhere(user, {}), id } });
    if (!recommendation) throw new NotFoundException("Procurement recommendation was not found.");
    if (recommendation.status !== "OPEN") throw new BadRequestException("Only open recommendations can be converted.");
    const product = await this.getProduct(user.companyId, recommendation.rawMaterialId);
    const reference = await nextRef(this.prisma, user.companyId, "PR");
    const totalEstimate = num(recommendation.recommendedQuantityKg) * num(recommendation.estimatedUnitCost);

    const purchaseRequest = await this.prisma.$transaction(async (tx) => {
      const row = await tx.purchaseRequest.create({
        data: {
          companyId: user.companyId,
          reference,
          title: `MRP shortage: ${product.name}`,
          marketTargetId: recommendation.marketTargetId,
          materialRequirementPlanId: recommendation.materialRequirementPlanId,
          procurementRecommendationId: recommendation.id,
          requestedById: user.id,
          branchId: recommendation.branchId,
          requiredDate: dto.requiredDate ? new Date(dto.requiredDate) : undefined,
          totalEstimate,
          notes: dto.notes ?? recommendation.notes,
          createdById: user.id,
          items: {
            create: {
              productId: product.id,
              productName: product.name,
              quantity: recommendation.recommendedQuantityKg,
              uomCode: "KG",
              estimatedUnitCost: recommendation.estimatedUnitCost,
              description: `Material shortage from ${recommendation.materialRequirementPlanId}`,
              sequence: 1
            }
          }
        } as Prisma.PurchaseRequestUncheckedCreateInput,
        include: { items: true }
      });
      await tx.procurementRecommendation.update({
        where: { id: recommendation.id },
        data: { status: "CONVERTED_TO_PR", purchaseRequestId: row.id, convertedAt: new Date(), updatedById: user.id }
      });
      return row;
    });
    await this.writeAudit(user, "CREATE", "PurchaseRequest", purchaseRequest.id, `Converted MRP recommendation to purchase request ${reference}`, context, { branchId: recommendation.branchId });
    return { data: purchaseRequest };
  }

  async createProductionExecution(user: AuthenticatedUser, dto: CreateProductionExecutionDto, context: RequestContext) {
    // Idempotency (DB stability audit, 2026-08-16): mirrors the existing
    // Payment/SalesOrder/CustomerPayment pattern — a client retry after a
    // dropped response used to post the same production run twice, each one
    // consuming raw materials and crediting finished goods a second time.
    // Reuses FeedProductionBatch.idempotencyKey since this endpoint creates
    // one, same as feed-production.service.ts's own createBatch.
    if (dto.idempotencyKey) {
      const existing = await this.findExecutionByIdempotencyKey(user.companyId, dto.idempotencyKey);
      if (existing) return { data: existing };
    }
    this.assertWarehouseAccess(user, dto.rawMaterialWarehouseId);
    this.assertWarehouseAccess(user, dto.finishedGoodsWarehouseId);
    const planItem = await this.prisma.productionPlanItem.findFirst({ where: { id: dto.productionPlanItemId, companyId: user.companyId, deletedAt: null } });
    if (!planItem) throw new NotFoundException("Production plan item was not found.");
    const plan = await this.requireProductionPlan(user, planItem.productionPlanId);
    const formula = await this.getFormulaForExecution(user.companyId, planItem.formulaId ?? undefined);
    const inputQuantityKg = dto.producedQuantityKg + (dto.wastageKg ?? 0);
    const ingredientPlan = await this.executionMaterialAvailability(user.companyId, formula.id, planItem.formulaVersionId, dto.rawMaterialWarehouseId, inputQuantityKg);
    const shortages = ingredientPlan.filter((item) => item.shortageKg > 0);
    if (shortages.length) throw new BadRequestException({ message: "Raw material stock is not sufficient for this production execution.", shortages });

    // Reuse the order approveTarget already opened for this plan item (Feed
    // Mill → Orders shows it) instead of minting a second one every time
    // this screen is used — two orders for one plan item was exactly the
    // "logic is mixing" complaint. Falls back to creating one for plan
    // items that predate that order (or were never approved through
    // approveTarget).
    const existingOrder = await this.prisma.feedProductionOrder.findFirst({
      where: { companyId: user.companyId, productionPlanItemId: planItem.id, deletedAt: null, status: { in: ["APPROVED", "IN_PROGRESS", "COMPLETED"] } },
      orderBy: { createdAt: "asc" }
    });
    if (existingOrder) {
      const produced = await this.prisma.feedProductionBatch.aggregate({
        where: { companyId: user.companyId, productionOrderId: existingOrder.id, deletedAt: null },
        _sum: { producedQuantityKg: true }
      });
      const alreadyProducedKg = num(produced._sum.producedQuantityKg);
      if (alreadyProducedKg + dto.producedQuantityKg > num(existingOrder.plannedQuantityKg)) {
        throw new BadRequestException(`This would exceed the plan item's planned quantity of ${num(existingOrder.plannedQuantityKg)} kg. Already produced: ${alreadyProducedKg} kg.`);
      }
    }
    const [orderNumber, batchNumber, executionRef] = await Promise.all([
      existingOrder ? Promise.resolve(existingOrder.orderNumber) : nextRef(this.prisma, user.companyId, "FPO"),
      nextRef(this.prisma, user.companyId, "FB"),
      nextRef(this.prisma, user.companyId, "PE"),
    ]);
    const rawMaterialCost = ingredientPlan.reduce((sum, item) => sum + item.quantityKg * item.unitCost, 0);
    const totalCost = rawMaterialCost + (dto.laborCost ?? 0) + (dto.packagingCost ?? 0) + (dto.overheadCost ?? 0);
    const unitCost = totalCost / Math.max(dto.producedQuantityKg, 1);
    const product = await this.getProduct(user.companyId, planItem.productId);
    const expectedSalesValue = await this.priceListValue(user.companyId, planItem.productId, plan.branchId, dto.producedQuantityKg);

    // Lock order (DB stability audit, 2026-08-16): consumeInventoryTx now
    // locks StockBatch lots before InventoryItem, matching
    // inventory.service.ts's own consumeFifoTx. The finished-goods side
    // still upserts InventoryItem before creating a brand-new StockBatch
    // row, which doesn't contend with any existing StockBatch lock. Retry
    // remains as a backstop for whatever transient DB errors remain.
    let result;
    try {
      result = await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      const order = existingOrder ?? (await tx.feedProductionOrder.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          productionSiteId: plan.productionSiteId,
          formulaId: formula.id,
          finishedProductId: planItem.productId,
          orderNumber,
          plannedQuantityKg: planItem.plannedQuantityKg,
          scheduledDate: new Date(),
          status: "APPROVED",
          marketTargetId: plan.marketTargetId,
          productionPlanId: plan.id,
          productionPlanItemId: planItem.id,
          notes: `Generated from market-led production execution ${executionRef}`,
          createdById: user.id
        }
      }));
      const execution = await tx.productionExecution.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          marketTargetId: plan.marketTargetId,
          productionPlanId: plan.id,
          productionPlanItemId: planItem.id,
          feedProductionOrderId: order.id,
          productId: planItem.productId,
          plannedQuantityKg: planItem.plannedQuantityKg,
          producedQuantityKg: dto.producedQuantityKg,
          rawMaterialWarehouseId: dto.rawMaterialWarehouseId,
          finishedGoodsWarehouseId: dto.finishedGoodsWarehouseId,
          status: "STARTED",
          startedAt: new Date(),
          notes: dto.notes,
          createdById: user.id
        }
      });
      const batch = await tx.feedProductionBatch.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          productionSiteId: plan.productionSiteId,
          productionOrderId: order.id,
          finishedProductId: planItem.productId,
          batchNumber,
          producedQuantityKg: dto.producedQuantityKg,
          wastageKg: dto.wastageKg ?? 0,
          productionDate: new Date(),
          status: "POSTED",
          marketTargetId: plan.marketTargetId,
          productionPlanId: plan.id,
          productionExecutionId: execution.id,
          idempotencyKey: dto.idempotencyKey,
          createdById: user.id
        } as Prisma.FeedProductionBatchUncheckedCreateInput
      });

      for (const ingredient of ingredientPlan) {
        const inventory = await this.consumeInventoryTx(tx, user.companyId, dto.rawMaterialWarehouseId, ingredient.ingredientId, ingredient.quantityKg, user.id, ingredient.productName);
        await tx.feedRawMaterialUsage.create({
          data: {
            companyId: user.companyId,
            branchId: plan.branchId,
            productionSiteId: plan.productionSiteId,
            productionBatchId: batch.id,
            rawMaterialId: ingredient.ingredientId,
            quantityKg: ingredient.quantityKg,
            unitCost: ingredient.unitCost,
            wastageKg: ingredient.quantityKg * ((dto.wastageKg ?? 0) / Math.max(inputQuantityKg, 1)),
            createdById: user.id
          }
        });
        for (const lot of inventory.drawnLots) {
          await tx.stockMovement.create({
            data: {
              companyId: user.companyId,
              branchId: plan.branchId,
              productId: ingredient.ingredientId,
              inventoryItemId: inventory.id,
              stockBatchId: lot.stockBatchId,
              fromWarehouseId: dto.rawMaterialWarehouseId,
              productionSiteId: plan.productionSiteId,
              uomId: inventory.uomId,
              movementType: "PRODUCTION_INPUT",
              quantity: lot.quantity,
              unitCost: ingredient.unitCost,
              referenceType: "ProductionExecution",
              referenceId: execution.id,
              notes: `Raw material issued for ${batch.batchNumber}`,
              createdById: user.id
            }
          });
        }
      }

      const finishedInventory = await tx.inventoryItem.upsert({
        where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId: dto.finishedGoodsWarehouseId, productId: planItem.productId } },
        update: { deletedAt: null, quantityOnHand: { increment: dto.producedQuantityKg }, updatedById: user.id },
        create: {
          companyId: user.companyId,
          branchId: plan.branchId,
          warehouseId: dto.finishedGoodsWarehouseId,
          productionSiteId: plan.productionSiteId,
          productId: planItem.productId,
          uomId: product.uomId,
          quantityOnHand: dto.producedQuantityKg,
          createdById: user.id
        }
      });
      const stockBatch = await tx.stockBatch.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          warehouseId: dto.finishedGoodsWarehouseId,
          productionSiteId: plan.productionSiteId,
          productId: planItem.productId,
          inventoryItemId: finishedInventory.id,
          uomId: product.uomId,
          batchNumber,
          quantityReceived: dto.producedQuantityKg,
          quantityRemaining: dto.producedQuantityKg,
          unitCost,
          manufactureDate: new Date(),
          createdById: user.id
        }
      });
      await tx.finishedFeedStock.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          productionSiteId: plan.productionSiteId,
          warehouseId: dto.finishedGoodsWarehouseId,
          productionBatchId: batch.id,
          productId: planItem.productId,
          quantityKg: dto.producedQuantityKg,
          bag50KgCount: Math.floor(dto.producedQuantityKg / 50),
          unitCost
        }
      });
      await tx.stockMovement.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          productId: planItem.productId,
          inventoryItemId: finishedInventory.id,
          stockBatchId: stockBatch.id,
          toWarehouseId: dto.finishedGoodsWarehouseId,
          warehouseId: dto.finishedGoodsWarehouseId,
          productionSiteId: plan.productionSiteId,
          uomId: product.uomId,
          movementType: "PRODUCTION_OUTPUT",
          quantity: dto.producedQuantityKg,
          unitCost,
          referenceType: "ProductionExecution",
          referenceId: execution.id,
          notes: `Finished feed received from ${batch.batchNumber}`,
          createdById: user.id
        }
      });
      await tx.feedProductionCost.create({
        data: {
          companyId: user.companyId,
          branchId: plan.branchId,
          productionSiteId: plan.productionSiteId,
          productionBatchId: batch.id,
          rawMaterialCost,
          laborCost: dto.laborCost ?? 0,
          packagingCost: dto.packagingCost ?? 0,
          overheadCost: dto.overheadCost ?? 0,
          expectedSalesValue,
          createdById: user.id
        }
      });
      // Executing against the plan doesn't mean it's done — the order is
      // COMPLETED only once the planned quantity has actually been produced
      // (cumulative across every execution / batch), otherwise IN_PROGRESS.
      const producedQuantityKg = num(planItem.producedQuantityKg) + dto.producedQuantityKg;
      const planItemDone = producedQuantityKg >= num(planItem.plannedQuantityKg);
      await tx.feedProductionOrder.update({
        where: { id: order.id },
        data: { status: planItemDone ? "COMPLETED" : "IN_PROGRESS", updatedById: user.id }
      });
      // The execution record itself represents one completed production run.
      await tx.productionExecution.update({ where: { id: execution.id }, data: { status: "COMPLETED", feedProductionBatchId: batch.id, completedAt: new Date(), updatedById: user.id } });
      await tx.productionPlanItem.update({
        where: { id: planItem.id },
        data: {
          producedQuantityKg,
          status: planItemDone ? "COMPLETED" : "IN_PROGRESS",
          updatedById: user.id
        }
      });
      const remaining = await tx.productionPlanItem.count({ where: { companyId: user.companyId, productionPlanId: plan.id, deletedAt: null, status: { not: "COMPLETED" } } });
      // Fixed off-by-one: this used to be `remaining <= 1`, which marked the
      // whole plan COMPLETED as soon as only ONE item was still incomplete —
      // wrongly closing out a multi-item plan whose last item was still
      // in-progress. 0 incomplete items left is the actual completion point.
      await tx.productionPlan.update({ where: { id: plan.id }, data: { status: remaining === 0 ? "COMPLETED" : "IN_PROGRESS", updatedById: user.id } });
      return { execution, order, batch, costing: { rawMaterialCost, totalCost, unitCost } };
      }), { label: "MarketPlanningService.executeProduction" });
    } catch (err: unknown) {
      if (dto.idempotencyKey && (err as { code?: string })?.code === "P2002") {
        const existing = await this.findExecutionByIdempotencyKey(user.companyId, dto.idempotencyKey);
        if (existing) return { data: existing };
      }
      throw err;
    }
    await this.writeAudit(user, "CREATE", "ProductionExecution", result.execution.id, `Completed market-led feed production batch ${batchNumber}`, context, { branchId: plan.branchId, productionSiteId: plan.productionSiteId, warehouseId: dto.finishedGoodsWarehouseId });
    return { data: result };
  }

  private async findExecutionByIdempotencyKey(companyId: string, idempotencyKey: string) {
    const batch = await this.prisma.feedProductionBatch.findFirst({ where: { companyId, idempotencyKey, deletedAt: null } });
    if (!batch || !batch.productionExecutionId) return null;
    const [execution, order, cost] = await Promise.all([
      this.prisma.productionExecution.findFirst({ where: { id: batch.productionExecutionId, companyId } }),
      this.prisma.feedProductionOrder.findFirst({ where: { id: batch.productionOrderId, companyId } }),
      this.prisma.feedProductionCost.findFirst({ where: { companyId, productionBatchId: batch.id }, orderBy: { createdAt: "desc" } })
    ]);
    if (!execution || !order) return null;
    const rawMaterialCost = Number(cost?.rawMaterialCost ?? 0);
    const totalCost = rawMaterialCost + Number(cost?.laborCost ?? 0) + Number(cost?.packagingCost ?? 0) + Number(cost?.overheadCost ?? 0);
    const unitCost = totalCost / Math.max(Number(batch.producedQuantityKg), 1);
    return { execution, order, batch, costing: { rawMaterialCost, totalCost, unitCost } };
  }

  async targetVsActualReport(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    // M16: was unbounded — each target below also fans out into several more
    // queries in buildTargetVsActual, so an uncapped target list here was the
    // most expensive place for this endpoint to go unbounded.
    const targets = await this.prisma.marketTarget.findMany({ where: this.targetWhere(user, query), orderBy: { periodStart: "desc" }, take: 200 });
    const rows = [];
    for (const target of targets) {
      rows.push(await this.buildTargetVsActual(user, target.id));
    }
    return { data: rows };
  }

  async demandVsSalesReport(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    const report = await this.targetVsActualReport(user, query);
    return {
      data: report.data.map((row) => ({
        marketTargetId: row.marketTargetId,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        demandKg: row.targetKg,
        salesKg: row.actualSalesKg,
        demandGapKg: row.targetKg - row.actualSalesKg,
        salesAchievementPct: row.salesAchievementPct
      }))
    };
  }

  private async buildTargetVsActual(user: AuthenticatedUser, marketTargetId: string) {
    const target = await this.requireTarget(user, marketTargetId);
    const [targetItems, plans, mrps, recommendations, batches, sales] = await Promise.all([
      this.prisma.marketTargetItem.findMany({ where: { companyId: user.companyId, marketTargetId, deletedAt: null } }),
      this.prisma.productionPlan.findMany({ where: { companyId: user.companyId, marketTargetId, deletedAt: null } }),
      this.prisma.materialRequirementPlan.findMany({ where: { companyId: user.companyId, marketTargetId, deletedAt: null } }),
      this.prisma.procurementRecommendation.findMany({ where: { companyId: user.companyId, marketTargetId, deletedAt: null } }),
      this.prisma.feedProductionBatch.findMany({ where: { companyId: user.companyId, marketTargetId, deletedAt: null }, select: { producedQuantityKg: true } }),
      this.prisma.salesOrder.findMany({ where: { companyId: user.companyId, marketTargetId, deletedAt: null }, include: { items: true } })
    ]);
    const productIds = targetItems.map((item) => item.productId);
    const finishedInventory = productIds.length
      ? await this.prisma.inventoryItem.findMany({ where: { companyId: user.companyId, deletedAt: null, productId: { in: productIds } }, select: { quantityOnHand: true } })
      : [];
    const targetKg = targetItems.reduce((sum, item) => sum + num(item.targetQuantityKg), 0);
    const productionTargetKg = plans.reduce((sum, item) => sum + num(item.totalPlannedKg), 0);
    const requiredRawMaterialKg = mrps.reduce((sum, item) => sum + num(item.totalRequiredKg), 0);
    const procuredRawMaterialKg = recommendations.filter((row) => row.status === "CONVERTED_TO_PR").reduce((sum, item) => sum + num(item.recommendedQuantityKg), 0);
    const actualProducedKg = batches.reduce((sum, item) => sum + num(item.producedQuantityKg), 0);
    const finishedGoodsKg = finishedInventory.reduce((sum, item) => sum + num(item.quantityOnHand), 0);
    const actualSalesKg = sales.flatMap((order) => order.items).reduce((sum, item) => sum + num(item.quantity), 0);
    return {
      marketTargetId,
      productionPlanId: plans[0]?.id,
      branchId: target.branchId,
      periodStart: target.periodStart,
      periodEnd: target.periodEnd,
      targetKg,
      productionTargetKg,
      requiredRawMaterialKg,
      procuredRawMaterialKg,
      actualProducedKg,
      finishedGoodsKg,
      actualSalesKg,
      targetAchievementPct: pct(actualProducedKg, targetKg),
      salesAchievementPct: pct(actualSalesKg, targetKg)
    };
  }

  // H-BUG-2 (2026-08-13): FeedFormulaVersion.ingredientSnapshot exists
  // specifically to lock a formula's exact ratios at a point in time, but
  // nothing ever read it — both MRP and production execution always
  // re-read today's LIVE feedFormulaIngredient rows regardless of which
  // version a plan item says it's locked to. Editing a formula would
  // silently change the ratios for every plan already approved against an
  // older version. The snapshot only stores {sku, name, quantityKg,
  // unitCost} (no ingredientId — see feed-production.service.ts's
  // createVersion), so each entry is resolved back to a live Product by
  // SKU; a SKU that can no longer be matched (renamed/deleted since the
  // lock) fails loudly rather than silently dropping that raw material.
  // Returns null when no version is locked, meaning "use the live formula"
  // (the pre-existing, still-valid behavior for un-versioned targets).
  private async lockedFormulaIngredients(companyId: string, formulaId: string, formulaVersionId: string | null | undefined) {
    if (!formulaVersionId) return null;
    const version = await this.prisma.feedFormulaVersion.findFirst({ where: { id: formulaVersionId, companyId, formulaId } });
    if (!version) throw new NotFoundException("The locked feed formula version was not found.");
    const snapshot = version.ingredientSnapshot as unknown as Array<{ sku: string; name: string; quantityKg: number; unitCost: number }>;
    if (!snapshot.length) throw new BadRequestException(`Formula version ${version.versionNo} has no ingredients in its locked snapshot.`);
    const products = await this.prisma.product.findMany({ where: { companyId, sku: { in: snapshot.map((s) => s.sku) }, deletedAt: null } });
    const bySku = new Map(products.map((p) => [p.sku, p]));
    return snapshot.map((entry) => {
      const product = bySku.get(entry.sku);
      if (!product) throw new BadRequestException(`Formula version ${version.versionNo}'s ingredient "${entry.name}" (SKU ${entry.sku}) could not be matched to a current product — it may have been renamed or deleted since this version was locked.`);
      return { ingredientId: product.id, name: entry.name, sku: entry.sku, quantityKg: num(entry.quantityKg), unitCost: num(entry.unitCost) };
    });
  }

  // H-BUG-2 (2026-08-13): mirrors inventory.service.ts's assertAvailable —
  // stock actively reserved for something else (StockReservation,
  // status ACTIVE and not expired) was previously ignored entirely here,
  // so a material check could report "ready to produce" and an actual
  // production run could consume stock that was supposed to be held back
  // for a different purpose.
  private async availableQuantity(inventoryItemId: string, quantityOnHand: number) {
    const reservations = await this.prisma.stockReservation.findMany({
      where: { inventoryItemId, status: "ACTIVE", deletedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { quantity: true }
    });
    const reserved = reservations.reduce((sum, r) => sum + num(r.quantity), 0);
    return Math.max(quantityOnHand - reserved, 0);
  }

  private async calculateIngredientNeeds(companyId: string, planItems: Array<{ id: string; productId: string; formulaId: string | null; formulaVersionId: string | null; plannedQuantityKg: Prisma.Decimal }>) {
    const needs: IngredientNeed[] = [];
    for (const item of planItems) {
      const formula = await this.resolveFormula(companyId, item.productId, item.formulaId ?? undefined);
      const ratio = num(item.plannedQuantityKg) / Math.max(num(formula.targetBatchKg), 1);
      const locked = await this.lockedFormulaIngredients(companyId, formula.id, item.formulaVersionId);
      const ingredients =
        locked ??
        (await this.prisma.feedFormulaIngredient.findMany({ where: { companyId, formulaId: formula.id, deletedAt: null } })).map((i) => ({
          ingredientId: i.ingredientId,
          quantityKg: num(i.quantityKg),
          unitCost: num(i.unitCost)
        }));
      if (!ingredients.length) throw new BadRequestException(`Formula ${formula.code} has no ingredients.`);
      for (const ingredient of ingredients) {
        needs.push({
          productionPlanItemId: item.id,
          finishedProductId: item.productId,
          rawMaterialId: ingredient.ingredientId,
          formulaId: formula.id,
          formulaVersionId: item.formulaVersionId,
          requiredQuantityKg: ingredient.quantityKg * ratio,
          unitCost: ingredient.unitCost
        });
      }
    }
    return needs;
  }

  private async executionMaterialAvailability(companyId: string, formulaId: string, formulaVersionId: string | null | undefined, warehouseId: string, inputQuantityKg: number) {
    const formula = await this.prisma.feedFormula.findFirst({ where: { id: formulaId, companyId, deletedAt: null } });
    if (!formula) throw new NotFoundException("Feed formula was not found.");
    const ratio = inputQuantityKg / Math.max(num(formula.targetBatchKg), 1);
    const locked = await this.lockedFormulaIngredients(companyId, formula.id, formulaVersionId);
    const ingredients =
      locked ??
      (
        await this.prisma.feedFormulaIngredient.findMany({
          where: { companyId, formulaId, deletedAt: null },
          include: { ingredient: { select: { name: true, sku: true } } },
          orderBy: { sortOrder: "asc" }
        })
      ).map((i) => ({ ingredientId: i.ingredientId, name: i.ingredient.name, sku: i.ingredient.sku, quantityKg: num(i.quantityKg), unitCost: num(i.unitCost) }));
    const result = [];
    for (const ingredient of ingredients) {
      const quantityKg = ingredient.quantityKg * ratio;
      const inventory = await this.prisma.inventoryItem.findUnique({
        where: { companyId_warehouseId_productId: { companyId, warehouseId, productId: ingredient.ingredientId } }
      });
      const availableKg = inventory ? await this.availableQuantity(inventory.id, num(inventory.quantityOnHand)) : 0;
      result.push({
        ingredientId: ingredient.ingredientId,
        productName: ingredient.name,
        sku: ingredient.sku,
        quantityKg,
        unitCost: ingredient.unitCost,
        availableKg,
        shortageKg: Math.max(quantityKg - availableKg, 0)
      });
    }
    return result;
  }

  private async inventoryAvailability(companyId: string, warehouseId: string, productIds: string[]) {
    const rows = await this.prisma.inventoryItem.findMany({
      where: { companyId, warehouseId, productId: { in: [...new Set(productIds)] }, deletedAt: null },
      select: { id: true, productId: true, quantityOnHand: true }
    });
    const map = new Map<string, { quantityOnHand: number }>();
    for (const row of rows) {
      // Field is still named quantityOnHand for the caller's sake, but the
      // value is now net of active reservations — see availableQuantity.
      map.set(row.productId, { quantityOnHand: await this.availableQuantity(row.id, num(row.quantityOnHand)) });
    }
    return map;
  }

  // Previously this only checked quantityOnHand > 0 (present at all), not
  // sufficient for the amount actually needed — and the caller's separate,
  // unguarded `update` decrement ran outside any floor check. Two concurrent
  // executions against the same warehouse/ingredient could each pass the
  // pre-flight shortage check individually and both decrement, driving stock
  // negative. Now does a single atomic guarded decrement (matching
  // consumeFifoTx's pattern elsewhere) so insufficient-or-since-consumed
  // stock is caught at the exact moment of the write, not before it.
  //
  // H-BUG-2 (2026-08-12): the aggregate decrement above only protects
  // against overselling — it says nothing about WHICH physical lot the
  // stock came from. This is a second, independent production-execution
  // path from feed-production.service.ts's own createBatch (that one
  // already does per-lot FIFO consumption correctly); this one didn't, so
  // a raw-material lot Quality had quarantined could still be consumed
  // here as if it were clean, and the lot's own quantityRemaining was
  // never touched — permanently drifting from quantityOnHand. Mirrors
  // feed-production.service.ts's createBatch FIFO loop exactly.
  private async consumeInventoryTx(tx: Tx, companyId: string, warehouseId: string, productId: string, quantity: number, updatedById: string, productName?: string) {
    const label = productName ?? productId;

    // Lock order (DB stability audit, 2026-08-16): StockBatch lots first,
    // then InventoryItem — matches inventory.service.ts's own consumeFifoTx,
    // the canonical FIFO consumer, closing a cross-module deadlock risk from
    // the previous (opposite) order.
    let remaining = quantity;
    const drawnLots: Array<{ stockBatchId: string; quantity: number }> = [];
    const stockBatches = await tx.stockBatch.findMany({
      where: { companyId, warehouseId, productId, quantityRemaining: { gt: 0 }, status: "AVAILABLE", deletedAt: null },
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
        throw new BadRequestException(`Stock batch for "${label}" was consumed concurrently. Please retry.`);
      }
      drawnLots.push({ stockBatchId: sb.id, quantity: consumed });
      remaining -= consumed;
    }
    if (remaining > 0) {
      throw new BadRequestException(`Stock batches on hand for "${label}" cover only ${(quantity - remaining).toFixed(2)}kg of the required ${quantity}kg — inventory and lot records are out of sync, or the remaining stock is quarantined. Please investigate before retrying.`);
    }

    const result = await tx.inventoryItem.updateMany({
      where: { companyId, warehouseId, productId, quantityOnHand: { gte: quantity } },
      data: { quantityOnHand: { decrement: quantity }, updatedById }
    });
    if (result.count === 0) {
      throw new BadRequestException("Inventory item is missing or does not have enough stock for this production execution.");
    }

    // Safe to read separately now — the guarded decrement above already
    // succeeded atomically; this just fetches identifying fields (id/uomId
    // don't change) for the stock-movement record.
    const inventory = await tx.inventoryItem.findFirstOrThrow({
      where: { companyId, warehouseId, productId },
      select: { id: true, uomId: true }
    });
    // drawnLots: which lots were drawn from, so a batch delete can return the
    // quantity to exactly those lots (see FeedProductionService.reverseBatchTx).
    return { ...inventory, drawnLots };
  }

  private canManageTargets(user: AuthenticatedUser): boolean {
    return user.hasGlobalAccess || user.permissions.includes(PERMISSIONS.MARKET_PLANNING_MANAGE);
  }

  // A submit-only marketer may submit/edit/delete their OWN targets, never
  // someone else's — a manager (market-planning.manage) can act on any
  // target already reachable via requireTarget's branch/site scoping.
  async listExecutions(user: AuthenticatedUser, query: MarketPlanningQueryDto) {
    const rows = await this.prisma.productionExecution.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        ...(query.branchId ? { branchId: query.branchId } : {}),
        ...(!user.hasGlobalAccess && user.branchIds.length > 0 ? { branchId: { in: user.branchIds } } : {})
      },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    const batchIds = rows.map((row) => row.feedProductionBatchId).filter((id): id is string => !!id);
    const [products, plans, batches] = await Promise.all([
      this.productMap(user.companyId, rows.map((row) => row.productId)),
      this.prisma.productionPlan.findMany({ where: { companyId: user.companyId, id: { in: rows.map((row) => row.productionPlanId) } }, select: { id: true, planNumber: true } }),
      batchIds.length ? this.prisma.feedProductionBatch.findMany({ where: { companyId: user.companyId, id: { in: batchIds } }, select: { id: true, batchNumber: true } }) : Promise.resolve([])
    ]);
    const planById = new Map(plans.map((plan) => [plan.id, plan.planNumber]));
    const batchById = new Map(batches.map((batch) => [batch.id, batch.batchNumber]));
    return {
      data: rows.map((row) => ({
        ...row,
        product: products.get(row.productId),
        planNumber: planById.get(row.productionPlanId) ?? null,
        batchNumber: row.feedProductionBatchId ? batchById.get(row.feedProductionBatchId) ?? null : null
      }))
    };
  }

  // Undoes one posted execution: its batch is reversed exactly as a Feed
  // Mill batch delete would (raw materials back to their lots, finished feed
  // out, plan progress rolled back) and the Feed Mill order drops back to
  // APPROVED / IN_PROGRESS so the run can be posted again.
  async deleteExecution(user: AuthenticatedUser, id: string, context: RequestContext) {
    const execution = await this.prisma.productionExecution.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!execution) throw new NotFoundException("Production execution was not found.");
    this.assertBranchAccess(user, execution.branchId);
    const batch = execution.feedProductionBatchId
      ? await this.prisma.feedProductionBatch.findFirst({ where: { id: execution.feedProductionBatchId, companyId: user.companyId, deletedAt: null } })
      : null;
    if (batch) {
      this.assertCanReverseProduction(user);
      await assertFeedBatchReversible(this.prisma, user.companyId, batch);
    }
    await withDbRetry(() => this.prisma.$transaction(async (tx) => {
      if (batch) {
        await tx.$queryRaw`SELECT id FROM FeedProductionOrder WHERE id = ${batch.productionOrderId} FOR UPDATE`;
        await reverseFeedBatchTx(tx, user, batch.id);
        await refreshFeedOrderStatusTx(tx, user, batch.productionOrderId);
      }
      await tx.productionExecution.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date(), updatedById: user.id } });
    }), { label: "MarketPlanningService.deleteExecution" });
    await this.writeAudit(user, "DELETE", "ProductionExecution", id, batch ? `Deleted production execution — batch ${batch.batchNumber} reversed (raw materials returned, finished feed removed)` : "Deleted production execution", context, { branchId: execution.branchId });
    return { success: true };
  }

  // Undoing production moves stock both ways — same permissions as posting it.
  private assertCanReverseProduction(user: AuthenticatedUser) {
    if (user.hasGlobalAccess) return;
    if (!user.permissions.includes(PERMISSIONS.FEED_MANAGE) || !user.permissions.includes(PERMISSIONS.INVENTORY_MANAGE)) {
      throw new ForbiddenException("Production has already been posted against this — reversing it needs Feed Mill and Inventory manage permissions.");
    }
  }

  // Everything a production-plan delete will touch, checked up front so a
  // refusal names the reason before anything changes. Purchase requests are
  // never cancelled from here: a supplier may already be involved, so an
  // open one blocks the delete and has to be cancelled in Procurement first.
  private async planCascadePrecheck(user: AuthenticatedUser, planIds: string[], marketTargetId?: string) {
    const [mrps, orders] = await Promise.all([
      planIds.length ? this.prisma.materialRequirementPlan.findMany({ where: { companyId: user.companyId, productionPlanId: { in: planIds }, deletedAt: null }, select: { id: true } }) : Promise.resolve([]),
      planIds.length ? this.prisma.feedProductionOrder.findMany({ where: { companyId: user.companyId, productionPlanId: { in: planIds }, deletedAt: null }, select: { id: true } }) : Promise.resolve([])
    ]);
    const mrpIds = mrps.map((mrp) => mrp.id);
    const recommendations = mrpIds.length
      ? await this.prisma.procurementRecommendation.findMany({ where: { companyId: user.companyId, materialRequirementPlanId: { in: mrpIds }, deletedAt: null }, select: { id: true, purchaseRequestId: true } })
      : [];
    await this.assertNoOpenPurchaseRequests(user.companyId, { mrpIds, recommendations, marketTargetId });
    const orderIds = orders.map((order) => order.id);
    const postedBatches = orderIds.length
      ? await this.prisma.feedProductionBatch.count({ where: { companyId: user.companyId, productionOrderId: { in: orderIds }, deletedAt: null } })
      : 0;
    if (postedBatches > 0) {
      this.assertCanReverseProduction(user);
      await assertFeedOrdersReversible(this.prisma, user.companyId, orderIds);
    }
    return { planIds, mrpIds, orderIds, recommendationCount: recommendations.length };
  }

  private async assertNoOpenPurchaseRequests(companyId: string, scope: { mrpIds: string[]; recommendations: Array<{ id: string; purchaseRequestId: string | null }>; marketTargetId?: string }) {
    const recommendationIds = scope.recommendations.map((rec) => rec.id);
    const linkedPrIds = scope.recommendations.map((rec) => rec.purchaseRequestId).filter((id): id is string => !!id);
    const or: Prisma.PurchaseRequestWhereInput[] = [];
    if (scope.mrpIds.length) or.push({ materialRequirementPlanId: { in: scope.mrpIds } });
    if (recommendationIds.length) or.push({ procurementRecommendationId: { in: recommendationIds } });
    if (linkedPrIds.length) or.push({ id: { in: linkedPrIds } });
    if (scope.marketTargetId) or.push({ marketTargetId: scope.marketTargetId });
    if (!or.length) return;
    const open = await this.prisma.purchaseRequest.findMany({
      where: { companyId, deletedAt: null, status: { notIn: ["CANCELLED", "REJECTED"] }, OR: or },
      select: { reference: true, status: true }
    });
    if (open.length) {
      const list = open.map((pr) => `${pr.reference} (${pr.status.toLowerCase().replace(/_/g, " ")})`).join(", ");
      throw new BadRequestException(`Can't delete — purchase request(s) ${list} were raised from this plan's material shortages. Cancel them in Procurement first, then try again.`);
    }
  }

  // One transaction: reverse and remove the Feed Mill orders (and every
  // batch posted on them), then soft-delete executions, recommendations,
  // MRP runs and the plans themselves. Returns how many batches were reversed.
  private async deletePlansTx(tx: Prisma.TransactionClient, user: AuthenticatedUser, cascade: { planIds: string[]; mrpIds: string[]; orderIds: string[] }) {
    const now = new Date();
    let reversed = 0;
    for (const orderId of cascade.orderIds) reversed += await deleteFeedOrderTx(tx, user, orderId);
    if (cascade.planIds.length) {
      await tx.productionExecution.updateMany({ where: { companyId: user.companyId, productionPlanId: { in: cascade.planIds }, deletedAt: null }, data: { deletedAt: now, updatedById: user.id } });
    }
    if (cascade.mrpIds.length) {
      await tx.procurementRecommendation.updateMany({ where: { companyId: user.companyId, materialRequirementPlanId: { in: cascade.mrpIds }, deletedAt: null }, data: { deletedAt: now, updatedById: user.id } });
      await tx.materialRequirementItem.updateMany({ where: { companyId: user.companyId, materialRequirementPlanId: { in: cascade.mrpIds }, deletedAt: null }, data: { deletedAt: now } });
      await tx.materialRequirementPlan.updateMany({ where: { companyId: user.companyId, id: { in: cascade.mrpIds } }, data: { deletedAt: now, updatedById: user.id } });
    }
    if (cascade.planIds.length) {
      await tx.productionPlanItem.updateMany({ where: { companyId: user.companyId, productionPlanId: { in: cascade.planIds }, deletedAt: null }, data: { deletedAt: now, updatedById: user.id } });
      await tx.productionPlan.updateMany({ where: { companyId: user.companyId, id: { in: cascade.planIds } }, data: { deletedAt: now, updatedById: user.id } });
    }
    return reversed;
  }

  private cascadeSummary(cascade: { planIds: string[]; mrpIds: string[]; orderIds: string[]; recommendationCount: number }, reversedBatches: number) {
    const parts = [
      cascade.planIds.length ? `${cascade.planIds.length} production plan(s)` : "",
      cascade.orderIds.length ? `${cascade.orderIds.length} Feed Mill order(s)` : "",
      cascade.mrpIds.length ? `${cascade.mrpIds.length} MRP run(s)` : "",
      cascade.recommendationCount ? `${cascade.recommendationCount} recommendation(s)` : ""
    ].filter(Boolean);
    const removed = parts.length ? ` — also removed ${parts.join(", ")}` : "";
    return `${removed}${reversedBatches ? `; reversed ${reversedBatches} posted batch(es)` : ""}`;
  }

  private assertOwnTargetOrManage(user: AuthenticatedUser, target: { createdById: string | null }) {
    if (this.canManageTargets(user)) return;
    if (target.createdById !== user.id) {
      throw new ForbiddenException("You can only act on a market target you created yourself.");
    }
  }

  // A submit-only user (market-planning.submit but not .manage) may only ever
  // create a target for a Market they're actually assigned to — resolved from
  // Market.assignedUserId, never trusted off whatever marketId the client
  // sent. A manager may optionally tie a target to any market in the company,
  // or none at all (a market-wide/production plan with no single owner).
  private async resolveMarketForCreate(user: AuthenticatedUser, requestedMarketId?: string) {
    if (this.canManageTargets(user)) {
      if (!requestedMarketId) return null;
      const market = await this.prisma.market.findFirst({ where: { id: requestedMarketId, companyId: user.companyId, deletedAt: null } });
      if (!market) throw new NotFoundException("Market was not found.");
      return market;
    }

    const myMarkets = await this.prisma.market.findMany({
      where: { companyId: user.companyId, assignedUserId: user.id, isActive: true, deletedAt: null }
    });
    if (!myMarkets.length) {
      throw new ForbiddenException("You are not assigned to any market yet — ask a Marketing/Sales Manager to assign you one before creating a plan.");
    }
    if (requestedMarketId) {
      const match = myMarkets.find((m) => m.id === requestedMarketId);
      if (!match) throw new ForbiddenException("You can only create a plan for a market assigned to you.");
      return match;
    }
    if (myMarkets.length > 1) {
      throw new BadRequestException(`You're assigned to ${myMarkets.length} markets — specify which one (marketId) this plan is for.`);
    }
    return myMarkets[0];
  }

  private async requireTarget(user: AuthenticatedUser, id: string) {
    const target = await this.prisma.marketTarget.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!target) throw new NotFoundException("Market target was not found.");
    if (target.branchId) this.assertBranchAccess(user, target.branchId);
    if (target.productionSiteId) this.assertProductionSiteAccess(user, target.productionSiteId);
    return target;
  }

  private async requireProductionPlan(user: AuthenticatedUser, id: string) {
    const plan = await this.prisma.productionPlan.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!plan) throw new NotFoundException("Production plan was not found.");
    this.assertBranchAccess(user, plan.branchId);
    this.assertProductionSiteAccess(user, plan.productionSiteId);
    this.assertWarehouseAccess(user, plan.centralWarehouseId);
    return plan;
  }

  private async requireMrp(user: AuthenticatedUser, id: string) {
    const mrp = await this.prisma.materialRequirementPlan.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!mrp) throw new NotFoundException("Material requirement plan was not found.");
    this.assertBranchAccess(user, mrp.branchId);
    this.assertWarehouseAccess(user, mrp.centralWarehouseId);
    return mrp;
  }

  private async requireProductionSite(user: AuthenticatedUser, id: string) {
    const site = await this.prisma.productionSite.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!site) throw new NotFoundException("Production site was not found.");
    this.assertProductionSiteAccess(user, id);
    return site;
  }

  private async requireWarehouse(user: AuthenticatedUser, id: string) {
    const warehouse = await this.prisma.warehouse.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!warehouse) throw new NotFoundException("Warehouse was not found.");
    this.assertWarehouseAccess(user, id);
    return warehouse;
  }

  private async getProduct(companyId: string, productId: string) {
    const product = await this.prisma.product.findFirst({ where: { id: productId, companyId, deletedAt: null }, select: { id: true, sku: true, name: true, uomId: true, branchId: true } });
    if (!product) throw new NotFoundException("Product was not found.");
    return product;
  }

  // The active price-list value for a product, in company currency, for a
  // given quantity — branch-specific entries win over company-wide ones.
  // Mirrors FeedProductionService.priceListValue so a market-led batch and a
  // shop-floor batch value their output the same way.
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

  private async productMap(companyId: string, productIds: string[]) {
    const ids = [...new Set(productIds.filter(Boolean))];
    if (!ids.length) return new Map();
    const products = await this.prisma.product.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, sku: true, name: true } });
    return new Map(products.map((product) => [product.id, product]));
  }

  // M-BUG (2026-08-13): the ACTIVE-only status check only ever applied when
  // the system auto-picked a formula (the finishedProductId branch below) —
  // when a specific formulaId was already attached to a plan item (the
  // normal case, once a target has been created), its status was never
  // re-checked, so a discontinued or still-draft formula could still be
  // used for real production just by referencing its id directly.
  private async resolveFormula(companyId: string, productId: string, formulaId?: string) {
    const formula = await this.prisma.feedFormula.findFirst({
      where: { companyId, deletedAt: null, status: "ACTIVE", ...(formulaId ? { id: formulaId } : { finishedProductId: productId }) },
      // A product can have several formulas (local vs HiPro soya) — with
      // none named, use the one marked default.
      orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }]
    });
    if (!formula) throw new BadRequestException("An active feed formula is required for each market target product.");
    return formula;
  }

  private async getFormulaForExecution(companyId: string, formulaId?: string) {
    if (!formulaId) throw new BadRequestException("Production plan item is missing a feed formula.");
    const formula = await this.prisma.feedFormula.findFirst({ where: { id: formulaId, companyId, deletedAt: null, status: "ACTIVE" } });
    if (!formula) throw new NotFoundException("Feed formula was not found, or is no longer active.");
    return formula;
  }

  private async activeFormulaVersion(companyId: string, formulaId: string) {
    return this.prisma.feedFormulaVersion.findFirst({ where: { companyId, formulaId, status: "ACTIVE" }, orderBy: { versionNo: "desc" } });
  }

  private async getFormulaVersion(companyId: string, formulaVersionId: string, formulaId: string) {
    const version = await this.prisma.feedFormulaVersion.findFirst({ where: { id: formulaVersionId, companyId, formulaId } });
    if (!version) throw new NotFoundException("Feed formula version was not found.");
    return version;
  }

  private targetWhere(user: AuthenticatedUser, query: MarketPlanningQueryDto): Prisma.MarketTargetWhereInput {
    return {
      companyId: user.companyId,
      deletedAt: null,
      ...(query.period ? { period: query.period } : {}),
      ...(query.status ? { status: validateEnumFilter(query.status, Object.values(MarketPlanningStatus)) as never } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.productionSiteId ? { productionSiteId: query.productionSiteId } : {}),
      ...(query.marketId ? { marketId: query.marketId } : {}),
      ...(query.startDate || query.endDate ? { periodStart: { ...(query.startDate ? { gte: new Date(query.startDate) } : {}), ...(query.endDate ? { lte: new Date(query.endDate) } : {}) } } : {}),
      ...(user.hasGlobalAccess || (user.branchIds.length === 0 && user.productionSiteIds.length === 0) ? {} : { OR: [{ branchId: null }, ...(user.branchIds.length ? [{ branchId: { in: user.branchIds } }] : []), ...(user.productionSiteIds.length ? [{ productionSiteId: { in: user.productionSiteIds } }] : [])] }),
      // Marketer onboarding (2026-09-14): a submit-only user (no
      // market-planning.manage) only ever sees their own targets — this is
      // what makes the flat target list double as "My Plans" for a marketer
      // and the full company view for a manager, with no separate endpoint.
      ...(this.canManageTargets(user) ? {} : { createdById: user.id })
    };
  }

  private productionPlanWhere(user: AuthenticatedUser, query: MarketPlanningQueryDto): Prisma.ProductionPlanWhereInput {
    const accessFilter: Prisma.ProductionPlanWhereInput = user.hasGlobalAccess
      ? {}
      : {
          OR: [
            ...(user.branchIds.length ? [{ branchId: { in: user.branchIds } }] : []),
            ...(user.productionSiteIds.length ? [{ productionSiteId: { in: user.productionSiteIds } }] : []),
            ...(user.warehouseIds.length ? [{ centralWarehouseId: { in: user.warehouseIds } }] : []),
            // If the user has no access entries at all, OR [] would be vacuously true.
            // Force a never-match so they see no plans rather than all plans.
            ...(!user.branchIds.length && !user.productionSiteIds.length && !user.warehouseIds.length ? [{ id: "__no_access__" }] : []),
          ],
        };
    return {
      companyId: user.companyId,
      deletedAt: null,
      ...(query.status ? { status: validateEnumFilter(query.status, Object.values(ProductionPlanStatus)) as never } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.productionSiteId ? { productionSiteId: query.productionSiteId } : {}),
      ...(query.warehouseId ? { centralWarehouseId: query.warehouseId } : {}),
      ...accessFilter,
    };
  }

  private mrpWhere(user: AuthenticatedUser, query: MarketPlanningQueryDto): Prisma.MaterialRequirementPlanWhereInput {
    const accessFilter: Prisma.MaterialRequirementPlanWhereInput = user.hasGlobalAccess
      ? {}
      : {
          OR: [
            ...(user.branchIds.length ? [{ branchId: { in: user.branchIds } }] : []),
            ...(user.warehouseIds.length ? [{ centralWarehouseId: { in: user.warehouseIds } }] : []),
            ...(!user.branchIds.length && !user.warehouseIds.length ? [{ id: "__no_access__" }] : []),
          ],
        };
    return {
      companyId: user.companyId,
      deletedAt: null,
      ...(query.status ? { status: validateEnumFilter(query.status, Object.values(MaterialRequirementPlanStatus)) as never } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.warehouseId ? { centralWarehouseId: query.warehouseId } : {}),
      ...accessFilter,
    };
  }

  private recommendationWhere(user: AuthenticatedUser, query: MarketPlanningQueryDto): Prisma.ProcurementRecommendationWhereInput {
    return {
      companyId: user.companyId,
      deletedAt: null,
      ...(query.status ? { status: validateEnumFilter(query.status, Object.values(ProcurementRecommendationStatus)) as never } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(user.hasGlobalAccess ? {} : user.branchIds.length ? { branchId: { in: user.branchIds } } : { id: "__no_access__" }),
    };
  }

  // (2026-08-26) Missing the "empty array means unrestricted" check used
  // elsewhere in this codebase — a user with no explicit branch/production
  // site/warehouse restrictions (the normal, common case) was blocked from
  // every scoped write, since an empty array can never .includes() anything.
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

  private assertWarehouseAccess(user: AuthenticatedUser, warehouseId: string) {
    if (!user.hasGlobalAccess && user.warehouseIds.length > 0 && !user.warehouseIds.includes(warehouseId)) {
      throw new ForbiddenException("You do not have access to this warehouse.");
    }
  }

  private async writeAudit(user: AuthenticatedUser, action: any, entityType: string, entityId: string, message: string, context: RequestContext, scope: { branchId?: string; warehouseId?: string; productionSiteId?: string }) {
    await this.audit.write({
      companyId: user.companyId,
      branchId: scope.branchId,
      warehouseId: scope.warehouseId,
      productionSiteId: scope.productionSiteId,
      actorUserId: user.id,
      action,
      entityType,
      entityId,
      summary: message,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });
  }
}

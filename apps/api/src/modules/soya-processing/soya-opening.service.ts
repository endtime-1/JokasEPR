import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

export type SoyaKind = "BEANS" | "OIL" | "CAKE";

/** Same rule the screens use: beans = "bean", oil = "oil" (not raw oil), cake = every other soya product except bought-in Hipro. */
export function soyaKindOf(p: { name?: string | null; sku?: string | null }): SoyaKind | null {
  const text = `${p.name ?? ""} ${p.sku ?? ""}`;
  if (!/soy/i.test(text)) return null;
  if (/hi-?pro/i.test(text)) return null;
  if (/bean/i.test(text)) return "BEANS";
  if (/oil/i.test(text)) return /raw/i.test(text) ? null : "OIL";
  return "CAKE";
}

const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

export class OpeningLineDto {
  @IsUUID() warehouseId!: string;
  @IsUUID() productId!: string;
  // What was really counted on the floor. 0 is allowed: close the old stock and open nothing.
  @IsNumber() @Min(0) @Max(100_000_000) countedQty!: number;
  // Cost per kg (beans) or per litre/kg (oil, cake). Blank keeps the average cost of the stock being closed.
  @IsOptional() @IsNumber() @Min(0) unitCost?: number;
}

export class CloseAndOpenSoyaDto {
  @IsDateString() openingDate!: string;
  @IsUUID() productionSiteId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => OpeningLineDto) lines!: OpeningLineDto[];
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  // The owner must tick this: it clears the old soya stock levels.
  @IsBoolean() confirm!: boolean;
}

/**
 * Closing the soya books without deleting anything. Every old delivery, batch, sale and movement stays exactly as it is.
 * For each soya store line the old stock is taken to zero with a visible "closing" movement, then the counted quantity is
 * opened as one fresh opening lot (and, for beans, one opening delivery so the bean pool and the reports can see it).
 */
@Injectable()
export class SoyaOpeningService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Every soya line that holds stock now, or did, so the owner can count against it. */
  async preview(user: AuthenticatedUser) {
    const items = await this.prisma.inventoryItem.findMany({
      where: { companyId: user.companyId, deletedAt: null, product: { OR: [{ name: { contains: "soy" } }, { sku: { contains: "soy" } }] } },
      select: { warehouseId: true, productId: true, quantityOnHand: true, warehouse: { select: { name: true } }, product: { select: { name: true, sku: true } } }
    });
    const rows: { warehouseId: string; warehouse: string; productId: string; product: string; kind: SoyaKind; systemQty: number; averageCost: number }[] = [];
    for (const it of items) {
      const kind = soyaKindOf(it.product);
      if (!kind) continue;
      const qty = Number(it.quantityOnHand);
      const lots = await this.prisma.stockBatch.findMany({ where: { companyId: user.companyId, warehouseId: it.warehouseId, productId: it.productId, quantityRemaining: { gt: 0 }, deletedAt: null }, select: { quantityRemaining: true, unitCost: true } });
      const kg = lots.reduce((n, l) => n + Number(l.quantityRemaining), 0);
      const avg = kg > 0 ? lots.reduce((n, l) => n + Number(l.quantityRemaining) * Number(l.unitCost), 0) / kg : 0;
      rows.push({ warehouseId: it.warehouseId, warehouse: it.warehouse.name, productId: it.productId, product: it.product.name, kind, systemQty: r4(qty), averageCost: Math.round(avg * 10_000) / 10_000 });
    }
    rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.warehouse.localeCompare(b.warehouse));
    const setting = await this.prisma.systemSetting.findFirst({ where: { companyId: user.companyId, key: "soya.opening", deletedAt: null }, select: { value: true } });
    return { data: { rows, lastOpening: setting?.value ?? null } };
  }

  async closeAndOpen(user: AuthenticatedUser, dto: CloseAndOpenSoyaDto, context: { ipAddress?: string; userAgent?: string }) {
    if (!dto.confirm) throw new BadRequestException("Tick the confirmation first: this clears the old soya stock levels (the history stays).");
    if (!user.hasGlobalAccess && user.productionSiteIds && user.productionSiteIds.length > 0 && !user.productionSiteIds.includes(dto.productionSiteId)) throw new ForbiddenException("You do not have access to that production site.");
    const site = await this.prisma.productionSite.findFirst({ where: { id: dto.productionSiteId, companyId: user.companyId, deletedAt: null } });
    if (!site) throw new NotFoundException("Production site was not found.");
    const when = new Date(dto.openingDate);
    const stamp = dto.openingDate.slice(0, 10).replace(/-/g, "");

    const seen = new Set<string>();
    for (const l of dto.lines) {
      const k = `${l.warehouseId}:${l.productId}`;
      if (seen.has(k)) throw new BadRequestException("The same store and product appears twice in the counts.");
      seen.add(k);
      if (!user.hasGlobalAccess && user.warehouseIds.length > 0 && !user.warehouseIds.includes(l.warehouseId)) throw new ForbiddenException("You do not have access to one of those warehouses.");
    }
    const products = await this.prisma.product.findMany({ where: { companyId: user.companyId, id: { in: dto.lines.map((l) => l.productId) }, deletedAt: null }, select: { id: true, name: true, sku: true, uomId: true } });
    const warehouses = await this.prisma.warehouse.findMany({ where: { companyId: user.companyId, id: { in: dto.lines.map((l) => l.warehouseId) }, deletedAt: null }, select: { id: true, name: true } });
    for (const l of dto.lines) {
      const p = products.find((x) => x.id === l.productId);
      if (!p) throw new NotFoundException("A counted product was not found.");
      if (!soyaKindOf(p)) throw new BadRequestException(`${p.name} is not a soya bean, oil or cake product.`);
      if (!warehouses.some((w) => w.id === l.warehouseId)) throw new NotFoundException("A counted warehouse was not found.");
    }
    // One opening per day per line: the opening lot number carries the date.
    const lotNumbers = dto.lines.map((l) => `OPEN-${stamp}-${l.productId.slice(0, 4).toUpperCase()}-${l.warehouseId.slice(0, 4).toUpperCase()}`);
    const clash = await this.prisma.stockBatch.findFirst({ where: { companyId: user.companyId, batchNumber: { in: lotNumbers }, productId: { in: dto.lines.map((l) => l.productId) } } });
    if (clash) throw new ConflictException(`Soya stock was already opened on ${dto.openingDate.slice(0, 10)} for one of these lines. Pick another date, or check the opening that was done.`);

    const summary: { product: string; warehouse: string; kind: SoyaKind; closedQty: number; openedQty: number }[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const [i, l] of dto.lines.entries()) {
        const product = products.find((p) => p.id === l.productId)!;
        const kind = soyaKindOf(product)!;
        const warehouse = warehouses.find((w) => w.id === l.warehouseId)!;
        const inv = await tx.inventoryItem.findFirst({ where: { companyId: user.companyId, warehouseId: l.warehouseId, productId: l.productId } });
        const old = inv ? Number(inv.quantityOnHand) : 0;

        // Average cost of what is being closed (for lines where the owner did not give a cost).
        const lots = await tx.stockBatch.findMany({ where: { companyId: user.companyId, warehouseId: l.warehouseId, productId: l.productId, quantityRemaining: { gt: 0 }, deletedAt: null } });
        const lotKg = lots.reduce((n, x) => n + Number(x.quantityRemaining), 0);
        const avgCost = lotKg > 0 ? lots.reduce((n, x) => n + Number(x.quantityRemaining) * Number(x.unitCost), 0) / lotKg : 0;
        const cost = l.unitCost ?? avgCost;

        // 1. Close: every old lot is set to nothing remaining (the rows and what they received stay), then the stock level goes to 0.
        if (lots.length) await tx.stockBatch.updateMany({ where: { id: { in: lots.map((x) => x.id) } }, data: { quantityRemaining: 0, status: "CONSUMED" } });
        if (inv && old !== 0) {
          await tx.inventoryItem.update({ where: { id: inv.id }, data: { quantityOnHand: 0, updatedById: user.id } });
          await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: site.branchId, productId: l.productId, inventoryItemId: inv.id, ...(old > 0 ? { fromWarehouseId: l.warehouseId } : { toWarehouseId: l.warehouseId }), warehouseId: l.warehouseId, productionSiteId: site.id, uomId: product.uomId, movementType: old > 0 ? "ADJUSTMENT_OUT" : "ADJUSTMENT_IN", quantity: Math.abs(old), unitCost: avgCost, referenceType: "SoyaOpening", referenceId: `${stamp}-${i}`, notes: `Soya books closed on ${dto.openingDate.slice(0, 10)}: old stock cleared, history kept`, createdById: user.id } });
        }

        // 2. Open: the counted quantity becomes one fresh lot.
        if (l.countedQty > 0) {
          const inventory = await tx.inventoryItem.upsert({
            where: { companyId_warehouseId_productId: { companyId: user.companyId, warehouseId: l.warehouseId, productId: l.productId } },
            update: { deletedAt: null, quantityOnHand: l.countedQty, updatedById: user.id },
            create: { companyId: user.companyId, branchId: site.branchId, warehouseId: l.warehouseId, productionSiteId: site.id, productId: l.productId, uomId: product.uomId, quantityOnHand: l.countedQty, createdById: user.id }
          });
          const lotNumber = lotNumbers[i];
          await tx.stockBatch.create({ data: { companyId: user.companyId, branchId: site.branchId, warehouseId: l.warehouseId, productionSiteId: site.id, productId: l.productId, inventoryItemId: inventory.id, uomId: product.uomId, batchNumber: lotNumber, quantityReceived: l.countedQty, quantityRemaining: l.countedQty, unitCost: cost, createdById: user.id } });
          let referenceType = "SoyaOpening";
          let referenceId = `${stamp}-${i}`;
          if (kind === "BEANS") {
            // The opening beans are a delivery of their own, so the pool, the delivery list and the reports all see them.
            const intake = await tx.soyaBeanIntake.create({ data: { companyId: user.companyId, branchId: site.branchId, productionSiteId: site.id, warehouseId: l.warehouseId, productId: l.productId, receiptNumber: lotNumber, supplierName: "Opening stock", quantityKg: l.countedQty, unitCost: cost, totalCost: l.countedQty * cost, qualityStatus: "ACCEPTED", receivedAt: when, notes: dto.note ?? "Counted when the soya books were closed", createdById: user.id } });
            referenceType = "SoyaBeanIntake";
            referenceId = intake.id;
          }
          await tx.stockMovement.create({ data: { companyId: user.companyId, branchId: site.branchId, productId: l.productId, inventoryItemId: inventory.id, toWarehouseId: l.warehouseId, warehouseId: l.warehouseId, productionSiteId: site.id, uomId: product.uomId, movementType: "OPENING_BALANCE", quantity: l.countedQty, unitCost: cost, referenceType, referenceId, notes: `Soya opening stock on ${dto.openingDate.slice(0, 10)} (counted)`, createdById: user.id } });
        }
        summary.push({ product: product.name, warehouse: warehouse.name, kind, closedQty: r4(old), openedQty: r4(l.countedQty) });
      }
      const value = { openedOn: dto.openingDate.slice(0, 10), by: user.id, note: dto.note ?? null, lines: summary };
      const existing = await tx.systemSetting.findFirst({ where: { companyId: user.companyId, key: "soya.opening", deletedAt: null } });
      if (existing) await tx.systemSetting.update({ where: { id: existing.id }, data: { value: value as never, updatedById: user.id } });
      else await tx.systemSetting.create({ data: { companyId: user.companyId, key: "soya.opening", value: value as never, description: "When the soya books were last closed and reopened", createdById: user.id } });
    }, { timeout: 60_000 });

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "UPDATE", entityType: "SoyaOpening", entityId: stamp, summary: `Closed the soya books and opened fresh stock on ${dto.openingDate.slice(0, 10)}: ${summary.map((s) => `${s.product} ${s.closedQty} -> ${s.openedQty}`).join("; ")}`, productionSiteId: site.id, branchId: site.branchId, ipAddress: context.ipAddress, userAgent: context.userAgent });
    return { data: { openedOn: dto.openingDate.slice(0, 10), lines: summary } };
  }
}

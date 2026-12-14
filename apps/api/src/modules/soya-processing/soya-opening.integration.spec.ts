/**
 * Closing the soya books and opening fresh counted stock, then processing with the automatic 12.75% oil (real database with the full schema):
 *   SOYA_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/soya npx jest --runInBand src/modules/soya-processing/soya-opening
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { SoyaOpeningService, soyaKindOf } from "./soya-opening.service";
import { SoyaProcessingService } from "./soya-processing.service";

const URL = process.env.SOYA_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("soya: close and open fresh, automatic oil (real database)", () => {
  let prisma: PrismaClient;
  let opening: SoyaOpeningService;
  let soya: SoyaProcessingService;
  const ctx = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const audit = new AuditService(prisma as never);
    opening = new SoyaOpeningService(prisma as never, audit);
    const purpose = { assert: async () => undefined } as never;
    soya = new SoyaProcessingService(prisma as never, audit, { get: () => undefined, set: () => undefined } as never, purpose);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function farm() {
    const company = await prisma.company.create({ data: { name: `Soya test ${randomUUID().slice(0, 6)}` } });
    const companyId = company.id;
    const branch = await prisma.branch.create({ data: { companyId, name: "Main", code: `B${randomUUID().slice(0, 6)}` } });
    const site = await prisma.productionSite.create({ data: { companyId, branchId: branch.id, name: "Soya plant", code: `S${randomUUID().slice(0, 6)}`, type: "SOYA_PROCESSING" } });
    const wh = (name: string) => prisma.warehouse.create({ data: { companyId, branchId: branch.id, name, code: `W${randomUUID().slice(0, 6)}` } });
    const [store, oilStore, cakeStore] = await Promise.all([wh("Soya Store"), wh("Oil Store"), wh("Cake Store")]);
    const uom = await prisma.unitOfMeasure.create({ data: { companyId, name: "Kilogram", code: `KG${randomUUID().slice(0, 4)}`, symbol: "kg" } });
    const product = (name: string, sku: string) => prisma.product.create({ data: { companyId, uomId: uom.id, name, sku: `${sku}-${randomUUID().slice(0, 5)}` } });
    const [beans, oil, cake, hipro] = await Promise.all([product("Soya Beans (raw)", "SOYA-BEANS"), product("Soya Oil", "SOYA-OIL"), product("Local Soya", "SOYA-CAKE"), product("Hipro Soya", "SOYA-HIPRO")]);
    const owner = await prisma.user.create({ data: { companyId, email: `o${randomUUID().slice(0, 8)}@test.local`, fullName: "Owner", passwordHash: "x" } });
    const user = { id: owner.id, companyId, hasGlobalAccess: true, roles: [], permissions: [], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [] } as never;
    return { companyId, branch, site, store, oilStore, cakeStore, beans, oil, cake, hipro, user };
  }
  const onHand = async (companyId: string, warehouseId: string, productId: string) => Number((await prisma.inventoryItem.findFirst({ where: { companyId, warehouseId, productId } }))?.quantityOnHand ?? 0);

  async function receive(f: Awaited<ReturnType<typeof farm>>, receipt: string, kg: number, cost: number, at: string) {
    return soya.createIntake(f.user, { productionSiteId: f.site.id, warehouseId: f.store.id, productId: f.beans.id, receiptNumber: receipt, supplierName: "Asobawine", quantityKg: kg, unitCost: cost, moisturePercent: 11, receivedAt: at } as never, ctx);
  }
  const batch = (f: Awaited<ReturnType<typeof farm>>, extra: object) =>
    soya.createBatch(f.user, { productionSiteId: f.site.id, rawWarehouseId: f.store.id, oilWarehouseId: f.oilStore.id, cakeWarehouseId: f.cakeStore.id, beanProductId: f.beans.id, oilProductId: f.oil.id, cakeProductId: f.cake.id, cakeProducedKg: 0, ...extra } as never, ctx);

  it("recognises beans, oil and cake, and leaves bought-in Hipro out", () => {
    expect([soyaKindOf({ name: "Soya Beans (raw)" }), soyaKindOf({ name: "Soya Oil" }), soyaKindOf({ name: "Local Soya" }), soyaKindOf({ name: "Hipro Soya" }), soyaKindOf({ name: "Maize" })]).toEqual(["BEANS", "OIL", "CAKE", null, null]);
  });

  it("processing with no oil figure credits 12.75% as oil to the oil store, drawing beans oldest-first from one pool", async () => {
    const f = await farm();
    await receive(f, "R-1", 1000, 4, "2026-10-01");
    await receive(f, "R-2", 1000, 5, "2026-10-10");
    const run = await batch(f, { beansUsedKg: 1500, cakeProducedKg: 1200 });
    expect(await onHand(f.companyId, f.store.id, f.beans.id)).toBe(500);
    expect(await onHand(f.companyId, f.oilStore.id, f.oil.id)).toBe(191.25); // 1500 x 12.75%
    expect(await onHand(f.companyId, f.cakeStore.id, f.cake.id)).toBe(1200);
    const lots = await prisma.soyaBatchLot.findMany({ where: { productionBatchId: run.data.id }, orderBy: { createdAt: "asc" } });
    expect(lots.map((l) => [l.receiptNumber, Number(l.quantityKg)]).sort()).toEqual([["R-1", 1000], ["R-2", 500]]);
    const saved = await prisma.soyaProcessingBatch.findUnique({ where: { id: run.data.id } });
    expect(saved?.notes).toContain("12.75%");
    // a measured figure is kept as typed
    const measured = await batch(f, { beansUsedKg: 100, oilProducedLitres: 11, cakeProducedKg: 80 });
    expect(Number((await prisma.soyaOilOutput.findFirst({ where: { productionBatchId: measured.data.id } }))!.quantityLitres)).toBe(11);
  });

  it("closes the old soya stock without deleting any history, and opens the counted stock as the only stock", async () => {
    const f = await farm();
    await receive(f, "R-1", 1000, 4, "2026-10-01");
    const run = await batch(f, { beansUsedKg: 400, cakeProducedKg: 300 });
    const before = {
      intakes: await prisma.soyaBeanIntake.count({ where: { companyId: f.companyId } }),
      batches: await prisma.soyaProcessingBatch.count({ where: { companyId: f.companyId } }),
      movements: await prisma.stockMovement.count({ where: { companyId: f.companyId } })
    };
    // system says 600 kg beans, 51 L oil, 300 kg cake; the floor count says 580 kg beans, 40 L oil, 0 cake
    const r = await opening.closeAndOpen(f.user, {
      openingDate: "2026-12-14", productionSiteId: f.site.id, confirm: true, note: "Year start count",
      lines: [
        { warehouseId: f.store.id, productId: f.beans.id, countedQty: 580, unitCost: 4.5 },
        { warehouseId: f.oilStore.id, productId: f.oil.id, countedQty: 40 },
        { warehouseId: f.cakeStore.id, productId: f.cake.id, countedQty: 0 }
      ]
    } as never, ctx);
    expect(r.data.lines.map((l) => [l.kind, l.closedQty, l.openedQty])).toEqual([["BEANS", 600, 580], ["OIL", 51, 40], ["CAKE", 300, 0]]);
    expect(await onHand(f.companyId, f.store.id, f.beans.id)).toBe(580);
    expect(await onHand(f.companyId, f.oilStore.id, f.oil.id)).toBe(40);
    expect(await onHand(f.companyId, f.cakeStore.id, f.cake.id)).toBe(0);

    // nothing was deleted: every old record is still there, and the old stock got a visible closing movement
    expect(await prisma.soyaBeanIntake.count({ where: { companyId: f.companyId } })).toBe(before.intakes + 1); // + the opening delivery
    expect(await prisma.soyaProcessingBatch.count({ where: { companyId: f.companyId, deletedAt: null } })).toBe(before.batches);
    expect(await prisma.soyaBeanIntake.count({ where: { companyId: f.companyId, deletedAt: { not: null } } })).toBe(0);
    expect(await prisma.stockMovement.count({ where: { companyId: f.companyId, referenceType: "SoyaOpening", movementType: "ADJUSTMENT_OUT" } })).toBe(3);
    expect(await prisma.stockMovement.count({ where: { companyId: f.companyId } })).toBeGreaterThan(before.movements);
    expect(await prisma.soyaOilOutput.count({ where: { productionBatchId: run.data.id, deletedAt: null } })).toBe(1);

    // the beans pool now holds exactly the counted opening lot, at the counted cost, and the next run uses it
    const open = await prisma.stockBatch.findMany({ where: { companyId: f.companyId, productId: f.beans.id, quantityRemaining: { gt: 0 } } });
    expect(open.map((l) => [l.batchNumber, Number(l.quantityRemaining), Number(l.unitCost)])).toEqual([["OPEN-20261214-" + f.beans.id.slice(0, 4).toUpperCase() + "-" + f.store.id.slice(0, 4).toUpperCase(), 580, 4.5]]);
    const next = await batch(f, { beansUsedKg: 200, cakeProducedKg: 150 });
    expect(await onHand(f.companyId, f.store.id, f.beans.id)).toBe(380);
    expect(await onHand(f.companyId, f.oilStore.id, f.oil.id)).toBe(65.5); // 40 opening + 200 x 12.75% = 25.5
    expect(Number((await prisma.soyaProcessingBatch.findUnique({ where: { id: next.data.id } }))!.beansUsedKg)).toBe(200);
    const preview = await opening.preview(f.user);
    expect(preview.data.rows.map((x) => [x.kind, x.systemQty])).toEqual([["BEANS", 380], ["CAKE", 150], ["OIL", 65.5]]);
    expect((preview.data.lastOpening as { openedOn: string }).openedOn).toBe("2026-12-14");
  });

  it("refuses without the confirmation, a second opening on the same day, and a non-soya product", async () => {
    const f = await farm();
    const line = { warehouseId: f.store.id, productId: f.beans.id, countedQty: 10, unitCost: 1 };
    const base = { openingDate: "2026-12-14", productionSiteId: f.site.id, lines: [line] };
    await expect(opening.closeAndOpen(f.user, { ...base, confirm: false } as never, ctx)).rejects.toThrow(/confirmation/i);
    await opening.closeAndOpen(f.user, { ...base, confirm: true } as never, ctx);
    await expect(opening.closeAndOpen(f.user, { ...base, confirm: true } as never, ctx)).rejects.toThrow(/already opened/i);
    const other = await prisma.product.create({ data: { companyId: f.companyId, uomId: (await prisma.unitOfMeasure.findFirst({ where: { companyId: f.companyId } }))!.id, name: "Maize", sku: `MZ-${randomUUID().slice(0, 5)}` } });
    await expect(opening.closeAndOpen(f.user, { ...base, openingDate: "2026-12-15", confirm: true, lines: [{ ...line, productId: other.id }] } as never, ctx)).rejects.toThrow(/not a soya/i);
  });
});

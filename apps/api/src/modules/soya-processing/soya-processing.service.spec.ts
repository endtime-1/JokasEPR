import { AuthenticatedUser } from "@jokas/shared";
import { SoyaProcessingService, allocatedOilLitres, averageMoisture, moistureState } from "./soya-processing.service";

const mockTx = {
  inventoryItem: { updateMany: jest.fn(), upsert: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  soyaBeanIntake: { create: jest.fn(), update: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  soyaMoistureReading: { create: jest.fn(), createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  soyaBatchLot: { createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
  soyaProcessingBatch: { create: jest.fn(), update: jest.fn() },
  stockMovement: { create: jest.fn(), updateMany: jest.fn() },
  stockBatch: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 1 }), aggregate: jest.fn().mockResolvedValue({ _sum: { quantityRemaining: 0 } }) },
  soyaOilOutput: { create: jest.fn(), update: jest.fn() },
  soyaCakeOutput: { create: jest.fn(), update: jest.fn() },
  soyaWasteRecord: { create: jest.fn(), update: jest.fn() },
  soyaProductionCost: { create: jest.fn(), update: jest.fn() },
  soyaInternalTransfer: { create: jest.fn(), update: jest.fn() },
  soyaSalesLink: { create: jest.fn(), update: jest.fn() },
  soyaQualityCheck: { update: jest.fn() }
};

const mockPrisma = {
  productionSite: { findFirst: jest.fn() },
  product: { findFirst: jest.fn() },
  warehouse: { findFirst: jest.fn().mockResolvedValue({ id: "wh", type: "GENERAL", name: "WH", code: "WH", branchId: "b" }) },
  inventoryItem: { findFirst: jest.fn() },
  soyaBeanIntake: { findFirst: jest.fn(), update: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  systemSetting: { findFirst: jest.fn().mockResolvedValue(null) },
  soyaProcessingBatch: { findFirst: jest.fn(), update: jest.fn() },
  soyaQualityCheck: { findFirst: jest.fn(), update: jest.fn() },
  soyaInternalTransfer: { findFirst: jest.fn(), update: jest.fn() },
  soyaSalesLink: { findFirst: jest.fn(), update: jest.fn() },
  stockMovement: { findFirst: jest.fn() },
  $transaction: jest.fn().mockImplementation((cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx))
};
const mockAudit = { write: jest.fn().mockResolvedValue(undefined) };
const mockWarehousePurpose = {
  isEnforced: jest.fn().mockResolvedValue(false),
  assert: jest.fn().mockResolvedValue(undefined),
  filterForOperation: jest.fn().mockImplementation((_c: string, list: unknown[]) => Promise.resolve(list)),
  invalidate: jest.fn()
};

function makeService() {
  return new SoyaProcessingService(mockPrisma as never, mockAudit as never, {} as never, mockWarehousePurpose as never);
}

function makeUser(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id: "user-1", companyId: "company-1", email: "u@x.com", fullName: "U",
    roles: [], permissions: [], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [],
    hasGlobalAccess: true,
    ...overrides
  };
}

function makeDto(overrides: Record<string, unknown> = {}) {
  return {
    productionSiteId: "site-1", rawWarehouseId: "wh-raw", oilWarehouseId: "wh-oil", cakeWarehouseId: "wh-cake",
    beanProductId: "prod-bean", oilProductId: "prod-oil", cakeProductId: "prod-cake",
    beansUsedKg: 100, oilProducedLitres: 15, cakeProducedKg: 75, batchNumber: "SPB-TEST-001",
    ...overrides
  } as never;
}

describe("SoyaProcessingService", () => {
  it("is defined", () => {
    const service = new SoyaProcessingService({} as never, {} as never, {} as never, {} as never);
    expect(service).toBeDefined();
  });
});

describe("SoyaProcessingService.createIntake — writes a StockBatch for valuation/expiry tracking (H3)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.productionSite.findFirst.mockResolvedValue({ id: "site-1", branchId: "branch-1" });
    mockPrisma.product.findFirst.mockResolvedValue({ id: "prod-bean", uomId: "uom-1" });
    mockTx.inventoryItem.upsert.mockResolvedValue({ id: "inv-1" });
    mockTx.soyaBeanIntake.create.mockResolvedValue({ id: "intake-1", receiptNumber: "RCPT-001" });
  });

  it("creates a StockBatch alongside the inventory upsert instead of leaving beans untracked for valuation", async () => {
    const service = makeService();
    await service.createIntake(
      makeUser(),
      { productionSiteId: "site-1", warehouseId: "wh-raw", productId: "prod-bean", receiptNumber: "rcpt-001", supplierName: "Farm Co", quantityKg: 200, unitCost: 4 } as never,
      {}
    );

    expect(mockTx.stockBatch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ batchNumber: "RCPT-001", quantityReceived: 200, quantityRemaining: 200, unitCost: 4, inventoryItemId: "inv-1", productId: "prod-bean" })
      })
    );
  });
});

describe("SoyaProcessingService.createIntake — idempotencyKey dedup (mobile parity audit, 2026-08-17)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.productionSite.findFirst.mockResolvedValue({ id: "site-1", branchId: "branch-1" });
    mockPrisma.product.findFirst.mockResolvedValue({ id: "prod-bean", uomId: "uom-1" });
    mockTx.inventoryItem.upsert.mockResolvedValue({ id: "inv-1" });
    mockTx.soyaBeanIntake.create.mockResolvedValue({ id: "intake-1", receiptNumber: "RCPT-001" });
  });

  const dto = { productionSiteId: "site-1", warehouseId: "wh-raw", productId: "prod-bean", receiptNumber: "rcpt-001", supplierName: "Farm Co", quantityKg: 200, unitCost: 4 };

  it("replays the original intake instead of creating a duplicate when the idempotencyKey was already used", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-existing" });

    const service = makeService();
    const result = await service.createIntake(makeUser(), { ...dto, idempotencyKey: "idem-1" } as never, {});

    expect(result.data.id).toBe("intake-existing");
    expect(mockTx.soyaBeanIntake.create).not.toHaveBeenCalled();
  });

  it("passes the idempotencyKey through to the intake row on a genuinely new intake", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue(null);

    const service = makeService();
    await service.createIntake(makeUser(), { ...dto, idempotencyKey: "idem-2" } as never, {});

    expect(mockTx.soyaBeanIntake.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ idempotencyKey: "idem-2" }) })
    );
  });

  it("replays the original intake when a concurrent duplicate loses the unique-constraint race (P2002)", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "intake-winner" });
    mockTx.soyaBeanIntake.create.mockImplementationOnce(() => {
      const err = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      return Promise.reject(err);
    });

    const service = makeService();
    const result = await service.createIntake(makeUser(), { ...dto, idempotencyKey: "idem-3" } as never, {});

    expect(result.data.id).toBe("intake-winner");
  });
});

describe("SoyaProcessingService.createBatch — costs from the linked intake and guards the decrement (M10)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.productionSite.findFirst.mockResolvedValue({ id: "site-1", branchId: "branch-1" });
    mockPrisma.product.findFirst.mockResolvedValue({ id: "prod-x", uomId: "uom-1" });
    mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: "inv-1", quantityOnHand: 500 });
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
    mockTx.inventoryItem.upsert.mockResolvedValue({ id: "inv-out" });
    mockTx.soyaProcessingBatch.create.mockResolvedValue({ id: "batch-1", branchId: "branch-1", productionSiteId: "site-1" });
    mockTx.stockBatch.findMany.mockResolvedValue([]);
  });

  it("writes StockBatch rows for both the oil and cake outputs — the H3 gap that left every soya SKU at $0 valuation", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });

    const service = makeService();
    await service.createBatch(makeUser(), makeDto({ batchNumber: "SPB-H3-001" }), {});

    expect(mockTx.stockBatch.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ batchNumber: "SPB-H3-001-OIL", productId: "prod-oil", quantityReceived: 15, quantityRemaining: 15 }) })
    );
    expect(mockTx.stockBatch.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ batchNumber: "SPB-H3-001-CAKE", productId: "prod-cake", quantityReceived: 75, quantityRemaining: 75 }) })
    );
  });

  it("allocates 12.75% of the beans as oil when nobody measured it, and says so on the batch", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });
    await makeService().createBatch(makeUser(), makeDto({ batchNumber: "SPB-AUTO", beansUsedKg: 400, oilProducedLitres: undefined }), {});
    expect(mockTx.stockBatch.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ batchNumber: "SPB-AUTO-OIL", quantityReceived: 51, quantityRemaining: 51 }) }));
    expect(mockTx.soyaOilOutput.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantityLitres: 51 }) }));
    expect(mockTx.soyaProcessingBatch.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ notes: expect.stringContaining("12.75%") }) }));
  });

  it("uses the company's own yield setting when one is saved", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });
    mockPrisma.systemSetting.findFirst.mockResolvedValue({ value: { expectedOilYieldPct: 14 } });
    await makeService().createBatch(makeUser(), makeDto({ batchNumber: "SPB-AUTO2", beansUsedKg: 400, oilProducedLitres: undefined }), {});
    expect(mockTx.soyaOilOutput.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantityLitres: 56 }) }));
    mockPrisma.systemSetting.findFirst.mockResolvedValue(null);
  });

  it("keeps a measured oil figure exactly as typed and leaves no allocation note", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });
    await makeService().createBatch(makeUser(), makeDto({ batchNumber: "SPB-MEAS", beansUsedKg: 400, oilProducedLitres: 48 }), {});
    expect(mockTx.soyaOilOutput.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantityLitres: 48 }) }));
    expect(mockTx.soyaProcessingBatch.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ notes: undefined }) }));
  });

  it("refuses Hipro Soya as the cake product (it is a purchased meal, never produced here)", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });
    mockPrisma.product.findFirst.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(where.id === "prod-cake" ? { id: "prod-cake", uomId: "uom-1", name: "Hipro Soya", sku: "RM17" } : { id: where.id, uomId: "uom-1", name: "Other", sku: "X" })
    );

    await expect(makeService().createBatch(makeUser(), makeDto({ batchNumber: "SPB-HIPRO" }), {})).rejects.toThrow(/Local Soya/);
    expect(mockTx.soyaCakeOutput.create).not.toHaveBeenCalled();
  });

  it("best-effort consumes bean StockBatch lots without blocking the batch when no lot data exists yet", async () => {
    // Pre-existing stock predates H3 — zero StockBatch rows for it is
    // expected and must not block production the way feed-production's
    // hard floor guard (H2) intentionally does for its own disciplined lots.
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });
    mockTx.stockBatch.findMany.mockResolvedValue([]);

    const service = makeService();
    await expect(service.createBatch(makeUser(), makeDto(), {})).resolves.toBeDefined();
    expect(mockTx.stockBatch.updateMany).not.toHaveBeenCalled();
  });

  it("costs from the specific intakeId given, not just the most recently received one", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockImplementation(({ where }: { where: { id?: string } }) => {
      if (where.id === "intake-old") return Promise.resolve({ id: "intake-old", unitCost: 3 });
      return Promise.resolve({ id: "intake-newest", unitCost: 10 }); // would be picked by "most recent" fallback
    });

    const service = makeService();
    await service.createBatch(makeUser(), makeDto({ intakeId: "intake-old" }), {});

    // 100kg * unitCost 3 (the linked intake) = 300, not 100 * 10 = 1000 (the newest intake)
    expect(mockTx.soyaProductionCost.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ rawBeanCost: 300 }) })
    );
  });

  it("falls back to the most recent intake when no intakeId is given", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-newest", unitCost: 10 });

    const service = makeService();
    await service.createBatch(makeUser(), makeDto(), {});

    expect(mockTx.soyaProductionCost.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ rawBeanCost: 1000 }) })
    );
  });

  it("rejects with a cross-tenant or nonexistent intakeId before touching stock", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue(null);

    const service = makeService();
    await expect(service.createBatch(makeUser(), makeDto({ intakeId: "intake-other-co" }), {})).rejects.toThrow();
    expect(mockTx.inventoryItem.updateMany).not.toHaveBeenCalled();
  });

  it("rejects when the floor-guarded decrement loses a concurrent race, instead of overdrawing stock", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });

    const service = makeService();
    await expect(service.createBatch(makeUser(), makeDto(), {})).rejects.toThrow();
    expect(mockTx.soyaProcessingBatch.create).not.toHaveBeenCalled();
  });

  it("issues the decrement as a floor-guarded updateMany, not a plain unguarded update", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });

    const service = makeService();
    await service.createBatch(makeUser(), makeDto({ beansUsedKg: 40 }), {});

    expect(mockTx.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", quantityOnHand: { gte: 40 } },
      data: { quantityOnHand: { decrement: 40 }, updatedById: "user-1" }
    });
  });

  it("idempotency (DB stability audit, 2026-08-16): replays the original batch instead of double-processing when the idempotencyKey was already used", async () => {
    mockPrisma.soyaProcessingBatch.findFirst.mockResolvedValue({ id: "batch-existing" });

    const service = makeService();
    const result = await service.createBatch(makeUser(), makeDto({ idempotencyKey: "key-1" }), {});

    expect(result.data).toEqual({ id: "batch-existing" });
    expect(mockPrisma.soyaBeanIntake.findFirst).not.toHaveBeenCalled();
    expect(mockTx.soyaProcessingBatch.create).not.toHaveBeenCalled();
  });

  it("idempotency (DB stability audit, 2026-08-16): replays the original batch when a concurrent duplicate loses the unique-constraint race (P2002)", async () => {
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ id: "intake-1", unitCost: 5 });
    mockPrisma.soyaProcessingBatch.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "batch-existing" });
    mockTx.soyaProcessingBatch.create.mockRejectedValue({ code: "P2002" });

    const service = makeService();
    const result = await service.createBatch(makeUser(), makeDto({ idempotencyKey: "key-1" }), {});

    expect(result.data).toEqual({ id: "batch-existing" });
  });
});

describe("SoyaProcessingService.createTransfer / createSale — floor-guarded decrement (C1)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.soyaProcessingBatch.findFirst.mockResolvedValue({ id: "batch-1", branchId: "branch-1", productionSiteId: "site-1" });
    mockPrisma.product.findFirst.mockResolvedValue({ id: "prod-x", uomId: "uom-1" });
    mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: "inv-1", quantityOnHand: 100 });
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
    mockTx.inventoryItem.upsert.mockResolvedValue({ id: "inv-dest" });
    mockTx.soyaInternalTransfer.create.mockResolvedValue({ id: "trf-1" });
    mockTx.soyaSalesLink.create.mockResolvedValue({ id: "sale-1" });
  });

  const user = () => makeUser({ warehouseIds: ["wh-raw", "wh-oil", "wh-cake"], hasGlobalAccess: true });

  it("createTransfer issues the decrement as a floor-guarded updateMany, not a plain unguarded update", async () => {
    const service = makeService();
    await service.createTransfer(
      user(),
      { productionBatchId: "batch-1", productId: "prod-oil", outputType: "OIL", fromWarehouseId: "wh-oil", toWarehouseId: "wh-cake", quantity: 30 } as never,
      {}
    );

    expect(mockTx.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", quantityOnHand: { gte: 30 } },
      data: { quantityOnHand: { decrement: 30 }, updatedById: "user-1" }
    });
  });

  it("createTransfer rejects when the floor-guarded decrement loses a concurrent race, instead of overdrawing stock", async () => {
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });
    const service = makeService();

    await expect(
      service.createTransfer(
        user(),
        { productionBatchId: "batch-1", productId: "prod-oil", outputType: "OIL", fromWarehouseId: "wh-oil", toWarehouseId: "wh-cake", quantity: 30 } as never,
        {}
      )
    ).rejects.toThrow();
    expect(mockTx.soyaInternalTransfer.create).not.toHaveBeenCalled();
  });

  it("createSale issues the decrement as a floor-guarded updateMany, not a plain unguarded update", async () => {
    const service = makeService();
    await service.createSale(
      user(),
      { productionBatchId: "batch-1", productId: "prod-oil", outputType: "OIL", warehouseId: "wh-oil", customerName: "Acme", quantity: 20, unitPrice: 10 } as never,
      {}
    );

    expect(mockTx.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", quantityOnHand: { gte: 20 } },
      data: { quantityOnHand: { decrement: 20 }, updatedById: "user-1" }
    });
  });

  it("createSale rejects when the floor-guarded decrement loses a concurrent race, instead of overselling stock", async () => {
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });
    const service = makeService();

    await expect(
      service.createSale(
        user(),
        { productionBatchId: "batch-1", productId: "prod-oil", outputType: "OIL", warehouseId: "wh-oil", customerName: "Acme", quantity: 20, unitPrice: 10 } as never,
        {}
      )
    ).rejects.toThrow();
    expect(mockTx.soyaSalesLink.create).not.toHaveBeenCalled();
  });

  it("createTransfer consumes source StockBatch lots FIFO and carries their weighted cost to a new destination batch (H3)", async () => {
    mockTx.stockBatch.findMany.mockResolvedValue([{ id: "lot-a", quantityRemaining: 30, unitCost: 8 }]);
    mockTx.stockBatch.updateMany.mockResolvedValue({ count: 1 });

    const service = makeService();
    await service.createTransfer(
      user(),
      { productionBatchId: "batch-1", productId: "prod-oil", outputType: "OIL", fromWarehouseId: "wh-oil", toWarehouseId: "wh-cake", quantity: 30 } as never,
      {}
    );

    expect(mockTx.stockBatch.updateMany).toHaveBeenCalledWith({
      where: { id: "lot-a", quantityRemaining: { gte: 30 } },
      data: { quantityRemaining: { decrement: 30 } }
    });
    expect(mockTx.stockBatch.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ quantityReceived: 30, quantityRemaining: 30, unitCost: 8 }) })
    );
  });

  it("createTransfer does not block on incomplete source lot data — best-effort, unlike the hard floor guard on quantityOnHand", async () => {
    // No StockBatch history for this stock yet (predates H3) — must not
    // prevent the transfer, since inventoryItem.quantityOnHand (already
    // floor-guarded above) remains the real availability check.
    mockTx.stockBatch.findMany.mockResolvedValue([]);

    const service = makeService();
    await expect(
      service.createTransfer(
        user(),
        { productionBatchId: "batch-1", productId: "prod-oil", outputType: "OIL", fromWarehouseId: "wh-oil", toWarehouseId: "wh-cake", quantity: 30 } as never,
        {}
      )
    ).resolves.toBeDefined();
    expect(mockTx.soyaInternalTransfer.create).toHaveBeenCalled();
  });

  it("createSale consumes source StockBatch lots FIFO without blocking on incomplete lot data", async () => {
    mockTx.stockBatch.findMany.mockResolvedValue([{ id: "lot-a", quantityRemaining: 5, unitCost: 6 }]);
    mockTx.stockBatch.updateMany.mockResolvedValue({ count: 1 });

    const service = makeService();
    await service.createSale(
      user(),
      { productionBatchId: "batch-1", productId: "prod-oil", outputType: "OIL", warehouseId: "wh-oil", customerName: "Acme", quantity: 20, unitPrice: 10 } as never,
      {}
    );

    // Only 5 of the 20 sold units had lot data — consumed what's known, sold
    // the rest anyway (quantityOnHand already covers availability).
    expect(mockTx.stockBatch.updateMany).toHaveBeenCalledWith({
      where: { id: "lot-a", quantityRemaining: { gte: 5 } },
      data: { quantityRemaining: { decrement: 5 } }
    });
    expect(mockTx.soyaSalesLink.create).toHaveBeenCalled();
  });
});

describe("SoyaProcessingService.updateQualityStatus — check + batch status updated atomically (H-BACK-2)", () => {
  beforeEach(() => jest.clearAllMocks());

  function makeCheck(overrides: Record<string, unknown> = {}) {
    return {
      id: "check-1", companyId: "company-1", branchId: "branch-1", productionSiteId: "site-1",
      productionBatchId: "batch-1", deletedAt: null,
      ...overrides
    };
  }

  it("updates the quality check and the processing batch inside the same transaction", async () => {
    mockPrisma.soyaQualityCheck.findFirst.mockResolvedValue(makeCheck());
    mockTx.soyaQualityCheck.update.mockResolvedValue({ id: "check-1", status: "APPROVED" });

    const service = makeService();
    await service.updateQualityStatus(makeUser({ id: "user-approver" }), "check-1", { status: "APPROVED" } as never, {});

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockTx.soyaQualityCheck.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "check-1" } })
    );
    expect(mockTx.soyaProcessingBatch.update).toHaveBeenCalledWith({
      where: { id: "batch-1" },
      data: { status: "APPROVED", updatedById: "user-approver" }
    });
  });

  it("rolls back the check update if the batch update fails (atomicity)", async () => {
    mockPrisma.soyaQualityCheck.findFirst.mockResolvedValue(makeCheck());
    mockTx.soyaQualityCheck.update.mockResolvedValue({ id: "check-1", status: "REJECTED" });
    mockTx.soyaProcessingBatch.update.mockRejectedValueOnce(new Error("db blip"));

    const service = makeService();
    await expect(
      service.updateQualityStatus(makeUser(), "check-1", { status: "REJECTED" } as never, {})
    ).rejects.toThrow("db blip");

    expect(mockTx.soyaQualityCheck.update).toHaveBeenCalled();
  });

  it("maps a REJECTED check to a REJECTED batch status, not left on its pre-check status", async () => {
    mockPrisma.soyaQualityCheck.findFirst.mockResolvedValue(makeCheck());
    mockTx.soyaQualityCheck.update.mockResolvedValue({ id: "check-1", status: "REJECTED" });

    const service = makeService();
    await service.updateQualityStatus(makeUser(), "check-1", { status: "REJECTED" } as never, {});

    expect(mockTx.soyaProcessingBatch.update).toHaveBeenCalledWith({
      where: { id: "batch-1" },
      data: { status: "REJECTED", updatedById: expect.any(String) }
    });
  });
});

describe("SoyaProcessingService.updateIntake / deleteIntake", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({
      id: "intake-1", companyId: "company-1", branchId: "branch-1", productionSiteId: "site-1",
      warehouseId: "wh-raw", productId: "prod-bean", receiptNumber: "RCPT-001", supplierName: "Farm Co",
      quantityKg: 200, unitCost: 4, deletedAt: null
    });
    mockPrisma.soyaBeanIntake.update.mockResolvedValue({ id: "intake-1", receiptNumber: "RCPT-001" });
    mockTx.inventoryItem.findFirst.mockResolvedValue({ id: "inv-1", uomId: "uom-1", quantityOnHand: 200 });
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
    mockTx.stockBatch.updateMany.mockResolvedValue({ count: 1 });
  });

  it("updateIntake patches metadata fields only and writes an UPDATE audit entry", async () => {
    const service = makeService();
    await service.updateIntake(makeUser(), "intake-1", { supplierName: "New Farm", notes: "corrected" } as never, {});

    expect(mockPrisma.soyaBeanIntake.update).toHaveBeenCalledWith({
      where: { id: "intake-1" },
      data: expect.objectContaining({ supplierName: "New Farm", notes: "corrected", updatedById: "user-1" })
    });
    expect(mockAudit.write).toHaveBeenCalledWith(expect.objectContaining({ action: "UPDATE", entityType: "SoyaBeanIntake" }));
  });

  it("deleteIntake reverses the posted inventory increment with a floor-guarded decrement, then soft-deletes the intake", async () => {
    const service = makeService();
    await service.deleteIntake(makeUser(), "intake-1", {});

    expect(mockTx.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", quantityOnHand: { gte: 200 } },
      data: { quantityOnHand: { decrement: 200 }, updatedById: "user-1" }
    });
    // Frees the unique receipt number and its lot so the same receipt can be
    // re-entered after a delete (was failing with "already exists").
    expect(mockTx.stockBatch.updateMany).toHaveBeenCalledWith({
      where: { companyId: "company-1", productId: "prod-bean", batchNumber: "RCPT-001" },
      data: { batchNumber: "RCPT-001__DELETED_intake-1" }
    });
    expect(mockTx.soyaBeanIntake.update).toHaveBeenCalledWith({
      where: { id: "intake-1" },
      data: { receiptNumber: "RCPT-001__deleted_intake-1", deletedAt: expect.any(Date), updatedById: "user-1" }
    });
    // Retires its own movements instead of posting reversals, so the
    // warehouse log no longer shows the deleted intake.
    expect(mockTx.stockMovement.updateMany).toHaveBeenCalledWith({
      where: { companyId: "company-1", referenceType: "SoyaBeanIntake", referenceId: "intake-1", deletedAt: null },
      data: { deletedAt: expect.any(Date) }
    });
    expect(mockTx.stockMovement.create).not.toHaveBeenCalled();
    // Retires its own movements instead of posting reversals, so the
    // warehouse log no longer shows the deleted intake.
    expect(mockTx.stockMovement.updateMany).toHaveBeenCalledWith({
      where: { companyId: "company-1", referenceType: "SoyaBeanIntake", referenceId: "intake-1", deletedAt: null },
      data: { deletedAt: expect.any(Date) }
    });
    expect(mockTx.stockMovement.create).not.toHaveBeenCalled();
    expect(mockAudit.write).toHaveBeenCalledWith(expect.objectContaining({ action: "DELETE", entityType: "SoyaBeanIntake" }));
  });

  it("deleteIntake blocks when the beans have already moved on downstream, instead of driving inventory negative", async () => {
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });

    const service = makeService();
    await expect(service.deleteIntake(makeUser(), "intake-1", {})).rejects.toThrow();
    expect(mockTx.soyaBeanIntake.update).not.toHaveBeenCalled();
  });
});

describe("SoyaProcessingService.updateBatch / deleteBatch", () => {
  const batchRecord = {
    id: "batch-1", companyId: "company-1", branchId: "branch-1", productionSiteId: "site-1",
    beanProductId: "prod-bean", batchNumber: "SPB-001", beansUsedKg: 100,
    oilOutputs: [{ id: "oil-1", warehouseId: "wh-oil", productId: "prod-oil", quantityLitres: 15 }],
    cakeOutputs: [{ id: "cake-1", warehouseId: "wh-cake", productId: "prod-cake", quantityKg: 75 }],
    wasteRecords: [{ id: "waste-1" }],
    costs: [{ id: "cost-1" }],
    deletedAt: null
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.soyaProcessingBatch.findFirst.mockResolvedValue(batchRecord);
    mockPrisma.soyaProcessingBatch.update.mockResolvedValue({ id: "batch-1", batchNumber: "SPB-001" });
    mockPrisma.stockMovement.findFirst.mockResolvedValue({ fromWarehouseId: "wh-raw" });
    mockTx.inventoryItem.findFirst.mockImplementation(({ where }: { where: { warehouseId: string } }) => {
      if (where.warehouseId === "wh-raw") return Promise.resolve({ id: "inv-bean", uomId: "uom-bean" });
      if (where.warehouseId === "wh-oil") return Promise.resolve({ id: "inv-oil", uomId: "uom-oil" });
      if (where.warehouseId === "wh-cake") return Promise.resolve({ id: "inv-cake", uomId: "uom-cake" });
      return Promise.resolve(null);
    });
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
    mockTx.stockBatch.updateMany.mockResolvedValue({ count: 1 });
    mockTx.stockBatch.findMany.mockResolvedValue([]);
  });

  it("updateBatch patches metadata fields only and writes an UPDATE audit entry", async () => {
    const service = makeService();
    await service.updateBatch(makeUser(), "batch-1", { notes: "corrected" } as never, {});

    expect(mockPrisma.soyaProcessingBatch.update).toHaveBeenCalledWith({
      where: { id: "batch-1" },
      data: expect.objectContaining({ notes: "corrected", updatedById: "user-1" })
    });
    expect(mockAudit.write).toHaveBeenCalledWith(expect.objectContaining({ action: "UPDATE", entityType: "SoyaProcessingBatch" }));
  });

  it("deleteBatch reverses the bean consumption (increment) and both outputs (floor-guarded decrement), then soft-deletes everything the batch created", async () => {
    const service = makeService();
    await service.deleteBatch(makeUser(), "batch-1", {});

    expect(mockTx.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: "inv-bean" },
      data: { quantityOnHand: { increment: 100 }, updatedById: "user-1" }
    });
    expect(mockTx.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-oil", quantityOnHand: { gte: 15 } },
      data: { quantityOnHand: { decrement: 15 }, updatedById: "user-1" }
    });
    expect(mockTx.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-cake", quantityOnHand: { gte: 75 } },
      data: { quantityOnHand: { decrement: 75 }, updatedById: "user-1" }
    });
    expect(mockTx.soyaOilOutput.update).toHaveBeenCalledWith({ where: { id: "oil-1" }, data: { deletedAt: expect.any(Date) } });
    expect(mockTx.soyaCakeOutput.update).toHaveBeenCalledWith({ where: { id: "cake-1" }, data: { deletedAt: expect.any(Date) } });
    expect(mockTx.soyaWasteRecord.update).toHaveBeenCalledWith({ where: { id: "waste-1" }, data: { deletedAt: expect.any(Date) } });
    expect(mockTx.soyaProductionCost.update).toHaveBeenCalledWith({ where: { id: "cost-1" }, data: { deletedAt: expect.any(Date) } });
    expect(mockTx.stockBatch.updateMany).toHaveBeenCalledWith({
      where: { companyId: "company-1", batchNumber: "SPB-001-OIL" },
      data: { batchNumber: "SPB-001-OIL__DELETED_batch-1" }
    });
    expect(mockTx.stockBatch.updateMany).toHaveBeenCalledWith({
      where: { companyId: "company-1", batchNumber: "SPB-001-CAKE" },
      data: { batchNumber: "SPB-001-CAKE__DELETED_batch-1" }
    });
    expect(mockTx.soyaProcessingBatch.update).toHaveBeenCalledWith({
      where: { id: "batch-1" },
      data: { batchNumber: "SPB-001__deleted_batch-1", deletedAt: expect.any(Date), updatedById: "user-1" }
    });
    expect(mockTx.stockMovement.updateMany).toHaveBeenCalledWith({
      where: { companyId: "company-1", referenceType: "SoyaProcessingBatch", referenceId: "batch-1", deletedAt: null },
      data: { deletedAt: expect.any(Date) }
    });
    expect(mockTx.stockMovement.create).not.toHaveBeenCalled();
    expect(mockTx.stockMovement.updateMany).toHaveBeenCalledWith({
      where: { companyId: "company-1", referenceType: "SoyaProcessingBatch", referenceId: "batch-1", deletedAt: null },
      data: { deletedAt: expect.any(Date) }
    });
    expect(mockTx.stockMovement.create).not.toHaveBeenCalled();
  });

  it("deleteBatch takes cake that has already moved off the oldest other lots, so lots keep matching on-hand", async () => {
    mockTx.stockBatch.findMany.mockImplementation(({ where }: any) => Promise.resolve(where.productId === "prod-cake"
      ? [
          { id: "lot-other", batchNumber: "SPB-002-CAKE", status: "AVAILABLE", quantityRemaining: 500 },
          { id: "lot-own", batchNumber: "SPB-001-CAKE", status: "AVAILABLE", quantityRemaining: 20 }
        ]
      : []));

    const service = makeService();
    await service.deleteBatch(makeUser(), "batch-1", {});

    const drawn = mockTx.stockBatch.updateMany.mock.calls
      .filter(([arg]: any[]) => arg.data.quantityRemaining)
      .map(([arg]: any[]) => [arg.where.id, arg.data.quantityRemaining.decrement]);
    expect(drawn).toEqual([["lot-own", 20], ["lot-other", 55]]);
    expect(mockTx.stockBatch.updateMany).toHaveBeenCalledWith({ where: { id: "lot-own" }, data: { deletedAt: expect.any(Date) } });
  });

  it("deleteBatch blocks when an output has already moved on downstream, instead of driving inventory negative", async () => {
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });

    const service = makeService();
    await expect(service.deleteBatch(makeUser(), "batch-1", {})).rejects.toThrow();
    expect(mockTx.soyaProcessingBatch.update).not.toHaveBeenCalled();
  });
});

describe("SoyaProcessingService.updateQualityCheck / deleteQualityCheck", () => {
  function makeCheck(overrides: Record<string, unknown> = {}) {
    return { id: "check-1", companyId: "company-1", branchId: "branch-1", productionSiteId: "site-1", approvedAt: null, deletedAt: null, ...overrides };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.soyaQualityCheck.update.mockResolvedValue({ id: "check-1" });
  });

  it("updateQualityCheck patches metadata fields when the check is still open", async () => {
    mockPrisma.soyaQualityCheck.findFirst.mockResolvedValue(makeCheck());
    const service = makeService();
    await service.updateQualityCheck(makeUser(), "check-1", { notes: "recheck" } as never, {});

    expect(mockPrisma.soyaQualityCheck.update).toHaveBeenCalledWith({ where: { id: "check-1" }, data: expect.objectContaining({ notes: "recheck" }) });
  });

  it("updateQualityCheck blocks editing a finalized (approved/rejected) check", async () => {
    mockPrisma.soyaQualityCheck.findFirst.mockResolvedValue(makeCheck({ approvedAt: new Date() }));
    const service = makeService();
    await expect(service.updateQualityCheck(makeUser(), "check-1", { notes: "x" } as never, {})).rejects.toThrow();
    expect(mockPrisma.soyaQualityCheck.update).not.toHaveBeenCalled();
  });

  it("deleteQualityCheck soft-deletes an open check", async () => {
    mockPrisma.soyaQualityCheck.findFirst.mockResolvedValue(makeCheck());
    const service = makeService();
    await service.deleteQualityCheck(makeUser(), "check-1", {});

    expect(mockPrisma.soyaQualityCheck.update).toHaveBeenCalledWith({ where: { id: "check-1" }, data: { deletedAt: expect.any(Date) } });
  });

  it("deleteQualityCheck blocks deleting a finalized (approved/rejected) check", async () => {
    mockPrisma.soyaQualityCheck.findFirst.mockResolvedValue(makeCheck({ approvedAt: new Date() }));
    const service = makeService();
    await expect(service.deleteQualityCheck(makeUser(), "check-1", {})).rejects.toThrow();
    expect(mockPrisma.soyaQualityCheck.update).not.toHaveBeenCalled();
  });
});

describe("SoyaProcessingService.updateTransfer / deleteTransfer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.soyaInternalTransfer.findFirst.mockResolvedValue({
      id: "trf-1", companyId: "company-1", branchId: "branch-1", productionSiteId: "site-1",
      fromWarehouseId: "wh-a", toWarehouseId: "wh-b", toProductionSiteId: null, productId: "prod-x", quantity: 30, deletedAt: null
    });
    mockPrisma.soyaInternalTransfer.update.mockResolvedValue({ id: "trf-1" });
    mockTx.inventoryItem.findFirst.mockImplementation(({ where }: { where: { warehouseId: string } }) => {
      if (where.warehouseId === "wh-b") return Promise.resolve({ id: "inv-dest", uomId: "uom-1" });
      if (where.warehouseId === "wh-a") return Promise.resolve({ id: "inv-src", uomId: "uom-1" });
      return Promise.resolve(null);
    });
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
    mockTx.stockBatch.updateMany.mockResolvedValue({ count: 1 });
  });

  const user = () => makeUser({ warehouseIds: ["wh-a", "wh-b"], hasGlobalAccess: true });

  it("updateTransfer patches notes only and writes an UPDATE audit entry", async () => {
    const service = makeService();
    await service.updateTransfer(user(), "trf-1", { notes: "corrected" } as never, {});

    expect(mockPrisma.soyaInternalTransfer.update).toHaveBeenCalledWith({ where: { id: "trf-1" }, data: { notes: "corrected", updatedById: "user-1" } });
    expect(mockAudit.write).toHaveBeenCalledWith(expect.objectContaining({ action: "UPDATE", entityType: "SoyaInternalTransfer" }));
  });

  it("deleteTransfer reverses both legs — floor-guarded decrement at the destination, safe increment back at the source", async () => {
    const service = makeService();
    await service.deleteTransfer(user(), "trf-1", {});

    expect(mockTx.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-dest", quantityOnHand: { gte: 30 } },
      data: { quantityOnHand: { decrement: 30 }, updatedById: "user-1" }
    });
    expect(mockTx.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: "inv-src" },
      data: { quantityOnHand: { increment: 30 }, updatedById: "user-1" }
    });
    expect(mockTx.soyaInternalTransfer.update).toHaveBeenCalledWith({
      where: { id: "trf-1" },
      data: { deletedAt: expect.any(Date), updatedById: "user-1", status: "CANCELLED" }
    });
  });

  it("deleteTransfer blocks when the destination stock has already moved on, instead of driving inventory negative", async () => {
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });

    const service = makeService();
    await expect(service.deleteTransfer(user(), "trf-1", {})).rejects.toThrow();
    expect(mockTx.soyaInternalTransfer.update).not.toHaveBeenCalled();
    expect(mockTx.inventoryItem.update).not.toHaveBeenCalled();
  });
});

describe("SoyaProcessingService.updateSale / deleteSale", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.soyaSalesLink.findFirst.mockResolvedValue({
      id: "sale-1", companyId: "company-1", branchId: "branch-1", productionSiteId: "site-1",
      warehouseId: "wh-oil", productId: "prod-oil", quantity: 20, customerName: "Acme", deletedAt: null
    });
    mockPrisma.soyaSalesLink.update.mockResolvedValue({ id: "sale-1" });
    mockTx.inventoryItem.findFirst.mockResolvedValue({ id: "inv-1", uomId: "uom-1" });
  });

  const user = () => makeUser({ warehouseIds: ["wh-oil"], hasGlobalAccess: true });

  it("updateSale patches metadata fields only and writes an UPDATE audit entry", async () => {
    const service = makeService();
    await service.updateSale(user(), "sale-1", { customerName: "New Customer" } as never, {});

    expect(mockPrisma.soyaSalesLink.update).toHaveBeenCalledWith({
      where: { id: "sale-1" },
      data: expect.objectContaining({ customerName: "New Customer", updatedById: "user-1" })
    });
    expect(mockAudit.write).toHaveBeenCalledWith(expect.objectContaining({ action: "UPDATE", entityType: "SoyaSalesLink" }));
  });

  it("deleteSale reverses the posted decrement with a safe increment (nothing downstream a sale's stock could have moved on to), then soft-deletes the sale", async () => {
    const service = makeService();
    await service.deleteSale(user(), "sale-1", {});

    expect(mockTx.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: "inv-1" },
      data: { quantityOnHand: { increment: 20 }, updatedById: "user-1" }
    });
    expect(mockTx.soyaSalesLink.update).toHaveBeenCalledWith({
      where: { id: "sale-1" },
      data: { deletedAt: expect.any(Date), updatedById: "user-1", status: "CANCELLED" }
    });
    expect(mockAudit.write).toHaveBeenCalledWith(expect.objectContaining({ action: "DELETE", entityType: "SoyaSalesLink" }));
  });
});

describe("soya delivery moisture", () => {
  it("averages several readings and treats blank / 0 as not tested", () => {
    expect(averageMoisture([12, 14])).toBe(13);
    expect(averageMoisture([0])).toBeNull();
    expect(averageMoisture([])).toBeNull();
  });

  it("works out the state against the limit; a manager decision overrides it", () => {
    expect(moistureState(null, "PENDING", 13)).toBe("NOT_TESTED");
    expect(moistureState(12.5, "ACCEPTED", 13)).toBe("WITHIN_LIMIT");
    expect(moistureState(14.2, "PENDING", 13)).toBe("HELD");
    expect(moistureState(14.2, "APPROVED", 13)).toBe("APPROVED_OVER_LIMIT");
    expect(moistureState(12, "REJECTED", 13)).toBe("REJECTED");
  });
});

describe("SoyaProcessingService.createIntake — moisture decides whether the delivery is held", () => {
  const baseDto = { productionSiteId: "site-1", warehouseId: "wh", productId: "prod-bean", receiptNumber: "rcpt-9", supplierName: "Farmer A", quantityKg: 1000, unitCost: 5 };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.productionSite.findFirst.mockResolvedValue({ id: "site-1", branchId: "branch-1" });
    mockPrisma.product.findFirst.mockResolvedValue({ id: "prod-bean", uomId: "uom-1" });
    mockPrisma.systemSetting.findFirst.mockResolvedValue(null); // default limit 13%
    mockTx.inventoryItem.upsert.mockResolvedValue({ id: "inv-1" });
    mockTx.soyaBeanIntake.create.mockResolvedValue({ id: "intake-9", receiptNumber: "RCPT-9" });
  });

  it("within the limit: the average is saved, the status is ACCEPTED and the lot stays available", async () => {
    await makeService().createIntake(makeUser(), { ...baseDto, moistureReadings: [12, 12.6, 12.2] } as never, {});
    const data = mockTx.soyaBeanIntake.create.mock.calls[0][0].data;
    expect(data.moisturePercent).toBe(12.27);
    expect(data.qualityStatus).toBe("ACCEPTED");
    expect(mockTx.stockBatch.create.mock.calls[0][0].data.status).toBeUndefined();
    expect(mockTx.soyaMoistureReading.createMany.mock.calls[0][0].data).toHaveLength(3);
  });

  it("above the limit: the delivery is held (lot quarantined) until a manager decides", async () => {
    await makeService().createIntake(makeUser(), { ...baseDto, moistureReadings: [15, 14] } as never, {});
    expect(mockTx.soyaBeanIntake.create.mock.calls[0][0].data.qualityStatus).toBe("PENDING");
    expect(mockTx.stockBatch.create.mock.calls[0][0].data.status).toBe("QUARANTINED");
  });

  it("no reading (or a 0 from an old form) means not tested, not 0% moisture", async () => {
    await makeService().createIntake(makeUser(), { ...baseDto, moisturePercent: 0 } as never, {});
    const data = mockTx.soyaBeanIntake.create.mock.calls[0][0].data;
    expect(data.moisturePercent).toBeUndefined();
    expect(data.qualityStatus).toBe("PENDING");
    expect(mockTx.soyaMoistureReading.createMany).not.toHaveBeenCalled();
  });

  it("uses the company's own moisture limit when one is set", async () => {
    mockPrisma.systemSetting.findFirst.mockResolvedValue({ value: { maxMoisturePercent: 11 } });
    await makeService().createIntake(makeUser(), { ...baseDto, moistureReadings: [12] } as never, {});
    expect(mockTx.stockBatch.create.mock.calls[0][0].data.status).toBe("QUARANTINED");
  });
});

describe("SoyaProcessingService.createBatch — records which deliveries were used", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.productionSite.findFirst.mockResolvedValue({ id: "site-1", branchId: "branch-1" });
    mockPrisma.product.findFirst.mockResolvedValue({ id: "p", uomId: "uom-1", name: "Local Soya", sku: "LS" });
    mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: "inv-bean", quantityOnHand: 1000 });
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ unitCost: 5, receiptNumber: "RCPT-1", qualityStatus: "ACCEPTED" });
    mockTx.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
    mockTx.inventoryItem.upsert.mockResolvedValue({ id: "inv" });
    mockTx.soyaProcessingBatch.create.mockResolvedValue({ id: "batch-1", batchNumber: "SPB-TEST-001" });
    mockTx.stockBatch.updateMany.mockResolvedValue({ count: 1 });
  });

  const dto = () => makeDto({ beanProductId: "prod-bean", oilProductId: "prod-oil", cakeProductId: "prod-cake" });

  const prodMock = () => mockPrisma.product.findFirst.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, uomId: "uom-1", name: where.id === "prod-cake" ? "Local Soya" : "Item", sku: "X" }));

  it("pools the deliveries: the oldest is finished first, then the next one covers the rest", async () => {
    prodMock();
    mockTx.stockBatch.findMany.mockResolvedValue([
      { id: "lot-a", batchNumber: "RCPT-1", quantityRemaining: 60, unitCost: 4 },
      { id: "lot-b", batchNumber: "RCPT-2", quantityRemaining: 500, unitCost: 6 },
    ]);
    mockTx.soyaBeanIntake.findMany.mockResolvedValue([{ id: "intake-2", receiptNumber: "RCPT-2" }]);

    await makeService().createBatch(makeUser(), dto(), {});

    const lots = mockTx.soyaBatchLot.createMany.mock.calls[0][0].data;
    expect(lots.map((l: { receiptNumber: string; quantityKg: number }) => [l.receiptNumber, l.quantityKg])).toEqual([["RCPT-1", 60], ["RCPT-2", 40]]);
    expect(mockTx.soyaProductionCost.create.mock.calls[0][0].data.rawBeanCost).toBe(60 * 4 + 40 * 6);
  });

  it("a delivery chosen on the form is used first, and the run is costed from it when it is enough", async () => {
    prodMock();
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ unitCost: 4, receiptNumber: "RCPT-1", qualityStatus: "ACCEPTED" });
    const lotA = { id: "lot-a", batchNumber: "RCPT-1", status: "AVAILABLE", quantityRemaining: 300, unitCost: 4 };
    mockTx.stockBatch.findMany.mockImplementation((args: { where: { batchNumber?: string } }) => Promise.resolve(args.where.batchNumber ? [lotA] : [lotA, { id: "lot-b", batchNumber: "RCPT-2", quantityRemaining: 500, unitCost: 6 }]));
    mockTx.soyaBeanIntake.findMany.mockResolvedValue([{ id: "intake-1", receiptNumber: "RCPT-1" }]);

    await makeService().createBatch(makeUser(), makeDto({ intakeId: "11111111-1111-4111-8111-111111111111" }), {});

    const lots = mockTx.soyaBatchLot.createMany.mock.calls[0][0].data;
    expect(lots).toEqual([expect.objectContaining({ intakeId: "intake-1", quantityKg: 100, unitCost: 4 })]);
    expect(mockTx.soyaProductionCost.create.mock.calls[0][0].data.rawBeanCost).toBe(400);
  });

  it("a chosen delivery with too little left is finished, and the oldest others cover the rest", async () => {
    prodMock();
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ unitCost: 4, receiptNumber: "RCPT-1", qualityStatus: "ACCEPTED" });
    const lotA = { id: "lot-a", batchNumber: "RCPT-1", status: "AVAILABLE", quantityRemaining: 60, unitCost: 4 };
    const lotB = { id: "lot-b", batchNumber: "RCPT-2", status: "AVAILABLE", quantityRemaining: 500, unitCost: 6 };
    mockTx.stockBatch.findMany.mockImplementation((args: { where: { batchNumber?: string } }) => Promise.resolve(args.where.batchNumber ? [lotA] : [lotA, lotB]));
    await makeService().createBatch(makeUser(), makeDto({ intakeId: "11111111-1111-4111-8111-111111111111" }), {});
    const lots = mockTx.soyaBatchLot.createMany.mock.calls[0][0].data;
    expect(lots.map((l: { receiptNumber: string; quantityKg: number }) => [l.receiptNumber, l.quantityKg])).toEqual([["RCPT-1", 60], ["RCPT-2", 40]]);
  });

  it("keeps going across deliveries when no single one covers the run", async () => {
    prodMock();
    mockTx.stockBatch.findMany.mockResolvedValue([
      { id: "lot-a", batchNumber: "RCPT-1", quantityRemaining: 60, unitCost: 4 },
      { id: "lot-b", batchNumber: "RCPT-2", quantityRemaining: 70, unitCost: 6 },
    ]);
    mockTx.soyaBeanIntake.findMany.mockResolvedValue([{ id: "intake-1", receiptNumber: "RCPT-1" }, { id: "intake-2", receiptNumber: "RCPT-2" }]);
    await makeService().createBatch(makeUser(), dto(), {});
    const lots = mockTx.soyaBatchLot.createMany.mock.calls[0][0].data;
    expect(lots).toHaveLength(2);
    expect(mockTx.soyaProductionCost.create.mock.calls[0][0].data.rawBeanCost).toBe(60 * 4 + 40 * 6);
  });

  it("explains it when the beans needed are on hold instead of quietly under-recording", async () => {
    mockPrisma.product.findFirst.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, uomId: "uom-1", name: where.id === "prod-cake" ? "Local Soya" : "Item", sku: "X" }));
    mockTx.stockBatch.findMany.mockResolvedValue([{ id: "lot-a", batchNumber: "RCPT-1", quantityRemaining: 30, unitCost: 4 }]);
    mockTx.stockBatch.aggregate.mockResolvedValue({ _sum: { quantityRemaining: 500 } });
    await expect(makeService().createBatch(makeUser(), dto(), {})).rejects.toThrow(/on hold/);
  });

  it("will not process a rejected delivery", async () => {
    mockPrisma.product.findFirst.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, uomId: "uom-1", name: where.id === "prod-cake" ? "Local Soya" : "Item", sku: "X" }));
    mockPrisma.soyaBeanIntake.findFirst.mockResolvedValue({ unitCost: 5, receiptNumber: "RCPT-1", qualityStatus: "REJECTED" });
    await expect(makeService().createBatch(makeUser(), makeDto({ intakeId: "11111111-1111-4111-8111-111111111111" }), {})).rejects.toThrow(/rejected/);
  });
});

describe("allocatedOilLitres", () => {
  it("is the yield percent of the beans used, to three decimals", () => {
    expect(allocatedOilLitres(2000, 12.75)).toBe(255);
    expect(allocatedOilLitres(50_800, 12.75)).toBe(6477);
    expect(allocatedOilLitres(333.3, 12.75)).toBe(42.496);
    expect(allocatedOilLitres(0, 12.75)).toBe(0);
  });
});

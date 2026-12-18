import { Test, TestingModule } from "@nestjs/testing";
import { AuthenticatedUser } from "@jokas/shared";
import { DashboardService } from "./dashboard.service";
import { PrismaService } from "../prisma/prisma.service";

function makeUser(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id: "user-1", companyId: "company-1", email: "u@x.com", fullName: "U",
    roles: [], permissions: [], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [],
    hasGlobalAccess: false,
    ...overrides
  };
}

describe("DashboardService", () => {
  let service: DashboardService;
  let prisma: {
    stockBatch: { findMany: jest.Mock };
    productProfitability: { findMany: jest.Mock };
    salesOrder: { aggregate: jest.Mock; count: jest.Mock; findMany: jest.Mock };
    flockBatch: { aggregate: jest.Mock; count: jest.Mock; findMany: jest.Mock };
    stockExpiryAlert: { count: jest.Mock };
    employee: { findFirst: jest.Mock };
    farm: { count: jest.Mock; findMany: jest.Mock };
    branch: { findMany: jest.Mock };
    feedReceiptRecord: { aggregate: jest.Mock };
    soyaProcessingBatch: { aggregate: jest.Mock };
    productionSite: { count: jest.Mock };
    eggProductionRecord: { count: jest.Mock; findMany: jest.Mock; aggregate: jest.Mock; groupBy: jest.Mock };
    feedConsumptionRecord: { count: jest.Mock; findMany: jest.Mock; aggregate: jest.Mock };
    mortalityRecord: { count: jest.Mock; findMany: jest.Mock; aggregate: jest.Mock };
    dailyPoultryRecord: { count: jest.Mock; findMany: jest.Mock };
    stockMovement: { count: jest.Mock };
    soyaBeanIntake: { count: jest.Mock; aggregate: jest.Mock; findMany: jest.Mock };
    soyaOilOutput: { aggregate: jest.Mock; findMany: jest.Mock };
    soyaCakeOutput: { aggregate: jest.Mock; findMany: jest.Mock };
    attendanceRecord: { count: jest.Mock };
    prospectVisit: { count: jest.Mock };
    feedProductionBatch: { count: jest.Mock; findMany: jest.Mock; aggregate: jest.Mock };
    feedProductionOrder: { count: jest.Mock };
    purchaseOrder: { count: jest.Mock };
    maintenanceRecord: { count: jest.Mock };
    aiAlert: { count: jest.Mock; findMany: jest.Mock };
    supplierInvoice: { aggregate: jest.Mock };
    marketTarget: { findFirst: jest.Mock };
    marketTargetItem: { aggregate: jest.Mock };
    materialRequirementPlan: { aggregate: jest.Mock };
    salesOrderItem: { aggregate: jest.Mock };
    warehouse: { findMany: jest.Mock };
    inventoryItem: { findMany: jest.Mock; aggregate: jest.Mock };
    finishedFeedStock: { aggregate: jest.Mock; findMany: jest.Mock };
  };

  beforeEach(async () => {
    prisma = {
      stockBatch: { findMany: jest.fn() },
      productProfitability: { findMany: jest.fn() },
      salesOrder: { aggregate: jest.fn().mockResolvedValue({ _sum: { totalAmount: 0, balanceDue: 0 } }), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      flockBatch: { aggregate: jest.fn().mockResolvedValue({ _sum: { openingBirdCount: 0 } }), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      stockExpiryAlert: { count: jest.fn().mockResolvedValue(0) },
      employee: { findFirst: jest.fn().mockResolvedValue(null) },
      farm: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      branch: { findMany: jest.fn().mockResolvedValue([]) },
      productionSite: { count: jest.fn().mockResolvedValue(0) },
      feedReceiptRecord: { aggregate: jest.fn().mockResolvedValue({ _sum: { quantityKg: 0 } }) },
      soyaProcessingBatch: { aggregate: jest.fn().mockResolvedValue({ _sum: { beansUsedKg: 0 } }) },
      eggProductionRecord: { groupBy: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]), aggregate: jest.fn().mockResolvedValue({ _sum: { goodEggs: 0, crackedEggs: 0, dirtyEggs: 0, brokenEggs: 0, rejectedEggs: 0 } }) },
      feedConsumptionRecord: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]), aggregate: jest.fn().mockResolvedValue({ _sum: { quantityKg: 0 } }) },
      mortalityRecord: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]), aggregate: jest.fn().mockResolvedValue({ _sum: { birdCount: 0 } }) },
      dailyPoultryRecord: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      stockMovement: { count: jest.fn().mockResolvedValue(0) },
      soyaBeanIntake: { count: jest.fn().mockResolvedValue(0), aggregate: jest.fn().mockResolvedValue({ _sum: { quantityKg: 0 } }), findMany: jest.fn().mockResolvedValue([]) },
      soyaOilOutput: { aggregate: jest.fn().mockResolvedValue({ _sum: { quantityLitres: 0 } }), findMany: jest.fn().mockResolvedValue([]) },
      soyaCakeOutput: { aggregate: jest.fn().mockResolvedValue({ _sum: { quantityKg: 0 } }), findMany: jest.fn().mockResolvedValue([]) },
      // executiveSections()
      marketTarget: { findFirst: jest.fn().mockResolvedValue(null) },
      marketTargetItem: { aggregate: jest.fn().mockResolvedValue({ _sum: { targetQuantityKg: 0, finalTargetQuantity: 0 } }) },
      materialRequirementPlan: { aggregate: jest.fn().mockResolvedValue({ _sum: { totalRequiredKg: 0, totalShortageKg: 0 } }) },
      salesOrderItem: { aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: 0 } }) },
      warehouse: { findMany: jest.fn().mockResolvedValue([]) },
      inventoryItem: { findMany: jest.fn().mockResolvedValue([]), aggregate: jest.fn().mockResolvedValue({ _sum: { quantityOnHand: 0 } }) },
      finishedFeedStock: { aggregate: jest.fn().mockResolvedValue({ _sum: { quantityKg: 0 } }), findMany: jest.fn().mockResolvedValue([]) },
      attendanceRecord: { count: jest.fn().mockResolvedValue(0) },
      prospectVisit: { count: jest.fn().mockResolvedValue(0) },
      feedProductionBatch: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]), aggregate: jest.fn().mockResolvedValue({ _sum: { producedQuantityKg: 0 } }) },
      feedProductionOrder: { count: jest.fn().mockResolvedValue(0) },
      purchaseOrder: { count: jest.fn().mockResolvedValue(0) },
      maintenanceRecord: { count: jest.fn().mockResolvedValue(0) },
      aiAlert: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      supplierInvoice: { aggregate: jest.fn().mockResolvedValue({ _sum: { balanceDue: 0 } }) },
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DashboardService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<DashboardService>(DashboardService);
  });

  describe("liveInventoryValueByCategory", () => {
    it("groups batches by category and sorts descending", async () => {
      prisma.stockBatch.findMany.mockResolvedValue([
        { quantityRemaining: 10, unitCost: 5, product: { category: { name: "Poultry" } } },
        { quantityRemaining: 20, unitCost: 3, product: { category: { name: "Feed" } } },
        { quantityRemaining: 5, unitCost: 10, product: { category: { name: "Poultry" } } },
      ]);

      const result = await (service as any).liveInventoryValueByCategory(makeUser(), {});

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe("inventory_value");
      // Poultry: 10*5 + 5*10 = 100; Feed: 20*3 = 60 → Poultry first
      expect(result[0].data[0].label).toBe("Poultry");
      expect(result[0].data[0].value).toBe(100);
      expect(result[0].data[1].label).toBe("Feed");
      expect(result[0].data[1].value).toBe(60);
    });

    it("falls back to Uncategorised when product has no category", async () => {
      prisma.stockBatch.findMany.mockResolvedValue([
        { quantityRemaining: 4, unitCost: 2.5, product: { category: null } },
      ]);

      const result = await (service as any).liveInventoryValueByCategory(makeUser(), {});

      expect(result[0].data[0].label).toBe("Uncategorised");
      expect(result[0].data[0].value).toBe(10);
    });

    it("propagates a prisma error instead of silently returning empty data (H23)", async () => {
      // A silent empty-data fallback here is indistinguishable from
      // "genuinely no inventory this period" — it must fail loudly instead
      // (executive() converts this into a proper 500 for the caller).
      prisma.stockBatch.findMany.mockRejectedValue(new Error("db error"));

      await expect((service as any).liveInventoryValueByCategory(makeUser(), {})).rejects.toThrow("db error");
    });
  });

  describe("liveProfitabilityByProduct", () => {
    const range = { start: new Date("2024-01-01"), end: new Date("2024-12-31") };

    it("groups rows by product name, aggregates profit, and sorts descending", async () => {
      prisma.productProfitability.findMany.mockResolvedValue([
        { productName: "Broiler", grossProfit: 300 },
        { productName: "Soya Oil", grossProfit: 500 },
        { productName: "Broiler", grossProfit: 200 },
      ]);

      const result = await (service as any).liveProfitabilityByProduct("company-1", range);

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe("gross_profit");
      // Both are 500; stable sort keeps insertion order → Broiler first (seen first)
      expect(result[0].data[0].label).toBe("Broiler");
      expect(result[0].data[0].value).toBe(500);
      expect(result[0].data[1].label).toBe("Soya Oil");
      expect(result[0].data[1].value).toBe(500);
    });

    it("rounds values to 2 decimal places", async () => {
      prisma.productProfitability.findMany.mockResolvedValue([
        { productName: "Feed", grossProfit: 100.3333 },
        { productName: "Feed", grossProfit: 200.6667 },
      ]);

      const result = await (service as any).liveProfitabilityByProduct("company-1", range);

      expect(result[0].data[0].value).toBe(301);
    });

    it("propagates a prisma error instead of silently returning empty data (H23)", async () => {
      prisma.productProfitability.findMany.mockRejectedValue(new Error("db error"));

      await expect((service as any).liveProfitabilityByProduct("company-1", range)).rejects.toThrow("db error");
    });
  });

  describe("summary — scope filtering (H13)", () => {
    it("scopes queries to the actor's own branch/warehouse/farm when they have assignments", async () => {
      await service.summary(makeUser({ branchIds: ["branch-1"], warehouseIds: ["wh-1"], farmIds: ["farm-1"] }));

      const salesWhere = prisma.salesOrder.aggregate.mock.calls[0][0].where;
      expect(salesWhere.branchId).toEqual({ in: ["branch-1"] });
      expect(salesWhere.warehouseId).toEqual({ in: ["wh-1"] });

      const flockWhere = prisma.flockBatch.findMany.mock.calls[0][0].where;
      expect(flockWhere.farmId).toEqual({ in: ["farm-1"] });
    });

    it("applies no scope filter for a global-access user", async () => {
      await service.summary(makeUser({ hasGlobalAccess: true }));

      const salesWhere = prisma.salesOrder.aggregate.mock.calls[0][0].where;
      expect(salesWhere.branchId).toBeUndefined();
      expect(salesWhere.warehouseId).toBeUndefined();
    });

    it("applies no scope filter for a user with zero assignments (unrestricted by convention)", async () => {
      await service.summary(makeUser());

      const salesWhere = prisma.salesOrder.aggregate.mock.calls[0][0].where;
      expect(salesWhere.branchId).toBeUndefined();
      expect(salesWhere.warehouseId).toBeUndefined();
    });

    it("H-BUG (DB stability audit, 2026-08-16): filters deletedAt on both SalesOrder queries — a deleted order no longer inflates monthly revenue or the open-orders count", async () => {
      await service.summary(makeUser());

      expect(prisma.salesOrder.aggregate.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.salesOrder.count.mock.calls[0][0].where.deletedAt).toBeNull();
    });
  });

  describe("myDuties / farmOperationsToday — empty-array convention consistency (H13)", () => {
    it("myDuties treats an empty farmIds array as unrestricted, not 'show nothing'", async () => {
      await service.myDuties(makeUser({ farmIds: [], productionSiteIds: [] }));

      // Previously hasFarms would be false here and every farm-scoped count
      // would be skipped entirely (-1/"N/A"). Now the query always runs,
      // unrestricted since the array is empty.
      const eggWhere = prisma.eggProductionRecord.count.mock.calls[0][0].where;
      expect(eggWhere.farmId).toBeUndefined();
    });

    it("myDuties scopes to the actor's own farms when they do have assignments", async () => {
      await service.myDuties(makeUser({ farmIds: ["farm-1"] }));

      const eggWhere = prisma.eggProductionRecord.count.mock.calls[0][0].where;
      expect(eggWhere.farmId).toEqual({ in: ["farm-1"] });
    });

    it("farmOperationsToday treats an empty farmIds array as unrestricted, not the '__' sentinel", async () => {
      await service.farmOperationsToday(makeUser({ farmIds: [] }));

      const eggWhere = prisma.eggProductionRecord.findMany.mock.calls[0][0].where;
      expect(eggWhere.farmId).toBeUndefined();
    });
  });

  describe("summary — sensitive fields are gated by domain permission, not just PLATFORM_READ (C4)", () => {
    beforeEach(() => {
      prisma.salesOrder.aggregate.mockResolvedValue({ _sum: { totalAmount: 5000, balanceDue: 0 } });
      prisma.salesOrder.count.mockResolvedValue(7);
      // A single batch with no mortality/transfers yet — openingBirdCount and
      // currentLiveBirds are the same number here, so this keeps every
      // existing assertion below valid while exercising the new query shape.
      prisma.flockBatch.findMany.mockResolvedValue([
        { openingBirdCount: 1200, mortalityRecords: [], poultryTransferRecords: [] }
      ]);
    });

    it("omits revenue/orders and birds (undefined, not a fake zero) when the caller holds only the base permission", async () => {
      const result = await service.summary(makeUser({ permissions: [] }));

      expect(result.data.totalRevenue).toBeUndefined();
      expect(result.data.openOrders).toBeUndefined();
      expect(result.data.totalBirds).toBeUndefined();
    });

    it("returns real revenue/orders when the caller holds SALES_READ, but still hides bird count", async () => {
      const result = await service.summary(makeUser({ permissions: ["sales.read"] }));

      expect(result.data.totalRevenue).toBe(5000);
      expect(result.data.openOrders).toBe(7);
      expect(result.data.totalBirds).toBeUndefined();
    });

    it("returns real revenue via FINANCE_READ too, not only SALES_READ", async () => {
      const result = await service.summary(makeUser({ permissions: ["finance.read"] }));
      expect(result.data.totalRevenue).toBe(5000);
    });

    it("returns real bird count when the caller holds POULTRY_READ, but still hides revenue", async () => {
      const result = await service.summary(makeUser({ permissions: ["poultry.read"] }));

      expect(result.data.totalBirds).toBe(1200);
      expect(result.data.totalRevenue).toBeUndefined();
    });

    it("returns everything for a global-access user regardless of their permissions list", async () => {
      const result = await service.summary(makeUser({ permissions: [], hasGlobalAccess: true }));

      expect(result.data.totalRevenue).toBe(5000);
      expect(result.data.totalBirds).toBe(1200);
    });
  });

  describe("summary/executive — totalBirds reflects live mortality/transfers, not each batch's static opening count (2026-08-26)", () => {
    it("subtracts mortality and outgoing transfers from openingBirdCount instead of summing raw opening counts", async () => {
      prisma.flockBatch.findMany.mockResolvedValue([
        {
          openingBirdCount: 5000,
          mortalityRecords: [{ birdCount: 40 }, { birdCount: 10 }],
          poultryTransferRecords: [{ birdCount: 200, isFullBatchRelocation: false, fromFarmId: "farm-1", toFarmId: "farm-2", status: "COMPLETED" }]
        },
        {
          openingBirdCount: 5000,
          mortalityRecords: [],
          poultryTransferRecords: []
        }
      ]);

      const result = await service.summary(makeUser({ permissions: ["poultry.read"] }));

      // Old behavior: 5000 + 5000 = 10000, forever, regardless of deaths.
      // Correct: (5000 - 40 - 10 - 200) + 5000 = 9750.
      expect(result.data.totalBirds).toBe(9750);
    });

    it("does not subtract a cancelled transfer or a whole-batch relocation, matching PoultryService.currentLiveBirds", async () => {
      prisma.flockBatch.findMany.mockResolvedValue([
        {
          openingBirdCount: 1000,
          mortalityRecords: [],
          poultryTransferRecords: [
            { birdCount: 300, isFullBatchRelocation: false, fromFarmId: "farm-1", toFarmId: "farm-2", status: "CANCELLED" },
            { birdCount: 400, isFullBatchRelocation: true, fromFarmId: "farm-1", toFarmId: "farm-2", status: "COMPLETED" },
            { birdCount: 100, isFullBatchRelocation: false, fromFarmId: "farm-1", toFarmId: "farm-1", status: "COMPLETED" }
          ]
        }
      ]);

      const result = await service.summary(makeUser({ permissions: ["poultry.read"] }));

      expect(result.data.totalBirds).toBe(1000);
    });

    it("floors a single batch at 0 rather than letting it drag the company-wide total negative", async () => {
      prisma.flockBatch.findMany.mockResolvedValue([
        { openingBirdCount: 100, mortalityRecords: [{ birdCount: 150 }], poultryTransferRecords: [] },
        { openingBirdCount: 500, mortalityRecords: [], poultryTransferRecords: [] }
      ]);

      const result = await service.summary(makeUser({ permissions: ["poultry.read"] }));

      // max(0, 100 - 150) + 500 = 0 + 500 = 500, not -50 + 500 = 450.
      expect(result.data.totalBirds).toBe(500);
    });
  });

  describe("liveInventoryValueByCategory — now scoped by location, not just companyId (C4)", () => {
    it("applies the actor's branch/farm/warehouse/site scope to the underlying query", async () => {
      prisma.stockBatch.findMany.mockResolvedValue([]);
      await (service as any).liveInventoryValueByCategory(makeUser({ warehouseIds: ["wh-1"] }), {});

      const where = prisma.stockBatch.findMany.mock.calls[0][0].where;
      expect(where.warehouseId).toEqual({ in: ["wh-1"] });
    });

    it("applies no restriction for a global-access user", async () => {
      prisma.stockBatch.findMany.mockResolvedValue([]);
      await (service as any).liveInventoryValueByCategory(makeUser({ hasGlobalAccess: true }), {});

      const where = prisma.stockBatch.findMany.mock.calls[0][0].where;
      expect(where.warehouseId).toBeUndefined();
    });
  });

  describe("computeMetricValues — the four previously-unscoped queries are now location-scoped (C4)", () => {
    beforeEach(() => {
      prisma.stockBatch.findMany.mockResolvedValue([]);
    });

    function callComputeMetricValues(user: AuthenticatedUser) {
      const range = { start: new Date("2026-01-01"), end: new Date("2026-01-31") };
      return (service as any).computeMetricValues(user, {}, range);
    }

    it("scopes stockExpiryAlert (lowStockAlerts) to the actor's branch/warehouse/site", async () => {
      await callComputeMetricValues(makeUser({ warehouseIds: ["wh-1"] }));
      const where = prisma.stockExpiryAlert.count.mock.calls[0][0].where;
      expect(where.warehouseId).toEqual({ in: ["wh-1"] });
    });

    it("scopes feedProductionOrder (pendingProductionOrders) to the actor's branch/site", async () => {
      await callComputeMetricValues(makeUser({ productionSiteIds: ["site-1"] }));
      const where = prisma.feedProductionOrder.count.mock.calls[0][0].where;
      expect(where.productionSiteId).toEqual({ in: ["site-1"] });
    });

    it("scopes maintenanceRecord (machineMaintenanceAlerts) to the actor's full location scope", async () => {
      await callComputeMetricValues(makeUser({ farmIds: ["farm-1"] }));
      const where = prisma.maintenanceRecord.count.mock.calls[0][0].where;
      expect(where.farmId).toEqual({ in: ["farm-1"] });
    });

    it("scopes stockBatch (currentInventoryValue) to the actor's full location scope", async () => {
      await callComputeMetricValues(makeUser({ branchIds: ["branch-1"] }));
      const where = prisma.stockBatch.findMany.mock.calls[0][0].where;
      expect(where.branchId).toEqual({ in: ["branch-1"] });
    });

    it("applies no restriction on any of the four for a global-access user", async () => {
      await callComputeMetricValues(makeUser({ hasGlobalAccess: true }));
      expect(prisma.stockExpiryAlert.count.mock.calls[0][0].where.warehouseId).toBeUndefined();
      expect(prisma.feedProductionOrder.count.mock.calls[0][0].where.productionSiteId).toBeUndefined();
      expect(prisma.maintenanceRecord.count.mock.calls[0][0].where.farmId).toBeUndefined();
      expect(prisma.stockBatch.findMany.mock.calls[0][0].where.branchId).toBeUndefined();
    });

    it("leaves purchaseOrder (pendingPurchaseApprovals) unscoped — the model has no location columns", async () => {
      await callComputeMetricValues(makeUser({ branchIds: ["branch-1"] }));
      const where = prisma.purchaseOrder.count.mock.calls[0][0].where;
      expect(where.branchId).toBeUndefined();
    });

    it("propagates a single sub-query's failure instead of silently substituting a fake 0 (H23)", async () => {
      // Previously every sub-query here ended in .catch(() => 0) — a single
      // transient failure silently became a fake 0 instead of failing the
      // whole computeMetricValues() call.
      prisma.aiAlert.count.mockRejectedValue(new Error("db blip"));
      await expect(callComputeMetricValues(makeUser())).rejects.toThrow("db blip");
    });
  });

  describe("computeMetricValues / liveCharts — soft-deleted records no longer count toward the KPIs (L-BUG, 2026-08-13)", () => {
    beforeEach(() => {
      prisma.stockBatch.findMany.mockResolvedValue([]);
      prisma.productProfitability.findMany.mockResolvedValue([]);
    });

    function callComputeMetricValues(user: AuthenticatedUser) {
      const range = { start: new Date("2026-01-01"), end: new Date("2026-01-31") };
      return (service as any).computeMetricValues(user, {}, range);
    }

    function callLiveCharts(user: AuthenticatedUser) {
      const range = { start: new Date("2026-01-01"), end: new Date("2026-01-31") };
      return (service as any).liveCharts(user, {}, range);
    }

    it("filters deletedAt on every aggregate that feeds the executive KPI tiles", async () => {
      await callComputeMetricValues(makeUser());
      expect(prisma.eggProductionRecord.aggregate.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.mortalityRecord.aggregate.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedConsumptionRecord.aggregate.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedProductionBatch.aggregate.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.soyaBeanIntake.aggregate.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedProductionOrder.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.maintenanceRecord.count.mock.calls[0][0].where.deletedAt).toBeNull();
    });

    it("filters deletedAt on every query feeding the trend charts", async () => {
      await callLiveCharts(makeUser());
      expect(prisma.eggProductionRecord.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.mortalityRecord.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedProductionBatch.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.soyaBeanIntake.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
    });

    it("a deleted mortality/feed record no longer contributes to the KPI total (end-to-end through the mock)", async () => {
      // Simulates what the deletedAt filter actually protects against: a
      // mock that behaves like Prisma actually filtering deletedAt: null
      // returns 0 once the underlying record is "deleted", instead of the
      // stale value a query with no deletedAt filter would keep returning.
      prisma.mortalityRecord.aggregate.mockImplementation((args: any) =>
        Promise.resolve(args.where.deletedAt === null ? { _sum: { birdCount: 0 } } : { _sum: { birdCount: 25 } })
      );
      const result = await callComputeMetricValues(makeUser());
      expect(result.mortalityToday).toBe(0);
    });
  });

  describe("myDuties / farmOperationsToday — soft-deleted records no longer count as 'done today' (L-BUG, 2026-08-13)", () => {
    it("myDuties filters deletedAt on every duty-completion count", async () => {
      // hasGlobalAccess so every permission-gated query (canSales/canStock/
      // canSoya) actually runs instead of short-circuiting to Promise.resolve(-1).
      await service.myDuties(makeUser({ hasGlobalAccess: true }));
      expect(prisma.eggProductionRecord.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedConsumptionRecord.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.mortalityRecord.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.dailyPoultryRecord.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedProductionBatch.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.salesOrder.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.stockMovement.count.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.soyaBeanIntake.count.mock.calls[0][0].where.deletedAt).toBeNull();
    });

    it("farmOperationsToday filters deletedAt on every farm/site completion lookup", async () => {
      await service.farmOperationsToday(makeUser());
      expect(prisma.eggProductionRecord.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedConsumptionRecord.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.mortalityRecord.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.dailyPoultryRecord.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
      expect(prisma.feedProductionBatch.findMany.mock.calls[0][0].where.deletedAt).toBeNull();
    });
  });

  describe("executive — a failure anywhere surfaces as a real error, not a corrupted period-over-period comparison (H23)", () => {
    beforeEach(() => {
      prisma.stockBatch.findMany.mockResolvedValue([]);
      prisma.productProfitability.findMany.mockResolvedValue([]);
    });

    it("resolves normally on the happy path", async () => {
      await expect(service.executive(makeUser({ hasGlobalAccess: true }), {} as never)).resolves.toBeDefined();
    });

    it("converts a failure in the current-period metrics into a real 500, not a fake 'down 100%' delta", async () => {
      // Would previously have rendered as a fake 0 for just the current
      // period, diffed against a real prior-period value, showing
      // management a fabricated "down 100%" swing instead of an error.
      prisma.aiAlert.count.mockRejectedValueOnce(new Error("db blip"));

      await expect(service.executive(makeUser({ hasGlobalAccess: true }), {} as never)).rejects.toThrow(
        "Executive dashboard failed to load"
      );
    });
  });

  describe("executive — 'today' cards reflect a real calendar day, not the trend-range filter (2026-09-04)", () => {
    beforeEach(() => {
      prisma.stockBatch.findMany.mockResolvedValue([]);
      prisma.productProfitability.findMany.mockResolvedValue([]);
    });

    function daySpanHours(args: any): number {
      // executiveSections() also fires "to date" aggregates with no recordDate
      // filter — treat those as a huge span so they never match the < 25h
      // "today" branch the tests below assert on.
      const r = args?.where?.recordDate;
      if (!r) return Number.MAX_SAFE_INTEGER;
      return (new Date(r.lte).getTime() - new Date(r.gte).getTime()) / 3600000;
    }

    it("computes mortalityToday from a single day, even with a 30-day startDate/endDate filter applied", async () => {
      prisma.mortalityRecord.aggregate.mockImplementation((args: any) =>
        Promise.resolve({ _sum: { birdCount: daySpanHours(args) < 25 ? 7 : 500 } })
      );

      const result = await service.executive(makeUser({ hasGlobalAccess: true }), {
        startDate: "2026-08-01", endDate: "2026-08-31"
      } as never);

      const card = result.data.summary.find((c: { key: string }) => c.key === "mortalityToday");
      expect(card?.value).toBe(7);
    });

    it("a `day` param picks a specific earlier date (for the day itself and its prior-day delta)", async () => {
      const dailySpanDates: string[] = [];
      prisma.eggProductionRecord.aggregate.mockImplementation((args: any) => {
        if (daySpanHours(args) < 25) dailySpanDates.push(new Date(args.where.recordDate.gte).toISOString().slice(0, 10));
        return Promise.resolve({ _sum: { goodEggs: 0, crackedEggs: 0, dirtyEggs: 0, brokenEggs: 0, rejectedEggs: 0 } });
      });

      const result = await service.executive(makeUser({ hasGlobalAccess: true }), { day: "2026-08-15" } as never);

      expect(dailySpanDates.sort()).toEqual(["2026-08-14", "2026-08-15"]);
      expect(result.data.filters.day).toBe("2026-08-15");
    });

    it("the '(selected period)' cards still move with the trend-range filter, even though the 'today' cards don't", async () => {
      prisma.mortalityRecord.aggregate.mockImplementation((args: any) =>
        Promise.resolve({ _sum: { birdCount: daySpanHours(args) < 25 ? 3 : 40 } })
      );

      const result = await service.executive(makeUser({ hasGlobalAccess: true }), {
        startDate: "2026-08-01", endDate: "2026-08-31", day: "2026-08-31"
      } as never);

      const today = result.data.summary.find((c: { key: string }) => c.key === "mortalityToday");
      const period = result.data.summary.find((c: { key: string }) => c.key === "mortalityPeriod");
      expect(today?.value).toBe(3);
      expect(period?.value).toBe(40);
    });
  });

  describe("executive — the owner's 5 module sections", () => {
    beforeEach(() => {
      prisma.stockBatch.findMany.mockResolvedValue([]);
      prisma.productProfitability.findMany.mockResolvedValue([]);
    });

    it("returns Poultry / Feed / Soya / Marketing / Inventory, every card carrying an href", async () => {
      prisma.warehouse.findMany.mockResolvedValue([
        { id: "wh-feed", name: "Jokas Feed", code: "JF", type: "FEED_STORE", farm: { name: "JOKASFARM" }, branch: { name: "Esaso" } },
        { id: "wh-egg", name: "Jokas Egg", code: "JE", type: "EGG_STORE", farm: { name: "JOKASFARM" }, branch: { name: "Esaso" } },
        { id: "wh-akoko", name: "Egg Store", code: "AES", type: "EGG_STORE", farm: { name: "Akoko Solutions" }, branch: { name: "Head Office" } },
      ]);

      const result = await service.executive(makeUser({ hasGlobalAccess: true }), {} as never);
      const sections = result.data.sections;

      expect(sections.map((s: { key: string }) => s.key)).toEqual(["poultry", "feed", "soya", "marketing", "inventory"]);
      for (const section of sections) {
        expect(section.cards.length).toBeGreaterThan(0);
        for (const card of section.cards) expect(card.href).toMatch(/^\//);
      }
      const inv = sections.find((s: { key: string }) => s.key === "inventory")!;
      expect(inv.cards.map((c: { label: string }) => c.label)).toEqual([
        "Esaso Feed Store", "Esaso Egg Store", "Akoko Solution Egg Store",
      ]);
      expect(inv.cards[2].href).toBe("/inventory/warehouses/wh-akoko");
    });

    it("mortality group carries to-date / period / this-week / today windows", async () => {
      prisma.mortalityRecord.aggregate.mockImplementation((args: any) => {
        const r = args?.where?.recordDate;
        if (!r) return Promise.resolve({ _sum: { birdCount: 900 } });          // to date
        const hours = (new Date(r.lte).getTime() - new Date(r.gte).getTime()) / 3600000;
        return Promise.resolve({ _sum: { birdCount: hours < 25 ? 4 : 120 } }); // today vs week/period
      });

      const result = await service.executive(makeUser({ hasGlobalAccess: true }), {} as never);
      const poultry = result.data.sections.find((s: { key: string }) => s.key === "poultry")!;
      const byKey = Object.fromEntries(poultry.cards.map((c: { key: string; value: number; sub?: string }) => [c.key, c]));
      expect(byKey.mortToDate.value).toBe(900);
      expect(byKey.mortToDate.sub).toBe("to date");
      expect(byKey.mort7.sub).toBe("this week");
      expect(byKey.mortToday.value).toBe(4);
    });

    // (2026-09-14) Live 500 on every executive dashboard load where a
    // warehouse was picked in the filter: the "stores" lookup here queries
    // the Warehouse table itself, but was spreading the generic
    // warehouseId-shaped filter meant for tables that *reference* a
    // warehouse — Warehouse's own key is `id`, and Prisma rejects an unknown
    // `warehouseId` argument outright. No test caught it because every prior
    // test here calls executive() with no warehouseId filter at all, where
    // the broken spread was just `{}` and never got a chance to fail.
    it("filters the Warehouse table by id, not a warehouseId argument it doesn't have, when a warehouse is selected", async () => {
      prisma.warehouse.findMany.mockResolvedValue([]);

      await service.executive(makeUser({ hasGlobalAccess: true }), { warehouseId: "wh-feed" } as never);

      expect(prisma.warehouse.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ id: "wh-feed" }) })
      );
      const where = prisma.warehouse.findMany.mock.calls[0][0].where;
      expect(where.warehouseId).toBeUndefined();
    });
  });
});

describe("DashboardService — laying percentage on the owner's egg cards", () => {
  const prisma = {
    eggProductionRecord: { groupBy: jest.fn() },
    flockBatch: { findMany: jest.fn() }
  };
  const service = new DashboardService(prisma as never) as unknown as {
    layingPercent(companyId: string, farm: object, range: { gte: Date; lte: Date }): Promise<number | null>;
  };
  const range = { gte: new Date("2026-12-01"), lte: new Date("2026-12-02") };
  const flock = (id: string, birds: number) => ({ id, openingBirdCount: birds, mortalityRecords: [], poultryTransferRecords: [], countAdjustments: [] });
  const day = (flockBatchId: string, goodEggs: number) => ({ flockBatchId, _sum: { goodEggs } });

  it("divides eggs by birds and days, ignoring flocks that recorded no eggs", async () => {
    prisma.flockBatch.findMany.mockResolvedValue([flock("a", 100), flock("pullets", 900)]);
    prisma.eggProductionRecord.groupBy.mockResolvedValue([day("a", 80), day("a", 70)]);
    await expect(service.layingPercent("c1", {}, range)).resolves.toBe(75);
  });

  it("is empty, not zero, when nothing was recorded", async () => {
    prisma.eggProductionRecord.groupBy.mockResolvedValue([]);
    await expect(service.layingPercent("c1", {}, range)).resolves.toBeNull();
  });
});

describe("DashboardService — the dashboard filter's branch and poultry batch", () => {
  it("narrows a calendar figure to the chosen branch and batch", async () => {
    const aggregate = jest.fn().mockResolvedValue({ _sum: { birdCount: 7 } });
    const service = new DashboardService({ mortalityRecord: { aggregate } } as never);
    const user = { companyId: "c1", hasGlobalAccess: true, branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [] } as never;

    await expect(service.periodFigure(user, { metric: "mortality", branchId: "b1", flockBatchId: "batch-1" })).resolves.toEqual({ data: { total: 7 } });
    expect(aggregate.mock.calls[0][0].where).toMatchObject({ companyId: "c1", branchId: "b1", flockBatchId: "batch-1" });
  });
});

describe("DashboardService — average feed per bird on the owner's feed card", () => {
  const prisma = {
    feedConsumptionRecord: { groupBy: jest.fn(), aggregate: jest.fn() },
    flockBatch: { findMany: jest.fn() }
  };
  const service = new DashboardService(prisma as never) as unknown as {
    feedPerBirdPerDay(companyId: string, farm: object, range: { gte: Date; lte: Date }): Promise<number | null>;
    periodFigure(user: never, query: object): Promise<{ data: Record<string, number | null> }>;
  };
  const range = { gte: new Date("2026-12-01"), lte: new Date("2026-12-02") };
  const flock = (id: string, birds: number) => ({ id, openingBirdCount: birds, mortalityRecords: [], poultryTransferRecords: [], countAdjustments: [] });
  const day = (flockBatchId: string, quantityKg: number) => ({ flockBatchId, _sum: { quantityKg } });

  it("is grams of feed per bird per day: feed divided by birds and days, ignoring flocks with no feed recorded", async () => {
    prisma.flockBatch.findMany.mockResolvedValue([flock("a", 1000), flock("pullets", 900)]);
    prisma.feedConsumptionRecord.groupBy.mockResolvedValue([day("a", 110), day("a", 115)]); // 225 kg over 2 flock-days of 1,000 birds
    await expect(service.feedPerBirdPerDay("c1", {}, range)).resolves.toBe(112.5);
  });

  it("is empty, not zero, when there is no feed record or no live birds", async () => {
    prisma.feedConsumptionRecord.groupBy.mockResolvedValue([]);
    await expect(service.feedPerBirdPerDay("c1", {}, range)).resolves.toBeNull();
    prisma.flockBatch.findMany.mockResolvedValue([flock("a", 0)]);
    prisma.feedConsumptionRecord.groupBy.mockResolvedValue([day("a", 50)]);
    await expect(service.feedPerBirdPerDay("c1", {}, range)).resolves.toBeNull();
  });

  it("the calendar figure carries it next to the kilos", async () => {
    prisma.feedConsumptionRecord.aggregate.mockResolvedValue({ _sum: { quantityKg: 225 } });
    prisma.flockBatch.findMany.mockResolvedValue([flock("a", 1000)]);
    prisma.feedConsumptionRecord.groupBy.mockResolvedValue([day("a", 110), day("a", 115)]);
    const user = { companyId: "c1", hasGlobalAccess: true, branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [] } as never;
    await expect(service.periodFigure(user, { metric: "feedConsumed", startDate: "2026-12-01", endDate: "2026-12-02" })).resolves.toEqual({ data: { kg: 225, gramsPerBird: 112.5 } });
  });
});

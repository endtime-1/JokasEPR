import { AlertGenerationService } from "./alert-generation.service";

const mockPrisma = {
  flockBatch: { findMany: jest.fn() },
  mortalityRecord: { findMany: jest.fn() },
  eggProductionRecord: { findMany: jest.fn() },
  feedConsumptionRecord: { findMany: jest.fn() }
};

function makeService() {
  return new AlertGenerationService(mockPrisma as never, {} as never);
}

function makeFlock(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Flock ${id}`,
    openingBirdCount: 1000,
    farmId: "farm-1",
    farm: { name: "Farm A", branchId: "branch-1" },
    ...overrides
  };
}

describe("AlertGenerationService — anomaly jobs query once per company, not once per flock (M4)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("mortalityAnomaly issues a single batched mortalityRecord query for multiple flocks", async () => {
    mockPrisma.flockBatch.findMany.mockResolvedValue([makeFlock("f1"), makeFlock("f2"), makeFlock("f3")]);
    mockPrisma.mortalityRecord.findMany.mockResolvedValue([]);

    const service = makeService();
    const out: unknown[] = [];
    await (service as unknown as { mortalityAnomaly: (companyId: string, out: unknown[]) => Promise<void> }).mortalityAnomaly("company-1", out);

    expect(mockPrisma.mortalityRecord.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.mortalityRecord.findMany.mock.calls[0][0].where.flockBatchId).toEqual({ in: ["f1", "f2", "f3"] });
  });

  it("mortalityAnomaly still flags a genuine spike after grouping records in memory", async () => {
    mockPrisma.flockBatch.findMany.mockResolvedValue([makeFlock("f1")]);
    // baseline ~2/day for 11 days, then a 3-day spike to 20/day
    const baselineRows = Array.from({ length: 11 }, (_, i) => ({ flockBatchId: "f1", birdCount: 2, recordDate: new Date(Date.now() - (i + 3) * 86400000) }));
    const spikeRows = [0, 1, 2].map((i) => ({ flockBatchId: "f1", birdCount: 20, recordDate: new Date(Date.now() - i * 86400000) }));
    mockPrisma.mortalityRecord.findMany.mockResolvedValue([...spikeRows, ...baselineRows]);

    const service = makeService();
    const out: Array<{ category: string; entityId: string }> = [];
    await (service as unknown as { mortalityAnomaly: (companyId: string, out: Array<{ category: string; entityId: string }>) => Promise<void> }).mortalityAnomaly("company-1", out);

    expect(out).toHaveLength(1);
    expect(out[0].category).toBe("MORTALITY_ANOMALY");
    expect(out[0].entityId).toBe("f1");
  });

  it("mortalityAnomaly skips flocks with fewer than 7 records without erroring", async () => {
    mockPrisma.flockBatch.findMany.mockResolvedValue([makeFlock("f1")]);
    mockPrisma.mortalityRecord.findMany.mockResolvedValue([
      { flockBatchId: "f1", birdCount: 2 },
      { flockBatchId: "f1", birdCount: 2 }
    ]);

    const service = makeService();
    const out: unknown[] = [];
    await (service as unknown as { mortalityAnomaly: (companyId: string, out: unknown[]) => Promise<void> }).mortalityAnomaly("company-1", out);

    expect(out).toHaveLength(0);
  });

  it("eggProductionDrop issues a single batched eggProductionRecord query for multiple flocks", async () => {
    mockPrisma.flockBatch.findMany.mockResolvedValue([makeFlock("f1"), makeFlock("f2")]);
    mockPrisma.eggProductionRecord.findMany.mockResolvedValue([]);

    const service = makeService();
    const out: unknown[] = [];
    await (service as unknown as { eggProductionDrop: (companyId: string, out: unknown[]) => Promise<void> }).eggProductionDrop("company-1", out);

    expect(mockPrisma.eggProductionRecord.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eggProductionRecord.findMany.mock.calls[0][0].where.flockBatchId).toEqual({ in: ["f1", "f2"] });
  });

  it("feedConsumptionAnomaly issues a single batched feedConsumptionRecord query for multiple flocks", async () => {
    mockPrisma.flockBatch.findMany.mockResolvedValue([makeFlock("f1"), makeFlock("f2")]);
    mockPrisma.feedConsumptionRecord.findMany.mockResolvedValue([]);

    const service = makeService();
    const out: unknown[] = [];
    await (service as unknown as { feedConsumptionAnomaly: (companyId: string, out: unknown[]) => Promise<void> }).feedConsumptionAnomaly("company-1", out);

    expect(mockPrisma.feedConsumptionRecord.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.feedConsumptionRecord.findMany.mock.calls[0][0].where.flockBatchId).toEqual({ in: ["f1", "f2"] });
  });

  it("skips the query entirely when there are no active flocks", async () => {
    mockPrisma.flockBatch.findMany.mockResolvedValue([]);

    const service = makeService();
    const out: unknown[] = [];
    await (service as unknown as { mortalityAnomaly: (companyId: string, out: unknown[]) => Promise<void> }).mortalityAnomaly("company-1", out);

    expect(mockPrisma.mortalityRecord.findMany).not.toHaveBeenCalled();
  });
});

describe("AlertGenerationService.generateAll — one open alert per thing, and only serious ones ping", () => {
  const DETECTORS = ["mortalityAnomaly", "eggProductionDrop", "feedConsumptionAnomaly", "lowStockPrediction", "feedDemandForecast", "salesForecast", "customerReorderPrediction", "smartPricing", "soyaYieldAnomaly", "machineMaintenancePrediction", "customerDebtRisk", "supplierDelayRisk"];
  const prisma = { aiAlert: { findMany: jest.fn(), createMany: jest.fn().mockResolvedValue({ count: 0 }) } };
  const notifications = { broadcast: jest.fn().mockResolvedValue(undefined) };
  const raw = (category: string, entityId: string, severity: string) => ({ companyId: "c1", category, entityId, severity, title: `${category} ${entityId}`, message: "m", requiredPermission: "poultry.read" });

  function run(found: ReturnType<typeof raw>[], open: { category: string; entityId: string; severity: string }[]) {
    const service = new AlertGenerationService(prisma as never, notifications as never);
    const s = service as unknown as Record<string, unknown>;
    s.generateForecasts = jest.fn().mockResolvedValue(0);
    for (const d of DETECTORS) s[d] = jest.fn().mockResolvedValue(undefined);
    s.mortalityAnomaly = jest.fn(async (_c: string, out: unknown[]) => { out.push(...found); });
    prisma.aiAlert.findMany.mockResolvedValue(open);
    return service.generateAll("c1");
  }
  const created = () => (prisma.aiAlert.createMany.mock.calls[0]?.[0]?.data ?? []).map((a: { category: string; entityId: string }) => `${a.category}:${a.entityId}`);

  beforeEach(() => { jest.clearAllMocks(); prisma.aiAlert.createMany.mockResolvedValue({ count: 0 }); });

  it("does not make the same alert again while one is still open, even from an earlier day", async () => {
    await run([raw("MORTALITY_ANOMALY", "f1", "HIGH")], [{ category: "MORTALITY_ANOMALY", entityId: "f1", severity: "HIGH" }]);
    expect(prisma.aiAlert.createMany).not.toHaveBeenCalled();
    expect(prisma.aiAlert.findMany.mock.calls[0][0].where.status).toEqual({ in: ["UNREAD", "ACKNOWLEDGED"] });
  });

  it("makes it again when it has become more serious, and for things with no open alert", async () => {
    await run(
      [raw("MORTALITY_ANOMALY", "f1", "CRITICAL"), raw("MORTALITY_ANOMALY", "f2", "MEDIUM"), raw("MORTALITY_ANOMALY", "f3", "LOW")],
      [{ category: "MORTALITY_ANOMALY", entityId: "f1", severity: "HIGH" }, { category: "MORTALITY_ANOMALY", entityId: "f3", severity: "MEDIUM" }]
    );
    expect(created()).toEqual(["MORTALITY_ANOMALY:f1", "MORTALITY_ANOMALY:f2"]);
  });

  it("sends a notification only for high and critical alerts", async () => {
    await run([raw("MORTALITY_ANOMALY", "a", "LOW"), raw("MORTALITY_ANOMALY", "b", "MEDIUM"), raw("MORTALITY_ANOMALY", "c", "HIGH"), raw("MORTALITY_ANOMALY", "d", "CRITICAL")], []);
    expect(created()).toHaveLength(4);
    expect(notifications.broadcast.mock.calls.map((c) => c[2].title)).toEqual(["MORTALITY_ANOMALY c", "MORTALITY_ANOMALY d"]);
  });
});

describe("AlertsService.findAll — the Needs attention view", () => {
  it("OPEN means unread or acknowledged, and not past its expiry", async () => {
    const { AlertsService } = await import("./alerts.service");
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = { aiAlert: { findMany, count: jest.fn().mockResolvedValue(0) } };
    const service = new AlertsService(prisma as never, {} as never, {} as never);
    const user = { id: "u1", companyId: "c1", hasGlobalAccess: true, permissions: ["alerts.read", "poultry.read"], roles: [], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [] } as never;
    await service.findAll(user, { status: "OPEN" } as never);
    const where = findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ["UNREAD", "ACKNOWLEDGED"] });
    expect(JSON.stringify(where.AND)).toContain("expiresAt");
  });
});

import { FinProfitabilityService, productRow } from "./fin-profitability.service";

/** The farm and mill tables are stand-ins: this checks the arithmetic, the bag conversion and the no-double-count rules. */
const rows = (list: unknown[]) => ({ findMany: jest.fn().mockResolvedValue(list) });

describe("profitability", () => {
  it("claims no profit when there is no cost", () => {
    expect(productRow("A", "a", "unit", 2, 100, null)).toMatchObject({ cost: null, profit: null, marginPct: null });
    expect(productRow("B", "b", "50 kg bag", 10, 2000, 150)).toMatchObject({ cost: 1500, profit: 500, marginPct: 25 });
  });

  it("costs feed per 50 kg bag from the batches that have costs", async () => {
    const item = (productId: string, name: string, quantity: string, lineTotal: string, feedForm: string | null) => ({ productId, quantity, lineTotal, product: { name, sku: name, feedForm, _count: { feedFormulaFinishedProducts: 0 } } });
    const prisma = {
      finBook: { findUnique: jest.fn().mockResolvedValue(null) },
      salesOrder: rows([{ items: [item("p1", "Layer", "10", "2000", "MASH"), item("p2", "Sack", "4", "40", null)] }]),
      eggSale: rows([{ quantityCrates: "5", totalAmount: "250" }]),
      soyaSalesLink: rows([{ totalAmount: "900" }]),
      soyaProductionCost: rows([{ rawBeanCost: "500", laborCost: "50", packagingCost: "0", overheadCost: "0" }]),
      feedProductionBatch: rows([
        { finishedProductId: "p1", producedQuantityKg: "1000", costs: [{ rawMaterialCost: "2500", laborCost: "300", packagingCost: "100", overheadCost: "100" }] },
        { finishedProductId: "p1", producedQuantityKg: "5000", costs: [] }
      ])
    };
    const r = await new FinProfitabilityService(prisma as never).products("c", { from: "2027-01-01", to: "2027-01-31" });
    // 3,000 over 1,000 kg = 3 a kilo = 150 a bag; the uncosted batch is ignored.
    expect(r.rows[0]).toMatchObject({ product: "Layer", unit: "50 kg bag", unitCost: 150, cost: 1500, profit: 500 });
    expect(r.rows[1]).toMatchObject({ product: "Sack", cost: null });
    expect(r.totals).toMatchObject({ revenue: 2040, cost: 1500, profit: 500, uncosted: 1 });
    expect(r.soya).toEqual({ revenue: 900, cost: 550, profit: 350 });
    expect(r.eggs).toEqual({ crates: 5, revenue: 250 });
  });

  it("adds up a flock, never counting feed twice", async () => {
    const cost = (costType: string, amount: string) => ({ flockBatchId: "f1", costType, amount });
    const prisma = {
      finBook: { findUnique: jest.fn().mockResolvedValue(null) },
      flockBatch: rows([{ id: "f1", code: "F1", name: "Layers", birdType: "LAYER", openingBirdCount: 1000, startDate: new Date("2027-01-01"), status: "ACTIVE" }]),
      poultryCostRecord: rows([cost("CHICK_PURCHASE", "5000"), cost("FEED", "999"), cost("MEDICATION", "200"), cost("LABOR", "800")]),
      feedConsumptionRecord: rows([{ flockBatchId: "f1", quantityKg: "1000", costAmount: "3000" }]),
      eggProductionRecord: rows([{ flockBatchId: "f1", goodEggs: 3000 }]),
      mortalityRecord: rows([{ flockBatchId: "f1", birdCount: 100 }])
    };
    const [f] = await new FinProfitabilityService(prisma as never).flocks("c", {});
    expect(f).toMatchObject({ chicks: 5000, feed: 3000, health: 200, other: 800, total: 9000, birdsLeft: 900, costPerBird: 10, costPerCrate: 90, missingFeedCost: false });
  });
});

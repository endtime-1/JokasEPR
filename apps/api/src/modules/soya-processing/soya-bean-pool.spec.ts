import { SoyaProcessingService } from "./soya-processing.service";

/** Every usable kilo in the store is one pool: nothing is left stranded on a delivery and nothing is written off. */
type Lot = { id: string; batchNumber: string; quantityRemaining: number; unitCost: number; status: string };

function run(lots: Lot[], quantity: number, chosen?: string) {
  const tx = {
    stockBatch: {
      findMany: async ({ where }: { where: { batchNumber?: string; status?: { in: string[] } } }) =>
        lots.filter((l) => (where.batchNumber ? l.batchNumber === where.batchNumber : l.quantityRemaining > 0 && where.status!.in.includes(l.status))),
      updateMany: async ({ where, data }: { where: { id: string }; data: { quantityRemaining: { decrement: number } } }) => {
        const lot = lots.find((l) => l.id === where.id)!;
        lot.quantityRemaining = Math.round((lot.quantityRemaining - data.quantityRemaining.decrement) * 10_000) / 10_000;
        return { count: 1 };
      },
      aggregate: async () => ({ _sum: { quantityRemaining: lots.filter((l) => l.status === "QUARANTINED").reduce((n, l) => n + l.quantityRemaining, 0) } })
    }
  };
  const service = new SoyaProcessingService(...([{}, {}] as unknown as ConstructorParameters<typeof SoyaProcessingService>));
  return (service as unknown as { consumeBeanLots: (...a: unknown[]) => Promise<{ costTotal: number; lots: { batchNumber: string; kg: number }[] }> }).consumeBeanLots(tx, "c", "w", "p", quantity, chosen);
}
const lot = (batchNumber: string, quantityRemaining: number, unitCost = 5, status = "AVAILABLE"): Lot => ({ id: batchNumber, batchNumber, quantityRemaining, unitCost, status });
const taken = (r: { lots: { batchNumber: string; kg: number }[] }) => r.lots.map((l) => [l.batchNumber, l.kg]);

describe("soya beans are used as one pool, oldest first", () => {
  it("finishes the small old remainder before opening the next delivery", async () => {
    const lots = [lot("OLD", 20, 4), lot("BIG", 5000, 6)];
    const r = await run(lots, 1000);
    expect(taken(r)).toEqual([["OLD", 20], ["BIG", 980]]);
    expect(r.costTotal).toBe(20 * 4 + 980 * 6);
    expect(lots.map((l) => l.quantityRemaining)).toEqual([0, 4020]);
  });

  it("uses the chosen delivery first and carries on into the oldest others when it is not enough", async () => {
    const lots = [lot("A", 100), lot("B", 50), lot("C", 500)];
    expect(taken(await run(lots, 200, "B"))).toEqual([["B", 50], ["A", 100], ["C", 50]]);
  });

  it("can use every kilo in the store, including a lot wrongly marked used up, leaving nothing behind", async () => {
    const lots = [lot("A", 0.1), lot("B", 0.2), lot("C", 33.3, 5, "CONSUMED")];
    await run(lots, 33.6);
    expect(lots.map((l) => l.quantityRemaining)).toEqual([0, 0, 0]);
  });

  it("keeps what it does not need, and never touches beans on hold", async () => {
    const lots = [lot("HELD", 300, 5, "QUARANTINED"), lot("A", 100), lot("B", 100)];
    await run(lots, 150);
    expect(lots.map((l) => l.quantityRemaining)).toEqual([300, 0, 50]);
    await expect(run(lots, 100)).rejects.toThrow(/on hold/);
    await expect(run(lots, 10, "HELD")).rejects.toThrow(/Delivery HELD is on hold/);
  });
});

describe("putting stock back after a delete", () => {
  it("refills the most recently drawn lot first and never beyond what it received", async () => {
    const lots = [
      { id: "new", quantityReceived: 100, quantityRemaining: 70, status: "AVAILABLE" },
      { id: "old", quantityReceived: 50, quantityRemaining: 0, status: "CONSUMED" }
    ];
    const tx = {
      stockBatch: {
        findMany: async () => lots,
        updateMany: async ({ where, data }: { where: { id: string }; data: { quantityRemaining: { increment: number }; status?: string } }) => {
          const l = lots.find((x) => x.id === where.id)!;
          l.quantityRemaining += data.quantityRemaining.increment;
          if (data.status) l.status = data.status;
          return { count: 1 };
        }
      }
    };
    const service = new SoyaProcessingService(...([{}, {}] as unknown as ConstructorParameters<typeof SoyaProcessingService>));
    await (service as unknown as { returnToLots: (...a: unknown[]) => Promise<void> }).returnToLots(tx, "c", "w", "p", 45);
    expect(lots.map((l) => [l.quantityRemaining, l.status])).toEqual([[100, "AVAILABLE"], [15, "AVAILABLE"]]);
  });
});

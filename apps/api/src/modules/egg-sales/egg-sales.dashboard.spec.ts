import { DashInput, DashMovement, buildEggDashboard } from "./egg-sales.dashboard";

const at = (d: string) => new Date(`${d}T10:00:00.000Z`);
const mv = (warehouseId: string, type: string, qty: number, date: string, extra: Partial<DashMovement> = {}): DashMovement =>
  ({ warehouseId, type, qty, date: at(date), toWarehouseId: null, referenceType: null, referenceId: null, ...extra });

const input: DashInput = {
  perCrate: 30,
  today: at("2026-06-10"),
  stores: [{ id: "farm", name: "Farm store", onHand: 18 }, { id: "shop", name: "Shop store", onHand: 14 }],
  movements: [
    mv("farm", "PRODUCTION_OUTPUT", 100, "2026-05-01"),
    mv("farm", "PRODUCTION_OUTPUT", 50, "2026-06-02"),
    mv("farm", "ADJUSTMENT_OUT", 5, "2026-06-03", { referenceType: "EggProductionRecord" }),
    mv("farm", "TRANSFER", 60, "2026-06-04", { toWarehouseId: "shop" }),
    mv("shop", "TRANSFER", 58, "2026-06-04", { toWarehouseId: "shop" }),
    mv("shop", "SALE_DISPATCH", 40, "2026-06-05", { referenceType: "EggSale", referenceId: "s1" }),
    mv("shop", "SALE_DISPATCH", 10, "2026-06-06", { referenceType: "EggSale", referenceId: "voided" }),
    mv("shop", "RETURN_IN", 10, "2026-06-06", { referenceType: "EggSale", referenceId: "voided" }),
    mv("shop", "WASTE", 4, "2026-06-07"),
    mv("farm", "ADJUSTMENT_OUT", 67, "2026-06-07")
  ],
  sales: [{ id: "s1", number: "ES-1", date: at("2026-06-05"), warehouseId: "shop", buyer: "Ama", crates: 40, pieces: 1200, unitPrice: 50, amount: 2000, notes: null }]
};

describe("egg sales dashboard", () => {
  it("follows every crate from opening stock to closing stock", () => {
    const d = buildEggDashboard(input, { from: at("2026-06-01"), to: at("2026-06-10") });
    expect(d.flows).toEqual({ opening: 100, collected: 45, bought: 0, adjustedUp: 0, movedIn: 58, sold: 40, movedOut: 60, writtenOff: 71, otherOut: 0, closing: 32 });
    const f = d.flows;
    expect(f.opening + f.collected + f.bought + f.adjustedUp + f.movedIn - f.sold - f.movedOut - f.writtenOff - f.otherOut).toBe(f.closing);
    expect(d.stock.agrees).toBe(true);
    expect(d.daily[d.daily.length - 1].stock).toBe(32);
  });

  it("totals the sales and compares with the days before", () => {
    const d = buildEggDashboard(input, { from: at("2026-06-01"), to: at("2026-06-10") });
    expect(d.totals).toMatchObject({ count: 1, crates: 40, revenue: 2000, avgPrice: 50, buyers: 1 });
    expect(d.previous).toMatchObject({ count: 0, revenue: 0 });
    expect(d.withoutStockOut).toBe(0);
    expect(d.stock.daysOfCover).toBe(24);
  });

  it("covers everything when no period is chosen", () => {
    const d = buildEggDashboard(input);
    expect(d.previous).toBeNull();
    expect(d.flows.opening).toBe(0);
    expect(d.flows.collected).toBe(145);
    expect(d.period.firstDate).toBe("2026-05-01");
  });
});

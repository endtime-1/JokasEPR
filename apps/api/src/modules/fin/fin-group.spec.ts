import { FinGroupService, looksLike } from "./fin-group.service";

describe("combined report", () => {
  it("recognises the other company by a distinctive word, not by words like farm", () => {
    expect(looksLike("Jokas Farm", "Jokas")).toBe(true);
    expect(looksLike("AKOKO SOLUTIONS LTD", "Akoko Solutions")).toBe(true);
    expect(looksLike("Mensah Farm", "Jokas Farms")).toBe(false);
    expect(looksLike("Kofi Solutions", "Akoko Solutions")).toBe(false);
  });

  const build = () => {
    const books = { listFor: jest.fn().mockResolvedValue([{ id: "a", name: "Akoko Solutions" }, { id: "j", name: "Jokas" }]) };
    const figures: Record<string, { revenue: number; costOfSales: number; opex: number; cash: number; assets: number; liabilities: number }> = {
      a: { revenue: 1000, costOfSales: 400, opex: 100, cash: 300, assets: 900, liabilities: 100 },
      j: { revenue: 800, costOfSales: 500, opex: 50, cash: 200, assets: 700, liabilities: 300 }
    };
    const reports = {
      profitAndLoss: async (id: string) => ({ totals: { revenue: figures[id].revenue, costOfSales: figures[id].costOfSales, operatingExpenses: figures[id].opex, netProfit: figures[id].revenue - figures[id].costOfSales - figures[id].opex } }),
      balanceSheet: async (id: string) => ({ assets: { total: figures[id].assets }, liabilities: { total: figures[id].liabilities }, equity: { total: figures[id].assets - figures[id].liabilities }, balanced: true }),
      cashFlow: async (id: string) => ({ closingCash: figures[id].cash })
    };
    const day = new Date("2027-02-01");
    const prisma = {
      finContact: { findMany: async ({ where }: { where: { companyId: string } }) => (where.companyId === "a" ? [{ id: "c1", name: "Jokas Farm" }, { id: "c2", name: "Ama" }] : [{ id: "s1", name: "Akoko Solutions" }]) },
      finInvoice: { findMany: async ({ where }: { where: { contactId: string } }) => (where.contactId === "c1" ? [{ issueDate: day, total: "300", taxTotal: "0", balanceDue: "120" }] : []) },
      finBill: { findMany: async ({ where }: { where: { contactId: string } }) => (where.contactId === "s1" ? [{ billDate: day, total: "300", taxTotal: "0", balanceDue: "120" }] : []) }
    };
    return new FinGroupService(prisma as never, books as never, reports as never);
  };
  const user = { id: "u", companyId: "a", hasGlobalAccess: true };

  it("adds the companies and takes out what they sold to each other", async () => {
    const r = await build().report(user, { from: "2027-01-01", to: "2027-12-31" });
    expect(r.added.revenue).toBe(1800);
    expect(r.group).toMatchObject({ revenue: 1500, costOfSales: 600, netProfit: 750, cash: 500, assets: 1480, liabilities: 280 });
    expect(r.group.assets - r.group.liabilities).toBe(r.group.equity);
    expect(r.mismatch).toEqual({ salesVersusPurchases: 0, owedVersusOwing: 0 });
    expect(r.internal.map((i) => i.contact)).toEqual(["Jokas Farm", "Akoko Solutions"]);
  });

  it("leaves a contact in when the reader says it is an outsider, and shows the difference", async () => {
    const r = await build().report(user, { from: "2027-01-01", to: "2027-12-31", keep: "s1" });
    expect(r.mismatch).toEqual({ salesVersusPurchases: 300, owedVersusOwing: 120 });
    expect(r.group.costOfSales).toBe(900);
  });
});

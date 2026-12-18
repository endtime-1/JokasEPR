/**
 * Finance v2 budgets and purchase orders (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-planning
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPlanningService, spread } from "./fin-planning.service";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

describe("budget spread", () => {
  it("adds back to the yearly figure exactly", () => {
    expect(spread(1000).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(spread(1200)).toEqual(Array(12).fill(100));
  });
});

maybe("finance v2 budgets and purchase orders (real database)", () => {
  let prisma: PrismaClient;
  let planning: FinPlanningService;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let ledger: FinLedgerService;
  const user = "user-1";
  const boss = "user-2";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    ledger = new FinLedgerService(p, numbering, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    planning = new FinPlanningService(p, audit, numbering, new FinBillsService(p, audit, numbering, ledger, new FinTaxService(p, audit), new FinStockService(p)));
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function build() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    return { companyId, acc };
  }

  it("compares actual with budget up to the chosen month, and zero removes a budget", async () => {
    const c = await build();
    const fuel = await c.acc("6320");
    await planning.setBudget(c.companyId, user, { year: 2026, accountId: fuel, annual: "1200" }, meta);
    await ledger.post({ companyId: c.companyId, userId: user, entryDate: "2026-02-10", description: "Fuel", sourceModule: "TEST", sourceId: randomUUID(), lines: [{ accountId: fuel, debit: "250" }, { role: "cash", credit: "250" }] });
    const r = await planning.budget(c.companyId, 2026, 3);
    expect(r.rows.find((x) => x.accountId === fuel)).toMatchObject({ annual: 1200, budgetToDate: 300, actual: 250, difference: 50, usedPct: 83 });
    expect((await planning.budget(c.companyId, 2026, 1)).rows.find((x) => x.accountId === fuel)).toMatchObject({ actual: 0, budgetToDate: 100 });
    await expect(planning.setBudget(c.companyId, user, { year: 2026, accountId: await c.acc("1110"), annual: 1 }, meta)).rejects.toThrow(/income and expense/);
    await planning.setBudget(c.companyId, user, { year: 2026, accountId: fuel, annual: 0 }, meta);
    expect(await prisma.finBudget.count({ where: { companyId: c.companyId } })).toBe(0);
  });

  it("raises an order, needs a second person to approve, and turns it into one draft bill", async () => {
    const c = await build();
    const supplier = await contacts.create(c.companyId, user, { name: "Maize Co", isSupplier: true, isCustomer: false }, meta);
    const o = await planning.createOrder(c.companyId, user, { contactId: supplier.id, orderDate: "2026-03-01", lines: [{ description: "Maize", quantity: "10", unitCost: "250" }] }, meta);
    expect(o.number).toBe("PO-2026-0001");
    await expect(planning.toBill(c.companyId, user, o.id, { billDate: "2026-03-05" }, meta)).rejects.toThrow(/draft/);
    await expect(planning.approve(c.companyId, user, o.id, meta)).rejects.toThrow(/someone else/);
    await planning.approve(c.companyId, boss, o.id, meta);
    const { billId } = await planning.toBill(c.companyId, user, o.id, { billDate: "2026-03-05", supplierRef: "INV-7" }, meta);
    const bill = await prisma.finBill.findUniqueOrThrow({ where: { id: billId } });
    expect(bill.status).toBe("DRAFT");
    expect(Number(bill.total)).toBe(2500);
    await expect(planning.toBill(c.companyId, user, o.id, { billDate: "2026-03-05" }, meta)).rejects.toThrow(/billed/);
    await expect(planning.cancel(c.companyId, user, o.id, meta)).rejects.toThrow(/billed/);
    expect(await prisma.finJournalEntry.count({ where: { companyId: c.companyId } })).toBe(0);
    expect(await planning.orders((await build()).companyId)).toHaveLength(0);
  });
});

/**
 * Cost centres (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-cost-centres
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCostCentresService } from "./fin-cost-centres.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("cost centres (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let centres: FinCostCentresService;
  let ledger: FinLedgerService;
  let invoices: FinInvoicesService;
  let bills: FinBillsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    const tax = new FinTaxService(p, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    centres = new FinCostCentresService(p, audit);
    ledger = new FinLedgerService(p, numbering, audit);
    invoices = new FinInvoicesService(p, audit, numbering, ledger, tax);
    bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    const customer = await contacts.create(companyId, user, { name: "Buyer", paymentTermsDays: 30 }, meta);
    const supplier = await contacts.create(companyId, user, { name: "Seller", isCustomer: false, isSupplier: true }, meta);
    const farm = await centres.create(companyId, user, { code: "farm1", name: "Farm One" }, meta);
    const mill = await centres.create(companyId, user, { code: "MILL", name: "Feed Mill" }, meta);
    return { companyId, customer, supplier, farm, mill, bank: await acc("1120") };
  }

  it("keeps a clean list: codes are unique and upper-cased, switched-off centres cannot be used", async () => {
    const c = await setup();
    expect(c.farm.code).toBe("FARM1");
    await expect(centres.create(c.companyId, user, { code: "Farm1", name: "Again" }, meta)).rejects.toThrow(/already used/);
    await centres.update(c.companyId, user, c.mill.id, { isActive: false }, meta);
    await expect(invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(0), costCentreId: c.mill.id, lines: [{ description: "Eggs", quantity: 1, unitPrice: "10" }] } as never, meta)).rejects.toThrow(/switched off/);
    await expect(invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(0), costCentreId: randomUUID(), lines: [{ description: "Eggs", quantity: 1, unitPrice: "10" }] } as never, meta)).rejects.toThrow(/does not exist/);
  });

  it("reports income and cost per centre, with the untagged rest as Unassigned, adding up to the whole", async () => {
    const c = await setup();
    const a = await invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(-1), costCentreId: c.farm.id, lines: [{ description: "Eggs", quantity: 10, unitPrice: "100" }] } as never, meta);
    await invoices.send(c.companyId, user, a.id, meta);
    const b = await invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(-1), costCentreId: c.mill.id, lines: [{ description: "Feed", quantity: 1, unitPrice: "300" }] } as never, meta);
    await invoices.send(c.companyId, user, b.id, meta);
    const u = await invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(-1), lines: [{ description: "Other", quantity: 1, unitPrice: "50" }] } as never, meta);
    await invoices.send(c.companyId, user, u.id, meta);
    const bill = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-1), costCentreId: c.farm.id, lines: [{ description: "Vet", quantity: 1, unitCost: "200" }] } as never, meta);
    await bills.post(c.companyId, user, bill.id, meta);

    const r = await centres.report(c.companyId, { from: ymd(-5), to: ymd(0) });
    const by = (code: string) => r.rows.find((x) => x.code === code)!;
    expect(by("FARM1")).toMatchObject({ income: 1000, expenses: 200, profit: 800 });
    expect(by("MILL")).toMatchObject({ income: 300, expenses: 0, profit: 300 });
    expect(r.rows.find((x) => x.name === "Unassigned")).toMatchObject({ income: 50, expenses: 0 });
    expect(r.total).toMatchObject({ income: 1350, expenses: 200, profit: 1150 });
  });

  it("a manual journal line carries its tag, and reversing it moves the tag with it so the centre nets to nothing", async () => {
    const c = await setup();
    const exp = (await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, type: "EXPENSE", isPostable: true } })).id;
    const entry = await ledger.post({ companyId: c.companyId, userId: user, entryDate: ymd(-1), description: "Vet visit", sourceModule: "TEST", sourceId: "cc-1", lines: [{ accountId: exp, debit: "75", costCentreId: c.farm.id }, { accountId: c.bank, credit: "75" }] });
    expect((await centres.report(c.companyId, { from: ymd(-5), to: ymd(0) })).rows.find((x) => x.code === "FARM1")).toMatchObject({ expenses: 75 });
    await ledger.reverse(c.companyId, user, entry.id, "Wrong farm", meta);
    expect((await centres.report(c.companyId, { from: ymd(-5), to: ymd(0) })).rows.find((x) => x.code === "FARM1")).toMatchObject({ expenses: 0, profit: 0 });
  });
});

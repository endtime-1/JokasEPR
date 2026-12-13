/**
 * Supplier payment runs (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-payment-run
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentRunService } from "./fin-payment-run.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("supplier payment runs (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let bills: FinBillsService;
  let run: FinPaymentRunService;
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
    const ledger = new FinLedgerService(p, numbering, audit);
    bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
    run = new FinPaymentRunService(p, audit, new FinSupplierPaymentsService(p, audit, numbering, ledger, bills));
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const supplier = (name: string) => contacts.create(companyId, user, { name, isCustomer: false, isSupplier: true }, meta);
    const bank = (await prisma.finAccount.create({ data: { companyId, code: "1196", name: "Run bank", type: "ASSET" } })).id;
    const bill = async (contactId: string, amount: string, dueInDays: number) => {
      const d = await bills.createDraft(companyId, user, { contactId, billDate: ymd(-20), dueDate: ymd(dueInDays), lines: [{ description: "Goods", quantity: 1, unitCost: amount }] } as never, meta);
      await bills.post(companyId, user, d.id, meta);
      return d.id;
    };
    return { companyId, bank, a: await supplier("Alpha Feeds"), b: await supplier("Beta Vets"), c: await supplier("Gamma Fuel"), bill };
  }
  async function owed(companyId: string) {
    const a = await prisma.finBill.aggregate({ where: { companyId }, _sum: { balanceDue: true } });
    return Number(a._sum.balanceDue ?? 0);
  }

  it("lists only bills due by the date, grouped by supplier with their payment details", async () => {
    const c = await setup();
    await c.bill(c.a.id, "100", -5); // overdue
    await c.bill(c.a.id, "50", 3); // due in 3 days
    await c.bill(c.b.id, "70", 10); // due later
    await c.bill(c.c.id, "20", -1);
    await run.setBank(c.companyId, user, c.a.id, { bankName: "GCB", accountNumber: "1234567", accountName: "Alpha Feeds Ltd" }, meta);
    const p = await run.preview(c.companyId, ymd(5));
    expect(p.suppliers.map((s) => [s.name, s.total])).toEqual([["Alpha Feeds", "150.00"], ["Gamma Fuel", "20.00"]]);
    expect(p.suppliers[0].bank).toMatchObject({ bankName: "GCB", accountNumber: "1234567" });
    expect(p.suppliers[1].bank).toBeNull();
    expect(p.total).toBe("170.00");
    expect((await run.preview(c.companyId, ymd(-6))).suppliers).toHaveLength(0);
    await expect(run.setBank(c.companyId, user, randomUUID(), { bankName: "x" }, meta)).rejects.toThrow(/not found/i);
    // blank details clear the record
    await run.setBank(c.companyId, user, c.a.id, {}, meta);
    expect(await run.getBank(c.companyId, c.a.id)).toEqual({ bankName: null, accountNumber: null, accountName: null, momoNumber: null });
  });

  it("pays every chosen supplier with a payment of its own, and one failing does not stop the rest", async () => {
    const c = await setup();
    const a1 = await c.bill(c.a.id, "100", -5);
    const a2 = await c.bill(c.a.id, "50", -2);
    const b1 = await c.bill(c.b.id, "70", -1);
    const c1 = await c.bill(c.c.id, "20", -1);
    await run.setBank(c.companyId, user, c.b.id, { momoNumber: "0244000000" }, meta);
    // Gamma is given a bill that belongs to Beta, so that supplier fails on its own
    const r = await run.execute(c.companyId, user, {
      paymentDate: ymd(0), method: "BANK_TRANSFER", paidFromAccountId: c.bank, reference: "Run 1",
      suppliers: [{ contactId: c.a.id, billIds: [a1, a2] }, { contactId: c.b.id, billIds: [b1] }, { contactId: c.c.id, billIds: [b1] }]
    } as never, meta);
    expect(r.paid.map((x) => [x.supplier, x.amount, x.bills])).toEqual([["Alpha Feeds", "150.00", 2], ["Beta Vets", "70.00", 1]]);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].supplier).toBe("Gamma Fuel");
    expect(r.total).toBe("220.00");
    expect(r.paid[1].bank.momoNumber).toBe("0244000000");
    expect(new Set(r.paid.map((x) => x.paymentNumber)).size).toBe(2);
    expect(await owed(c.companyId)).toBe(20); // only Gamma's bill is still owed
    expect(Number((await prisma.finJournalLine.aggregate({ where: { accountId: c.bank, journalEntry: { companyId: c.companyId } }, _sum: { credit: true } }))._sum.credit)).toBe(220);
    // running the same selection again pays nothing twice
    const again = await run.execute(c.companyId, user, { paymentDate: ymd(0), method: "BANK_TRANSFER", paidFromAccountId: c.bank, suppliers: [{ contactId: c.a.id, billIds: [a1, a2] }] } as never, meta);
    expect(again.paid).toHaveLength(0);
    expect(again.failed[0].reason).toMatch(/not payable|still owed/i);
    expect(await owed(c.companyId)).toBe(20);
    // the third supplier's own bill can still be paid
    const last = await run.execute(c.companyId, user, { paymentDate: ymd(0), method: "CASH", paidFromAccountId: c.bank, suppliers: [{ contactId: c.c.id, billIds: [c1] }] } as never, meta);
    expect(last.paid).toHaveLength(1);
    expect(await owed(c.companyId)).toBe(0);
  });

  it("refuses an empty run, a repeated supplier and a bad paying account", async () => {
    const c = await setup();
    const id = await c.bill(c.a.id, "10", -1);
    const base = { paymentDate: ymd(0), method: "BANK_TRANSFER", paidFromAccountId: c.bank };
    await expect(run.execute(c.companyId, user, { ...base, suppliers: [] } as never, meta)).rejects.toThrow(/at least one/i);
    await expect(run.execute(c.companyId, user, { ...base, suppliers: [{ contactId: c.a.id, billIds: [id] }, { contactId: c.a.id, billIds: [id] }] } as never, meta)).rejects.toThrow(/twice/i);
    const expense = (await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, type: "EXPENSE", isPostable: true } })).id;
    const r = await run.execute(c.companyId, user, { ...base, paidFromAccountId: expense, suppliers: [{ contactId: c.a.id, billIds: [id] }] } as never, meta);
    expect(r.paid).toHaveLength(0);
    expect(r.failed[0].reason).toMatch(/cannot pay out/i);
    expect(await owed(c.companyId)).toBe(10);
  });
});

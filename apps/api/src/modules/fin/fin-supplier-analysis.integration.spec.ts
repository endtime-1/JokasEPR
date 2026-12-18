/**
 * Supplier analysis (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-supplier-analysis
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPartyLedgerService } from "./fin-party-ledger.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierAnalysisService } from "./fin-supplier-analysis.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("supplier analysis (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let bills: FinBillsService;
  let supplierPayments: FinSupplierPaymentsService;
  let analysis: FinSupplierAnalysisService;
  let ledgerOf: FinPartyLedgerService;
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
    invoices = new FinInvoicesService(p, audit, numbering, ledger, tax);
    bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
    supplierPayments = new FinSupplierPaymentsService(p, audit, numbering, ledger, bills);
    analysis = new FinSupplierAnalysisService(p);
    ledgerOf = new FinPartyLedgerService(p);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const cash = await prisma.finAccount.findFirst({ where: { companyId, code: { startsWith: "1" }, isPostable: true, systemRole: null, type: "ASSET" } });
    const supplier = await contacts.create(companyId, user, { name: "Maize Co", isCustomer: true, isSupplier: true } as never, meta);
    const bill = async (cost: string, billOffset: number, dueOffset: number) => {
      const d = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: ymd(billOffset), dueDate: ymd(dueOffset), lines: [{ description: "Maize", quantity: 10, unitCost: cost }] } as never, meta);
      await bills.post(companyId, user, d.id, meta);
      return d.id;
    };
    return { companyId, supplier, cash: cash!, bill };
  }

  it("shows what we owe them and how late, how we pay, what we buy and how the price moved", async () => {
    const c = await setup();
    const b1 = await c.bill("20", -100, -70);
    await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-60), method: "CASH", paidFromAccountId: c.cash.id, allocations: [{ billId: b1, amount: "200" }] } as never, meta);
    await c.bill("25", -40, -10);
    await c.bill("30", -5, 25);
    const inv = await invoices.createDraft(c.companyId, user, { contactId: c.supplier.id, issueDate: ymd(-3), dueDate: ymd(20), lines: [{ description: "Eggs", quantity: 1, unitPrice: "30" }] } as never, meta);
    await invoices.send(c.companyId, user, inv.id, meta);

    const r = await analysis.analysis(c.companyId, c.supplier.id, { months: 12 });
    expect(r.position).toMatchObject({ payable: "550.00", overdue: "250.00", oldestDaysLate: 10, receivable: "30.00", net: "520.00" });
    expect(r.position.ageing.map((x) => x.amount)).toEqual(["300.00", "250.00", "0.00", "0.00", "0.00"]);
    expect(r.behaviour).toMatchObject({ avgDaysToPay: 40, avgDaysLate: 10, onTimePercent: 0, billsPaid: 1 });
    expect(r.purchases).toMatchObject({ count: 3, spend: "750.00", largest: "300.00", average: "250.00", daysSinceBill: 5 });
    expect(r.topItems[0]).toMatchObject({ name: "Maize", quantity: 30, cost: "750.00", averageUnitCost: "25.00", latestUnitCost: "30.00", priceChangePercent: 50, bills: 3 });
    expect(r.topItems[0].priceTrend.map((t) => t.unitCost)).toEqual(["20.00", "25.00", "30.00"]);
    expect(r.series.reduce((n, m) => n + Number(m.spend), 0)).toBe(750);
    expect(r.series.reduce((n, m) => n + Number(m.paid), 0)).toBe(200);
    const flags = r.flags.map((f) => f.text).join(" | ");
    expect(flags).toMatch(/past due with them, the oldest 10 days late/);
    expect(flags).toMatch(/Maize: unit cost up 50%/);
    expect(flags).toMatch(/They also owe us GHS 30\.00/);
    expect(r.recent.map((x) => x.kind)).toEqual(expect.arrayContaining(["Bill", "Payment"]));
  });

  it("ranks suppliers by spend with what we owe, and refuses a supplier from another company", async () => {
    const c = await setup();
    await c.bill("20", -20, -5);
    const other = await setup();
    await other.bill("10", -3, 20);
    const r = await analysis.ranking(c.companyId, { months: 12 });
    expect(r.suppliers).toHaveLength(1);
    expect(r.suppliers[0]).toMatchObject({ name: "Maize Co", spend: "200.00", bills: 1, owed: "200.00", overdue: "200.00", share: 100, daysSinceBill: 20 });
    expect(r.totals).toMatchObject({ spend: "200.00", suppliers: 1, topFiveShare: 100 });
    await expect(analysis.analysis(c.companyId, other.supplier.id, { months: 12 })).rejects.toThrow(/does not exist/);
  });

  it("analyses the dates picked, and gives the supplier ledger with a running balance that ties to the books", async () => {
    const c = await setup();
    const b1 = await c.bill("20", -100, -70);
    await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-60), method: "CASH", paidFromAccountId: c.cash.id, allocations: [{ billId: b1, amount: "200" }] } as never, meta);
    await c.bill("25", -40, -10);
    const early = await analysis.analysis(c.companyId, c.supplier.id, { from: ymd(-110), to: ymd(-55) });
    expect(early.purchases).toMatchObject({ count: 1, spend: "200.00", growthPercent: null });
    const late = await analysis.analysis(c.companyId, c.supplier.id, { from: ymd(-55), to: ymd(0) });
    expect(late.purchases).toMatchObject({ count: 1, spend: "250.00", previousSpend: "200.00", growthPercent: 25 });

    const all = await ledgerOf.supplier(c.companyId, c.supplier.id, { from: ymd(-120), to: ymd(0) });
    expect(all.lines.map((l) => [l.kind, l.debit, l.credit, l.balance])).toEqual([
      ["Bill", "", "200.00", "200.00"],
      ["Payment", "200.00", "", "0.00"],
      ["Bill", "", "250.00", "250.00"]
    ]);
    expect(all.totals).toMatchObject({ debit: "200.00", credit: "450.00", closing: "250.00" });
    expect(all.tiesToBooks).toBe(true);
    const later = await ledgerOf.supplier(c.companyId, c.supplier.id, { from: ymd(-30), to: ymd(0) });
    expect(later.opening).toBe("250.00");
    expect(later.lines).toHaveLength(0);
  });
});

/**
 * Customer analysis (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-customer-analysis
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCustomerAnalysisService, clampMonths, lastMonths } from "./fin-customer-analysis.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPartyLedgerService } from "./fin-party-ledger.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

describe("customer analysis helpers", () => {
  it("keeps the period between 3 and 36 months and lists months oldest first", () => {
    expect(clampMonths(undefined)).toBe(12);
    expect(clampMonths("1")).toBe(3);
    expect(clampMonths("99")).toBe(36);
    expect(lastMonths(3, new Date("2026-12-14T10:00:00Z"))).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(lastMonths(2, new Date("2027-01-05T10:00:00Z"))).toEqual(["2026-12", "2027-01"]);
  });
});

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("customer analysis (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let bills: FinBillsService;
  let payments: FinCustomerPaymentsService;
  let analysis: FinCustomerAnalysisService;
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
    payments = new FinCustomerPaymentsService(p, audit, numbering, ledger, invoices);
    analysis = new FinCustomerAnalysisService(p);
    ledgerOf = new FinPartyLedgerService(p);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const cash = await prisma.finAccount.findFirst({ where: { companyId, code: { startsWith: "1" }, isPostable: true, systemRole: null, type: "ASSET" } });
    const customer = await contacts.create(companyId, user, { name: "Ada Farms", isCustomer: true, isSupplier: true, creditLimit: "350" } as never, meta);
    const invoice = async (description: string, price: string, issue: number, due: number) => {
      const d = await invoices.createDraft(companyId, user, { contactId: customer.id, issueDate: ymd(issue), dueDate: ymd(due), lines: [{ description, quantity: 1, unitPrice: price }] } as never, meta);
      await invoices.send(companyId, user, d.id, meta);
      return d.id;
    };
    return { companyId, customer, cash: cash!, invoice };
  }

  it("shows what they owe us and we owe them, how they pay, what they buy and the trend", async () => {
    const c = await setup();
    const a = await c.invoice("Eggs", "200", -100, -70);
    await payments.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-60), method: "CASH", paidToAccountId: c.cash.id, allocations: [{ invoiceId: a, amount: "200" }] } as never, meta);
    await c.invoice("Eggs", "300", -50, -20);
    await c.invoice("Feed", "100", -5, 25);
    await payments.recordDeposit(c.companyId, user, { contactId: c.customer.id, depositDate: ymd(-1), amount: "40", method: "CASH", paidToAccountId: c.cash.id } as never, meta);
    const bill = await bills.createDraft(c.companyId, user, { contactId: c.customer.id, billDate: ymd(-10), dueDate: ymd(10), lines: [{ description: "Maize", quantity: 1, unitCost: "60" }] } as never, meta);
    await bills.post(c.companyId, user, bill.id, meta);

    const r = await analysis.analysis(c.companyId, c.customer.id, { months: 12 });
    expect(r.position).toMatchObject({ receivable: "400.00", overdue: "300.00", oldestDaysLate: 20, depositsHeld: "40.00", payable: "60.00", net: "300.00", creditUsed: 114 });
    expect(r.position.ageing.map((x) => x.amount)).toEqual(["100.00", "300.00", "0.00", "0.00", "0.00"]);
    expect(r.behaviour).toMatchObject({ avgDaysToPay: 40, avgDaysLate: 10, onTimePercent: 0, invoicesPaid: 1 });
    expect(r.orders).toMatchObject({ count: 3, sales: "600.00", largest: "300.00", average: "200.00", daysSinceOrder: 5 });
    expect(r.topProducts[0]).toMatchObject({ name: "Eggs", revenue: "500.00", orders: 2 });
    expect(r.series).toHaveLength(12);
    expect(r.series.reduce((n, m) => n + Number(m.sales), 0)).toBe(600);
    expect(r.series.reduce((n, m) => n + Number(m.collected), 0)).toBe(200);
    expect(r.flags.map((f) => f.text).join(" | ")).toMatch(/Over the credit limit by GHS 50\.00/);
    expect(r.flags.map((f) => f.text).join(" | ")).toMatch(/past due, the oldest 20 days late/);
    expect(r.recent[0].date >= r.recent[r.recent.length - 1].date).toBe(true);
    expect(r.recent.map((x) => x.kind)).toEqual(expect.arrayContaining(["Invoice", "Receipt"]));
  });

  it("ranks customers by sales with their balances, and refuses a customer from another company", async () => {
    const c = await setup();
    await c.invoice("Eggs", "300", -20, -5);
    const other = await setup();
    await other.invoice("Eggs", "50", -3, 20);
    const r = await analysis.ranking(c.companyId, { months: 12 });
    expect(r.customers).toHaveLength(1);
    expect(r.customers[0]).toMatchObject({ name: "Ada Farms", sales: "300.00", orders: 1, owed: "300.00", overdue: "300.00", share: 100, daysSinceOrder: 20 });
    expect(r.totals).toMatchObject({ sales: "300.00", customers: 1, topFiveShare: 100 });
    await expect(analysis.analysis(c.companyId, other.customer.id, { months: 12 })).rejects.toThrow(/does not exist/);
  });

  it("analyses exactly the dates the owner picks, and compares with the period before", async () => {
    const c = await setup();
    const a = await c.invoice("Eggs", "200", -100, -70);
    await payments.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-60), method: "CASH", paidToAccountId: c.cash.id, allocations: [{ invoiceId: a, amount: "200" }] } as never, meta);
    await c.invoice("Eggs", "300", -50, -20);
    const early = await analysis.analysis(c.companyId, c.customer.id, { from: ymd(-110), to: ymd(-55) });
    expect(early).toMatchObject({ from: ymd(-110), to: ymd(-55) });
    expect(early.orders).toMatchObject({ count: 1, sales: "200.00", growthPercent: null });
    expect(early.behaviour.invoicesPaid).toBe(1);
    const late = await analysis.analysis(c.companyId, c.customer.id, { from: ymd(-55), to: ymd(0) });
    expect(late.orders).toMatchObject({ count: 1, sales: "300.00", previousSales: "200.00", growthPercent: 50 });
    const rank = await analysis.ranking(c.companyId, { from: ymd(-110), to: ymd(-55) });
    expect(rank.customers[0]).toMatchObject({ sales: "200.00", orders: 1 });
    await expect(analysis.analysis(c.companyId, c.customer.id, { from: ymd(0), to: ymd(-5) })).rejects.toThrow(/after the end/);
  });

  it("gives the customer ledger: opening balance, every transaction with a running balance, and it ties to the books", async () => {
    const c = await setup();
    const a = await c.invoice("Eggs", "200", -100, -70);
    await payments.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-60), method: "CASH", paidToAccountId: c.cash.id, allocations: [{ invoiceId: a, amount: "200" }] } as never, meta);
    await c.invoice("Eggs", "300", -50, -20);
    await payments.recordDeposit(c.companyId, user, { contactId: c.customer.id, depositDate: ymd(-1), amount: "40", method: "CASH", paidToAccountId: c.cash.id } as never, meta);

    const all = await ledgerOf.customer(c.companyId, c.customer.id, { from: ymd(-120), to: ymd(0) });
    expect(all.opening).toBe("0.00");
    expect(all.lines.map((l) => [l.kind, l.debit, l.credit, l.balance])).toEqual([
      ["Invoice", "200.00", "", "200.00"],
      ["Receipt", "", "200.00", "0.00"],
      ["Invoice", "300.00", "", "300.00"],
      ["Deposit", "", "40.00", "260.00"]
    ]);
    expect(all.totals).toMatchObject({ debit: "500.00", credit: "240.00", closing: "260.00", count: 4 });
    expect(all.tiesToBooks).toBe(true);

    // a later start brings the earlier months forward as one opening balance
    const later = await ledgerOf.customer(c.companyId, c.customer.id, { from: ymd(-30), to: ymd(0) });
    expect(later.opening).toBe("300.00");
    expect(later.lines.map((l) => l.kind)).toEqual(["Deposit"]);
    expect(later.totals.closing).toBe("260.00");
    // a period that ends in the past is not compared with today's books
    expect((await ledgerOf.customer(c.companyId, c.customer.id, { from: ymd(-120), to: ymd(-70) })).tiesToBooks).toBeNull();
    await expect(ledgerOf.customer(c.companyId, randomUUID(), {})).rejects.toThrow(/does not exist/);
  });
});

/**
 * The financial calendar (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-calendar
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinCalendarService } from "./fin-calendar.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("financial calendar (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let bills: FinBillsService;
  let calendar: FinCalendarService;
  let payments: FinCustomerPaymentsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));
  const all = () => true;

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
    payments = new FinCustomerPaymentsService(p, audit, numbering, ledger, invoices);
    bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
    calendar = new FinCalendarService(p);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const customer = await contacts.create(companyId, user, { name: "Ada Farms" }, meta);
    const supplier = await contacts.create(companyId, user, { name: "Maize Co", isCustomer: false, isSupplier: true }, meta);
    const invoice = async (price: string, dueIn: number) => {
      const d = await invoices.createDraft(companyId, user, { contactId: customer.id, issueDate: ymd(-40), dueDate: ymd(dueIn), lines: [{ description: "Eggs", quantity: 1, unitPrice: price }] } as never, meta);
      await invoices.send(companyId, user, d.id, meta);
      return d.id;
    };
    const bill = async (cost: string, dueIn: number) => {
      const d = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: ymd(-30), dueDate: ymd(dueIn), lines: [{ description: "Maize", quantity: 1, unitCost: cost }] } as never, meta);
      await bills.post(companyId, user, d.id, meta);
    };
    return { companyId, customer, supplier, invoice, bill };
  }

  it("lists receivables and payables falling due in the range, with money in and out, and flags what is past due", async () => {
    const c = await setup();
    await c.invoice("100", -2); // past due, in range
    await c.invoice("250", 5);
    await c.invoice("900", 40); // outside the range
    await c.bill("80", 3);
    await c.bill("999", 50); // outside the range
    const r = await calendar.range(c.companyId, all, ymd(-5), ymd(10));
    expect(r.events.map((e) => e.kind)).toEqual(["invoice-due", "bill-due", "invoice-due"].sort((a, b) => 0));
    const inv = r.events.filter((e) => e.kind === "invoice-due");
    expect(inv.map((e) => [e.amount, e.overdue])).toEqual([["100.00", true], ["250.00", false]]);
    expect(r.events.find((e) => e.kind === "bill-due")).toMatchObject({ amount: "80.00", direction: "out", sub: "Payable due" });
    expect(r.totals).toMatchObject({ dueIn: "350.00", dueOut: "80.00", overdue: 1 });
    expect(r.currency).toBe("GHS");
  });

  it("shows recurring runs and promises to pay (only while the customer still owes), and hides what the person may not see", async () => {
    const c = await setup();
    const invoiceId = await c.invoice("100", -4);
    await prisma.finCollectionNote.create({ data: { companyId: c.companyId, contactId: c.customer.id, kind: "PROMISE", note: "Will pay Friday", promiseDate: parseDay(ymd(2)) } });
    await prisma.finRecurringInvoice.create({ data: { companyId: c.companyId, name: "Monthly eggs", contactId: c.customer.id, frequency: "MONTHLY", startDate: parseDay(ymd(-30)), nextRunDate: parseDay(ymd(4)), lines: [] } });
    await prisma.finRecurringBill.create({ data: { companyId: c.companyId, name: "Rent", contactId: c.supplier.id, frequency: "MONTHLY", startDate: parseDay(ymd(-30)), nextRunDate: parseDay(ymd(6)), lines: [] } });
    const full = await calendar.range(c.companyId, all, ymd(0), ymd(10));
    expect(full.events.map((e) => e.kind).sort()).toEqual(["bill-recurring", "invoice-recurring", "promise"]);
    const salesOnly = await calendar.range(c.companyId, (p) => p === "fin.sales.view", ymd(0), ymd(10));
    expect(salesOnly.events.map((e) => e.kind).sort()).toEqual(["invoice-recurring", "promise"]);
    expect((await calendar.range(c.companyId, () => false, ymd(0), ymd(10))).events).toEqual([]);
    // once the customer owes nothing, the promise is no longer shown
    const cash = await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, code: { startsWith: "1" }, isPostable: true, systemRole: null, type: "ASSET" } });
    await payments.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(0), method: "CASH", paidToAccountId: cash.id, allocations: [{ invoiceId, amount: "100" }] } as never, meta);
    const after = await calendar.range(c.companyId, all, ymd(0), ymd(10));
    expect(after.events.some((e) => e.kind === "promise")).toBe(false);
  });

  it("refuses a backwards range and a range longer than about two months", async () => {
    const c = await setup();
    await expect(calendar.range(c.companyId, all, ymd(5), ymd(0))).rejects.toThrow(/before the start/);
    await expect(calendar.range(c.companyId, all, ymd(0), ymd(90))).rejects.toThrow(/at most 62 days/);
  });
});

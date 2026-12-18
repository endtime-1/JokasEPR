/**
 * Recurring bills (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-recurring-bills
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinRecurringBillsService } from "./fin-recurring-bills.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("recurring bills (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let recurring: FinRecurringBillsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const today = () => parseDay(new Date());
  const ymd = (offset = 0) => dayString(addDays(today(), offset));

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
    const bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
    recurring = new FinRecurringBillsService(p, audit, bills);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const landlord = await contacts.create(companyId, user, { name: "Landlord Ltd", isCustomer: false, isSupplier: true, paymentTermsDays: 7 }, meta);
    return { companyId, landlord };
  }
  const rent = (c: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) => ({ name: "Office rent", contactId: c.landlord.id, frequency: "MONTHLY", startDate: ymd(0), lines: [{ description: "Rent", quantity: 1, unitCost: "1000" }], ...over }) as never;
  const made = (companyId: string, recurringId: string) => prisma.finBill.findMany({ where: { companyId, recurringId }, orderBy: { billDate: "asc" } });

  it("makes each run's bill once, as a draft, and catches up missed runs without doubling", async () => {
    const c = await setup();
    const t = await recurring.create(c.companyId, user, rent(c), meta);
    expect(t).toMatchObject({ active: true, runCount: 0, nextRunDate: ymd(0) });
    expect(await recurring.runDue(today(), c.companyId)).toEqual({ created: 1, posted: 0, failed: 0 });
    let bills = await made(c.companyId, t.id);
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ status: "DRAFT", contactId: c.landlord.id });
    expect(bills[0].total.toString()).toBe("1000");
    expect(dayString(bills[0].dueDate)).toBe(dayString(addDays(bills[0].billDate, 7))); // the supplier's 7-day terms
    // running again the same day makes nothing new
    expect((await recurring.runDue(today(), c.companyId)).created).toBe(0);
    // two months later, the two missed runs are both made, once each
    expect((await recurring.runDue(addDays(today(), 65), c.companyId)).created).toBe(2);
    bills = await made(c.companyId, t.id);
    expect(bills).toHaveLength(3);
    expect(new Set(bills.map((b) => dayString(b.billDate))).size).toBe(3);
    expect((await recurring.runDue(addDays(today(), 65), c.companyId)).created).toBe(0);
  });

  it("posts automatically when asked, ends on its end date, and stops when paused", async () => {
    const c = await setup();
    const auto = await recurring.create(c.companyId, user, rent(c, { name: "Auto rent", autoPost: true }), meta);
    expect(await recurring.runDue(today(), c.companyId)).toEqual({ created: 1, posted: 1, failed: 0 });
    expect((await made(c.companyId, auto.id))[0].status).toBe("POSTED");

    const weekly = await recurring.create(c.companyId, user, rent(c, { name: "Weekly cleaner", frequency: "WEEKLY", endDate: ymd(10) }), meta);
    // runs on day 0 and day 7; day 14 is past the end date, so the schedule finishes
    const r = await recurring.runDue(addDays(today(), 30), c.companyId);
    expect(r.created).toBeGreaterThanOrEqual(2);
    expect(await made(c.companyId, weekly.id)).toHaveLength(2);
    expect((await recurring.list(c.companyId)).find((x) => x.id === weekly.id)).toMatchObject({ active: false, runCount: 2 });

    const paused = await recurring.create(c.companyId, user, rent(c, { name: "Paused" }), meta);
    await recurring.setActive(c.companyId, user, paused.id, false, meta);
    await recurring.runDue(addDays(today(), 30), c.companyId);
    expect(await made(c.companyId, paused.id)).toHaveLength(0);
    await recurring.setActive(c.companyId, user, paused.id, true, meta);
    await recurring.runDue(today(), c.companyId);
    expect(await made(c.companyId, paused.id)).toHaveLength(1);
  });

  it("refuses stock lines, past start dates, unknown suppliers and a bad template up front", async () => {
    const c = await setup();
    await expect(recurring.create(c.companyId, user, rent(c, { lines: [{ description: "Maize", quantity: 1, unitCost: "10", itemId: randomUUID() }] }), meta)).rejects.toThrow(/not stock items/);
    await expect(recurring.create(c.companyId, user, rent(c, { startDate: ymd(-3) }), meta)).rejects.toThrow(/future date/);
    await expect(recurring.create(c.companyId, user, rent(c, { endDate: ymd(-1) }), meta)).rejects.toThrow(/end date/);
    await expect(recurring.create(c.companyId, user, rent(c, { contactId: randomUUID() }), meta)).rejects.toThrow();
    await expect(recurring.create(c.companyId, user, rent(c, { lines: [{ description: "Rent", quantity: 1, unitCost: "0" }] }), meta)).rejects.toThrow();
    expect(await recurring.list(c.companyId)).toHaveLength(0);
  });
});

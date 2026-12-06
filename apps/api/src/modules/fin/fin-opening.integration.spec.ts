/**
 * Finance v2 opening balances tests (real MySQL/MariaDB with all fin migrations applied, triggers included):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-opening
 * Every test builds its own company, so tests never see each other's data.
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinInvoicesService, isOpeningInvoiceRef } from "./fin-invoices.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinOpeningService, isControlRole } from "./fin-opening.service";
import { FinPaymentAccountsService, ledgerBalancePesewas } from "./fin-payment-accounts.service";
import { FinReportsService } from "./fin-reports.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

describe("opening balance rules", () => {
  it("keeps accounts that have their own detail ledger out of the free-form step", () => {
    for (const role of ["receivable", "payable", "customer_credit", "opening_equity", "inventory", "inventory_raw_materials", "inventory_finished_feed"]) expect(isControlRole(role)).toBe(true);
    for (const role of ["owner_capital", "accumulated_depreciation", "retained_earnings", null, undefined]) expect(isControlRole(role as never)).toBe(false);
  });
  it("recognises an opening invoice by its reference", () => {
    expect(isOpeningInvoiceRef("OPENING:abc")).toBe(true);
    expect(isOpeningInvoiceRef("SO:abc")).toBe(false);
    expect(isOpeningInvoiceRef(null)).toBe(false);
    expect(isOpeningInvoiceRef("OPENING-VOID:abc")).toBe(false);
  });
});

maybe("finance v2 opening balances (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let ledger: FinLedgerService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let accounts: FinPaymentAccountsService;
  let reports: FinReportsService;
  let opening: FinOpeningService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const AS_AT = "2026-12-31";

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    const tax = new FinTaxService(p, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    ledger = new FinLedgerService(p, numbering, audit);
    invoices = new FinInvoicesService(p, audit, numbering, ledger, tax);
    accounts = new FinPaymentAccountsService(p, audit);
    reports = new FinReportsService(p);
    opening = new FinOpeningService(p, ledger, invoices, reports, audit);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  let seq = 0;
  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    seq++;
    const pa = (name: string, type: "CASH" | "BANK" | "MOBILE_MONEY", extra: object = {}) => accounts.create(companyId, user, { name, type, createLedgerAccount: true, ...extra }, meta);
    const cash = await pa("Cash box", "CASH");
    const bank = await pa("GCB Bank", "BANK", { bankName: "GCB", accountNumber: "1234567890" });
    const ada = await contacts.create(companyId, user, { name: `Ada ${seq}`, paymentTermsDays: 30 }, meta);
    const kofi = await contacts.create(companyId, user, { name: `Kofi ${seq}`, paymentTermsDays: 30 }, meta);
    const supplier = await contacts.create(companyId, user, { name: `Supplier ${seq}`, isSupplier: true, isCustomer: false }, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    return { companyId, cash, bank, ada, kofi, supplier, acc };
  }
  type Ctx = Awaited<ReturnType<typeof setup>>;
  /** Balance of a ledger account as cedis (debit positive). */
  const bal = async (c: Ctx, code: string) => (await ledgerBalancePesewas(prisma as never, c.companyId, await c.acc(code))) / 100;

  describe("cash, bank and mobile money", () => {
    it("books Dr the account, Cr Opening Balance Equity, and a second go does nothing", async () => {
      const c = await setup();
      const r = await opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.cash.id, amount: "1500.50" }, { paymentAccountId: c.bank.id, amount: 20000 }] }, meta);
      expect(r.posted).toHaveLength(2);
      expect(await bal(c, c.cash.ledgerAccount.code)).toBe(1500.5);
      expect(await bal(c, c.bank.ledgerAccount.code)).toBe(20000);
      expect(await bal(c, "3900")).toBe(-21500.5);
      const again = await opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.cash.id, amount: "9999" }] }, meta);
      expect(again.posted).toHaveLength(0);
      expect(again.skipped[0].reason).toMatch(/already booked/);
      expect(await bal(c, c.cash.ledgerAccount.code)).toBe(1500.5);
    });
    it("books a negative figure as an overdraft and skips zero", async () => {
      const c = await setup();
      const r = await opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.bank.id, amount: "-750" }, { paymentAccountId: c.cash.id, amount: 0 }] }, meta);
      expect(r.posted).toHaveLength(1);
      expect(r.skipped).toHaveLength(1);
      expect(await bal(c, c.bank.ledgerAccount.code)).toBe(-750);
      expect(await bal(c, "3900")).toBe(750);
    });
    it("refuses a second balance date, a duplicate row and a bad amount", async () => {
      const c = await setup();
      await opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.cash.id, amount: 100 }] }, meta);
      await expect(opening.postCash(c.companyId, user, { asAt: "2026-12-30", rows: [{ paymentAccountId: c.bank.id, amount: 100 }] }, meta)).rejects.toThrow(/already dated 2026-12-31/);
      await expect(opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.bank.id, amount: 1 }, { paymentAccountId: c.bank.id, amount: 2 }] }, meta)).rejects.toThrow(/twice/);
      await expect(opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.bank.id, amount: "12.345" }] }, meta)).rejects.toThrow(/2 decimal/);
      await expect(opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: randomUUID(), amount: 5 }] }, meta)).rejects.toThrow(/does not exist/);
    });
    it("lets a reversed opening balance be booked again with the right figure", async () => {
      const c = await setup();
      await opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.cash.id, amount: 1000 }] }, meta);
      const entry = await prisma.finJournalEntry.findFirstOrThrow({ where: { companyId: c.companyId, sourceModule: "FIN_OPENING_CASH" } });
      await ledger.reverse(c.companyId, user, entry.id, "Wrong figure", meta);
      expect(await bal(c, c.cash.ledgerAccount.code)).toBe(0);
      const r = await opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.cash.id, amount: 1250 }] }, meta);
      expect(r.posted).toHaveLength(1);
      expect(await bal(c, c.cash.ledgerAccount.code)).toBe(1250);
      expect(await bal(c, "3900")).toBe(-1250);
    });
  });

  describe("customers", () => {
    it("makes one opening invoice per customer: Dr Receivable, Cr Opening Balance Equity, no income", async () => {
      const c = await setup();
      const r = await opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.ada.id, amount: "4200.75", reference: "Old invoices 1801, 1822" }, { contactId: c.kofi.id, amount: 800 }] }, meta);
      expect(r.posted).toHaveLength(2);
      expect(r.failed).toHaveLength(0);
      expect(await bal(c, "1210")).toBe(5000.75);
      expect(await bal(c, "3900")).toBe(-5000.75);
      expect(await bal(c, "4500")).toBe(0);
      const inv = await prisma.finInvoice.findFirstOrThrow({ where: { companyId: c.companyId, contactId: c.ada.id } });
      expect(inv.status).toBe("SENT");
      expect(inv.externalRef).toBe(`OPENING:${c.ada.id}`);
      expect(inv.balanceDue.toString()).toBe("4200.75");
      expect(inv.paymentStatus).toBe("UNPAID");
      expect(inv.dueDate.toISOString().slice(0, 10)).toBe(AS_AT);
      const entry = await prisma.finJournalEntry.findFirstOrThrow({ where: { companyId: c.companyId, sourceModule: "FIN_INVOICE", sourceId: inv.id } });
      expect(entry.type).toBe("OPENING");
    });
    it("does not book a customer twice, and refuses a supplier, a credit and a duplicate row", async () => {
      const c = await setup();
      await opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.ada.id, amount: 100 }] }, meta);
      const again = await opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.ada.id, amount: 100 }] }, meta);
      expect(again.posted).toHaveLength(0);
      expect(again.skipped[0].reason).toMatch(/already booked/);
      expect(await bal(c, "1210")).toBe(100);
      await expect(opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.supplier.id, amount: 5 }] }, meta)).rejects.toThrow(/not marked as a customer/);
      await expect(opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.kofi.id, amount: -5 }] }, meta)).rejects.toThrow(/deposit/);
      await expect(opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.kofi.id, amount: 5 }, { contactId: c.kofi.id, amount: 6 }] }, meta)).rejects.toThrow(/twice/);
    });
    it("lets a voided opening invoice be corrected", async () => {
      const c = await setup();
      await opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.ada.id, amount: 100 }] }, meta);
      const first = await prisma.finInvoice.findFirstOrThrow({ where: { companyId: c.companyId, contactId: c.ada.id } });
      await invoices.voidInvoice(c.companyId, user, first.id, "Wrong figure", meta);
      expect(await bal(c, "1210")).toBe(0);
      const r = await opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.ada.id, amount: 150 }] }, meta);
      expect(r.posted).toHaveLength(1);
      expect(await bal(c, "1210")).toBe(150);
      expect(await bal(c, "3900")).toBe(-150);
    });
  });

  describe("other balances", () => {
    it("balances the entry to Opening Balance Equity and is safe to repeat with the same key", async () => {
      const c = await setup();
      const key = randomUUID();
      const lines = [
        { accountId: await c.acc("1640"), debit: "50000" }, // property and equipment
        { accountId: await c.acc("1690"), credit: "10000" }, // accumulated depreciation
        { accountId: await c.acc("3100"), credit: "5000", description: "Capital" }
      ].filter(Boolean);
      const r = await opening.postOther(c.companyId, user, { asAt: AS_AT, key, note: "Fixed assets, loan and capital", lines }, meta);
      expect(r.created).toBe(true);
      expect(await bal(c, "1640")).toBe(50000);
      expect(await bal(c, "1690")).toBe(-10000);
      expect(await bal(c, "3100")).toBe(-5000);
      expect(await bal(c, "3900")).toBe(-35000); // 50,000 - 10,000 - 5,000 = 35,000 credited
      const again = await opening.postOther(c.companyId, user, { asAt: AS_AT, key, lines }, meta);
      expect(again.created).toBe(false);
      expect(await bal(c, "1640")).toBe(50000);
    });
    it("refuses accounts that have their own detail ledger, and bad lines", async () => {
      const c = await setup();
      const other = (lines: object[]) => opening.postOther(c.companyId, user, { asAt: AS_AT, key: randomUUID(), lines: lines as never }, meta);
      await expect(other([{ accountId: await c.acc("1210"), debit: 5 }])).rejects.toThrow(/Customers step/);
      await expect(other([{ accountId: await c.acc("2110"), credit: 5 }])).rejects.toThrow(/Purchases/);
      await expect(other([{ accountId: await c.acc("2160"), credit: 5 }])).rejects.toThrow(/Deposits/);
      await expect(other([{ accountId: await c.acc("3900"), credit: 5 }])).rejects.toThrow(/balances automatically/);
      await expect(other([{ accountId: await c.acc("1310"), debit: 5 }])).rejects.toThrow(/stock/);
      await expect(other([{ accountId: c.cash.ledgerAccount.id, debit: 5 }])).rejects.toThrow(/Cash and bank step/);
      await expect(other([{ accountId: await c.acc("1640") }])).rejects.toThrow(/either a debit or a credit/);
      await expect(other([{ accountId: await c.acc("1640"), debit: 5, credit: 5 }])).rejects.toThrow(/either a debit or a credit/);
      await expect(other([{ accountId: await c.acc("1640"), debit: -5 }])).rejects.toThrow(/negative/);
      await expect(other([{ accountId: randomUUID(), debit: 5 }])).rejects.toThrow(/does not exist/);
    });
  });

  describe("status and the whole set", () => {
    it("shows what is booked, keeps the books balanced and the equity figure equal to the sum", async () => {
      const c = await setup();
      expect((await opening.status(c.companyId)).asAt).toBeNull();
      await opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.cash.id, amount: 1000 }, { paymentAccountId: c.bank.id, amount: 9000 }] }, meta);
      await opening.postCustomers(c.companyId, user, { asAt: AS_AT, rows: [{ contactId: c.ada.id, amount: 2500 }] }, meta);
      await opening.postOther(c.companyId, user, { asAt: AS_AT, key: randomUUID(), lines: [{ accountId: await c.acc("1640"), debit: 30000 }] }, meta);
      const s = await opening.status(c.companyId);
      expect(s.asAt).toBe(AS_AT);
      expect(s.mixedDates).toBe(false);
      expect(s.cash.find((x) => x.name === "GCB Bank")).toMatchObject({ posted: true, openingBalance: "9000.00" });
      expect(s.customers).toMatchObject({ count: 1, total: "2500.00" });
      expect(s.other).toHaveLength(1);
      expect(s.equity.balance).toBe("42500.00");
      expect(s.trialBalance?.balanced).toBe(true);
      expect(s.suppliers.available).toBe(false);
    });
    it("cannot book into a closed period", async () => {
      const c = await setup();
      await prisma.finPeriodLock.create({ data: { companyId: c.companyId, lockedThrough: new Date("2026-12-31T00:00:00.000Z"), reason: "test", setById: user } });
      await expect(opening.postCash(c.companyId, user, { asAt: AS_AT, rows: [{ paymentAccountId: c.cash.id, amount: 5 }] }, meta)).rejects.toThrow(/closed through/);
    });
  });
});

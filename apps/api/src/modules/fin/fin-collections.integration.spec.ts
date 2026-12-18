/**
 * The follow-up list (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-collections
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinCollectionsService } from "./fin-collections.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinLinksService } from "./fin-links.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPortalService } from "./fin-portal.service";
import { addDays } from "./fin-sales-math";
import { FinSettingsService } from "./fin-settings.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("follow-up list (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let follow: FinCollectionsService;
  let payments: FinCustomerPaymentsService;
  let portal: FinPortalService;
  const keep = process.env.FIN_LINK_SECRET;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));

  beforeAll(async () => {
    process.env.FIN_LINK_SECRET = "integration-test-secret-long-enough";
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
    const links = new FinLinksService();
    const settings = new FinSettingsService(p, audit, numbering);
    follow = new FinCollectionsService(p, audit, links, settings);
    portal = new FinPortalService(p, audit, links, settings);
  });
  afterAll(async () => {
    process.env.FIN_LINK_SECRET = keep;
    await prisma.$disconnect();
  });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const customer = (name: string, phone?: string) => contacts.create(companyId, user, { name, phone, paymentTermsDays: 30 }, meta);
    const invoice = async (contactId: string, price: string, dueIn: number) => {
      const d = await invoices.createDraft(companyId, user, { contactId, issueDate: ymd(-90), dueDate: ymd(dueIn), lines: [{ description: "Eggs", quantity: 1, unitPrice: price }] } as never, meta);
      await invoices.send(companyId, user, d.id, meta);
      return d.id;
    };
    return { companyId, customer, invoice };
  }
  /** Pays an invoice the proper way, with a receipt. (Editing the invoice directly is refused by the database, as it should be.) */
  const settle = async (companyId: string, contactId: string, invoiceId: string, amount: string) => {
    const cash = await prisma.finAccount.findFirstOrThrow({ where: { companyId, code: { startsWith: "1" }, isPostable: true, systemRole: null, type: "ASSET" } });
    await payments.recordReceipt(companyId, user, { contactId, receiptDate: ymd(0), method: "CASH", paidToAccountId: cash.id, allocations: [{ invoiceId, amount }] } as never, meta);
  };
  const note = (c: { companyId: string }, contactId: string, dto: object) => follow.add(c.companyId, user, contactId, dto as never, meta);

  it("lists only customers with money overdue, with what they owe and how late, biggest and oldest first", async () => {
    const c = await setup();
    const ada = await c.customer("Ada Farms", "0244123456");
    const kofi = await c.customer("Kofi Feeds");
    const ama = await c.customer("Ama Eggs");
    await c.invoice(ada.id, "100", -10);
    await c.invoice(ada.id, "50", -40); // Ada: 150, oldest 40 days
    await c.invoice(kofi.id, "5000", -5); // Kofi: much bigger
    await c.invoice(ama.id, "999", 20); // not due yet: not listed
    const r = await follow.list(c.companyId);
    expect(r.rows.map((x) => x.name)).toEqual(["Kofi Feeds", "Ada Farms"]);
    expect(r.totals).toMatchObject({ overdue: 5150, customers: 2, new: 2, broken: 0 });
    const a = r.rows.find((x) => x.name === "Ada Farms")!;
    expect(a).toMatchObject({ overdue: 150, invoiceCount: 2, oldestDaysLate: 40, status: "NEW" });
    expect(a.invoices.map((i) => i.daysLate)).toEqual([40, 10]);
    expect(a.whatsappUrl).toMatch(/^https:\/\/wa\.me\/0?233?\d*\?text=|wa\.me\/\d+\?text=/);
    expect(a.message).toContain("2 invoices are past due");
    expect(kofi.id).toBeDefined();
  });

  it("ranks a broken promise first, then customers nobody has chased, and a promise still to come last", async () => {
    const c = await setup();
    const big = await c.customer("Big Debtor");
    const mid = await c.customer("Mid Debtor");
    const small = await c.customer("Small Debtor");
    const future = await c.customer("Promised Debtor");
    for (const [cu, amt] of [[big, "5000"], [mid, "800"], [small, "60"], [future, "3000"]] as const) await c.invoice(cu.id, amt, -20);
    // The small debtor promised a date that has already passed: that comes first even though the amount is small.
    await prisma.finCollectionNote.create({ data: { companyId: c.companyId, contactId: small.id, kind: "PROMISE", note: "Will pay Friday", promiseDate: parseDay(ymd(-3)), createdAt: new Date(Date.now() - 5 * 86_400_000) } });
    await note(c, future.id, { kind: "PROMISE", note: "Paying at month end", promiseDate: ymd(10) });
    await note(c, mid.id, { kind: "CALL", note: "Phoned, no answer" });
    const r = await follow.list(c.companyId);
    expect(r.rows.map((x) => [x.name, x.status])).toEqual([["Small Debtor", "BROKEN"], ["Big Debtor", "NEW"], ["Mid Debtor", "CONTACTED"], ["Promised Debtor", "PROMISED"]]);
    expect(r.totals).toMatchObject({ broken: 1, new: 1, contacted: 1, promised: 1 });
    expect(r.rows.find((x) => x.name === "Promised Debtor")?.promiseDate).toBe(ymd(10));
    expect(r.rows.find((x) => x.name === "Mid Debtor")?.lastNote).toMatchObject({ kind: "CALL", note: "Phoned, no answer" });
  });

  it("keeps a history, refuses a promise with no date or a past date, and leaves the list once paid", async () => {
    const c = await setup();
    const ada = await c.customer("Ada Farms");
    const inv = await c.invoice(ada.id, "200", -15);
    await expect(note(c, ada.id, { kind: "PROMISE", note: "Will pay" })).rejects.toThrow(/date/i);
    await expect(note(c, ada.id, { kind: "PROMISE", note: "Will pay", promiseDate: ymd(-1) })).rejects.toThrow(/past/i);
    await note(c, ada.id, { kind: "CALL", note: "Spoke to the manager" });
    await note(c, ada.id, { kind: "NOTE", note: "Prefers WhatsApp" });
    const h = await follow.history(c.companyId, ada.id);
    expect(h.map((x) => x.note)).toEqual(["Prefers WhatsApp", "Spoke to the manager"]);
    await expect(follow.history(c.companyId, randomUUID())).rejects.toThrow(/not found/i);
    // a supplier-only contact cannot be chased
    const sup = await contacts.create(c.companyId, user, { name: "Maize Co", isCustomer: false, isSupplier: true }, meta);
    await expect(note(c, sup.id, { kind: "NOTE", note: "x1" })).rejects.toThrow(/not found/i);
    // once paid, the customer leaves the list
    await settle(c.companyId, ada.id, inv, "200");
    expect((await follow.list(c.companyId)).rows).toEqual([]);
  });

  it("puts the customer's own portal page in the message when it is switched on", async () => {
    const c = await setup();
    const ada = await c.customer("Ada Farms", "0244123456");
    await c.invoice(ada.id, "100", -10);
    const before = (await follow.list(c.companyId)).rows[0];
    expect(before.message).toContain("/p/invoice/"); // no portal: the oldest invoice's own page
    await portal.setEnabled(c.companyId, user, ada.id, true, meta);
    const after = (await follow.list(c.companyId)).rows[0];
    expect(after.message).toContain("/p/portal/");
    expect(decodeURIComponent(after.whatsappUrl ?? "")).toContain("/p/portal/");
  });
});

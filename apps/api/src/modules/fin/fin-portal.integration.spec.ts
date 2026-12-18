/**
 * Customer portal (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-portal
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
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

maybe("customer portal (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let portal: FinPortalService;
  let payments: FinCustomerPaymentsService;
  let links: FinLinksService;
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
    links = new FinLinksService();
    portal = new FinPortalService(p, audit, links, new FinSettingsService(p, audit, numbering));
  });
  afterAll(async () => {
    process.env.FIN_LINK_SECRET = keep;
    await prisma.$disconnect();
  });

  /** Pays an invoice the proper way, with a receipt. (Editing the invoice directly is refused by the database, as it should be.) */
  const settle = async (companyId: string, contactId: string, invoiceId: string, amount: string) => {
    const cash = await prisma.finAccount.findFirstOrThrow({ where: { companyId, code: { startsWith: "1" }, isPostable: true, systemRole: null, type: "ASSET" } });
    await payments.recordReceipt(companyId, user, { contactId, receiptDate: ymd(0), method: "CASH", paidToAccountId: cash.id, allocations: [{ invoiceId, amount }] } as never, meta);
  };

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const ada = await contacts.create(companyId, user, { name: "Ada Farms", paymentTermsDays: 30 }, meta);
    const kofi = await contacts.create(companyId, user, { name: "Kofi Feeds", paymentTermsDays: 30 }, meta);
    const issue = async (contactId: string, price: string, daysAgo: number, due: number) => {
      const d = await invoices.createDraft(companyId, user, { contactId, issueDate: ymd(-daysAgo), dueDate: ymd(due), lines: [{ description: "Eggs", quantity: 1, unitPrice: price }] } as never, meta);
      await invoices.send(companyId, user, d.id, meta);
      return d.id;
    };
    return { companyId, ada, kofi, issue };
  }
  const tokenOf = (link: string) => link.split("/p/portal/")[1];

  it("is off until switched on, then shows the customer's own open invoices and nobody else's", async () => {
    const c = await setup();
    await c.issue(c.ada.id, "100", 40, -10); // overdue
    await c.issue(c.ada.id, "50", 5, 25); // not yet due
    await c.issue(c.kofi.id, "999", 5, 25); // someone else
    expect(await portal.status(c.companyId, c.ada.id)).toEqual({ enabled: false, link: null });
    const on = await portal.setEnabled(c.companyId, user, c.ada.id, true, meta);
    expect(on.enabled).toBe(true);
    const view = await portal.view(tokenOf(on.link!));
    expect(view.customer.name).toBe("Ada Farms");
    expect(view.invoices.map((i) => i.balanceDue)).toEqual(["100.00", "50.00"]);
    expect(view.invoices[0].daysOverdue).toBeGreaterThanOrEqual(10);
    expect(view.invoices[1].daysOverdue).toBe(0);
    expect(view.owing).toEqual([{ currency: "GHS", outstanding: "150.00", overdue: "100.00" }]);
    expect(JSON.stringify(view)).not.toContain("999");
    // each open invoice carries its own page link, and the statement token opens a 90-day statement
    expect(view.invoices.every((i) => !!i.invoiceToken)).toBe(true);
    expect(links.parseStatementToken(view.statementToken)?.contactId).toBe(c.ada.id);
  });

  it("stops working when switched off, when replaced, or when the token is altered", async () => {
    const c = await setup();
    const on = await portal.setEnabled(c.companyId, user, c.ada.id, true, meta);
    const token = tokenOf(on.link!);
    await expect(portal.view(`${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`)).rejects.toThrow(/not valid/);
    await expect(portal.view(`${c.kofi.id}.${token.split(".")[1]}`)).rejects.toThrow(/not valid/); // another customer's id with this MAC
    await expect(portal.view("garbage")).rejects.toThrow(/not valid/);
    await portal.setEnabled(c.companyId, user, c.ada.id, false, meta);
    await expect(portal.view(token)).rejects.toThrow(/not valid/);
    // switching it back on revives the same link; replacing it makes a different one and kills the old
    const back = await portal.setEnabled(c.companyId, user, c.ada.id, true, meta);
    expect(tokenOf(back.link!)).toBe(token);
    const renewed = await portal.replaceLink(c.companyId, user, c.ada.id, meta);
    expect(tokenOf(renewed.link!)).not.toBe(token);
    await expect(portal.view(token)).rejects.toThrow(/not valid/);
    await expect(portal.view(tokenOf(renewed.link!))).resolves.toBeDefined();
  });

  it("leaves out a paid invoice, and withholds an invoice page link that was switched off", async () => {
    const c = await setup();
    const id = await c.issue(c.ada.id, "80", 3, 27);
    await c.issue(c.ada.id, "20", 3, 27);
    await prisma.finInvoice.update({ where: { id }, data: { linkEnabled: false } });
    const on = await portal.setEnabled(c.companyId, user, c.ada.id, true, meta);
    const view = await portal.view(tokenOf(on.link!));
    expect(view.invoices.find((i) => i.balanceDue === "80.00")?.invoiceToken).toBeNull();
    expect(view.invoices.find((i) => i.balanceDue === "20.00")?.invoiceToken).toBeTruthy();
    await settle(c.companyId, c.ada.id, id, "80");
    expect((await portal.view(tokenOf(on.link!))).invoices.map((i) => i.balanceDue)).toEqual(["20.00"]);
    // a customer who is switched off in the books has no portal either
    await prisma.finContact.update({ where: { id: c.ada.id }, data: { isActive: false } });
    await expect(portal.view(tokenOf(on.link!))).rejects.toThrow(/not valid/);
  });
});

/**
 * "Needs your attention" (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-attention
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAttentionService } from "./fin-attention.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("needs your attention (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let bills: FinBillsService;
  let attention: FinAttentionService;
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
    bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
    attention = new FinAttentionService(p);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const customer = await contacts.create(companyId, user, { name: "Ada Farms" }, meta);
    const supplier = await contacts.create(companyId, user, { name: "Maize Co", isCustomer: false, isSupplier: true }, meta);
    const invoice = async (price: string, dueIn: number, send = true) => {
      const d = await invoices.createDraft(companyId, user, { contactId: customer.id, issueDate: ymd(-40), dueDate: ymd(dueIn), lines: [{ description: "Eggs", quantity: 1, unitPrice: price }] } as never, meta);
      if (send) await invoices.send(companyId, user, d.id, meta);
      return d.id;
    };
    const bill = async (cost: string, dueIn: number) => {
      const d = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: ymd(-30), dueDate: ymd(dueIn), lines: [{ description: "Maize", quantity: 1, unitCost: cost }] } as never, meta);
      await bills.post(companyId, user, d.id, meta);
    };
    return { companyId, invoice, bill };
  }
  const byKey = (r: { items: { key: string }[] }, key: string) => r.items.find((i) => i.key === key);

  it("says nothing when nothing needs doing", async () => {
    const c = await setup();
    expect((await attention.list(c.companyId, all)).items).toEqual([]);
  });

  it("lists what is late, what is due soon and what is waiting, worst first, with the amounts", async () => {
    const c = await setup();
    await c.invoice("100", -10); // past due
    await c.invoice("50", -3); // past due
    await c.invoice("999", 20); // not due yet: not counted
    await c.invoice("30", 5, false); // a draft
    await c.bill("400", -2); // overdue bill
    await c.bill("250", 3); // due this week
    await c.bill("999", 30); // due later: not counted
    const r = await attention.list(c.companyId, all);
    expect(byKey(r, "late-invoices")).toMatchObject({ severity: "late", title: "2 invoices are past due", sub: "GHS 150.00 still unpaid" });
    expect(byKey(r, "late-bills")).toMatchObject({ severity: "late", title: "1 bill is overdue", sub: "GHS 400.00 to pay" });
    expect(byKey(r, "soon-bills")).toMatchObject({ severity: "soon", title: "1 bill is due in the next 7 days", sub: "GHS 250.00 to pay" });
    expect(byKey(r, "draft-invoices")).toMatchObject({ severity: "info", title: "1 draft invoice not sent" });
    const order = r.items.map((i) => i.severity);
    expect(order).toEqual([...order].sort((a, b) => ({ late: 0, soon: 1, info: 2 })[a] - ({ late: 0, soon: 1, info: 2 })[b]));
  });

  it("counts things waiting for approval, and only for people who may act on them", async () => {
    const c = await setup();
    await prisma.finExpenseClaim.create({ data: { companyId: c.companyId, number: "CLM-T-1", claimant: "Ama", description: "Trip", status: "SUBMITTED", total: "10", createdById: "u" } });
    await c.invoice("100", -5);
    const full = await attention.list(c.companyId, all);
    expect(byKey(full, "pending-claims")).toMatchObject({ severity: "soon", title: "1 expense claim is waiting for approval" });
    // someone who can only see sales gets only sales items
    const salesOnly = await attention.list(c.companyId, (p) => p === "fin.sales.view");
    expect(salesOnly.items.map((i) => i.key)).toEqual(["late-invoices"]);
    // someone who can see nothing gets nothing
    expect((await attention.list(c.companyId, () => false)).items).toEqual([]);
  });

  it("flags inbox items that have waited too long, and records changed after Finance saw them, only to people who work the inbox", async () => {
    const c = await setup();
    const row = (over: Record<string, unknown>) => ({ ownerCompanyId: c.companyId, companyId: c.companyId, kind: "EXPENSE", source: "OLD_EXPENSE", sourceId: randomUUID(), sourceRef: "X", eventDate: parseDay(ymd(-1)), partyName: "Goil", amount: "50.00", ...over });
    await prisma.finInboxItem.createMany({ data: [
      row({ sourceRef: "NEW" }),
      row({ sourceRef: "OLD-1", createdAt: new Date(Date.now() - 5 * 86_400_000) }),
      row({ sourceRef: "OLD-2", createdAt: new Date(Date.now() - 9 * 86_400_000) }),
      row({ sourceRef: "CHANGED", sourceChanged: true, sourceChangeNote: "amount changed" }),
      row({ sourceRef: "DONE-CHANGED", status: "ACCEPTED", sourceChanged: true, sourceChangeNote: "amount changed" }),
      row({ sourceRef: "REJECTED-CHANGED", status: "REJECTED", sourceChanged: true, sourceChangeNote: "not counted" })
    ] });
    const r = await attention.list(c.companyId, all);
    expect(byKey(r, "inbox-stale")).toMatchObject({ severity: "late", title: "2 inbox items have waited 3 days or more" });
    expect(byKey(r, "inbox-changed")).toMatchObject({ severity: "late", title: "2 records were changed after Finance saw them" });
    expect(byKey(r, "inbox")).toMatchObject({ severity: "soon", title: "4 items are in the approval inbox" });
    // worst first
    expect(r.items.map((i) => i.key).slice(0, 2).sort()).toEqual(["inbox-changed", "inbox-stale"]);
    // someone who cannot work the inbox sees none of it
    expect((await attention.list(c.companyId, (p) => p === "fin.sales.view")).items).toEqual([]);
  });

  it("reminds about payroll only late in the month, only if payroll is set up, and only until it is started", async () => {
    const c = await setup();
    const day = parseDay(new Date()).getUTCDate();
    const period = ymd(0).slice(0, 7);
    expect(byKey(await attention.list(c.companyId, all), "payroll")).toBeUndefined(); // no pay rates yet
    await prisma.finPayRate.create({ data: { companyId: c.companyId, effectiveFrom: parseDay("2020-01-01"), bands: [{ width: null, rate: 0 }], employeePct: "5", employerPct: "10", base: "BASIC" } });
    const shown = byKey(await attention.list(c.companyId, all), "payroll");
    if (day >= 20) {
      expect(shown).toMatchObject({ severity: "info", href: "/fin/payroll" });
      await prisma.finPayRun.create({ data: { companyId: c.companyId, period, periodKey: period, payDate: parseDay(new Date()), rateId: (await prisma.finPayRate.findFirstOrThrow({ where: { companyId: c.companyId } })).id, status: "DRAFT" } });
      expect(byKey(await attention.list(c.companyId, all), "payroll")).toBeUndefined();
    } else {
      expect(shown).toBeUndefined(); // too early in the month to nag
    }
  });

  it("recent activity: newest first, only the areas the person may see, with who did it", async () => {
    const companyId = randomUUID();
    const company = await prisma.company.create({ data: { id: companyId, name: `Recent ${companyId.slice(0, 6)}` } });
    const ana = await prisma.user.create({ data: { companyId: company.id, email: `a${companyId.slice(0, 8)}@t.local`, fullName: "Ana Mensah", passwordHash: "x" } });
    const entry = (area: string, summary: string, minsAgo: number, userId: string | null) =>
      prisma.finAuditLog.create({ data: { companyId, userId, area, action: "CREATE", entityType: "X", summary, createdAt: new Date(Date.now() - minsAgo * 60_000) } });
    await entry("sales", "Issued invoice INV-1", 30, ana.id);
    await entry("payroll", "Approved payroll for December", 10, ana.id);
    await entry("purchases", "Entered bill BILL-7", 5, null);
    await entry("weird", "Not a known area", 1, ana.id);
    const boss = await attention.recent(companyId, all);
    expect(boss.items.map((x) => x.summary)).toEqual(["Entered bill BILL-7", "Approved payroll for December", "Issued invoice INV-1"]);
    expect(boss.items.map((x) => x.who)).toEqual([null, "Ana Mensah", "Ana Mensah"]);
    const clerk = await attention.recent(companyId, (p) => p === "fin.sales.view");
    expect(clerk.items.map((x) => x.summary)).toEqual(["Issued invoice INV-1"]);
    expect((await attention.recent(companyId, () => false)).items).toEqual([]);
    expect((await attention.recent(companyId, all, 2)).items).toHaveLength(2);
  });

  it("budget alerts: an expense budget is flagged when nearly used up and when overspent, using this year's plan to date", async () => {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const supplier = await contacts.create(companyId, user, { name: "Maize Co", isCustomer: false, isSupplier: true }, meta);
    const bill = async (cost: string) => {
      const d = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: ymd(0), dueDate: ymd(30), lines: [{ description: "Maize", quantity: 1, unitCost: cost }] } as never, meta);
      await bills.post(companyId, user, d.id, meta);
    };
    await bill("950");
    const year = parseDay(new Date()).getUTCFullYear();
    const month = parseDay(new Date()).getUTCMonth() + 1;
    const lines = await prisma.finJournalLine.findMany({ where: { journalEntry: { companyId } }, select: { accountId: true, debit: true } });
    const expenseIds = new Set((await prisma.finAccount.findMany({ where: { companyId, type: "EXPENSE" }, select: { id: true } })).map((a) => a.id));
    const spentAccount = lines.find((l) => Number(l.debit) > 0 && expenseIds.has(l.accountId))!.accountId;
    // plan to date = 1,000.00 for the months so far (pesewas), so 950 spent is 95%
    const plan = (to: number) => Array.from({ length: 12 }, (_, m) => (m === 0 ? Math.round((to * 100000) / 1) : 0));
    await prisma.finBudget.create({ data: { companyId, year, accountId: spentAccount, months: plan(1) as never } });
    const near = (await attention.list(companyId, all)).items;
    expect(near.find((i) => i.key === "budget-near")?.sub).toContain("95%");
    expect(near.find((i) => i.key === "budget-over")).toBeUndefined();
    await bill("100"); // 1,050 spent of 1,000 planned
    const over = (await attention.list(companyId, all)).items;
    expect(over.find((i) => i.key === "budget-over")?.sub).toContain("105%");
    expect(over.find((i) => i.key === "budget-near")).toBeUndefined();
    // a person who may not see reports is not shown budget alerts
    expect((await attention.list(companyId, (p) => p === "fin.purchases.view")).items.some((i) => i.key.startsWith("budget"))).toBe(false);
    void month;
  });

  it("budget alerts: each company chooses how early a budget is flagged as nearly used up (90% unless changed), and overspending is always flagged", async () => {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const supplier = await contacts.create(companyId, user, { name: "Maize Co", isCustomer: false, isSupplier: true }, meta);
    const d = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: ymd(0), dueDate: ymd(30), lines: [{ description: "Maize", quantity: 1, unitCost: "850" }] } as never, meta);
    await bills.post(companyId, user, d.id, meta);
    const year = parseDay(new Date()).getUTCFullYear();
    const lines = await prisma.finJournalLine.findMany({ where: { journalEntry: { companyId } }, select: { accountId: true, debit: true } });
    const expenseIds = new Set((await prisma.finAccount.findMany({ where: { companyId, type: "EXPENSE" }, select: { id: true } })).map((a) => a.id));
    const spentAccount = lines.find((l) => Number(l.debit) > 0 && expenseIds.has(l.accountId))!.accountId;
    await prisma.finBudget.create({ data: { companyId, year, accountId: spentAccount, months: Array.from({ length: 12 }, (_, m) => (m === 0 ? 100000 : 0)) as never } });
    const keys = async () => (await attention.list(companyId, all)).items.map((i) => i.key).filter((k) => k.startsWith("budget"));
    const setLevel = (budgetWarnPercent: number) => prisma.finSettings.upsert({ where: { companyId }, update: { budgetWarnPercent }, create: { companyId, budgetWarnPercent } });

    expect(await keys()).toEqual([]); // 85% used, and no row yet means the default 90%
    await setLevel(80);
    expect(await keys()).toEqual(["budget-near"]); // the company asked to be told from 80%
    await setLevel(100);
    expect(await keys()).toEqual([]); // 100 means only when overspent
    const more = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: ymd(0), dueDate: ymd(30), lines: [{ description: "Maize", quantity: 1, unitCost: "200" }] } as never, meta);
    await bills.post(companyId, user, more.id, meta);
    expect(await keys()).toEqual(["budget-over"]); // 1,050 of 1,000: flagged whatever the level
  });
});

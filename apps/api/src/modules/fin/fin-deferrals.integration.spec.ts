/**
 * Prepayments and accruals (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-deferrals
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinDeferralsService } from "./fin-deferrals.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { addDays } from "./fin-sales-math";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("prepayments and accruals (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let deferrals: FinDeferralsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    chart = new FinAccountsService(p, audit);
    deferrals = new FinDeferralsService(p, new FinLedgerService(p, new FinNumberingService(p, audit), audit), audit);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const make = async (code: string, name: string, type: "ASSET" | "LIABILITY" | "EXPENSE") => (await prisma.finAccount.create({ data: { companyId, code, name, type } })).id;
    return { companyId, prepaid: await make("1298", "Prepaid insurance", "ASSET"), accrued: await make("2198", "Accrued expenses", "LIABILITY"), expense: await make("6998", "Insurance expense", "EXPENSE") };
  }
  async function balance(companyId: string, accountId: string) {
    const a = await prisma.finJournalLine.aggregate({ where: { accountId, journalEntry: { companyId, status: { in: ["POSTED", "REVERSED"] as never } } }, _sum: { debit: true, credit: true } });
    return Number(a._sum.debit ?? 0) - Number(a._sum.credit ?? 0);
  }
  /** First day of the month n months ago, so every release so far is due. */
  const monthsAgo = (n: number) => {
    const d = parseDay(new Date());
    return dayString(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1)));
  };

  it("spreads a prepayment over months, posts only what is due, and never twice", async () => {
    const c = await setup();
    // 1,200 already sits in prepaid (put there by a bill): the schedule releases 100 a month, 3 months ago to 8 months ahead.
    await prisma.finJournalEntry.count(); // keep prisma warm
    const created = await deferrals.createPrepayment(c.companyId, user, { description: "Vehicle insurance", amount: "1200", startDate: monthsAgo(3), months: 12, balanceAccountId: c.prepaid, expenseAccountId: c.expense }, meta);
    expect(created.schedule).toHaveLength(12);
    const r = await deferrals.runDue(c.companyId, user, ymd(0), meta);
    // the months whose end has passed: the three before this one (this month's end is still ahead unless today is the last day)
    const due = r.posted.length;
    expect(due).toBeGreaterThanOrEqual(3);
    expect(r.skipped).toEqual([]);
    expect(await balance(c.companyId, c.expense)).toBe(due * 100);
    expect(await balance(c.companyId, c.prepaid)).toBe(-due * 100);
    const again = await deferrals.runDue(c.companyId, user, ymd(0), meta);
    expect(again.posted).toHaveLength(0);
    expect(await balance(c.companyId, c.expense)).toBe(due * 100);
    const list = await deferrals.list(c.companyId);
    expect(list[0]).toMatchObject({ kind: "PREPAYMENT", status: "ACTIVE", released: `${due * 100}.00`, remaining: `${1200 - due * 100}.00` });
  });

  it("a finished prepayment completes with the exact total, odd pesewas included", async () => {
    const c = await setup();
    await deferrals.createPrepayment(c.companyId, user, { description: "Licence", amount: "100", startDate: monthsAgo(3), months: 3, balanceAccountId: c.prepaid, expenseAccountId: c.expense }, meta);
    await deferrals.runDue(c.companyId, user, ymd(0), meta);
    const [row] = await deferrals.list(c.companyId);
    expect(row).toMatchObject({ status: "COMPLETED", released: "100.00", remaining: "0.00" });
    expect(await balance(c.companyId, c.expense)).toBe(100);
  });

  it("stopping a prepayment releases nothing more, and wrong accounts or future dates are refused", async () => {
    const c = await setup();
    const p = await deferrals.createPrepayment(c.companyId, user, { description: "Rent", amount: "600", startDate: monthsAgo(2), months: 6, balanceAccountId: c.prepaid, expenseAccountId: c.expense }, meta);
    await deferrals.cancel(c.companyId, user, p.id, meta);
    expect((await deferrals.runDue(c.companyId, user, ymd(0), meta)).posted).toHaveLength(0);
    await expect(deferrals.cancel(c.companyId, user, p.id, meta)).rejects.toThrow(/running/);
    await expect(deferrals.createPrepayment(c.companyId, user, { description: "Bad", amount: "10", startDate: ymd(0), months: 2, balanceAccountId: c.expense, expenseAccountId: c.expense }, meta)).rejects.toThrow(/asset/);
    await expect(deferrals.createPrepayment(c.companyId, user, { description: "Bad", amount: "10", startDate: ymd(0), months: 2, balanceAccountId: c.prepaid, expenseAccountId: c.prepaid }, meta)).rejects.toThrow(/expense/);
    await expect(deferrals.runDue(c.companyId, user, ymd(5), meta)).rejects.toThrow(/up to today/);
  });

  it("an accrual books the cost into the period and reverses it the next day", async () => {
    const c = await setup();
    const a = await deferrals.createAccrual(c.companyId, user, { description: "December electricity", amount: "450.50", asAt: ymd(-2), liabilityAccountId: c.accrued, expenseAccountId: c.expense }, meta);
    expect(a.reversalDate).toBe(ymd(-1));
    // both entries are posted, so the net effect is nil once the reversal day has come
    expect(await balance(c.companyId, c.expense)).toBe(0);
    expect(await balance(c.companyId, c.accrued)).toBe(0);
    const entries = await prisma.finJournalEntry.findMany({ where: { companyId: c.companyId, sourceModule: { in: ["FIN_ACCRUAL", "FIN_ACCRUAL_REV"] } }, orderBy: { entryDate: "asc" } });
    expect(entries.map((e) => e.sourceModule)).toEqual(["FIN_ACCRUAL", "FIN_ACCRUAL_REV"]);
    const accrualLines = await prisma.finJournalLine.findMany({ where: { journalEntryId: entries[0].id } });
    expect(accrualLines.map((l) => [Number(l.debit), Number(l.credit)]).sort()).toEqual([[0, 450.5], [450.5, 0]]);
    await expect(deferrals.createAccrual(c.companyId, user, { description: "Later", amount: "10", asAt: ymd(3), liabilityAccountId: c.accrued, expenseAccountId: c.expense }, meta)).rejects.toThrow(/up to today/);
    await expect(deferrals.createAccrual(c.companyId, user, { description: "Wrong", amount: "10", asAt: ymd(-1), liabilityAccountId: c.prepaid, expenseAccountId: c.expense }, meta)).rejects.toThrow(/liability/);
  });
});

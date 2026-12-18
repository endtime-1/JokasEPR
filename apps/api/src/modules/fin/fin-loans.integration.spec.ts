/**
 * Loans (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-loans
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinLoansService } from "./fin-loans.service";
import { FinNumberingService } from "./fin-numbering.service";
import { addDays } from "./fin-sales-math";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("loans (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let loans: FinLoansService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    chart = new FinAccountsService(p, audit);
    loans = new FinLoansService(p, new FinLedgerService(p, new FinNumberingService(p, audit), audit), audit);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const make = async (code: string, name: string, type: "ASSET" | "LIABILITY" | "EXPENSE") => (await prisma.finAccount.create({ data: { companyId, code, name, type } })).id;
    return { companyId, bank: await make("1198", "Test bank", "ASSET"), loan: await make("2298", "Bank loan", "LIABILITY"), interest: await make("6898", "Loan interest", "EXPENSE") };
  }
  async function balance(companyId: string, accountId: string) {
    const a = await prisma.finJournalLine.aggregate({ where: { accountId, journalEntry: { companyId, status: { in: ["POSTED", "REVERSED"] as never } } }, _sum: { debit: true, credit: true } });
    return Number(a._sum.debit ?? 0) - Number(a._sum.credit ?? 0);
  }
  const body = (c: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) => ({ lender: "Ghana Bank", description: "Equipment loan", principal: "10000", annualRatePercent: "24", startDate: ymd(-60), termMonths: 12, receivedIntoAccountId: c.bank, liabilityAccountId: c.loan, interestAccountId: c.interest, ...over }) as never;

  it("books the money received, and refuses wrong accounts and nonsense amounts", async () => {
    const c = await setup();
    await loans.create(c.companyId, user, body(c), meta);
    expect(await balance(c.companyId, c.bank)).toBe(10000);
    expect(await balance(c.companyId, c.loan)).toBe(-10000);
    await expect(loans.create(c.companyId, user, body(c, { liabilityAccountId: c.bank }), meta)).rejects.toThrow(/liability/);
    await expect(loans.create(c.companyId, user, body(c, { interestAccountId: c.loan }), meta)).rejects.toThrow(/expense/);
    await expect(loans.create(c.companyId, user, body(c, { principal: "0" }), meta)).rejects.toThrow(/more than zero/);
    await expect(loans.create(c.companyId, user, body(c, { annualRatePercent: "150" }), meta)).rejects.toThrow(/100/);
  });

  it("splits a payment into interest first and principal after, and books each part", async () => {
    const c = await setup();
    const made = await loans.create(c.companyId, user, body(c), meta);
    // 60 days at 24% on 10,000 = 394.52 interest
    const [before] = await loans.list(c.companyId);
    expect(before).toMatchObject({ outstanding: "10000.00", interestDue: "394.52" });
    const p = await loans.pay(c.companyId, user, made.id, { paymentDate: ymd(0), amount: "1000", paidFromAccountId: c.bank } as never, meta);
    expect(p).toMatchObject({ interest: "394.52", principal: "605.48", interestCarried: "0.00" });
    expect(await balance(c.companyId, c.interest)).toBe(394.52);
    expect(await balance(c.companyId, c.loan)).toBe(-(10000 - 605.48));
    expect(await balance(c.companyId, c.bank)).toBe(10000 - 1000);
    const [after] = await loans.list(c.companyId);
    expect(after).toMatchObject({ outstanding: "9394.52", interestDue: "0.00", status: "ACTIVE" });
  });

  it("carries unpaid interest forward when the payment is smaller than the interest", async () => {
    const c = await setup();
    const made = await loans.create(c.companyId, user, body(c), meta);
    const p = await loans.pay(c.companyId, user, made.id, { paymentDate: ymd(0), amount: "100", paidFromAccountId: c.bank } as never, meta);
    expect(p).toMatchObject({ interest: "100.00", principal: "0.00", interestCarried: "294.52" });
    const [row] = await loans.list(c.companyId);
    expect(row).toMatchObject({ outstanding: "10000.00", interestDue: "294.52" });
  });

  it("refuses overpaying, payments out of date order or in the future, and clears the loan exactly", async () => {
    const c = await setup();
    const made = await loans.create(c.companyId, user, body(c), meta);
    await expect(loans.pay(c.companyId, user, made.id, { paymentDate: ymd(0), amount: "10500", paidFromAccountId: c.bank } as never, meta)).rejects.toThrow(/more than is owed/);
    await expect(loans.pay(c.companyId, user, made.id, { paymentDate: ymd(2), amount: "100", paidFromAccountId: c.bank } as never, meta)).rejects.toThrow(/future/);
    await loans.pay(c.companyId, user, made.id, { paymentDate: ymd(-10), amount: "500", paidFromAccountId: c.bank } as never, meta);
    await expect(loans.pay(c.companyId, user, made.id, { paymentDate: ymd(-20), amount: "100", paidFromAccountId: c.bank } as never, meta)).rejects.toThrow(/date order/);
    const [row] = await loans.list(c.companyId);
    const clear = Number(row.outstanding) + Number(row.interestDue);
    await loans.pay(c.companyId, user, made.id, { paymentDate: ymd(0), amount: clear.toFixed(2), paidFromAccountId: c.bank } as never, meta);
    const [done] = await loans.list(c.companyId);
    expect(done).toMatchObject({ outstanding: "0.00", status: "PAID" });
    expect(await balance(c.companyId, c.loan)).toBe(0);
    await expect(loans.pay(c.companyId, user, made.id, { paymentDate: ymd(0), amount: "1", paidFromAccountId: c.bank } as never, meta)).rejects.toThrow(/fully repaid/);
  });

  it("voids only the newest payment, putting everything back", async () => {
    const c = await setup();
    const made = await loans.create(c.companyId, user, body(c), meta);
    const a = await loans.pay(c.companyId, user, made.id, { paymentDate: ymd(-10), amount: "1000", paidFromAccountId: c.bank } as never, meta);
    const b = await loans.pay(c.companyId, user, made.id, { paymentDate: ymd(0), amount: "1000", paidFromAccountId: c.bank } as never, meta);
    await expect(loans.voidPayment(c.companyId, user, made.id, a.id, "Wrong", meta)).rejects.toThrow(/newest/);
    await loans.voidPayment(c.companyId, user, made.id, b.id, "Entered twice", meta);
    await loans.voidPayment(c.companyId, user, made.id, a.id, "Entered twice", meta);
    expect(await balance(c.companyId, c.loan)).toBe(-10000);
    expect(await balance(c.companyId, c.interest)).toBe(0);
    expect(await balance(c.companyId, c.bank)).toBe(10000);
    const [row] = await loans.list(c.companyId);
    expect(row).toMatchObject({ outstanding: "10000.00" });
  });
});

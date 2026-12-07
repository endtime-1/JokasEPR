/**
 * Finance v2 other income (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-other-income
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinOtherIncomeService } from "./fin-other-income.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("finance v2 other income (real database)", () => {
  let prisma: PrismaClient;
  let income: FinOtherIncomeService;
  let chart: FinAccountsService;
  let payAccounts: FinPaymentAccountsService;
  let ledger: FinLedgerService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    ledger = new FinLedgerService(p, new FinNumberingService(p, audit), audit);
    chart = new FinAccountsService(p, audit);
    payAccounts = new FinPaymentAccountsService(p, audit);
    income = new FinOtherIncomeService(p, ledger);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("records money in once, refuses the wrong accounts, and shows a reversal", async () => {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const cash = await payAccounts.create(companyId, user, { name: "Cash", type: "CASH", createLedgerAccount: true }, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    const dto = { date: "2027-01-05", amount: "120.50", accountId: await acc("4300"), paymentAccountId: cash.id, receivedFrom: "Kwame", description: "Manure", clientKey: randomUUID() };
    const first = await income.create(companyId, user, dto, meta);
    const again = await income.create(companyId, user, dto, meta);
    expect(again.id).toBe(first.id);
    let rows = await income.list(companyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 120.5, description: "Manure (from Kwame)", moneyAccount: "Cash", status: "POSTED" });

    await expect(income.create(companyId, user, { ...dto, clientKey: randomUUID(), accountId: await acc("6900") }, meta)).rejects.toThrow(/income account/);
    await expect(income.create(companyId, user, { ...dto, clientKey: randomUUID(), amount: "0" }, meta)).rejects.toThrow(/above zero/);
    await expect(income.create(randomUUID(), user, { ...dto, clientKey: randomUUID() }, meta)).rejects.toThrow(/income account/);

    await ledger.reverse(companyId, user, first.id, "Wrong amount", meta);
    rows = await income.list(companyId);
    expect(rows[0].status).toBe("REVERSED");
  });
});

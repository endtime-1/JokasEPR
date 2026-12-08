/**
 * Finance v2 fixed assets (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-assets
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAssetsService, monthlyCharge } from "./fin-assets.service";
import { FinAuditService } from "./fin-audit.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { FinReportsService } from "./fin-reports.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

describe("straight-line depreciation", () => {
  it("charges equal months and ends exactly on the end value", () => {
    expect(monthlyCharge(120_000, 0, 12, 0)).toBe(10_000);
    let charged = 0;
    const months: number[] = [];
    for (let i = 0; i < 10 && (months.length === 0 || months[months.length - 1] > 0); i++) {
      const c = monthlyCharge(10_000, 0, 3, charged);
      months.push(c);
      charged += c;
    }
    expect(months).toEqual([3333, 3333, 3334, 0]);
    expect(monthlyCharge(100_000, 10_000, 10, 90_000)).toBe(0);
  });
});

maybe("finance v2 fixed assets (real database)", () => {
  let prisma: PrismaClient;
  let assets: FinAssetsService;
  let chart: FinAccountsService;
  let payAccounts: FinPaymentAccountsService;
  let reports: FinReportsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    assets = new FinAssetsService(p, audit, numbering, new FinLedgerService(p, numbering, audit));
    chart = new FinAccountsService(p, audit);
    payAccounts = new FinPaymentAccountsService(p, audit);
    reports = new FinReportsService(p);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function build() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const bank = await payAccounts.create(companyId, user, { name: "GCB", type: "BANK", createLedgerAccount: true }, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    return { companyId, bank, acc };
  }
  const balance = async (companyId: string, code: string) => {
    const r = (await reports.trialBalance(companyId, { asOf: "2030-12-31" })).rows.find((x) => x.code === code);
    return r ? Math.round((r.closingDebit - r.closingCredit) * 100) / 100 : 0;
  };

  it("buys, depreciates month by month, undoes, and disposes with the right gain", async () => {
    const c = await build();
    await assets.create(c.companyId, user, { name: "Generator", accountId: await c.acc("1640"), purchaseDate: "2026-01-15", cost: "1200", lifeMonths: 12, acquisition: "PAID", paymentAccountId: c.bank.id }, meta);
    expect(await balance(c.companyId, "1640")).toBe(1200);
    expect(await balance(c.companyId, c.bank.ledgerAccount.code)).toBe(-1200);

    await expect(assets.run(c.companyId, user, "2026-03", meta)).rejects.toThrow(/earlier months first/);
    await assets.run(c.companyId, user, "2026-01", meta);
    await expect(assets.run(c.companyId, user, "2026-01", meta)).rejects.toThrow(/nothing to charge/);
    await assets.run(c.companyId, user, "2026-02", meta);
    expect(await balance(c.companyId, "6600")).toBe(200);
    expect(await balance(c.companyId, "1690")).toBe(-200);
    let [a] = await assets.list(c.companyId);
    expect(a).toMatchObject({ code: "FA-0001", depreciation: 200, bookValue: 1000, lastPeriod: "2026-02" });

    await expect(assets.undoRun(c.companyId, user, "2026-01", "wrong", meta)).rejects.toThrow(/later month/);
    await assets.undoRun(c.companyId, user, "2026-02", "wrong month", meta);
    expect(await balance(c.companyId, "1690")).toBe(-100);
    await assets.run(c.companyId, user, "2026-02", meta);

    await expect(assets.remove(c.companyId, user, a.id, meta)).rejects.toThrow(/entries in the books/);
    const sold = await assets.dispose(c.companyId, user, a.id, { date: "2026-03-10", proceeds: "1100", paymentAccountId: c.bank.id }, meta);
    expect(sold.gain).toBe(100);
    expect(await balance(c.companyId, "1640")).toBe(0);
    expect(await balance(c.companyId, "1690")).toBe(0);
    expect(await balance(c.companyId, "4800")).toBe(-100);
    await assets.undoDisposal(c.companyId, user, a.id, "Sale fell through", meta);
    expect(await balance(c.companyId, "1640")).toBe(1200);
    expect(await balance(c.companyId, "1690")).toBe(-200);
    [a] = await assets.list(c.companyId);
    expect(a.status).toBe("ACTIVE");
    expect((await reports.trialBalance(c.companyId, { asOf: "2030-12-31" })).balanced).toBe(true);
  });

  it("registers an asset already owned without posting it again, and keeps companies apart", async () => {
    const c = await build();
    await assets.create(c.companyId, user, { name: "Mill", accountId: await c.acc("1630"), purchaseDate: "2020-01-01", cost: "6000", lifeMonths: 60, openingDepreciation: "5900", startPeriod: "2026-01", acquisition: "RECORDED" }, meta);
    expect(await balance(c.companyId, "1630")).toBe(0);
    const p = await assets.preview(c.companyId, "2026-01");
    expect(p.total).toBe(100); // only what is left
    await expect(assets.create(c.companyId, user, { name: "Bad", accountId: await c.acc("1110"), purchaseDate: "2026-01-01", cost: "1", lifeMonths: 1, acquisition: "RECORDED" }, meta)).rejects.toThrow(/fixed asset account/);
    const other = await build();
    expect(await assets.list(other.companyId)).toHaveLength(0);
    const [mine] = await assets.list(c.companyId);
    await assets.remove(c.companyId, user, mine.id, meta);
    expect(await assets.list(c.companyId)).toHaveLength(0);
  });
});

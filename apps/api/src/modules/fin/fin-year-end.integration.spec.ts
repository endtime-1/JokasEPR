/**
 * Finance v2 year-end close (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-year-end
 * The company has a finished year (2025) worked out by hand: revenue 3,000, expenses 500, profit 2,500.
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinFinancialReportsService } from "./fin-financial-reports.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FIN_NUMBER_STORES, FinNumberingService } from "./fin-numbering.service";
import { FinReportsService } from "./fin-reports.service";
import { FinYearEndService, closingLines, isFiscalYearEnd } from "./fin-year-end.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("year-end helpers", () => {
  it("knows the last day of a financial year", () => {
    expect(isFiscalYearEnd(utc("2025-12-31"), 1, 1)).toBe(true);
    expect(isFiscalYearEnd(utc("2025-12-30"), 1, 1)).toBe(false);
    expect(isFiscalYearEnd(utc("2026-03-31"), 4, 1)).toBe(true);
    expect(isFiscalYearEnd(utc("2025-12-31"), 4, 1)).toBe(false);
    expect(isFiscalYearEnd(utc("2028-02-29"), 3, 1)).toBe(true); // the day before 1 March, in a leap year
  });
  it("clears every revenue and expense account and puts the profit in retained earnings", () => {
    const { lines, profit } = closingLines([
      { accountId: "rev", name: "Sales", type: "REVENUE", credit: 300_000, debit: 0 },
      { accountId: "exp", name: "Fuel", type: "EXPENSE", credit: 0, debit: 50_000 },
      { accountId: "none", name: "Idle", type: "EXPENSE", credit: 0, debit: 0 }
    ]);
    expect(profit).toBe(250_000);
    expect(lines).toEqual([
      { accountId: "rev", debit: "3000.00", description: "Close Sales" },
      { accountId: "exp", credit: "500.00", description: "Close Fuel" },
      { role: "retained_earnings", credit: "2500.00", description: "Profit for the year to retained earnings" }
    ]);
  });
  it("a loss goes the other way", () => {
    const { lines, profit } = closingLines([
      { accountId: "rev", name: "Sales", type: "REVENUE", credit: 100_000, debit: 0 },
      { accountId: "exp", name: "Feed", type: "EXPENSE", credit: 0, debit: 130_000 }
    ]);
    expect(profit).toBe(-30_000);
    expect(lines[2]).toEqual({ role: "retained_earnings", debit: "300.00", description: "Loss for the year to retained earnings" });
  });
});

maybe("finance v2 year-end close (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let ledger: FinLedgerService;
  let yearEnd: FinYearEndService;
  let reports: FinFinancialReportsService;
  let basic: FinReportsService;
  let numbering: FinNumberingService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    numbering = new FinNumberingService(p, audit);
    chart = new FinAccountsService(p, audit);
    ledger = new FinLedgerService(p, numbering, audit);
    yearEnd = new FinYearEndService(p, ledger, audit);
    reports = new FinFinancialReportsService(p);
    basic = new FinReportsService(p);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function build() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const post = (date: string, description: string, lines: { role: string; debit?: string; credit?: string }[]) =>
      ledger.post({ companyId, userId: user, entryDate: date, description, lines, sourceModule: "TEST", sourceId: randomUUID() });
    await post("2025-01-05", "Capital", [{ role: "cash", debit: "10000" }, { role: "owner_capital", credit: "10000" }]);
    await post("2025-03-10", "Sales", [{ role: "cash", debit: "3000" }, { role: "sales", credit: "3000" }]);
    await post("2025-06-01", "Fuel", [{ role: "general_expense", debit: "500" }, { role: "cash", credit: "500" }]);
    await post("2026-03-01", "Sales 2026", [{ role: "cash", debit: "400" }, { role: "sales", credit: "400" }]);
    return { companyId, post };
  }
  const balanceOf = async (companyId: string, code: string, asOf: string) => {
    const tb = await basic.trialBalance(companyId, { asOf });
    const r = tb.rows.find((x) => x.code === code);
    return r ? Math.round((r.closingDebit - r.closingCredit) * 100) / 100 : 0;
  };

  it("lists the finished year with its profit, and the unfinished year is left out", async () => {
    const c = await build();
    const { years } = await yearEnd.list(c.companyId);
    const y2025 = years.find((y) => y.to === "2025-12-31")!;
    expect(y2025.profit).toBe(2500);
    expect(y2025.closed).toBe(false);
    expect(y2025.canClose).toBe(true);
    expect(years.find((y) => y.to === "2026-12-31")).toBeUndefined();
  });

  it("closes the year: accounts return to zero, profit moves to retained earnings, and the reports still show the year", async () => {
    const c = await build();
    const r = await yearEnd.close(c.companyId, user, "2025-12-31", true, meta);
    expect(r.profit).toBe(2500);
    expect(r.locked).toBe(true);

    const entry = await prisma.finJournalEntry.findFirstOrThrow({ where: { companyId: c.companyId, id: r.entryId }, include: { lines: true } });
    expect(entry.type).toBe("CLOSING");
    expect(entry.status).toBe("POSTED");
    expect(entry.entryDate.toISOString().slice(0, 10)).toBe("2025-12-31");
    expect(Number(entry.totalDebit)).toBe(Number(entry.totalCredit));

    expect(await balanceOf(c.companyId, "4500", "2025-12-31")).toBe(0);
    expect(await balanceOf(c.companyId, "6900", "2025-12-31")).toBe(0);
    expect(await balanceOf(c.companyId, "3200", "2025-12-31")).toBe(-2500); // credit

    // A closed year still shows its profit, and the balance sheet balances with the profit now in equity.
    const pl = await reports.profitAndLoss(c.companyId, { from: "2025-01-01", to: "2025-12-31" });
    expect(pl.totals.revenue).toBe(3000);
    expect(pl.totals.netProfit).toBe(2500);
    const bs = await reports.balanceSheet(c.companyId, { asOf: "2025-12-31" });
    expect(bs.balanced).toBe(true);
    expect(bs.equity.currentYearProfit).toBe(0);
    expect(bs.equity.total).toBe(12500);

    // The next year starts clean: only 2026's own sales, and nothing carried as prior profit.
    const pl26 = await reports.profitAndLoss(c.companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(pl26.totals.netProfit).toBe(400);
    const bs26 = await reports.balanceSheet(c.companyId, { asOf: "2026-06-30" });
    expect(bs26.balanced).toBe(true);
    expect(bs26.equity.priorYearsProfit).toBe(0);
    expect(bs26.equity.currentYearProfit).toBe(400);

    // The books are locked through the year end, and the list says closed.
    expect((await ledger.periodStatus(c.companyId)).lockedThrough).toBe("2025-12-31");
    const y = (await yearEnd.list(c.companyId)).years.find((x) => x.to === "2025-12-31")!;
    expect(y.closed).toBe(true);
    expect(y.canClose).toBe(false);
  });

  it("refuses a second close, a date that is not a year end, a year that has not finished, and a year with nothing in it", async () => {
    const c = await build();
    await yearEnd.close(c.companyId, user, "2025-12-31", false, meta);
    await expect(yearEnd.close(c.companyId, user, "2025-12-31", false, meta)).rejects.toThrow(/already closed/);
    await expect(yearEnd.close(c.companyId, user, "2025-12-30", false, meta)).rejects.toThrow(/not the last day/);
    await expect(yearEnd.close(c.companyId, user, "2026-12-31", false, meta)).rejects.toThrow(/not finished yet/);
    await expect(yearEnd.close(c.companyId, user, "2024-12-31", false, meta)).rejects.toThrow(/no revenue or expenses/);
  });

  it("will not close a year into a locked period, and says what to do", async () => {
    const c = await build();
    await ledger.setLock(c.companyId, user, "2025-12-31", "Reviewed", meta);
    await expect(yearEnd.close(c.companyId, user, "2025-12-31", false, meta)).rejects.toThrow(/closed|locked/i);
  });

  it("reopens a year by reversing the closing entry, and the year can be closed again", async () => {
    const c = await build();
    await yearEnd.close(c.companyId, user, "2025-12-31", true, meta);
    // The books are locked through that date, so it must be unlocked first.
    await expect(yearEnd.reopen(c.companyId, user, "2025-12-31", "Found a mistake", meta)).rejects.toThrow(/locked through/);
    await ledger.setLock(c.companyId, user, null, "Reopen to correct", meta);
    await expect(yearEnd.reopen(c.companyId, user, "2024-12-31", "x y z", meta)).rejects.toThrow(/not closed/);
    await yearEnd.reopen(c.companyId, user, "2025-12-31", "Found a mistake", meta);

    // Back to how it was before closing: the year's accounts hold the year's figures again.
    expect(await balanceOf(c.companyId, "4500", "2025-12-31")).toBe(-3000);
    expect(await balanceOf(c.companyId, "3200", "2025-12-31")).toBe(0);
    const pl = await reports.profitAndLoss(c.companyId, { from: "2025-01-01", to: "2025-12-31" });
    expect(pl.totals.netProfit).toBe(2500); // the reversal is not counted as trading
    const bs = await reports.balanceSheet(c.companyId, { asOf: "2025-12-31" });
    expect(bs.balanced).toBe(true);
    expect(bs.equity.currentYearProfit).toBe(2500);
    expect((await yearEnd.list(c.companyId)).years.find((y) => y.to === "2025-12-31")!.closed).toBe(false);

    // A correction made after reopening is picked up by the second close.
    await c.post("2025-11-01", "Missed expense", [{ role: "general_expense", debit: "100" }, { role: "cash", credit: "100" }]);
    const again = await yearEnd.close(c.companyId, user, "2025-12-31", false, meta);
    expect(again.profit).toBe(2400);
    expect(await balanceOf(c.companyId, "3200", "2025-12-31")).toBe(-2400);
    const closings = await prisma.finJournalEntry.count({ where: { companyId: c.companyId, type: "CLOSING" } });
    expect(closings).toBe(2);
  });

  it("another company's books are untouched", async () => {
    const a = await build();
    const b = await build();
    await yearEnd.close(a.companyId, user, "2025-12-31", false, meta);
    expect(await balanceOf(b.companyId, "4500", "2025-12-31")).toBe(-3000);
    expect((await yearEnd.list(b.companyId)).years.find((y) => y.to === "2025-12-31")!.closed).toBe(false);
  });

  describe("numbering a document dated in an earlier year", () => {
    it("carries on that year's own numbers and leaves the current counter alone", async () => {
      const companyId = randomUUID();
      await chart.applyTemplate(companyId, user, meta);
      const n = (date: string) => numbering.next(companyId, "JOURNAL", undefined, new Date(`${date}T00:00:00.000Z`));
      const post = (date: string, ref: string) =>
        prisma.finJournalEntry.create({ data: { companyId, reference: ref, entryDate: new Date(`${date}T00:00:00.000Z`), description: "x", status: "DRAFT" } });
      const a = await n("2025-03-01");
      await post("2025-03-01", a);
      const b = await n("2025-04-01");
      await post("2025-04-01", b);
      expect([a, b]).toEqual(["JE-2025-0001", "JE-2025-0002"]);
      const c = await n("2026-01-05");
      await post("2026-01-05", c);
      expect(c).toBe("JE-2026-0001");
      // Back in 2025: continues at 3 (not 1 again), and 2026's counter is untouched.
      const d = await n("2025-12-31");
      await post("2025-12-31", d);
      expect(d).toBe("JE-2025-0003");
      expect(await n("2026-02-01")).toBe("JE-2026-0002");
    });
    it("every place numbers are looked up exists in the database", async () => {
      for (const [docType, stores] of Object.entries(FIN_NUMBER_STORES)) {
        for (const { table, column } of stores) {
          await expect(prisma.$queryRawUnsafe(`SELECT ${column} FROM ${table} WHERE companyId = 'none' LIMIT 1`)).resolves.toEqual([]);
        }
        expect(stores.length).toBeGreaterThan(0);
        expect(docType).toBe(docType.toUpperCase());
      }
    });
  });
});

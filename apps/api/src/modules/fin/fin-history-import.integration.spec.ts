/**
 * Importing transaction history from a journal file (real MySQL/MariaDB with fin migrations):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-history-import.integration
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinHistoryImportService } from "./fin-history-import.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("transaction history import (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let ledger: FinLedgerService;
  let history: FinHistoryImportService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    chart = new FinAccountsService(p, audit);
    ledger = new FinLedgerService(p, new FinNumberingService(p, audit), audit);
    history = new FinHistoryImportService(p, ledger);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function company() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    return companyId;
  }
  const csv = (rows: string[][]) => rows.map((r) => r.join(",")).join("\n");
  async function codes(companyId: string) {
    const a = await prisma.finAccount.findMany({ where: { companyId, isPostable: true, isActive: true, systemRole: null }, select: { code: true, name: true, type: true } });
    return a;
  }

  it("books each transaction as one entry, and the same file again books nothing twice", async () => {
    const companyId = await company();
    const accts = await codes(companyId);
    const income = accts.find((a) => a.type === "REVENUE")!;
    const expense = accts.find((a) => a.type === "EXPENSE")!;
    const bank = await prisma.finAccount.findFirst({ where: { companyId, code: { startsWith: "1" }, isPostable: true, systemRole: null, type: "ASSET" } });
    expect(bank).toBeTruthy();
    const file = csv([
      ["Date", "Type", "Num", "Account", "Debit", "Credit", "Memo"],
      ["2026-03-01", "Deposit", "D1", `${bank!.code} ${bank!.name}`, "100.00", "", "Cash sale"],
      ["", "", "", `${income.code} ${income.name}`, "", "100.00", ""],
      ["2026-03-05", "Check", "C9", `${expense.code} ${expense.name}`, "40", "", "Fuel"],
      ["", "", "", `${bank!.code} ${bank!.name}`, "", "40", ""]
    ]);
    const preview = await history.preview(companyId, { csv: file });
    expect(preview.counts).toEqual({ ready: 2, skip: 0, error: 0 });
    expect(preview.firstDate).toBe("2026-03-01");
    const r = await history.commit(companyId, user, { csv: file }, meta);
    expect(r).toMatchObject({ posted: 2, alreadyThere: 0, failed: [] });
    const entries = await prisma.finJournalEntry.findMany({ where: { companyId, sourceModule: "FIN_HISTORY" }, include: { lines: true } });
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.status === "POSTED" && e.lines.length === 2)).toBe(true);
    const again = await history.commit(companyId, user, { csv: file }, meta);
    expect(again).toMatchObject({ posted: 0, alreadyThere: 2 });
    expect(await prisma.finJournalEntry.count({ where: { companyId, sourceModule: "FIN_HISTORY" } })).toBe(2);
  });

  it("refuses unbalanced entries, unknown accounts, control accounts, locked periods and dates that overlap opening balances", async () => {
    const companyId = await company();
    const accts = await codes(companyId);
    const income = accts.find((a) => a.type === "REVENUE")!;
    const bank = await prisma.finAccount.findFirst({ where: { companyId, code: { startsWith: "1" }, isPostable: true, systemRole: null, type: "ASSET" } });
    const ar = await prisma.finAccount.findFirst({ where: { companyId, systemRole: "receivable" } });
    const b = `${bank!.code} ${bank!.name}`;
    const i = `${income.code} ${income.name}`;
    const file = csv([
      ["Date", "Num", "Account", "Debit", "Credit"],
      ["2026-03-01", "U1", b, "100", ""],
      ["", "", i, "", "90"],
      ["2026-03-02", "N1", b, "10", ""],
      ["", "", "No Such Account", "", "10"],
      ["2026-03-03", "A1", `${ar!.code} ${ar!.name}`, "20", ""],
      ["", "", i, "", "20"],
      ["2026-03-04", "OK", b, "5", ""],
      ["", "", i, "", "5"]
    ]);
    const p = await history.preview(companyId, { csv: file });
    expect(p.counts).toEqual({ ready: 1, skip: 1, error: 2 });
    await expect(history.commit(companyId, user, { csv: file }, meta)).rejects.toThrow(/Fix the entries/);
    const onlyGood = await history.preview(companyId, { csv: file, from: "2026-03-04" });
    expect(onlyGood.counts).toEqual({ ready: 1, skip: 0, error: 0 });
    const allowed = await history.preview(companyId, { csv: file, from: "2026-03-03", allowControlAccounts: true });
    expect(allowed.counts).toEqual({ ready: 2, skip: 0, error: 0 });

    await ledger.setLock(companyId, user, "2026-03-31", "month end", meta);
    const locked = await history.preview(companyId, { csv: file, from: "2026-03-04" });
    expect(locked.counts.error).toBe(1);
    expect(locked.rows[0].message).toMatch(/locked/);

    const other = await company();
    const ob = await prisma.finAccount.findFirst({ where: { companyId: other, systemRole: "opening_equity" } });
    const ba = await prisma.finAccount.findFirst({ where: { companyId: other, code: bank!.code } });
    await ledger.post({ companyId: other, userId: user, entryDate: "2026-12-31", description: "Opening", type: "OPENING", lines: [{ accountId: ba!.id, debit: "50" }, { accountId: ob!.id, credit: "50" }] });
    const overlap = await history.preview(other, { csv: file, from: "2026-03-04" });
    expect(overlap.counts.error).toBe(1);
    expect(overlap.rows[0].message).toMatch(/opening balances/);
  });
});

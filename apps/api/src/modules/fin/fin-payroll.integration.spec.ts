/**
 * Finance v2 payroll (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-payroll
 * The rates here are round test figures, not Ghana's: real rates are entered by the accountant.
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinCostCentresService } from "./fin-cost-centres.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { annualTax, computePay } from "./fin-payroll-math";
import { FinPayrollService } from "./fin-payroll.service";
import { FinReportsService } from "./fin-reports.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

// Yearly: first 12,000 free, then 10%. Employee 5%, employer 10%, on basic.
const RATES = { effectiveFrom: "2027-01-01", bands: [{ width: 12000, rate: 0 }, { width: null, rate: 10 }], employeePct: 5, employerPct: 10, base: "BASIC" as const };

describe("payroll arithmetic", () => {
  it("taxes each band only on the part that falls in it", () => {
    expect(annualTax(1_000_000, RATES.bands)).toBe(0);
    expect(annualTax(2_200_000, RATES.bands)).toBe(100_000);
    expect(annualTax(-5, RATES.bands)).toBe(0);
  });
  it("works out one person's month: SSNIT on basic, tax on pay less SSNIT", () => {
    // basic 2,000 + allowance 500: SSNIT 100 and 200; taxable 2,400 a month = 28,800 a year; tax 1,680 a year = 140 a month.
    const r = computePay({ basic: 200_000, allowances: 50_000, overtime: 0, deductions: 10_000 }, RATES);
    expect(r).toEqual({ gross: 250_000, ssnitEmployee: 10_000, ssnitEmployer: 20_000, paye: 14_000, net: 216_000 });
  });
  it("can charge SSNIT on gross instead", () => {
    const r = computePay({ basic: 200_000, allowances: 50_000, overtime: 0, deductions: 0 }, { ...RATES, base: "GROSS" });
    expect(r.ssnitEmployee).toBe(12_500);
    expect(r.ssnitEmployer).toBe(25_000);
  });
});

type Emp = { id: string; companyId: string; branchId: string | null; code: string; fullName: string; basicSalary: string | null; bankName: string | null; bankAccount: string | null; status: string; deletedAt: null };
const employees: Emp[] = [];

maybe("finance v2 payroll (real database)", () => {
  let prisma: PrismaClient;
  let payroll: FinPayrollService;
  let chart: FinAccountsService;
  let payAccounts: FinPaymentAccountsService;
  let reports: FinReportsService;
  let centres: FinCostCentresService;
  const preparer = "user-preparer";
  const approver = "user-approver";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const ledger = new FinLedgerService(p, new FinNumberingService(p, audit), audit);
    chart = new FinAccountsService(p, audit);
    payAccounts = new FinPaymentAccountsService(p, audit);
    reports = new FinReportsService(p);
    centres = new FinCostCentresService(p, audit);
    // Stand-in for HR's employee table (the test database holds only the finance tables).
    const hr = { findMany: async ({ where }: { where: { companyId: string } }) => employees.filter((e) => e.companyId === where.companyId) };
    const db = new Proxy(prisma, { get: (t, k) => (k === "employee" ? hr : (t as never)[k as never]) });
    payroll = new FinPayrollService(db as never, ledger, audit);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function build() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, preparer, meta);
    const bank = await payAccounts.create(companyId, preparer, { name: "GCB", type: "BANK", createLedgerAccount: true }, meta);
    const add = (name: string, basic: string | null) =>
      employees.push({ id: randomUUID(), companyId, branchId: null, code: name.toUpperCase(), fullName: name, basicSalary: basic, bankName: "GCB", bankAccount: "001", status: "ACTIVE", deletedAt: null });
    add("Ama", "2000.00");
    add("Kofi", "800.00");
    add("Yaw", null);
    await payroll.saveRates(companyId, approver, RATES, meta);
    return { companyId, bank };
  }
  const balance = async (companyId: string, code: string) => {
    const tb = await reports.trialBalance(companyId, { asOf: "2027-12-31" });
    const r = tb.rows.find((x) => x.code === code);
    return r ? Math.round((r.closingDebit - r.closingCredit) * 100) / 100 : 0;
  };
  const run = async (companyId: string, period = "2027-01") => payroll.create(companyId, preparer, period, `${period}-28`, meta);

  it("starts a month from HR's salaries and says who has none", async () => {
    const c = await build();
    const r = await run(c.companyId);
    expect(r.status).toBe("DRAFT");
    expect(r.employees).toBe(2);
    expect(r.skippedNoSalary).toEqual(["Yaw"]);
    expect(r.totals.gross).toBe(2800);
    expect(r.totals.ssnitEmployee).toBe(140);
    expect(r.totals.paye).toBe(90); // Ama: (1,900 x 12 - 12,000) x 10% / 12 = 90; Kofi pays none
    expect(r.totals.net).toBe(2570);
    expect(await balance(c.companyId, "6200")).toBe(0); // nothing in the books yet
    await expect(run(c.companyId)).rejects.toThrow(/already a pay run/);
  });

  it("needs rates, and rates are never overwritten", async () => {
    const c = await build();
    await expect(run(c.companyId, "2026-06")).rejects.toThrow(/rates for that month/);
    await expect(payroll.saveRates(c.companyId, approver, RATES, meta)).rejects.toThrow(/never overwritten/);
    await expect(payroll.saveRates(c.companyId, approver, { ...RATES, effectiveFrom: "2028-01-01", bands: [{ width: 100, rate: 0 }] }, meta)).rejects.toThrow(/last band/);
  });

  it("handles a bonus, a tax-free allowance and a pension contribution under the rules the accountant entered", async () => {
    const c = await build();
    const extra = { bonusRatePercent: 5, bonusCapPctOfAnnualBasic: 15, pensionDeductibleMaxPctOfBasic: 10 };
    await expect(payroll.saveRates(c.companyId, approver, { ...RATES, effectiveFrom: "2027-05-01", extra: { bonusRatePercent: 150 } }, meta)).rejects.toThrow(/between 0 and 100/);
    const saved = await payroll.saveRates(c.companyId, approver, { ...RATES, effectiveFrom: "2027-06-01", extra }, meta);
    expect(saved.find((r) => r.effectiveFrom === "2027-06-01")?.extra).toMatchObject(extra);
    let r = await run(c.companyId, "2027-06");
    const ama = r.lines!.find((l) => l.employeeName === "Ama")!;
    r = { ...r, ...(await payroll.updateLine(c.companyId, preparer, r.id, ama.id, { bonus: "1000", nonTaxable: "300", pension: "100" }, meta)) };
    // Ama: gross 2,000 + 1,000 + 300; SSNIT 100; tax on 2,000 - 100 - 100 pension = 1,800 -> 80, plus 5% of the bonus = 50, so PAYE 130
    expect(r.lines!.find((l) => l.employeeName === "Ama")).toMatchObject({ gross: 3300, ssnitEmployee: 100, paye: 130, pension: 100, net: 2970 });
    expect(r.totals).toMatchObject({ gross: 4100, pension: 100, bonus: 1000, nonTaxable: 300 });
    await payroll.approve(c.companyId, approver, r.id, meta);
    expect(await balance(c.companyId, "6200")).toBe(4100);
    expect(await balance(c.companyId, "2140")).toBe(-130);
    expect(await balance(c.companyId, "2155")).toBe(-100); // pension held for the trustee
    expect(await balance(c.companyId, "2130")).toBe(-3730);
    await payroll.voidRun(c.companyId, approver, r.id, "Test void", meta);
    expect(await balance(c.companyId, "2155")).toBe(0);
    expect(await balance(c.companyId, "2130")).toBe(0);
  });

  it("keeps the bonus limit across the year and books employer contributions beyond SSNIT", async () => {
    const c = await build();
    const extra = { bonusRatePercent: 5, bonusCapPctOfAnnualBasic: 15, employerContributions: [{ name: "Tier 3 employer", pct: 5, base: "BASIC" as const }] };
    await expect(payroll.saveRates(c.companyId, approver, { ...RATES, effectiveFrom: "2027-06-01", extra: { employerContributions: [{ name: "x", pct: 5, base: "BASIC" as const }] } }, meta)).rejects.toThrow(/name/);
    await payroll.saveRates(c.companyId, approver, { ...RATES, effectiveFrom: "2027-06-01", extra }, meta);
    // July: Ama gets a 3,000 bonus, inside her yearly limit (15% of 24,000 = 3,600), so all of it is taxed at the flat rate
    let july = await run(c.companyId, "2027-07");
    const amaJuly = july.lines!.find((l) => l.employeeName === "Ama")!;
    july = { ...july, ...(await payroll.updateLine(c.companyId, preparer, july.id, amaJuly.id, { bonus: "3000" }, meta)) };
    const julyAma = july.lines!.find((l) => l.employeeName === "Ama")!;
    expect(julyAma.paye).toBe(computePay({ basic: 200_000, allowances: 0, overtime: 0, deductions: 0, bonus: 300_000 }, { ...RATES, extra }).paye / 100);
    expect(july.totals.employerOther).toBe(140); // Ama 100 + Kofi 40
    await payroll.approve(c.companyId, approver, july.id, meta);
    expect(await balance(c.companyId, "2155")).toBe(-140); // held for the pension trustee
    // August: a further 1,000 bonus. Only 600 of the yearly limit is left, so 400 is ordinary pay.
    let aug = await run(c.companyId, "2027-08");
    const amaAug = aug.lines!.find((l) => l.employeeName === "Ama")!;
    aug = { ...aug, ...(await payroll.updateLine(c.companyId, preparer, aug.id, amaAug.id, { bonus: "1000" }, meta)) };
    const augAma = aug.lines!.find((l) => l.employeeName === "Ama")!;
    const expected = computePay({ basic: 200_000, allowances: 0, overtime: 0, deductions: 0, bonus: 100_000, bonusYtdBefore: 300_000 }, { ...RATES, extra }).paye / 100;
    const eachPayment = computePay({ basic: 200_000, allowances: 0, overtime: 0, deductions: 0, bonus: 100_000 }, { ...RATES, extra }).paye / 100;
    expect(augAma.paye).toBe(expected);
    expect(augAma.paye).toBeGreaterThan(eachPayment);
  });

  it("lets a draft be edited, is approved by someone else, then paid and sent on, with the books right at each step", async () => {
    const c = await build();
    let r = await run(c.companyId);
    const ama = r.lines!.find((l) => l.employeeName === "Ama")!;
    r = { ...r, ...(await payroll.updateLine(c.companyId, preparer, r.id, ama.id, { allowances: "500", deductions: "100" }, meta)) };
    expect(r.totals.gross).toBe(3300);
    expect(r.totals.paye).toBe(140);
    await expect(payroll.updateLine(c.companyId, preparer, r.id, ama.id, { deductions: "99999" }, meta)).rejects.toThrow(/larger than the pay/);
    await expect(payroll.approve(c.companyId, preparer, r.id, meta)).rejects.toThrow(/someone else/);

    await payroll.approve(c.companyId, approver, r.id, meta);
    expect(await balance(c.companyId, "6200")).toBe(3300);
    expect(await balance(c.companyId, "6220")).toBe(280);
    expect(await balance(c.companyId, "2140")).toBe(-140);
    expect(await balance(c.companyId, "2150")).toBe(-420);
    expect(await balance(c.companyId, "1220")).toBe(-100);
    expect(await balance(c.companyId, "2130")).toBe(-2920);
    await expect(payroll.updateLine(c.companyId, preparer, r.id, ama.id, { basic: "1" }, meta)).rejects.toThrow(/draft/);

    await payroll.pay(c.companyId, approver, r.id, c.bank.id, "2027-01-29", meta);
    expect(await balance(c.companyId, "2130")).toBe(0);
    expect(await balance(c.companyId, c.bank.ledgerAccount.code)).toBe(-2920);
    await expect(payroll.pay(c.companyId, approver, r.id, c.bank.id, "2027-01-29", meta)).rejects.toThrow(/approved/);

    await payroll.remit(c.companyId, approver, r.id, "PAYE", c.bank.id, "2027-02-10", meta);
    const done = await payroll.remit(c.companyId, approver, r.id, "SSNIT", c.bank.id, "2027-02-10", meta);
    expect(done.payeSent && done.ssnitSent).toBe(true);
    expect(await balance(c.companyId, "2140")).toBe(0);
    expect(await balance(c.companyId, "2150")).toBe(0);
    await expect(payroll.remit(c.companyId, approver, r.id, "PAYE", c.bank.id, "2027-02-11", meta)).rejects.toThrow(/already recorded/);
    expect((await reports.trialBalance(c.companyId, { asOf: "2027-12-31" })).balanced).toBe(true);

    // Voiding reverses everything and the month can be run again.
    await payroll.voidRun(c.companyId, approver, r.id, "Wrong month", meta);
    for (const code of ["6200", "6220", "2130", "2140", "2150", "1220", c.bank.ledgerAccount.code]) expect(await balance(c.companyId, code)).toBe(0);
    const again = await run(c.companyId);
    expect(again.employees).toBe(2);
    await payroll.approve(c.companyId, approver, again.id, meta);
    expect(await balance(c.companyId, "6200")).toBe(2800);
  });

  it("carries allowances into the next month, and keeps companies apart", async () => {
    const c = await build();
    const jan = await run(c.companyId);
    await payroll.updateLine(c.companyId, preparer, jan.id, jan.lines![0].id, { allowances: "300" }, meta);
    const feb = await run(c.companyId, "2027-02");
    expect(feb.totals.allowances).toBe(300);
    const other = await build();
    await expect(payroll.get(other.companyId, jan.id)).rejects.toThrow(/not found/);
    expect(await payroll.list(other.companyId)).toHaveLength(0);
  });

  it("charges each person's pay to a cost centre: the salary cost is booked once per centre, the centres carry into next month, and a bad centre is refused", async () => {
    const c = await build();
    const farm = await centres.create(c.companyId, preparer, { code: "FARM", name: "Layer farm" }, meta);
    const mill = await centres.create(c.companyId, preparer, { code: "MILL", name: "Feed mill" }, meta);
    const jan = await run(c.companyId);
    expect(jan.lines!.every((l) => !l.costCentreId)).toBe(true);
    const ama = jan.lines!.find((l) => l.employeeName === "Ama")!;
    const kofi = jan.lines!.find((l) => l.employeeName === "Kofi")!;
    await payroll.updateLine(c.companyId, preparer, jan.id, ama.id, { costCentreId: farm.id }, meta);
    const tagged = await payroll.updateLine(c.companyId, preparer, jan.id, kofi.id, { costCentreId: mill.id }, meta);
    expect(tagged.lines!.map((l) => [l.employeeName, l.costCentreId])).toEqual([["Ama", farm.id], ["Kofi", mill.id]]);
    // changing a figure leaves the tag alone; null takes it off; a missing or switched-off centre is refused
    await payroll.updateLine(c.companyId, preparer, jan.id, kofi.id, { allowances: "10" }, meta);
    expect((await payroll.get(c.companyId, jan.id)).lines!.find((l) => l.employeeName === "Kofi")!.costCentreId).toBe(mill.id);
    await expect(payroll.updateLine(c.companyId, preparer, jan.id, kofi.id, { costCentreId: randomUUID() }, meta)).rejects.toThrow(/does not exist/);
    await payroll.updateLine(c.companyId, preparer, jan.id, kofi.id, { allowances: "0" }, meta);

    await payroll.approve(c.companyId, approver, jan.id, meta);
    // Ama (basic 2,000): 2,000 pay + 200 employer SSNIT to the farm. Kofi (800): 800 + 80 to the mill.
    const lines = await prisma.finJournalLine.findMany({ where: { journalEntry: { companyId: c.companyId, sourceModule: "FIN_PAYROLL" }, costCentreId: { not: null } }, select: { costCentreId: true, debit: true } });
    const by = (id: string) => Math.round(lines.filter((l) => l.costCentreId === id).reduce((n, l) => n + Number(l.debit), 0) * 100) / 100;
    expect(by(farm.id)).toBe(2200);
    expect(by(mill.id)).toBe(880);
    expect(await balance(c.companyId, "6200")).toBe(2800); // the totals are unchanged
    expect((await reports.trialBalance(c.companyId, { asOf: "2027-12-31" })).balanced).toBe(true);
    const report = await centres.report(c.companyId, { from: "2027-01-01", to: "2027-12-31" });
    const row = (name: string) => report.rows.find((r) => r.name === name)!;
    expect(row("Layer farm").expenses).toBe(2200);
    expect(row("Feed mill").expenses).toBe(880);

    // next month starts with the same centres; one switched off in between is not carried
    const feb = await run(c.companyId, "2027-02");
    expect(feb.lines!.map((l) => [l.employeeName, l.costCentreId])).toEqual([["Ama", farm.id], ["Kofi", mill.id]]);
    await centres.update(c.companyId, preparer, mill.id, { isActive: false }, meta);
    await expect(payroll.updateLine(c.companyId, preparer, feb.id, feb.lines![0].id, { costCentreId: mill.id }, meta)).rejects.toThrow(/switched off/);
    const mar = await run(c.companyId, "2027-03");
    expect(mar.lines!.map((l) => [l.employeeName, l.costCentreId])).toEqual([["Ama", farm.id], ["Kofi", null]]);
    const cleared = await payroll.updateLine(c.companyId, preparer, mar.id, mar.lines![0].id, { costCentreId: null }, meta);
    expect(cleared.lines![0].costCentreId).toBeNull();
  });
});

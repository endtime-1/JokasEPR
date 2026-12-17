/**
 * Finance v2 statements (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-financial-reports
 * One small company with entries worked out by hand, so every figure below can be checked on paper.
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinContactsService } from "./fin-contacts.service";
import { AGE_BUCKETS, FinFinancialReportsService, ageBucket, cashSection, fiscalYearStart, taxBucket } from "./fin-financial-reports.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("report helpers", () => {
  it("finds the start of the financial year", () => {
    expect(dayString(fiscalYearStart(utc("2026-12-31"), 1, 1))).toBe("2026-01-01");
    expect(dayString(fiscalYearStart(utc("2026-03-15"), 4, 1))).toBe("2025-04-01");
    expect(dayString(fiscalYearStart(utc("2026-04-01"), 4, 1))).toBe("2026-04-01");
    // 29 February in a year that has none falls back to the last day of the month.
    expect(dayString(fiscalYearStart(utc("2027-12-01"), 2, 29))).toBe("2027-02-28");
  });
  it("puts an amount in the right age bucket, counted from the due date", () => {
    const today = utc("2026-12-07");
    expect(ageBucket(today, utc("2026-12-07"))).toBe("current");
    expect(ageBucket(today, utc("2026-12-20"))).toBe("current");
    expect(ageBucket(today, utc("2026-12-06"))).toBe("d1_30");
    expect(ageBucket(today, utc("2026-11-07"))).toBe("d1_30");
    expect(ageBucket(today, utc("2026-11-06"))).toBe("d31_60");
    expect(ageBucket(today, utc("2026-10-07"))).toBe("d61_90");
    expect(ageBucket(today, utc("2026-03-03"))).toBe("d90_plus");
    expect(AGE_BUCKETS).toHaveLength(5);
  });
  it("sorts the other side of a cash movement into operating, investing or financing", () => {
    const base = { id: "x", code: "1", name: "n", parentId: null, systemRole: null, isPostable: true };
    expect(cashSection({ ...base, type: "EQUITY" }, ["3100", "3000"])).toBe("financing");
    expect(cashSection({ ...base, type: "LIABILITY" }, ["2210", "2200", "2000"])).toBe("financing");
    expect(cashSection({ ...base, type: "LIABILITY" }, ["2110", "2100", "2000"])).toBe("operating");
    expect(cashSection({ ...base, type: "ASSET" }, ["1640", "1600", "1000"])).toBe("investing");
    expect(cashSection({ ...base, type: "ASSET", systemRole: "accumulated_depreciation" }, ["1690"])).toBe("investing");
    expect(cashSection({ ...base, type: "ASSET" }, ["1210", "1200", "1000"])).toBe("operating");
    expect(cashSection({ ...base, type: "EXPENSE" }, ["6900", "6000"])).toBe("operating");
  });
  it("names the document a tax line came from", () => {
    expect(taxBucket("FIN_INVOICE")).toBe("sales");
    expect(taxBucket("FIN_CREDIT_NOTE")).toBe("creditNotes");
    expect(taxBucket("FIN_BILL")).toBe("purchases");
    expect(taxBucket("FIN_EXPENSE")).toBe("expenses");
    expect(taxBucket("FIN_DEBIT_NOTE")).toBe("debitNotes");
    expect(taxBucket("FIN_OPENING_OTHER")).toBe("opening");
    expect(taxBucket(null)).toBe("other");
    expect(taxBucket("SOMETHING")).toBe("other");
  });
});

maybe("finance v2 statements (real database)", () => {
  let prisma: PrismaClient;
  let reports: FinFinancialReportsService;
  let chart: FinAccountsService;
  let ledger: FinLedgerService;
  let contacts: FinContactsService;
  let invoices: FinInvoicesService;
  let tax: FinTaxService;
  let payAccounts: FinPaymentAccountsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const today = dayString(parseDay(new Date()));

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    tax = new FinTaxService(p, audit);
    ledger = new FinLedgerService(p, numbering, audit);
    invoices = new FinInvoicesService(p, audit, numbering, ledger, tax);
    payAccounts = new FinPaymentAccountsService(p, audit);
    reports = new FinFinancialReportsService(p);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  let seq = 0;
  /** The company: 10,000 capital; 2,000 cash sale; 300 + 200 expenses (30 is claimable VAT); 1,000 equipment; 500 moved to the bank; two invoices. */
  async function build() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    await prisma.finAccount.updateMany({ where: { companyId, code: "2180" }, data: { isActive: true } });
    await tax.ensureDefaults(companyId);
    await tax.create(companyId, user, { code: "VAT", name: "VAT", ratePercent: "15", effectiveFrom: "2026-01-01" }, meta);
    const vat = (await tax.list(companyId)).find((t) => t.code === "VAT")!;
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    await payAccounts.create(companyId, user, { name: "Cash box", type: "CASH", ledgerAccountId: await acc("1110") }, meta);
    await payAccounts.create(companyId, user, { name: "GCB Bank", type: "BANK", ledgerAccountId: await acc("1120") }, meta);
    seq++;
    const customer = await contacts.create(companyId, user, { name: `Customer ${seq}`, paymentTermsDays: 30, email: `r${seq}@example.com`, phone: `0245${String(200000 + seq)}` }, meta);
    const post = (date: string, description: string, lines: { accountId?: string; role?: string; debit?: string; credit?: string }[], extra: { sourceModule?: string; sourceId?: string } = {}) =>
      ledger.post({ companyId, userId: user, entryDate: date, description, lines, sourceModule: extra.sourceModule ?? "TEST", sourceId: extra.sourceId ?? randomUUID() });

    await post("2026-01-05", "Capital", [{ accountId: await acc("1110"), debit: "10000" }, { role: "owner_capital", credit: "10000" }]);
    await post("2026-02-10", "Cash sale", [{ accountId: await acc("1110"), debit: "2000" }, { role: "sales", credit: "2000" }]);
    await post("2026-03-01", "Fuel", [{ role: "general_expense", debit: "300" }, { accountId: await acc("1110"), credit: "300" }]);
    await post("2026-03-05", "Spares with VAT", [{ role: "general_expense", debit: "200" }, { role: "tax_payable", debit: "30" }, { accountId: await acc("1110"), credit: "230" }], { sourceModule: "FIN_EXPENSE" });
    await post("2026-04-01", "Generator", [{ accountId: await acc("1640"), debit: "1000" }, { accountId: await acc("1110"), credit: "1000" }]);
    await post("2026-04-02", "Cash to bank", [{ accountId: await acc("1120"), debit: "500" }, { accountId: await acc("1110"), credit: "500" }]);
    const line = (description: string, unitPrice: string) => ({ description, quantity: 1, unitPrice, taxCodeId: vat.id });
    const old = await invoices.createDraft(companyId, user, { contactId: customer.id, issueDate: "2026-02-01", lines: [line("Feed", "1000")] }, meta);
    await invoices.send(companyId, user, old.id, meta);
    const fresh = await invoices.createDraft(companyId, user, { contactId: customer.id, issueDate: today, lines: [line("Eggs", "400")] }, meta);
    await invoices.send(companyId, user, fresh.id, meta);
    return { companyId, acc, post };
  }

  it("profit and loss: revenue less expenses, grouped under the chart's headings", async () => {
    const c = await build();
    const pl = await reports.profitAndLoss(c.companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(pl.totals.revenue).toBe(3400); // 2,000 cash + 1,000 + 400 invoiced (tax is not revenue)
    expect(pl.totals.costOfSales).toBe(0);
    expect(pl.totals.operatingExpenses).toBe(500);
    expect(pl.totals.netProfit).toBe(2900);
    expect(pl.totals.grossProfit).toBe(3400);
    const opex = pl.sections.find((s) => s.code === "6000")!;
    expect(opex.rows.map((r) => r.code)).toEqual(["6900"]);
    expect(opex.total).toBe(500);
  });

  it("profit and loss: a comparison period sits alongside, and a period with no activity is empty", async () => {
    const c = await build();
    const pl = await reports.profitAndLoss(c.companyId, { from: "2026-03-01", to: "2026-03-31", compareFrom: "2026-02-01", compareTo: "2026-02-28" });
    expect(pl.totals.operatingExpenses).toBe(500); // fuel and spares were bought in March
    expect(pl.totals.revenue).toBe(0);
    // February is the comparison: the 2,000 cash sale and the 1,000 invoice, and no expenses yet.
    expect(pl.compare).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(pl.compareTotals?.revenue).toBe(3000);
    expect(pl.compareTotals?.operatingExpenses).toBe(0);
    expect(pl.compareTotals?.netProfit).toBe(3000);
    const rev = pl.sections.find((x) => x.type === "REVENUE")!;
    expect(rev.total).toBe(0);
    expect(rev.compareTotal).toBe(3000);
    // A window with nothing in it, and no comparison, is simply empty.
    const none = await reports.profitAndLoss(c.companyId, { from: "2025-01-01", to: "2025-12-31" });
    expect(none.sections).toHaveLength(0);
    expect(none.totals.netProfit).toBe(0);
    expect(none.compare).toBeNull();
  });

  it("balance sheet: assets equal liabilities plus equity, with profit shown on its own lines", async () => {
    const c = await build();
    const bs = await reports.balanceSheet(c.companyId, { asOf: "2026-12-31" });
    expect(bs.assets.total).toBe(13080); // cash 9,970 + bank 500 + receivables 1,610 + equipment 1,000
    expect(bs.liabilities.total).toBe(180); // VAT: 150 + 60 charged, 30 claimed
    expect(bs.equity.currentYearProfit).toBe(2900);
    expect(bs.equity.priorYearsProfit).toBe(0);
    expect(bs.equity.total).toBe(12900);
    expect(bs.balanced).toBe(true);
    expect(bs.difference).toBe(0);
    // The next year: the same profit is now "prior years" and the sheet still balances.
    const next = await reports.balanceSheet(c.companyId, { asOf: "2027-03-31" });
    expect(next.equity.priorYearsProfit).toBe(2900);
    expect(next.equity.currentYearProfit).toBe(0);
    expect(next.balanced).toBe(true);
  });

  it("a year-end closing entry moves the profit to retained earnings without changing the profit and loss", async () => {
    const c = await build();
    await ledger.post({
      companyId: c.companyId,
      userId: user,
      entryDate: "2026-12-31",
      description: "Close 2026",
      type: "CLOSING",
      sourceModule: "TEST_CLOSE",
      sourceId: "2026",
      lines: [
        { role: "sales", debit: "3400" },
        { role: "general_expense", credit: "500" },
        { role: "retained_earnings", credit: "2900" }
      ]
    });
    const pl = await reports.profitAndLoss(c.companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(pl.totals.netProfit).toBe(2900);
    const bs = await reports.balanceSheet(c.companyId, { asOf: "2026-12-31" });
    expect(bs.equity.currentYearProfit).toBe(0);
    expect(bs.equity.total).toBe(12900);
    expect(bs.balanced).toBe(true);
    const re = bs.equity.sections.flatMap((s) => s.rows).find((r) => r.code === "3200");
    expect(re?.amount).toBe(2900);
  });

  it("cash flow: every cash movement is placed, transfers between cash accounts are ignored, and it reconciles", async () => {
    const c = await build();
    const cf = await reports.cashFlow(c.companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(cf.openingCash).toBe(0);
    expect(cf.financing.total).toBe(10000);
    expect(cf.investing.total).toBe(-1000);
    expect(cf.operating.total).toBe(1470); // sales 2,000 less expenses 500 less VAT claimed 30
    expect(cf.netChange).toBe(10470);
    expect(cf.closingCash).toBe(10470); // 9,970 in the cash box + 500 in the bank
    expect(cf.reconciles).toBe(true);
    // Starting later: the opening cash is what was there before.
    const later = await reports.cashFlow(c.companyId, { from: "2026-04-01", to: "2026-12-31" });
    expect(later.openingCash).toBe(11470);
    expect(later.netChange).toBe(-1000);
    expect(later.reconciles).toBe(true);
  });

  it("aged receivables: an old invoice is 90+ days late and a new one is current", async () => {
    const c = await build();
    const ar = await reports.agedReceivables(c.companyId);
    expect(ar.rows).toHaveLength(1);
    expect(ar.totals.d90_plus).toBe(1150);
    expect(ar.totals.current).toBe(460);
    expect(ar.totals.total).toBe(1610);
  });

  it("tax: output, input and the amount payable come from the tax account in the ledger", async () => {
    const c = await build();
    const t = await reports.taxReport(c.companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(t.configured).toBe(true);
    expect(t.outputTax).toBe(210);
    expect(t.inputTax).toBe(30);
    expect(t.netPayable).toBe(180);
    expect(t.closingBalance).toBe(180);
    // A period before anything happened shows nothing owing.
    const early = await reports.taxReport(c.companyId, { from: "2025-01-01", to: "2025-12-31" });
    expect(early.netPayable).toBe(0);
    expect(early.closingBalance).toBe(0);
  });

  it("tax: a company with no tax account says so instead of showing zeros", async () => {
    const companyId = randomUUID();
    const t = await reports.taxReport(companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(t.configured).toBe(false);
  });

  it("general ledger: every line in the period, debits equal credits", async () => {
    const c = await build();
    const gl = await reports.generalLedger(c.companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(gl.truncated).toBe(false);
    expect(gl.rows.length).toBeGreaterThan(10);
    const d = gl.rows.reduce((n, r) => n + Math.round(r.debit * 100), 0);
    const k = gl.rows.reduce((n, r) => n + Math.round(r.credit * 100), 0);
    expect(d).toBe(k);
  });

  it("dashboard: cash by account, receivables, this year and a six-month trend", async () => {
    const c = await build();
    const d = await reports.dashboard(c.companyId);
    expect(d.cash.accounts.map((a) => a.balance).sort((a, b) => a - b)).toEqual([500, 9970]);
    expect(d.cash.total).toBe(10470);
    expect(d.receivables.total).toBe(1610);
    expect(d.receivables.overdue).toBe(1150);
    expect(d.months).toHaveLength(6);
    expect(d.months[5].month).toBe(today.slice(0, 7));
  });

  it("two companies never see each other's figures", async () => {
    const a = await build();
    const other = randomUUID();
    await chart.applyTemplate(other, user, meta);
    const pl = await reports.profitAndLoss(other, { from: "2026-01-01", to: "2026-12-31" });
    expect(pl.totals.revenue).toBe(0);
    const bs = await reports.balanceSheet(other, { asOf: "2026-12-31" });
    expect(bs.assets.total).toBe(0);
    expect(bs.balanced).toBe(true);
    expect((await reports.agedReceivables(other)).totals.total).toBe(0);
    expect((await reports.dashboard(other)).cash.total).toBe(0);
    expect((await reports.profitAndLoss(a.companyId, { from: "2026-01-01", to: "2026-12-31" })).totals.revenue).toBe(3400);
  });

  it("snapshots: income and spending by account, biggest customers, ageing of what is owed, and cash over six months", async () => {
    const c = await build();
    const snap = await reports.snapshots(c.companyId);
    expect(snap.from).toBe("2026-01-01");
    // 2,000 cash sale + 1,000 + 400 invoiced; spending is the 300 fuel and the 200 spares (the claimable VAT is not an expense)
    expect(snap.income.total).toBe(3400);
    expect(snap.income.items.reduce((n, i) => n + i.share, 0)).toBeGreaterThan(99.8);
    expect(snap.spending.total).toBe(500);
    expect(snap.spending.items).toHaveLength(1);
    expect(snap.spending.items[0].share).toBe(100);
    // the one customer, billed 1,150 + 460 with VAT
    expect(snap.customers).toMatchObject({ total: 1610, parties: 1 });
    expect(snap.customers.items[0]).toMatchObject({ amount: 1610, share: 100 });
    expect(snap.suppliers).toMatchObject({ total: 0, parties: 0, items: [] });
    // the February invoice is long overdue, today's is not yet due
    expect(snap.receivablesAgeing.total).toBe(1610);
    expect(snap.receivablesAgeing.buckets.map((b) => b.amount)).toEqual([460, 0, 0, 0, 1150]);
    expect(snap.payablesAgeing.total).toBe(0);
    // cash box 10,000 + 2,000 - 300 - 230 - 1,000 - 500, plus 500 at the bank; nothing has moved since April
    expect(snap.cash).toHaveLength(6);
    expect(snap.cash[5].balance).toBe(10470);
    expect(snap.cash[0].balance).toBe(10470);
    expect(snap.cash.map((x) => x.month)).toEqual([...snap.cash.map((x) => x.month)].sort());
    // companies are kept apart
    const empty = randomUUID();
    await chart.applyTemplate(empty, user, meta);
    const none = await reports.snapshots(empty);
    expect(none.income.total).toBe(0);
    expect(none.customers.items).toEqual([]);
    expect(none.cash.every((x) => x.balance === 0)).toBe(true);
  });
});

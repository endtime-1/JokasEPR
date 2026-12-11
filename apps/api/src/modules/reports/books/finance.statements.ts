// The accounting statements and the setup check inside the Finance report. The
// figures come from the same calculations as the finance portal's own reports.
import type { PrismaService } from "../../prisma/prisma.service";
import { FinFinancialReportsService, ageBucket, AGE_BUCKETS, AgeBucket } from "../../fin/fin-financial-reports.service";
import { FinReportsService } from "../../fin/fin-reports.service";
import { mainStock } from "../../fin/fin-main-stock";
import { Cell, Finding, Period, Sheet, Table, col, num, round } from "./book.types";

const money = (label: string, total = false) => col(label, "money", total);
const sheet = (key: string, name: string, title: string, tables: Table[], findings?: Finding[]): Sheet => ({ key, name, title, tables, findings });
const figures = (title: string, lines: Array<[string, number]>): Table => ({ title, columns: [col(""), money("GHS")], rows: lines });

type Section = { label: string; rows: { code: string; name: string; amount: number }[] };
const accountRows = (sections: Section[]): Cell[][] => sections.flatMap((s) => s.rows.map((r) => [s.label, r.code, r.name, r.amount]));
const accountTable = (title: string, rows: Cell[][]): Table => ({ title, columns: [col("Group"), col("Code"), col("Account"), money("GHS", true)], rows });

const AGES = ["Not yet due", "1 to 30 days late", "31 to 60", "61 to 90", "Over 90"];

type Owing = { contactId: string; balanceDue: unknown; dueDate: Date; contact: { name: string } };
function ageTable(who: string, open: Owing[]): Table {
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const lines = new Map<string, { name: string; by: Record<AgeBucket, number> }>();
  for (const o of open) {
    const line = lines.get(o.contactId) ?? { name: o.contact.name, by: { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 } };
    line.by[ageBucket(today, o.dueDate)] += num(o.balanceDue);
    lines.set(o.contactId, line);
  }
  const rows = [...lines.values()].map((l) => {
    const values = AGE_BUCKETS.map((b) => round(l.by[b], 2));
    return [l.name, ...values, round(values.reduce((s, v) => s + v, 0), 2)] as Cell[];
  });
  rows.sort((a, b) => num(b[b.length - 1]) - num(a[a.length - 1]));
  return { note: "As things stand today, whatever dates are chosen.", columns: [col(who), ...AGES.map((a) => money(a, true)), money("Total", true)], rows };
}

/** What has been set up in these books, and where to do what is left. Changes nothing. */
async function setupCheck(prisma: PrismaService, companyId: string): Promise<{ sheet: Sheet; findings: Finding[] }> {
  const [settings, accounts, moneyAccounts, openingEntries, posted, customers, suppliers, waiting, payRates, incomeAccounts] = await Promise.all([
    prisma.finSettings.findUnique({ where: { companyId } }),
    prisma.finAccount.count({ where: { companyId } }),
    prisma.finPaymentAccount.count({ where: { companyId, isActive: true } }),
    prisma.finJournalEntry.count({ where: { companyId, sourceModule: { startsWith: "FIN_OPENING" } } }),
    prisma.finJournalEntry.count({ where: { companyId, status: { in: ["POSTED", "REVERSED"] } } }),
    prisma.finContact.count({ where: { companyId, isCustomer: true } }),
    prisma.finContact.count({ where: { companyId, isSupplier: true } }),
    prisma.finInboxItem.count({ where: { companyId, status: "PENDING" } }),
    prisma.finPayRate.count({ where: { companyId } }),
    prisma.finAccount.findMany({ where: { companyId, code: { in: ["4100", "4120", "4130", "4200"] }, isActive: true, isPostable: true }, select: { code: true } }),
  ]);
  const have = new Set(incomeAccounts.map((a) => a.code));
  const missing = [["4100", "eggs"], ["4120", "layer feed"], ["4130", "broiler feed"], ["4200", "soya"]].filter(([code]) => !have.has(code!)).map(([code, what]) => `${code} (${what})`);

  type Step = { step: string; done: boolean; needed: boolean; now: string; where: string };
  const steps: Step[] = [
    { step: "Business details", done: Boolean(settings?.businessName.trim()), needed: true, now: settings?.businessName.trim() || "No business name", where: "Finance > Settings" },
    { step: "Chart of accounts", done: accounts > 0, needed: true, now: `${accounts} accounts`, where: "Finance > Setup" },
    { step: "Cash, bank and mobile money accounts", done: moneyAccounts > 0, needed: true, now: `${moneyAccounts} added`, where: "Finance > Banking" },
    { step: "Go-live date", done: Boolean(settings?.goLiveDate), needed: true, now: settings?.goLiveDate ? settings.goLiveDate.toISOString().slice(0, 10) : "Not chosen", where: "Finance > Setup" },
    { step: "Setup marked complete", done: Boolean(settings?.setupCompletedAt), needed: true, now: settings?.setupCompletedAt ? "Yes" : "No", where: "Finance > Setup" },
    { step: "Opening balances", done: openingEntries > 0, needed: true, now: openingEntries ? `${openingEntries} entries` : "None entered", where: "Finance > Accounting > Opening balances" },
    { step: "Income accounts for eggs, feed and soya", done: !missing.length, needed: true, now: missing.length ? `Missing ${missing.join(", ")}` : "All there", where: "Finance > Accounting > Chart of accounts" },
    { step: "Nothing waiting in the approval inbox", done: waiting === 0, needed: false, now: `${waiting} waiting`, where: "Finance > Inbox" },
    { step: "Customers and suppliers", done: customers + suppliers > 0, needed: false, now: `${customers} customers, ${suppliers} suppliers`, where: "Finance > Contacts" },
    { step: "PAYE and SSNIT rates (for payroll)", done: payRates > 0, needed: false, now: payRates ? "Entered" : "Not entered", where: "Finance > Payroll > Rates" },
  ];

  const open = steps.filter((s) => s.needed && !s.done);
  const findings: Finding[] = [open.length
    ? { level: "WATCH", title: "Finance setup is not finished", detail: `${open.map((s) => s.step).join("; ")}. See the Setup check sheet.` }
    : { level: "OK", title: "Finance is set up", detail: "" }];
  if (!posted) findings.push({ level: "INFO", title: "Nothing has been posted in these books yet", detail: "The statements fill up once opening balances are entered, inbox items are accepted, or invoices, bills and expenses are recorded." });

  const table: Table = {
    columns: [col("Step"), col("State"), col("Now"), col("Where to do it")],
    rows: steps.map((s) => [s.step, s.done ? "Done" : s.needed ? "NOT YET" : "Optional", s.now, s.where]),
  };
  return { sheet: sheet("setup", "Setup check", "Is finance ready?", [table]), findings };
}

export async function financeStatements(prisma: PrismaService, companyId: string, period: Period) {
  const statements = new FinFinancialReportsService(prisma);
  const [setup, stock, profit, balance, cash, trial, invoices, bills] = await Promise.all([
    setupCheck(prisma, companyId),
    mainStock(prisma, companyId),
    statements.profitAndLoss(companyId, period),
    statements.balanceSheet(companyId, { asOf: period.to }),
    statements.cashFlow(companyId, period),
    new FinReportsService(prisma).trialBalance(companyId, period),
    prisma.finInvoice.findMany({ where: { companyId, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, select: { contactId: true, balanceDue: true, dueDate: true, contact: { select: { name: true } } } }),
    prisma.finBill.findMany({ where: { companyId, status: "POSTED", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, select: { contactId: true, balanceDue: true, dueDate: true, contact: { select: { name: true } } } }),
  ]);

  const t = profit.totals;
  const pl = sheet("profit-loss", "Profit and loss", `Profit and loss, ${profit.from} to ${profit.to}`, [
    figures("The result", [["Revenue", t.revenue], ["Cost of sales", t.costOfSales], ["Gross profit", t.grossProfit], ["Running expenses", t.operatingExpenses], ["Net profit (a minus is a loss)", t.netProfit]]),
    accountTable("Revenue", accountRows(profit.sections.filter((s) => s.type === "REVENUE"))),
    accountTable("Costs and expenses", accountRows(profit.sections.filter((s) => s.type === "EXPENSE"))),
  ]);

  const e = balance.equity;
  const equityRows: Cell[][] = [
    ...accountRows(e.sections),
    ...(e.priorYearsProfit ? [["Profit", "", "Profit of earlier years not yet closed", e.priorYearsProfit]] : []),
    ["Profit", "", "Profit this financial year", e.currentYearProfit],
  ];
  const sheetOfBalance = sheet("balance-sheet", "Balance sheet", `Balance sheet at ${balance.asOf}`, [
    figures("The result", [["What the company owns", balance.assets.total], ["What it owes", balance.liabilities.total], ["Owner's equity", e.total], ["Difference (should be zero)", balance.difference]]),
    accountTable("What the company owns", accountRows(balance.assets.sections)),
    accountTable("What it owes", accountRows(balance.liabilities.sections)),
    accountTable("Owner's equity", equityRows),
  ], balance.balanced ? undefined : [{ level: "WATCH", title: "The balance sheet does not balance", detail: `It is out by GHS ${balance.difference}.` }]);

  const flows: Array<[string, typeof cash.operating]> = [["Day to day business", cash.operating], ["Assets bought and sold", cash.investing], ["Owners and loans", cash.financing]];
  const cashSheet = sheet("cash-flow", "Cash flow", `Cash flow, ${cash.from} to ${cash.to}`, [
    figures("The result", [["Cash at the start", cash.openingCash], ...flows.map(([label, f]) => [label, f.total] as [string, number]), ["Cash at the end", cash.closingCash]]),
    { title: "Where it came from and went (a minus is money paid out)", columns: [col("Group"), col("Code"), col("Account"), money("GHS")], rows: flows.flatMap(([label, f]) => f.rows.map((r) => [label, r.code, r.account, r.amount] as Cell[])) },
  ]);

  const trialSheet = sheet("trial-balance", "Trial balance", `Trial balance, ${period.from} to ${period.to}`, [{
    columns: [col("Code"), col("Account"), money("Opening debit", true), money("Opening credit", true), money("Debit", true), money("Credit", true), money("Closing debit", true), money("Closing credit", true)],
    rows: trial.rows.map((r) => [r.code, r.name, num(r.openingDebit), num(r.openingCredit), num(r.debit), num(r.credit), num(r.closingDebit), num(r.closingCredit)]),
  }]);

  const stockSheet = sheet("stock-held", "Stock held", "Stock in the stores now", [{
    note: `Read from the main system, as things stand today.${stock.withoutCost ? ` ${stock.withoutCost} line(s) have no cost recorded, so they add nothing to the value.` : ""}`,
    columns: [col("Item"), col("Type"), col("Store"), col("Quantity"), money("Cost each"), money("Value", true)],
    rows: stock.rows.map((r) => [r.name, r.group, r.store, r.shown, r.unitCost, r.value]),
  }]);

  return {
    findings: setup.findings,
    sheets: [setup.sheet, pl, sheetOfBalance, cashSheet, trialSheet, sheet("owed-to-us", "Who owes us", "What customers owe", [ageTable("Customer", invoices)]), sheet("we-owe", "Whom we owe", "What we owe suppliers", [ageTable("Supplier", bills)]), stockSheet],
  };
}

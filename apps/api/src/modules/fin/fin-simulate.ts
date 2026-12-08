/**
 * Fills each company's books with made-up activity by calling the same services the screens use, and checks the results.
 * For use BEFORE go-live only, after a snapshot of the finance tables, which is restored afterwards to remove it all:
 *   SIMULATE=YES node dist/.../fin-simulate.js /path/to/fin-snapshot.sql
 * Everything it creates is marked "SIM". Contacts get no email or phone, so nothing is ever sent to anyone.
 */
import { existsSync, statSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAssetsService } from "./fin-assets.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBankPaymentsService } from "./fin-bank-payments.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCreditNotesService } from "./fin-credit-notes.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinDebitNotesService } from "./fin-debit-notes.service";
import { FinExpensesService } from "./fin-expenses.service";
import { FinFinancialReportsService } from "./fin-financial-reports.service";
import { FinGroupService } from "./fin-group.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinOtherIncomeService } from "./fin-other-income.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { FinPayrollService } from "./fin-payroll.service";
import { FinPlanningService } from "./fin-planning.service";
import { FinReportsService } from "./fin-reports.service";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";

export type SimResult = { company: string; step: string; ok: boolean; detail: string };
type Book = { id: string; name: string };

const PREPARER = "sim-preparer";
const APPROVER = "sim-approver";
const meta = { ipAddress: "127.0.0.1", userAgent: "simulation" };

export async function runSimulation(prisma: PrismaClient, books: Book[], today = parseDay(new Date())): Promise<SimResult[]> {
  const db = prisma as never;
  const audit = new FinAuditService(db);
  const numbering = new FinNumberingService(db, audit);
  const ledger = new FinLedgerService(db, numbering, audit);
  const tax = new FinTaxService(db, audit);
  const chart = new FinAccountsService(db, audit);
  const contacts = new FinContactsService(db, audit, numbering);
  const payAccounts = new FinPaymentAccountsService(db, audit);
  const invoices = new FinInvoicesService(db, audit, numbering, ledger, tax);
  const receipts = new FinCustomerPaymentsService(db, audit, numbering, ledger, invoices);
  const credits = new FinCreditNotesService(db, audit, numbering, ledger, invoices);
  const stock = new FinStockService(db);
  const bills = new FinBillsService(db, audit, numbering, ledger, tax, stock);
  const supplierPay = new FinSupplierPaymentsService(db, audit, numbering, ledger, bills);
  const expenses = new FinExpensesService(db, audit, numbering, ledger, tax);
  const debits = new FinDebitNotesService(db, audit, numbering, ledger, bills, stock);
  const transfers = new FinBankPaymentsService(db, audit, numbering, ledger, payAccounts);
  const income = new FinOtherIncomeService(db, ledger);
  const assets = new FinAssetsService(db, audit, numbering, ledger);
  const planning = new FinPlanningService(db, audit, numbering, bills);
  const payroll = new FinPayrollService(db, ledger, audit);
  const basic = new FinReportsService(db);
  const reports = new FinFinancialReportsService(db);

  const results: SimResult[] = [];
  const day = (back: number) => dayString(new Date(today.getTime() - back * 86_400_000));
  const month = (d: string) => d.slice(0, 7);
  const run = `${Date.now().toString(36).toUpperCase()}`;

  for (const [n, book] of books.entries()) {
    const c = book.id;
    const other = books[(n + 1) % books.length];
    const step = async <T>(name: string, fn: () => Promise<T>, say: (r: T) => string = () => ""): Promise<T | null> => {
      try {
        const r = await fn();
        results.push({ company: book.name, step: name, ok: true, detail: say(r) });
        return r;
      } catch (e) {
        results.push({ company: book.name, step: name, ok: false, detail: e instanceof Error ? e.message.split("\n").filter(Boolean).slice(-1)[0] : String(e) });
        return null;
      }
    };
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId: c, code } })).id;
    const check = (name: string, ok: boolean, detail: string) => results.push({ company: book.name, step: name, ok, detail });
    // The simulation scales the second company down a little so the two can be told apart.
    const money = (v: number) => (n === 0 ? v : Math.round(v * 0.8)).toFixed(2);

    await step("Chart of accounts", async () => ((await prisma.finAccount.count({ where: { companyId: c } })) === 0 ? chart.applyTemplate(c, PREPARER, meta) : null), (r) => (r ? "template loaded" : "already there"));
    const mk = (name: string, type: "CASH" | "BANK" | "MOBILE_MONEY") => payAccounts.create(c, PREPARER, { name: `SIM ${name} ${run}`, type, createLedgerAccount: true }, meta);
    const bank = await step("Bank account", () => mk("Bank", "BANK"));
    const cash = await step("Cash box", () => mk("Petty cash", "CASH"));
    const momo = await step("Mobile money", () => mk("MoMo", "MOBILE_MONEY"));
    if (!bank || !cash || !momo) continue;

    await step("Opening capital (journal)", () => ledger.post({ companyId: c, userId: PREPARER, entryDate: day(60), description: "SIM owner's capital", sourceModule: "SIM", sourceId: `${run}-capital-${n}`, lines: [{ accountId: bank.ledgerAccount.id, debit: money(100000) }, { role: "owner_capital", credit: money(100000) }] }));
    await step("Transfer to petty cash", () => transfers.transfer(c, PREPARER, { transferDate: day(45), fromPaymentAccountId: bank.id, toPaymentAccountId: cash.id, amount: money(2000) }, meta));
    await step("Other income", async () => income.create(c, PREPARER, { date: day(20), amount: money(750), accountId: await acc("4300"), paymentAccountId: momo.id, description: "SIM manure sales", clientKey: `${run}-oi-${n}` }, meta));

    const customer = await step("Customer", () => contacts.create(c, PREPARER, { name: `SIM Customer ${run}`, paymentTermsDays: 14 }, meta));
    const sister = await step("The other company as a customer and supplier", () => contacts.create(c, PREPARER, { name: `SIM ${other.name} ${run}`, isCustomer: true, isSupplier: true }, meta));
    const supplier = await step("Supplier", () => contacts.create(c, PREPARER, { name: `SIM Supplier ${run}`, isSupplier: true, isCustomer: false }, meta));

    if (customer) {
      const sale = async (contactId: string, back: number, description: string, price: number, code: string) => {
        const d = await invoices.createDraft(c, PREPARER, { contactId, issueDate: day(back), lines: [{ description, quantity: 1, unitPrice: money(price), accountId: await acc(code) }] }, meta);
        await invoices.send(c, PREPARER, d.id, meta);
        return invoices.get(c, d.id);
      };
      const paid = await step("Sales invoice, feed", () => sale(customer.id, 30, "SIM 100 bags layer feed", 35000, "4120"), (r) => String(r.number));
      const part = await step("Sales invoice, eggs", () => sale(customer.id, 25, "SIM 200 crates of eggs", 12000, "4100"), (r) => String(r.number));
      if (paid) await step("Payment received in full", () => receipts.recordReceipt(c, PREPARER, { contactId: customer.id, receiptDate: day(22), method: "BANK_TRANSFER", paymentAccountId: bank.id, amount: money(35000), allocations: [{ invoiceId: paid.id, amount: money(35000) }] }, meta));
      if (part) {
        await step("Part payment received", () => receipts.recordReceipt(c, PREPARER, { contactId: customer.id, receiptDate: day(18), method: "MOBILE_MONEY", paymentAccountId: momo.id, amount: money(7000), allocations: [{ invoiceId: part.id, amount: money(7000) }] }, meta));
        await step("Credit note", () => credits.create(c, PREPARER, { invoiceId: part.id, creditDate: day(15), reason: "SIM cracked eggs", lines: [{ invoiceLineId: part.lines[0].id, quantity: "0.05" }] } as never, meta));
      }
      if (sister && n === 0) await step("Sale to the other company", () => sale(sister.id, 12, "SIM feed supplied to the other company", 9000, "4130"));
    }

    if (supplier) {
      const buy = async (contactId: string, back: number, description: string, cost: number) => {
        const d = await bills.createDraft(c, PREPARER, { contactId, billDate: day(back), lines: [{ description, quantity: 1, unitCost: money(cost) }] }, meta);
        await bills.post(c, PREPARER, d.id, meta);
        return bills.get(c, d.id);
      };
      const bill = await step("Supplier bill (maize)", () => buy(supplier.id, 28, "SIM maize", 18000), (r) => String(r.number));
      if (bill) {
        await step("Debit note (price cut)", () => debits.create(c, PREPARER, { billId: bill.id, debitDate: day(24), reason: "SIM poor quality", lines: [{ billLineId: bill.lines[0].id, amount: money(1000) }] } as never, meta));
        await step("Pay the supplier (part)", () => supplierPay.pay(c, PREPARER, { contactId: supplier.id, paymentDate: day(14), method: "BANK_TRANSFER", paidFromAccountId: bank.ledgerAccount.id, allocations: [{ billId: bill.id, amount: money(10000) }] }, meta));
      }
      // The second company records what the first sold it.
      if (sister && n === 1) await step("Bill from the other company", () => buy(sister.id, 12, "SIM feed from the other company", 11250));
      const order = await step("Purchase order", () => planning.createOrder(c, PREPARER, { contactId: supplier.id, orderDate: day(10), lines: [{ description: "SIM soya beans", quantity: "10", unitCost: money(300) }] }, meta), (r) => r.number);
      if (order) {
        await step("Order approved by another person", () => planning.approve(c, APPROVER, order.id, meta));
        await step("Order turned into a bill", () => planning.toBill(c, PREPARER, order.id, { billDate: day(5) }, meta));
      }
    }

    await step("Expense from petty cash", async () => expenses.create(c, PREPARER, { expenseDate: day(9), accountId: await acc("6320"), description: "SIM diesel", payeeName: "SIM filling station", amount: money(300), paidFromAccountId: cash.ledgerAccount.id, method: "CASH" }, meta));
    const big = await step("Large expense waits for approval", async () => expenses.create(c, PREPARER, { expenseDate: day(8), accountId: await acc("6400"), description: "SIM mill repairs", payeeName: "SIM mechanic", amount: money(4000), paidFromAccountId: bank.ledgerAccount.id, method: "BANK_TRANSFER" }, meta), (r) => r.status);
    if (big) await step("Large expense approved by another person", () => expenses.approve(c, APPROVER, big.id, meta));

    const asset = await step("Fixed asset bought", async () => assets.create(c, PREPARER, { name: `SIM generator ${run}`, accountId: await acc("1640"), purchaseDate: day(40), cost: money(24000), lifeMonths: 60, acquisition: "PAID", paymentAccountId: bank.id }, meta));
    if (asset) await step("Depreciation for a month", () => assets.run(c, PREPARER, month(day(40)), meta), (r) => `${r.total}`);
    await step("Budget", async () => planning.setBudget(c, PREPARER, { year: today.getUTCFullYear(), accountId: await acc("6320"), annual: money(12000) }, meta));

    await step("Payroll rates", () => payroll.saveRates(c, APPROVER, { effectiveFrom: "2026-01-02", bands: [{ width: 5880, rate: 0 }, { width: null, rate: 10 }], employeePct: 5.5, employerPct: 13, base: "BASIC" }, meta).catch((e) => { if (/never overwritten/.test(String(e))) return []; throw e; }), () => "test figures, not real rates");
    // Payroll is refused for months before a company's go-live date, so with one set there is nothing to test yet.
    const goLive = (await prisma.finSettings.findUnique({ where: { companyId: c }, select: { goLiveDate: true } }))?.goLiveDate;
    if (goLive && month(day(30)) < dayString(goLive).slice(0, 7)) check("Pay run", true, "skipped: that month is before the go-live date");
    const payRun = goLive && month(day(30)) < dayString(goLive).slice(0, 7) ? null : await step("Pay run from HR employees", () => payroll.create(c, PREPARER, month(day(30)), day(2), meta), (r) => `${r.employees} employee(s), net ${r.totals.net}`);
    if (payRun) {
      await step("Payroll approved by another person", () => payroll.approve(c, APPROVER, payRun.id, meta));
      await step("Salaries paid", () => payroll.pay(c, APPROVER, payRun.id, bank.id, day(1), meta));
    }

    // ── the checks that matter ──
    await step("Check: trial balance", async () => { const t = await basic.trialBalance(c, { asOf: day(0) }); if (!t.balanced) throw new Error("debits and credits differ"); return t; }, (t) => `${t.rows.length} accounts, balanced`);
    await step("Check: balance sheet", async () => { const b = await reports.balanceSheet(c, { asOf: day(0) }); if (!b.balanced) throw new Error(`out by ${b.difference}`); return b; }, (b) => `assets ${b.assets.total}`);
    await step("Check: cash flow", async () => { const f = await reports.cashFlow(c, { from: day(90), to: day(0) }); if (!f.reconciles) throw new Error(`out by ${f.difference}`); return f; }, (f) => `closing cash ${f.closingCash}`);
    await step("Check: profit and loss", () => reports.profitAndLoss(c, { from: day(90), to: day(0) }), (p) => `profit ${p.totals.netProfit}`);
    const balanceOf = async (role: string) => {
      const t = await basic.trialBalance(c, { asOf: day(0) });
      const account = await prisma.finAccount.findFirstOrThrow({ where: { companyId: c, systemRole: role } });
      const row = t.rows.find((r) => r.accountId === account.id);
      return row ? Math.round((row.closingDebit - row.closingCredit) * 100) / 100 : 0;
    };
    const owed = await reports.agedReceivables(c);
    const receivable = await balanceOf("receivable");
    check("Check: customers owing agree with the books", Math.abs(owed.totals.total - receivable) < 0.005, `list ${owed.totals.total}, books ${receivable}`);
    const owing = await bills.aged(c);
    const payable = -(await balanceOf("payable"));
    check("Check: suppliers owed agree with the books", Math.abs(Number(owing.totals.total) - payable) < 0.005, `list ${owing.totals.total}, books ${payable}`);
  }

  if (books.length > 1) {
    try {
      const group = new FinGroupService(db, { listFor: async () => books } as never, reports);
      const g = await group.report({ id: PREPARER, companyId: books[0].id, hasGlobalAccess: true }, { from: day(90), to: day(0) });
      results.push({ company: "Both", step: "Combined report", ok: g.internal.length > 0, detail: `group profit ${g.group.netProfit}; dealings found ${g.internal.length}; differences ${g.mismatch.salesVersusPurchases} / ${g.mismatch.owedVersusOwing}` });
    } catch (e) {
      results.push({ company: "Both", step: "Combined report", ok: false, detail: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

async function main() {
  const snapshot = process.argv[2];
  if (process.env.SIMULATE !== "YES") throw new Error("Set SIMULATE=YES to run the simulation.");
  if (!snapshot || !existsSync(snapshot) || statSync(snapshot).size < 1000) throw new Error("Give the path of the finance snapshot taken first. Nothing was changed.");
  if (new Date() >= new Date("2027-01-01")) throw new Error("The books are live from 2027: the simulation will not run.");
  const prisma = new PrismaClient();
  try {
    const books = await prisma.finBook.findMany({ select: { id: true, name: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] });
    if (books.length === 0) throw new Error("No companies' books found. Open Finance, Settings, Companies once first.");
    const results = await runSimulation(prisma, books);
    for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} | ${r.company} | ${r.step}${r.detail ? ` | ${r.detail}` : ""}`);
    console.log(`\n${results.filter((r) => r.ok).length} passed, ${results.filter((r) => !r.ok).length} failed.`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

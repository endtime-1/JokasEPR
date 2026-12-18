/**
 * Sets up the finance books for use, and a separate DEMO set of books with sample figures to show people.
 *
 *   node dist/modules/fin/fin-demo-setup.js               set up, and create the demo books
 *   node dist/modules/fin/fin-demo-setup.js remove-demo   take the demo books away again
 *
 * In the real books it only adds standard accounts and finishes the setup steps. It posts no money there:
 * posted entries cannot be deleted. Every made-up figure goes into the DEMO books and is named "DEMO".
 * Safe to run again.
 */
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAssetsService } from "./fin-assets.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBankPaymentsService } from "./fin-bank-payments.service";
import { FinBillsService } from "./fin-bills.service";
import { FinBooksService } from "./fin-books.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinExpensesService } from "./fin-expenses.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinOtherIncomeService } from "./fin-other-income.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { FinPlanningService } from "./fin-planning.service";
import { FinSetupService } from "./fin-setup.service";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";

export const DEMO_NAME = "DEMO - practice figures";
const PREPARER = "finance-setup";
const APPROVER = "finance-setup-approver";
const meta = { ipAddress: "127.0.0.1", userAgent: "finance setup script" };

function services(prisma: PrismaClient) {
  const db = prisma as never;
  const audit = new FinAuditService(db);
  const numbering = new FinNumberingService(db, audit);
  const ledger = new FinLedgerService(db, numbering, audit);
  const tax = new FinTaxService(db, audit);
  const payAccounts = new FinPaymentAccountsService(db, audit);
  const invoices = new FinInvoicesService(db, audit, numbering, ledger, tax);
  const bills = new FinBillsService(db, audit, numbering, ledger, tax, new FinStockService(db));
  return {
    ledger, payAccounts, invoices, bills,
    books: new FinBooksService(db, audit),
    chart: new FinAccountsService(db, audit),
    setup: new FinSetupService(db, audit),
    contacts: new FinContactsService(db, audit, numbering),
    receipts: new FinCustomerPaymentsService(db, audit, numbering, ledger, invoices),
    supplierPay: new FinSupplierPaymentsService(db, audit, numbering, ledger, bills),
    expenses: new FinExpensesService(db, audit, numbering, ledger, tax),
    transfers: new FinBankPaymentsService(db, audit, numbering, ledger, payAccounts),
    income: new FinOtherIncomeService(db, ledger),
    assets: new FinAssetsService(db, audit, numbering, ledger),
    planning: new FinPlanningService(db, audit, numbering, bills),
  };
}
type Services = ReturnType<typeof services>;
type Say = (line: string) => void;

const STANDARD_MONEY = [
  { role: "cash", type: "CASH", name: "Cash box" },
  { role: "petty_cash", type: "CASH", name: "Petty cash" },
  { role: "bank", type: "BANK", name: "Main bank account" },
  { role: "mobile_money", type: "MOBILE_MONEY", name: "Mobile money" },
] as const;

const INCOME = [["4100", "Egg Sales"], ["4120", "Layer Feed Sales"], ["4130", "Broiler and Other Feed Sales"], ["4200", "Soya Products Sales"]] as const;

/** The standard accounts: chart, income accounts for what the farm sells, and the places money is kept. No money is posted. */
export async function standardSetup(prisma: PrismaClient, s: Services, companyId: string, name: string, say: Say) {
  if ((await prisma.finAccount.count({ where: { companyId } })) === 0) {
    await s.chart.applyTemplate(companyId, PREPARER, meta);
    say("  added the standard poultry and feed chart of accounts");
  }

  const revenue = await prisma.finAccount.findFirst({ where: { companyId, code: "4000", type: "REVENUE", isPostable: false } });
  for (const [code, label] of INCOME) {
    if (await prisma.finAccount.findFirst({ where: { companyId, code } })) continue;
    await s.chart.create(companyId, PREPARER, { code, name: label, type: "REVENUE", parentId: revenue?.id }, meta);
    say(`  added income account ${code} ${label}`);
  }

  // Only where no money account of that kind exists, so accounts already added by hand are left alone.
  if ((await prisma.finPaymentAccount.count({ where: { companyId } })) === 0) {
    for (const money of STANDARD_MONEY) {
      const ledger = await prisma.finAccount.findFirst({ where: { companyId, systemRole: money.role, isActive: true, isPostable: true } });
      await s.payAccounts.create(companyId, PREPARER, { name: money.name, type: money.type, ...(ledger ? { ledgerAccountId: ledger.id } : { createLedgerAccount: true }) }, meta);
      say(`  added money account: ${money.name}`);
    }
  }

  const settings = await prisma.finSettings.upsert({ where: { companyId }, update: {}, create: { companyId } });
  if (!settings.businessName.trim()) {
    await prisma.finSettings.update({ where: { companyId }, data: { businessName: name.slice(0, 160) } });
    say(`  set the business name to ${name}`);
  }
}

async function finish(s: Services, companyId: string, say: Say) {
  const status = await s.setup.status(companyId);
  if (!status.complete && status.canComplete) {
    await s.setup.complete(companyId, PREPARER, meta);
    say("  marked setup complete");
  }
  const left = (await s.setup.status(companyId)).steps.filter((step) => !step.done);
  say(left.length ? `  still to do: ${left.map((step) => `${step.label}${step.required ? "" : " (when ready)"}`).join("; ")}` : "  everything on the setup list is done");
}

/** Sample trading over the last two months, so every page and report has something to show. */
async function sampleFigures(prisma: PrismaClient, s: Services, c: string, today: Date) {
  const day = (back: number) => dayString(new Date(today.getTime() - back * 86_400_000));
  await prisma.finSettings.update({ where: { companyId: c }, data: { tin: "DEMO-TIN" } });
  await s.setup.setGoLive(c, PREPARER, `${day(60).slice(0, 7)}-01`, meta);

  const account = async (code: string, role = "general_expense") =>
    ((await prisma.finAccount.findFirst({ where: { companyId: c, code, isPostable: true } })) ?? (await prisma.finAccount.findFirstOrThrow({ where: { companyId: c, systemRole: role } }))).id;
  const money = async (role: string) => prisma.finPaymentAccount.findFirstOrThrow({ where: { companyId: c, ledgerAccount: { systemRole: role } } });
  const cash = await money("petty_cash"), bank = await money("bank"), momo = await money("mobile_money");

  await s.ledger.post({ companyId: c, userId: PREPARER, entryDate: day(59), description: "DEMO money the owner started with", sourceModule: "FIN_OPENING_DEMO", sourceId: `${c}-start`, lines: [{ accountId: bank.ledgerAccountId, debit: "150000.00" }, { role: "owner_capital", credit: "150000.00" }] });
  await s.transfers.transfer(c, PREPARER, { transferDate: day(30), fromPaymentAccountId: bank.id, toPaymentAccountId: cash.id, amount: "3000.00" }, meta);

  const customer = (name: string) => s.contacts.create(c, PREPARER, { name, paymentTermsDays: 14 }, meta);
  const depot = await customer("DEMO Egg Depot");
  const farm = await customer("DEMO Ridge Farms");
  const shop = await customer("DEMO Market Feed Shop");

  const sell = async (contactId: string, back: number, description: string, quantity: number, price: string, code: string) => {
    const draft = await s.invoices.createDraft(c, PREPARER, { contactId, issueDate: day(back), lines: [{ description, quantity, unitPrice: price, accountId: await account(code, "sales") }] }, meta);
    await s.invoices.send(c, PREPARER, draft.id, meta);
    return draft.id;
  };
  const receive = (contactId: string, invoiceId: string, back: number, amount: string, into: { id: string }, method: "BANK_TRANSFER" | "MOBILE_MONEY") =>
    s.receipts.recordReceipt(c, PREPARER, { contactId, receiptDate: day(back), method, paymentAccountId: into.id, amount, allocations: [{ invoiceId, amount }] }, meta);

  await sell(depot.id, 48, "Crates of eggs", 300, "42.00", "4100"); // left unpaid, so it shows as overdue
  const eggs = await sell(depot.id, 24, "Crates of eggs", 440, "42.00", "4100");
  await receive(depot.id, eggs, 20, "18480.00", bank, "BANK_TRANSFER");
  const layer = await sell(farm.id, 20, "Layer mash, 50 kg bags", 160, "265.00", "4120");
  await receive(farm.id, layer, 9, "25000.00", bank, "BANK_TRANSFER");
  const broiler = await sell(shop.id, 8, "Broiler feed, 50 kg bags", 52, "300.00", "4130");
  await receive(shop.id, broiler, 7, "15600.00", momo, "MOBILE_MONEY");
  await sell(shop.id, 4, "Soya cake, 50 kg bags", 30, "330.00", "4200");

  const supplier = (name: string) => s.contacts.create(c, PREPARER, { name, isSupplier: true, isCustomer: false, paymentTermsDays: 30 }, meta);
  const maize = await supplier("DEMO Maize Supplier");
  const premix = await supplier("DEMO Premix Supplier");
  const buy = async (contactId: string, back: number, description: string, quantity: number, unitCost: string) => {
    const draft = await s.bills.createDraft(c, PREPARER, { contactId, billDate: day(back), lines: [{ description, quantity, unitCost }] }, meta);
    await s.bills.post(c, PREPARER, draft.id, meta);
    return draft.id;
  };
  const bill = await buy(maize.id, 22, "Maize, 100 kg bags", 120, "310.00");
  await s.supplierPay.pay(c, PREPARER, { contactId: maize.id, paymentDate: day(6), method: "BANK_TRANSFER", paidFromAccountId: bank.ledgerAccountId, allocations: [{ billId: bill, amount: "25000.00" }] }, meta);
  await buy(premix.id, 5, "Layer premix, 25 kg bags", 20, "625.00");

  const spend = async (back: number, code: string, description: string, payee: string, amount: string, from: { ledgerAccountId: string }, method: "CASH" | "BANK_TRANSFER") =>
    s.expenses.create(c, PREPARER, { expenseDate: day(back), accountId: await account(code), description, payeeName: payee, amount, paidFromAccountId: from.ledgerAccountId, method }, meta);
  await spend(10, "6320", "Diesel for the generator", "DEMO Filling Station", "450.00", cash, "CASH");
  await spend(3, "6300", "Electricity", "DEMO Power Company", "480.00", cash, "CASH");
  const repair = await spend(2, "6400", "Feed mill repairs", "DEMO Mechanic", "4000.00", bank, "BANK_TRANSFER");
  if (repair.status === "PENDING") await s.expenses.approve(c, APPROVER, repair.id, meta);

  await s.income.create(c, PREPARER, { date: day(6), amount: "750.00", accountId: await account("4300", "other_income"), paymentAccountId: momo.id, description: "DEMO manure sales", clientKey: `${c}-manure` }, meta);
  await s.assets.create(c, PREPARER, { name: "DEMO generator", accountId: await account("1640"), purchaseDate: day(40), cost: "24000.00", lifeMonths: 60, acquisition: "PAID", paymentAccountId: bank.id }, meta);
  await s.assets.run(c, PREPARER, day(40).slice(0, 7), meta);
  await s.planning.setBudget(c, PREPARER, { year: today.getUTCFullYear(), accountId: await account("6320"), annual: "12000.00" }, meta);
  const order = await s.planning.createOrder(c, PREPARER, { contactId: maize.id, orderDate: day(1), lines: [{ description: "Soya beans, 100 kg bags", quantity: "40", unitCost: "520.00" }] }, meta);
  await s.planning.approve(c, APPROVER, order.id, meta);
}

export async function runSetup(prisma: PrismaClient, companyId: string, say: Say, today = parseDay(new Date())) {
  const s = services(prisma);
  const owner = { id: PREPARER, companyId, hasGlobalAccess: true };
  const books = await s.books.listFor(owner);

  for (const book of books.filter((b) => !b.name.startsWith("DEMO"))) {
    say(`\n${book.name}`);
    await standardSetup(prisma, s, book.id, book.name, say);
    await finish(s, book.id, say);
  }

  say(`\n${DEMO_NAME}`);
  let demo = books.find((b) => b.name === DEMO_NAME);
  if (demo && (await prisma.finJournalEntry.count({ where: { companyId: demo.id } })) > 0) {
    say("  already there, left as it is");
    return;
  }
  demo ??= (await s.books.create(owner, DEMO_NAME, meta)).find((b) => b.name === DEMO_NAME)!;
  await standardSetup(prisma, s, demo.id, DEMO_NAME, say);
  await sampleFigures(prisma, s, demo.id, today);
  say("  added sample sales, purchases, expenses, payments, an asset, a budget and a purchase order");
  await finish(s, demo.id, say);
}

/** Takes the demo books out of the portal. Posted entries cannot be deleted, so they stay in the database where no screen reads them. */
export async function removeDemo(prisma: PrismaClient, companyId: string, say: Say) {
  const demo = await prisma.finBook.findFirst({ where: { companyId, name: DEMO_NAME, isDefault: false } });
  if (!demo) return say("There are no demo books to remove.");
  await prisma.$transaction([
    prisma.finBookUser.deleteMany({ where: { bookId: demo.id } }),
    prisma.finBookBranch.deleteMany({ where: { bookId: demo.id } }),
    prisma.finBook.delete({ where: { id: demo.id } }),
  ]);
  say("The demo books are removed. The real books were not touched.");
}

async function main() {
  const prisma = new PrismaClient();
  const say: Say = (line) => console.log(line);
  try {
    const companies = await prisma.company.findMany({ select: { id: true, name: true } });
    if (companies.length !== 1) throw new Error(`Expected one company, found ${companies.length}. Nothing was changed.`);
    if (process.argv[2] === "remove-demo") await removeDemo(prisma, companies[0].id, say);
    else await runSetup(prisma, companies[0].id, say);
    say("\nDone.");
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`STOPPED: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}

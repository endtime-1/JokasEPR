/**
 * Multi-currency tests (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-multicurrency
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCreditNotesService } from "./fin-credit-notes.service";
import { FinCurrencyService } from "./fin-currency.service";
import { FinDebitNotesService } from "./fin-debit-notes.service";
import { FinItemsService } from "./fin-items.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinReportsService } from "./fin-reports.service";
import { FinRevaluationService } from "./fin-revaluation.service";
import { addDays } from "./fin-sales-math";
import { FinStatementService } from "./fin-statement.service";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("multi-currency (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let currencies: FinCurrencyService;
  let invoices: FinInvoicesService;
  let bills: FinBillsService;
  let receipts: FinCustomerPaymentsService;
  let supplierPay: FinSupplierPaymentsService;
  let credits: FinCreditNotesService;
  let debits: FinDebitNotesService;
  let items: FinItemsService;
  let statements: FinStatementService;
  let reval: FinRevaluationService;
  let reports: FinReportsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    const tax = new FinTaxService(p, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    currencies = new FinCurrencyService(p, audit);
    const ledger = new FinLedgerService(p, numbering, audit);
    reports = new FinReportsService(p);
    invoices = new FinInvoicesService(p, audit, numbering, ledger, tax);
    const stock = new FinStockService(p);
    bills = new FinBillsService(p, audit, numbering, ledger, tax, stock);
    debits = new FinDebitNotesService(p, audit, numbering, ledger, bills, stock);
    items = new FinItemsService(p, audit, ledger, stock);
    receipts = new FinCustomerPaymentsService(p, audit, numbering, ledger, invoices);
    supplierPay = new FinSupplierPaymentsService(p, audit, numbering, ledger, bills);
    credits = new FinCreditNotesService(p, audit, numbering, ledger, invoices);
    statements = new FinStatementService(p);
    reval = new FinRevaluationService(p, ledger, audit);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    const customer = await contacts.create(companyId, user, { name: "Export Buyer", paymentTermsDays: 30 }, meta);
    const supplier = await contacts.create(companyId, user, { name: "Import Seller", isCustomer: false, isSupplier: true }, meta);
    await currencies.create(companyId, user, { code: "usd", name: "US Dollar", symbol: "$" }, meta);
    await currencies.addRate(companyId, user, { currency: "USD", rateDate: ymd(-60), rate: "15" }, meta);
    return { companyId, customer, supplier, bank: await acc("1120") };
  }
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const line = (description: string, quantity: number, unitPrice: string) => ({ description, quantity, unitPrice });

  async function issueUsd(c: Ctx, usd: string, rate?: string) {
    const d = await invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(-30), currency: "USD", ...(rate ? { exchangeRate: rate } : {}), lines: [line("Eggs", 1, usd)] }, meta);
    await invoices.send(c.companyId, user, d.id, meta);
    return invoices.get(c.companyId, d.id);
  }
  async function postBillUsd(c: Ctx, usd: string, rate?: string) {
    const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-30), currency: "USD", ...(rate ? { exchangeRate: rate } : {}), lines: [{ description: "Vaccines", quantity: 1, unitCost: usd }] } as never, meta);
    await bills.post(c.companyId, user, d.id, meta);
    return bills.get(c.companyId, d.id);
  }
  async function balance(c: Ctx, code: string) {
    const tb = await reports.trialBalance(c.companyId, { asOf: ymd(2) });
    const r = tb.rows.find((x) => x.code === code);
    return r ? Math.round((r.closingDebit - r.closingCredit) * 100) / 100 : 0;
  }
  const balanced = async (c: Ctx) => expect((await reports.trialBalance(c.companyId, { asOf: ymd(2) })).balanced).toBe(true);

  it("books a foreign invoice in cedis at the saved rate, and keeps the dollars on the invoice", async () => {
    const c = await setup();
    const inv = await issueUsd(c, "100.00");
    expect(inv).toMatchObject({ currency: "USD", exchangeRate: "15.00000000", total: "100.00", balanceDue: "100.00", baseTotal: "1500.00" });
    expect(await balance(c, "1210")).toBe(1500); // receivables, in cedis
    await balanced(c);
  });

  it("refuses a foreign document with no rate, an unknown currency, or a switched-off one", async () => {
    const c = await setup();
    const early = { contactId: c.customer.id, issueDate: ymd(-90), currency: "USD", lines: [line("x", 1, "1")] };
    await expect(invoices.createDraft(c.companyId, user, early, meta)).rejects.toThrow(/no exchange rate/i);
    await expect(invoices.createDraft(c.companyId, user, { ...early, currency: "EUR" }, meta)).rejects.toThrow(/not in your currency list/i);
    const usd = (await currencies.list(c.companyId)).currencies.find((x) => x.code === "USD")!;
    await currencies.update(c.companyId, user, usd.id, { isActive: false }, meta);
    await expect(invoices.createDraft(c.companyId, user, { ...early, issueDate: ymd(-30) }, meta)).rejects.toThrow(/switched off/i);
  });

  it("a receipt books the realised gain, and the invoice is paid in dollars", async () => {
    const c = await setup();
    const inv = await issueUsd(c, "100.00");
    // The bank credited 1,600 cedis for 100 dollars: 100 more than the 1,500 booked.
    const r = await receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", baseAmount: "1600.00", allocations: [{ invoiceId: inv.id, amount: "100.00" }] } as never, meta);
    expect(r).toMatchObject({ currency: "USD", amount: "100.00", baseAmount: "1600.00", fxGainLoss: "100.00" });
    expect((await invoices.get(c.companyId, inv.id)).paymentStatus).toBe("PAID");
    expect(await balance(c, "1210")).toBe(0);
    expect(await balance(c, "1120")).toBe(1600);
    expect(await balance(c, "6990")).toBe(-100); // a credit: a gain
    await balanced(c);
  });

  it("part payments clear their share, the last one clears the exact remainder", async () => {
    const c = await setup();
    const inv = await issueUsd(c, "300.00");
    const pay = (usd: string, cedis: string) => receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", baseAmount: cedis, allocations: [{ invoiceId: inv.id, amount: usd }] } as never, meta);
    expect((await pay("100.00", "1500.00")).fxGainLoss).toBe("0.00");
    expect((await pay("100.00", "1500.00")).fxGainLoss).toBe("0.00");
    const last = await pay("100.00", "1450.00"); // got 50 less than the 1,500 still booked
    expect(last.fxGainLoss).toBe("-50.00");
    expect(await balance(c, "1210")).toBe(0); // nothing stranded
    expect(await balance(c, "6990")).toBe(50); // a debit: a loss
    await balanced(c);
  });

  it("works the amount out from the saved rate when the bank amount is not typed", async () => {
    const c = await setup();
    await currencies.addRate(c.companyId, user, { currency: "USD", rateDate: ymd(-2), rate: "16" }, meta);
    const inv = await issueUsd(c, "100.00");
    const r = await receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", allocations: [{ invoiceId: inv.id, amount: "100.00" }] } as never, meta);
    expect(r).toMatchObject({ baseAmount: "1600.00", fxGainLoss: "100.00", exchangeRate: "16.00000000" });
  });

  it("voiding the receipt puts the invoice back and reverses the gain", async () => {
    const c = await setup();
    const inv = await issueUsd(c, "100.00");
    const r = await receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", baseAmount: "1600.00", allocations: [{ invoiceId: inv.id, amount: "100.00" }] } as never, meta);
    await receipts.voidReceipt(c.companyId, user, r.id, "wrong customer", meta);
    expect((await invoices.get(c.companyId, inv.id)).balanceDue).toBe("100.00");
    expect(await balance(c, "1210")).toBe(1500);
    expect(await balance(c, "6990")).toBe(0);
    // and the same invoice can be paid again, clearing the full 1,500
    const again = await receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", baseAmount: "1500.00", allocations: [{ invoiceId: inv.id, amount: "100.00" }] } as never, meta);
    expect(again.fxGainLoss).toBe("0.00");
  });

  it("keeps currencies apart: wrong currency, mixed currencies, overpayment and unsupported documents are refused", async () => {
    const c = await setup();
    const usd = await issueUsd(c, "100.00");
    const base = { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank };
    await expect(receipts.recordReceipt(c.companyId, user, { ...base, allocations: [{ invoiceId: usd.id, amount: "100.00" }] } as never, meta)).rejects.toThrow(/foreign currency/i);
    await expect(receipts.recordReceipt(c.companyId, user, { ...base, currency: "USD", amount: "150.00", baseAmount: "2000", allocations: [{ invoiceId: usd.id, amount: "100.00" }] } as never, meta)).rejects.toThrow(/match the invoices exactly/i);
    // a base invoice cannot be paid "in USD"
    const d = await invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(-1), lines: [line("Local", 1, "50")] }, meta);
    await invoices.send(c.companyId, user, d.id, meta);
    await expect(receipts.recordReceipt(c.companyId, user, { ...base, currency: "USD", baseAmount: "700", allocations: [{ invoiceId: d.id, amount: "50.00" }] } as never, meta)).rejects.toThrow(/not USD|is in GHS/i);
  });

  it("books a foreign bill and pays it, with the loss when the cedi bought less", async () => {
    const c = await setup();
    const bill = await postBillUsd(c, "100.00");
    expect(bill).toMatchObject({ currency: "USD", baseTotal: "1500.00", balanceDue: "100.00" });
    expect(await balance(c, "2110")).toBe(-1500);
    const p = await supplierPay.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-1), method: "BANK_TRANSFER", paidFromAccountId: c.bank, currency: "USD", baseAmount: "1650.00", allocations: [{ billId: bill.id, amount: "100.00" }] } as never, meta);
    expect(p).toMatchObject({ currency: "USD", baseAmount: "1650.00", fxGainLoss: "-150.00" });
    expect(await balance(c, "2110")).toBe(0);
    expect(await balance(c, "6990")).toBe(150);
    expect(await balance(c, "1120")).toBe(-1650);
    await balanced(c);
  });

  it("revalues open foreign balances at the closing rate and reverses itself the next day", async () => {
    const c = await setup();
    await issueUsd(c, "200.00"); // booked 3,000
    await postBillUsd(c, "100.00"); // booked 1,500
    const pre = await reval.previewPresented(c.companyId, ymd(0), { USD: "16" });
    expect(pre).toMatchObject({ receivablesAdjustment: "200.00", payablesAdjustment: "-100.00", netGain: "100.00" });
    const r = await reval.post(c.companyId, user, { asAt: ymd(0), rates: { USD: "16" } }, meta);
    expect(r).toMatchObject({ posted: true, netGain: "100.00" });
    // on the closing day the books carry the closing rate
    const tbDay = await reports.trialBalance(c.companyId, { asOf: ymd(0) });
    const bal = (code: string) => { const x = tbDay.rows.find((y) => y.code === code); return x ? x.closingDebit - x.closingCredit : 0; };
    expect(bal("1210")).toBe(3200);
    expect(bal("2110")).toBe(-1600);
    expect(bal("6990")).toBe(-100);
    // the next day it is undone
    expect(await balance(c, "1210")).toBe(3000);
    expect(await balance(c, "2110")).toBe(-1500);
    expect(await balance(c, "6990")).toBe(0);
    await balanced(c);
    // one live revaluation per day
    await expect(reval.post(c.companyId, user, { asAt: ymd(0), rates: { USD: "16" } }, meta)).rejects.toThrow(/already been revalued/i);
  });

  it("revaluation needs a rate, and does nothing when nothing is open", async () => {
    const c = await setup();
    expect(await reval.post(c.companyId, user, { asAt: ymd(0) }, meta)).toMatchObject({ posted: false });
    await issueUsd(c, "10.00");
    await expect(reval.post(c.companyId, user, { asAt: ymd(-70) }, meta)).resolves.toMatchObject({ posted: false }); // nothing was open that early
  });

  it("statements and totals are kept per currency", async () => {
    const c = await setup();
    await issueUsd(c, "100.00");
    const d = await invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(-5), lines: [line("Local", 1, "40")] }, meta);
    await invoices.send(c.companyId, user, d.id, meta);
    const usd = await statements.build(c.companyId, c.customer.id, ymd(-60), ymd(0), "USD");
    const ghs = await statements.build(c.companyId, c.customer.id, ymd(-60), ymd(0));
    expect(usd).toMatchObject({ currency: "USD", closingBalance: "100.00" });
    expect(ghs).toMatchObject({ currency: "GHS", closingBalance: "40.00" });
    const list = await invoices.list(c.companyId, {} as never);
    expect(list.totals).toMatchObject({ invoiced: "40.00", outstanding: "40.00", baseCurrency: "GHS", foreign: [{ currency: "USD", invoiced: "100.00", outstanding: "100.00" }] });
    const aged = await (await import("./fin-financial-reports.service")).FinFinancialReportsService.prototype.agedReceivables.call({ prisma } as never, c.companyId);
    expect(aged.totals.total).toBe(1540); // the dollar invoice counts at its cedi value
  });

  it("a rate in the history is never changed, and the invoice rate is frozen once issued", async () => {
    const c = await setup();
    const rate = (await currencies.listRates(c.companyId, "USD"))[0];
    await expect(prisma.$executeRawUnsafe(`UPDATE fin_exchange_rates SET rate = 99 WHERE id = '${rate.id}'`)).rejects.toThrow(/cannot be edited/);
    await expect(prisma.$executeRawUnsafe(`DELETE FROM fin_exchange_rates WHERE id = '${rate.id}'`)).rejects.toThrow(/cannot be deleted/);
    const inv = await issueUsd(c, "10.00");
    await expect(prisma.$executeRawUnsafe(`UPDATE fin_invoices SET exchangeRate = 99 WHERE id = '${inv.id}'`)).rejects.toThrow(/exchange rate of an issued invoice/);
    // a correction is a newer row for the same day: the latest wins
    await currencies.addRate(c.companyId, user, { currency: "USD", rateDate: rate.rateDate, rate: "15.5" }, meta);
    expect((await currencies.rateOn(prisma as never, c.companyId, "USD", parseDay(ymd(0)))) ?? null).toMatchObject({ rate: "15.50000000" });
  });

  async function tenEggs(c: Ctx) {
    const d = await invoices.createDraft(c.companyId, user, { contactId: c.customer.id, issueDate: ymd(-30), currency: "USD", lines: [line("Eggs", 10, "100")] }, meta);
    await invoices.send(c.companyId, user, d.id, meta);
    return invoices.get(c.companyId, d.id);
  }
  const credit = (c: Ctx, inv: Awaited<ReturnType<typeof tenEggs>>, qty: string) => credits.create(c.companyId, user, { invoiceId: inv.id, creditDate: ymd(-2), reason: "Damaged", lines: [{ invoiceLineId: inv.lines[0].id, quantity: qty }] } as never, meta);

  it("credits part of a foreign invoice at its own rate, and a later receipt clears exactly what is left", async () => {
    const c = await setup();
    const inv = await tenEggs(c); // USD 1,000 at 15 = 15,000
    const cn = await credit(c, inv, "2"); // USD 200 = 3,000 cedis
    expect(cn).toMatchObject({ total: "200.00" });
    expect(await balance(c, "1210")).toBe(12000);
    expect((await invoices.get(c.companyId, inv.id))).toMatchObject({ creditedAmount: "200.00", balanceDue: "800.00" });
    await balanced(c);
    // the bank credited 12,800 cedis for the 800 dollars left: 800 more than the 12,000 still carried
    const r = await receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", baseAmount: "12800.00", allocations: [{ invoiceId: inv.id, amount: "800.00" }] } as never, meta);
    expect(r).toMatchObject({ fxGainLoss: "800.00" });
    expect(await balance(c, "1210")).toBe(0);
    expect(await balance(c, "6990")).toBe(-800);
    await balanced(c);
  });

  it("refuses a foreign credit that is more than the invoice still owes, and a void that later payments depend on", async () => {
    const c = await setup();
    const inv = await tenEggs(c);
    await receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-3), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", baseAmount: "13500.00", allocations: [{ invoiceId: inv.id, amount: "900.00" }] } as never, meta);
    await expect(credit(c, inv, "2")).rejects.toThrow(/still owes/i);
    const cn = await credit(c, inv, "1"); // exactly the USD 100 left
    expect(await balance(c, "1210")).toBe(0);
    await balanced(c);
    await credits.voidCreditNote(c.companyId, user, cn.id, "Mistake", meta);
    expect(await balance(c, "1210")).toBe(1500);
    expect((await invoices.get(c.companyId, inv.id)).balanceDue).toBe("100.00");
  });

  it("will not void a foreign credit note that a later payment was worked out with", async () => {
    const c = await setup();
    const inv = await tenEggs(c);
    const cn = await credit(c, inv, "1"); // USD 100 off
    await receipts.recordReceipt(c.companyId, user, { contactId: c.customer.id, receiptDate: ymd(-1), method: "BANK_TRANSFER", paidToAccountId: c.bank, currency: "USD", baseAmount: "13500.00", allocations: [{ invoiceId: inv.id, amount: "900.00" }] } as never, meta);
    await expect(credits.voidCreditNote(c.companyId, user, cn.id, "Mistake", meta)).rejects.toThrow(/void those receipts first/i);
    expect(await balance(c, "1210")).toBe(0);
  });

  it("revalues what is still owed after a credit, and shows the credit on the dollar statement", async () => {
    const c = await setup();
    const inv = await tenEggs(c);
    await credit(c, inv, "2");
    const pre = await reval.previewPresented(c.companyId, ymd(0), { USD: "16" });
    // 800 dollars still owed, carried at 12,000: at 16 they are worth 12,800
    expect(pre.receivablesAdjustment).toBe("800.00");
    const st = await statements.build(c.companyId, c.customer.id, ymd(-60), ymd(0), "USD");
    expect(st.rows.some((r) => r.type === "CREDIT_NOTE")).toBe(true);
    expect(st.closingBalance).toBe("800.00");
  });

  async function tenBags(c: Ctx, itemId?: string) {
    const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-30), currency: "USD", lines: [{ description: "Maize", quantity: 10, unitCost: "100", ...(itemId ? { itemId } : {}) }] } as never, meta);
    await bills.post(c.companyId, user, d.id, meta);
    return bills.get(c.companyId, d.id);
  }
  const debit = (c: Ctx, b: Awaited<ReturnType<typeof tenBags>>, line: { quantity?: string; amount?: string }) => debits.create(c.companyId, user, { billId: b.id, debitDate: ymd(-2), reason: "Short delivery", lines: [{ billLineId: b.lines[0].id, ...line }] } as never, meta);

  it("takes a price credit off a foreign bill at its own rate, and the last payment clears exactly what is left", async () => {
    const c = await setup();
    const b = await tenBags(c); // USD 1,000 at 15 = 15,000 owed
    expect(await balance(c, "2110")).toBe(-15000);
    const d = await debit(c, b, { amount: "200" }); // USD 200 = 3,000 cedis
    expect(d).toMatchObject({ total: "200.00" });
    expect(await balance(c, "2110")).toBe(-12000);
    expect(await bills.get(c.companyId, b.id)).toMatchObject({ debitedAmount: "200.00", balanceDue: "800.00" });
    await balanced(c);
    // the bank took 12,800 cedis for the 800 dollars left: 800 more than the 12,000 carried, so a loss
    const p = await supplierPay.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-1), method: "BANK_TRANSFER", paidFromAccountId: c.bank, currency: "USD", baseAmount: "12800.00", allocations: [{ billId: b.id, amount: "800.00" }] } as never, meta);
    expect(p).toMatchObject({ fxGainLoss: "-800.00" });
    expect(await balance(c, "2110")).toBe(0);
    expect(await balance(c, "6990")).toBe(800);
    await balanced(c);
  });

  it("sends foreign-bill goods back: stock leaves at the cedi cost it came in at, and voiding puts it all back", async () => {
    const c = await setup();
    const maize = await items.create(c.companyId, user, { sku: `MZ-${randomUUID().slice(0, 6)}`, name: "Maize bag", unit: "bag", sellPrice: "0", trackStock: true } as never, meta);
    const b = await tenBags(c, maize.id); // USD 1,000 at 15 = 15,000 of stock
    const inv = (await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, systemRole: "inventory" } })).code;
    expect(await balance(c, inv)).toBe(15000);
    const d = await debit(c, b, { quantity: "4" }); // USD 400 = 6,000 cedis
    expect(d.total).toBe("400.00");
    expect(await balance(c, inv)).toBe(9000);
    expect(await balance(c, "2110")).toBe(-9000);
    const item = await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } });
    expect(Number(item.qtyOnHand)).toBe(6);
    expect(Number(item.stockValue)).toBe(9000);
    await balanced(c);
    await debits.voidNote(c.companyId, user, d.id, "Sent back by mistake", meta);
    expect(await balance(c, inv)).toBe(15000);
    expect(await balance(c, "2110")).toBe(-15000);
    expect(Number((await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } })).stockValue)).toBe(15000);
  });

  it("refuses a foreign debit note bigger than the bill still owes, and a void that a later payment depends on", async () => {
    const c = await setup();
    const b = await tenBags(c);
    await expect(debit(c, b, { amount: "1500" })).rejects.toThrow(/still owes|more than/i);
    const d = await debit(c, b, { amount: "100" });
    await supplierPay.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-1), method: "BANK_TRANSFER", paidFromAccountId: c.bank, currency: "USD", baseAmount: "13500.00", allocations: [{ billId: b.id, amount: "900.00" }] } as never, meta);
    await expect(debits.voidNote(c.companyId, user, d.id, "Mistake", meta)).rejects.toThrow(/void those payments first/i);
    expect(await balance(c, "2110")).toBe(0);
    await balanced(c);
  });
});

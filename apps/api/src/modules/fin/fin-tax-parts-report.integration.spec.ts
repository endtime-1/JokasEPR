/**
 * VAT return by part (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-tax-parts-report
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinFinancialReportsService } from "./fin-financial-reports.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { addDays } from "./fin-sales-math";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("tax return by part (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let tax: FinTaxService;
  let invoices: FinInvoicesService;
  let bills: FinBillsService;
  let reports: FinFinancialReportsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    tax = new FinTaxService(p, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    const ledger = new FinLedgerService(p, numbering, audit);
    invoices = new FinInvoicesService(p, audit, numbering, ledger, tax);
    bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
    reports = new FinFinancialReportsService(p);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  it("splits sales tax and claimable purchase tax into VAT, NHIL and GETFund, and reconciles with the ledger", async () => {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    await prisma.finAccount.updateMany({ where: { companyId, systemRole: "tax_payable" }, data: { isActive: true } });
    const customer = await contacts.create(companyId, user, { name: "Buyer", paymentTermsDays: 30 }, meta);
    const supplier = await contacts.create(companyId, user, { name: "Seller", isCustomer: false, isSupplier: true }, meta);
    const code = await tax.create(companyId, user, { code: "VATC", name: "VAT and levies", appliesTo: "BOTH", isRecoverable: true, effectiveFrom: "2026-01-01", parts: [{ name: "NHIL", ratePercent: "2.5" }, { name: "GETFund", ratePercent: "2.5" }, { name: "VAT", ratePercent: "15", onTop: true }] } as never, meta);

    const inv = await invoices.createDraft(companyId, user, { contactId: customer.id, issueDate: ymd(-1), lines: [{ description: "Feed", quantity: 10, unitPrice: "100", taxCodeId: code.id }] } as never, meta);
    await invoices.send(companyId, user, inv.id, meta);
    const bill = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: ymd(-1), lines: [{ description: "Maize", quantity: 1, unitCost: "400", taxCodeId: code.id }] } as never, meta);
    await bills.post(companyId, user, bill.id, meta);

    const r = await reports.taxByPart(companyId, { from: ymd(-5), to: ymd(0) });
    // 1,000.00 at 2.5% + 2.5% + 15% on top = 20.75%: tax 207.50 -> NHIL 25.00, GETFund 25.00, VAT 157.50
    expect(r.output.total).toBe(207.5);
    expect(Object.fromEntries(r.output.parts.map((p) => [p.name, p.amount]))).toEqual({ NHIL: 25, GETFund: 25, VAT: 157.5 });
    // 400.00 bill: tax 83.00 -> NHIL 10, GETFund 10, VAT 63
    expect(r.input.total).toBe(83);
    expect(Object.fromEntries(r.input.parts.map((p) => [p.name, p.amount]))).toEqual({ NHIL: 10, GETFund: 10, VAT: 63 });
    // nothing else is in the ledger, so nothing is "not split"
    expect(r.outputNotSplit).toBe(0);
    expect(r.inputNotSplit).toBe(0);
    expect(r.ledgerOutputTax).toBe(207.5);
    expect(r.ledgerInputTax).toBe(83);
  });
});

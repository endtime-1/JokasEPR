/**
 * Finance v2 purchases tests (real MySQL/MariaDB with all fin migrations applied, triggers included):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-purchases
 * Every test builds its own company, so tests never see each other's data.
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService, billDisplayStatus, isOpeningBillRef } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinItemsService } from "./fin-items.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentAccountsService, ledgerBalancePesewas } from "./fin-payment-accounts.service";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";
import { FinFinancialReportsService } from "./fin-financial-reports.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

describe("bill rules", () => {
  it("recognises an opening bill by its reference", () => {
    expect(isOpeningBillRef("OPENING:abc")).toBe(true);
    expect(isOpeningBillRef("GRN:abc")).toBe(false);
    expect(isOpeningBillRef(null)).toBe(false);
  });
  it("derives the status a person sees", () => {
    const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
    const today = day("2026-12-10");
    expect(billDisplayStatus({ status: "DRAFT", paymentStatus: "UNPAID", dueDate: day("2026-12-01") }, today)).toBe("DRAFT");
    expect(billDisplayStatus({ status: "POSTED", paymentStatus: "UNPAID", dueDate: day("2026-12-20") }, today)).toBe("OPEN");
    expect(billDisplayStatus({ status: "POSTED", paymentStatus: "PARTIAL", dueDate: day("2026-12-20") }, today)).toBe("PARTIALLY_PAID");
    expect(billDisplayStatus({ status: "POSTED", paymentStatus: "UNPAID", dueDate: day("2026-12-01") }, today)).toBe("OVERDUE");
    expect(billDisplayStatus({ status: "POSTED", paymentStatus: "PAID", dueDate: day("2026-12-01") }, today)).toBe("PAID");
    expect(billDisplayStatus({ status: "VOID", paymentStatus: "UNPAID", dueDate: day("2026-12-01") }, today)).toBe("VOID");
  });
});

maybe("finance v2 purchases (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let ledger: FinLedgerService;
  let contacts: FinContactsService;
  let tax: FinTaxService;
  let stock: FinStockService;
  let items: FinItemsService;
  let paymentAccounts: FinPaymentAccountsService;
  let bills: FinBillsService;
  let supplierPayments: FinSupplierPaymentsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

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
    stock = new FinStockService(p);
    items = new FinItemsService(p, audit, ledger, stock);
    paymentAccounts = new FinPaymentAccountsService(p, audit);
    bills = new FinBillsService(p, audit, numbering, ledger, tax, stock);
    supplierPayments = new FinSupplierPaymentsService(p, audit, numbering, ledger, bills);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  let seq = 0;
  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    seq++;
    const cash = await paymentAccounts.create(companyId, user, { name: "Cash box", type: "CASH", createLedgerAccount: true }, meta);
    const bank = await paymentAccounts.create(companyId, user, { name: "GCB Bank", type: "BANK", createLedgerAccount: true, bankName: "GCB", accountNumber: "1234567890" }, meta);
    const supplier = await contacts.create(companyId, user, { name: `Feed Mill ${seq}`, isSupplier: true, isCustomer: false, paymentTermsDays: 30 }, meta);
    const other = await contacts.create(companyId, user, { name: `Vet Shop ${seq}`, isSupplier: true, isCustomer: false, paymentTermsDays: 0 }, meta);
    const customer = await contacts.create(companyId, user, { name: `Customer ${seq}` }, meta);
    const vat = await tax.create(companyId, user, { code: "VAT", name: "VAT", appliesTo: "BOTH", ratePercent: "15", effectiveFrom: "2020-01-01" }, meta);
    const claimable = await tax.create(companyId, user, { code: "VATIN", name: "Claimable VAT", appliesTo: "PURCHASES", isRecoverable: true, ratePercent: "15", effectiveFrom: "2020-01-01" }, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    await prisma.finAccount.updateMany({ where: { companyId, code: "2180" }, data: { isActive: true } }); // VAT is off in a new chart
    return { companyId, cash, bank, supplier, other, customer, vat, claimable, acc };
  }
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const bal = async (c: Ctx, code: string) => (await ledgerBalancePesewas(prisma as never, c.companyId, await c.acc(code))) / 100;
  const roleBal = async (c: Ctx, role: string) => {
    const a = await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, systemRole: role } });
    return (await ledgerBalancePesewas(prisma as never, c.companyId, a.id)) / 100;
  };
  const line = (description: string, quantity: number | string, unitCost: string, extra: object = {}) => ({ description, quantity, unitCost, ...extra });
  async function post(c: Ctx, lines: object[], over: object = {}) {
    const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-10), supplierRef: `INV-${randomUUID().slice(0, 5)}`, lines } as never, meta);
    void over;
    await bills.post(c.companyId, user, d.id, meta);
    return bills.get(c.companyId, d.id);
  }
  async function tracked(c: Ctx, over: object = {}) {
    return items.create(c.companyId, user, { sku: `MZ-${randomUUID().slice(0, 6)}`, name: "Maize, 100 kg bag", unit: "bag", sellPrice: "0", trackStock: true, ...over } as never, meta);
  }
  const rawFails = async (sql: string, pattern: RegExp) => {
    await expect(prisma.$executeRawUnsafe(sql)).rejects.toThrow(pattern);
  };

  describe("posting a bill", () => {
    it("books Dr expense (cost plus tax that cannot be claimed), Cr Accounts payable, and numbers it", async () => {
      const c = await setup();
      const b = await post(c, [line("Delivery of crates", 10, "100", { accountId: await c.acc("5500"), taxCodeId: c.vat.id })]);
      expect(b.status).toBe("POSTED");
      expect(b.number).toMatch(/^BILL-/);
      expect(b).toMatchObject({ subtotal: "1000.00", taxTotal: "150.00", total: "1150.00", balanceDue: "1150.00", paymentStatus: "UNPAID", displayStatus: "OPEN" });
      expect(await bal(c, "5500")).toBe(1150);
      expect(await roleBal(c, "payable")).toBe(-1150);
      expect(b.dueDate).toBe(ymd(20));
    });
    it("claims back recoverable tax instead of adding it to the cost", async () => {
      const c = await setup();
      const b = await post(c, [line("Vaccines", 4, "250", { taxCodeId: c.claimable.id })]);
      expect(b.total).toBe("1150.00");
      expect(await roleBal(c, "purchases")).toBe(1000);
      expect(await roleBal(c, "tax_payable")).toBe(150);
      expect(await roleBal(c, "payable")).toBe(-1150);
    });
    it("explains plainly when claimable tax cannot be booked because the VAT account is off", async () => {
      const c = await setup();
      await prisma.finAccount.updateMany({ where: { companyId: c.companyId, code: "2180" }, data: { isActive: false } });
      const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-1), lines: [line("Vaccines", 4, "250", { taxCodeId: c.claimable.id })] } as never, meta);
      await expect(bills.post(c.companyId, user, d.id, meta)).rejects.toThrow(/switched off/);
      expect((await bills.get(c.companyId, d.id)).status).toBe("DRAFT");
    });
    it("puts goods lines into stock at their cost and into the inventory account", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b = await post(c, [line("Maize", 20, "180", { itemId: maize.id, taxCodeId: c.vat.id })]);
      const item = await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } });
      expect(Number(item.qtyOnHand)).toBe(20);
      // The 15% VAT cannot be claimed back here, so it is part of what the maize cost.
      expect(Number(item.stockValue)).toBe(4140);
      expect(await roleBal(c, "inventory")).toBe(4140);
      expect(await roleBal(c, "payable")).toBe(-4140);
      expect(b.total).toBe("4140.00");
      const move = await prisma.finStockMovement.findFirstOrThrow({ where: { companyId: c.companyId, itemId: maize.id } });
      expect(move.type).toBe("PURCHASE");
      expect(move.journalEntryId).toBeTruthy();
    });
    it("is safe to post twice and cannot post a bill with no total", async () => {
      const c = await setup();
      const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-1), lines: [line("Freight", 1, "50")] } as never, meta);
      await bills.post(c.companyId, user, d.id, meta);
      await expect(bills.post(c.companyId, user, d.id, meta)).rejects.toThrow(/already been posted/);
      expect(await roleBal(c, "payable")).toBe(-50);
      const zero = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-1), lines: [line("Free sample", 1, "0")] } as never, meta);
      await expect(bills.post(c.companyId, user, zero.id, meta)).rejects.toThrow(/above zero/);
    });
    it("refuses customers-only contacts, sales-only tax, control accounts and a closed period", async () => {
      const c = await setup();
      await expect(bills.createDraft(c.companyId, user, { contactId: c.customer.id, billDate: ymd(), lines: [line("X", 1, "1")] } as never, meta)).rejects.toThrow(/customer only/);
      const salesOnly = await tax.create(c.companyId, user, { code: "SALESONLY", name: "Sales only", appliesTo: "SALES", ratePercent: "5", effectiveFrom: "2020-01-01" }, meta);
      await expect(bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(), lines: [line("X", 1, "1", { taxCodeId: salesOnly.id })] } as never, meta)).rejects.toThrow(/sales only/);
      const payableId = (await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, systemRole: "payable" } })).id;
      await expect(bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(), lines: [line("X", 1, "1", { accountId: payableId })] } as never, meta)).rejects.toThrow(/not an expense or asset|control account/);
      const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-3), lines: [line("Freight", 1, "50")] } as never, meta);
      await ledger.setLock(c.companyId, user, ymd(-1), "Month end", meta);
      await expect(bills.post(c.companyId, user, d.id, meta)).rejects.toThrow(/closed/i);
    });
    it("warns about a repeated supplier invoice number without blocking it", async () => {
      const c = await setup();
      const first = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-2), supplierRef: "SUP-77", lines: [line("Freight", 1, "50")] } as never, meta);
      expect(first.duplicateOf).toBeNull();
      const second = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-1), supplierRef: "SUP-77", lines: [line("Freight", 1, "50")] } as never, meta);
      expect(second.duplicateOf?.id).toBe(first.id);
      const otherSupplier = await bills.createDraft(c.companyId, user, { contactId: c.other.id, billDate: ymd(-1), supplierRef: "SUP-77", lines: [line("Freight", 1, "50")] } as never, meta);
      expect(otherSupplier.duplicateOf).toBeNull();
    });
  });

  describe("drafts", () => {
    it("can be edited and deleted while a draft, and are re-priced when edited", async () => {
      const c = await setup();
      const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-1), lines: [line("Freight", 1, "50")] } as never, meta);
      const e = await bills.updateDraft(c.companyId, user, d.id, { lines: [line("Freight", 2, "75", { taxCodeId: c.vat.id })] } as never, meta);
      expect(e).toMatchObject({ subtotal: "150.00", taxTotal: "22.50", total: "172.50" });
      expect(await bills.deleteDraft(c.companyId, user, d.id, meta)).toEqual({ deleted: true });
      await expect(bills.get(c.companyId, d.id)).rejects.toThrow(/not found/);
    });
    it("cannot be changed once posted, in the app or in the database", async () => {
      const c = await setup();
      const b = await post(c, [line("Freight", 1, "100")]);
      await expect(bills.updateDraft(c.companyId, user, b.id, { notes: "x" } as never, meta)).rejects.toThrow(/Only a draft/);
      await expect(bills.deleteDraft(c.companyId, user, b.id, meta)).rejects.toThrow(/Only a draft/);
      await rawFails(`DELETE FROM fin_bills WHERE id = '${b.id}'`, /cannot be deleted/);
      await rawFails(`UPDATE fin_bills SET total = 1, balanceDue = 1 WHERE id = '${b.id}'`, /cannot be edited/);
      await rawFails(`UPDATE fin_bills SET balanceDue = 1 WHERE id = '${b.id}'`, /balance does not match/);
      await rawFails(`UPDATE fin_bill_lines SET unitCost = 1 WHERE billId = '${b.id}'`, /cannot be edited/);
      await rawFails(`DELETE FROM fin_bill_lines WHERE billId = '${b.id}'`, /cannot be deleted/);
    });
  });

  describe("paying bills", () => {
    it("pays one bill in two parts and then clears it", async () => {
      const c = await setup();
      const b = await post(c, [line("Maize bran", 10, "100")]);
      const p1 = await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-5), method: "BANK_TRANSFER", paidFromAccountId: c.bank.ledgerAccount.id, allocations: [{ billId: b.id, amount: "400" }] } as never, meta);
      expect(p1.number).toMatch(/^PAY-/);
      let now = await bills.get(c.companyId, b.id);
      expect(now).toMatchObject({ paidAmount: "400.00", balanceDue: "600.00", paymentStatus: "PARTIAL", displayStatus: "PARTIALLY_PAID" });
      expect(await roleBal(c, "payable")).toBe(-600);
      expect(await bal(c, c.bank.ledgerAccount.code)).toBe(-400);
      await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-4), method: "CASH", paidFromAccountId: c.cash.ledgerAccount.id, allocations: [{ billId: b.id, amount: 600 }] } as never, meta);
      now = await bills.get(c.companyId, b.id);
      expect(now).toMatchObject({ paidAmount: "1000.00", balanceDue: "0.00", paymentStatus: "PAID", displayStatus: "PAID" });
      expect(await roleBal(c, "payable")).toBe(0);
    });
    it("holds back withholding tax: the bill is cleared in full, the bank pays less, the rest is owed to the tax authority, and voiding undoes it all", async () => {
      const c = await setup();
      const b = await post(c, [line("Maize bran", 10, "100")]);
      const base = { contactId: c.supplier.id, paymentDate: ymd(-5), method: "BANK_TRANSFER", paidFromAccountId: c.bank.ledgerAccount.id, allocations: [{ billId: b.id, amount: "1000" }] };
      await expect(supplierPayments.pay(c.companyId, user, { ...base, withholdingAmount: "1000" } as never, meta)).rejects.toThrow(/less than the amount being paid/);
      await expect(supplierPayments.pay(c.companyId, user, { ...base, withholdingAmount: "-5" } as never, meta)).rejects.toThrow(/cannot be negative/);
      const p = await supplierPayments.pay(c.companyId, user, { ...base, withholdingAmount: "50" } as never, meta);
      expect(p).toMatchObject({ amount: "1000.00", withholdingAmount: "50.00", cashPaid: "950.00" });
      expect(await bills.get(c.companyId, b.id)).toMatchObject({ paymentStatus: "PAID", balanceDue: "0.00" });
      expect(await roleBal(c, "payable")).toBe(0);
      expect(await bal(c, c.bank.ledgerAccount.code)).toBe(-950);
      expect(await roleBal(c, "wht_payable")).toBe(-50);
      const rep = await new FinFinancialReportsService(prisma as never).withholdingReport(c.companyId, { from: ymd(-30), to: ymd(0) });
      expect(rep.heldFromSuppliers.total).toBe(50);
      expect(rep.heldFromSuppliers.rows).toHaveLength(1);
      expect(rep.heldFromSuppliers.rows[0]).toMatchObject({ number: p.number, settled: 1000, withheld: 50 });
      expect(rep.heldByCustomers.total).toBe(0);
      await supplierPayments.voidPayment(c.companyId, user, p.id, "Entered wrongly", meta);
      expect(await roleBal(c, "payable")).toBe(-1000);
      expect(await bal(c, c.bank.ledgerAccount.code)).toBe(0);
      expect(await roleBal(c, "wht_payable")).toBe(0);
      expect((await new FinFinancialReportsService(prisma as never).withholdingReport(c.companyId, { from: ymd(-30), to: ymd(0) })).heldFromSuppliers.total).toBe(0);
    });

    it("pays several bills at once, and refuses overpaying, a wrong supplier, a draft and a date before the bill", async () => {
      const c = await setup();
      const a = await post(c, [line("Feed", 1, "300")]);
      const b = await post(c, [line("Feed", 1, "200")]);
      const paid = await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-2), method: "CASH", paidFromAccountId: c.cash.ledgerAccount.id, allocations: [{ billId: a.id, amount: "300" }, { billId: b.id, amount: "50" }] } as never, meta);
      expect(paid.amount).toBe("350.00");
      expect(paid.allocations).toHaveLength(2);
      expect(await roleBal(c, "payable")).toBe(-150);
      const base = { contactId: c.supplier.id, paymentDate: ymd(-2), method: "CASH", paidFromAccountId: c.cash.ledgerAccount.id };
      await expect(supplierPayments.pay(c.companyId, user, { ...base, allocations: [{ billId: b.id, amount: "150.01" }] } as never, meta)).rejects.toThrow(/more than the bill still owes/);
      await expect(supplierPayments.pay(c.companyId, user, { ...base, contactId: c.other.id, allocations: [{ billId: b.id, amount: "10" }] } as never, meta)).rejects.toThrow(/different supplier/);
      await expect(supplierPayments.pay(c.companyId, user, { ...base, paymentDate: ymd(-30), allocations: [{ billId: b.id, amount: "10" }] } as never, meta)).rejects.toThrow(/cannot be before/);
      await expect(supplierPayments.pay(c.companyId, user, { ...base, allocations: [{ billId: b.id, amount: "10" }, { billId: b.id, amount: "5" }] } as never, meta)).rejects.toThrow(/twice/);
      const draft = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: ymd(-3), lines: [line("Feed", 1, "5")] } as never, meta);
      await expect(supplierPayments.pay(c.companyId, user, { ...base, allocations: [{ billId: draft.id, amount: "5" }] } as never, meta)).rejects.toThrow(/not open for payment/);
      // Nothing from the refused attempts reached the books.
      expect(await roleBal(c, "payable")).toBe(-150);
    });
    it("voids a payment, which puts the bill back to unpaid", async () => {
      const c = await setup();
      const b = await post(c, [line("Feed", 1, "500")]);
      const p = await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-2), method: "CASH", paidFromAccountId: c.cash.ledgerAccount.id, allocations: [{ billId: b.id, amount: "500" }] } as never, meta);
      const v = await supplierPayments.voidPayment(c.companyId, user, p.id, "Paid the wrong supplier", meta);
      expect(v.status).toBe("VOID");
      expect(await bills.get(c.companyId, b.id)).toMatchObject({ paidAmount: "0.00", balanceDue: "500.00", paymentStatus: "UNPAID" });
      expect(await roleBal(c, "payable")).toBe(-500);
      expect(await bal(c, c.cash.ledgerAccount.code)).toBe(0);
      await expect(supplierPayments.voidPayment(c.companyId, user, p.id, "again", meta)).rejects.toThrow(/already void/);
      await rawFails(`DELETE FROM fin_supplier_payments WHERE id = '${p.id}'`, /cannot be deleted/);
      await rawFails(`UPDATE fin_supplier_payments SET amount = 1 WHERE id = '${p.id}'`, /cannot be changed|cannot be edited/);
    });
  });

  describe("voiding a bill", () => {
    it("reverses the books exactly, and refuses once a payment has touched it", async () => {
      const c = await setup();
      const b = await post(c, [line("Freight", 1, "200", { accountId: await c.acc("5500") })]);
      const p = await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-2), method: "CASH", paidFromAccountId: c.cash.ledgerAccount.id, allocations: [{ billId: b.id, amount: "50" }] } as never, meta);
      await expect(bills.voidBill(c.companyId, user, b.id, "Duplicate", meta)).rejects.toThrow(/payments or debit notes/);
      await supplierPayments.voidPayment(c.companyId, user, p.id, "Undo", meta);
      const v = await bills.voidBill(c.companyId, user, b.id, "Duplicate", meta);
      expect(v).toMatchObject({ status: "VOID", balanceDue: "0.00", displayStatus: "VOID" });
      expect(await bal(c, "5500")).toBe(0);
      expect(await roleBal(c, "payable")).toBe(0);
      await expect(bills.voidBill(c.companyId, user, b.id, "again", meta)).rejects.toThrow(/already void/);
    });
    it("takes stock back out at the bill's value, and refuses when the stock has been used", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b = await post(c, [line("Maize", 10, "100")]);
      void b;
      const goods = await post(c, [line("Maize", 10, "100", { itemId: maize.id })]);
      expect(Number((await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } })).qtyOnHand)).toBe(10);
      // Six bags used: the bill can no longer be undone in full.
      await stock.move(prisma as never, { companyId: c.companyId, itemId: maize.id, date: ymd(-1), type: "ADJUSTMENT", quantityMilli: -6000, sourceModule: "TEST", sourceId: randomUUID(), userId: user });
      await expect(bills.voidBill(c.companyId, user, goods.id, "Wrong", meta)).rejects.toThrow(/in stock/);
      expect((await bills.get(c.companyId, goods.id)).status).toBe("POSTED");
      // Put them back, then it can be voided and stock and ledger both return to zero for this bill.
      await stock.move(prisma as never, { companyId: c.companyId, itemId: maize.id, date: ymd(-1), type: "ADJUSTMENT", quantityMilli: 6000, valuePesewas: 60000, sourceModule: "TEST", sourceId: randomUUID(), userId: user });
      await bills.voidBill(c.companyId, user, goods.id, "Wrong", meta);
      const item = await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } });
      expect(Number(item.qtyOnHand)).toBe(0);
      expect(Number(item.stockValue)).toBe(0);
    });
  });

  describe("opening supplier balances and ageing", () => {
    it("books an opening bill as Dr Opening Balance Equity, Cr Accounts payable, with no expense", async () => {
      const c = await setup();
      const d = await bills.createDraft(c.companyId, user, { contactId: c.supplier.id, billDate: "2026-12-31", dueDate: "2027-01-30", supplierRef: "Old bills", lines: [line("Opening balance", 1, "3200.50")] } as never, meta, { externalRef: `OPENING:${c.supplier.id}` });
      await bills.post(c.companyId, user, d.id, meta);
      expect(await roleBal(c, "payable")).toBe(-3200.5);
      expect(await roleBal(c, "opening_equity")).toBe(3200.5);
      expect(await roleBal(c, "purchases")).toBe(0);
      const entry = await prisma.finJournalEntry.findFirstOrThrow({ where: { companyId: c.companyId, sourceModule: "FIN_BILL", sourceId: d.id } });
      expect(entry.type).toBe("OPENING");
      await expect(bills.updateDraft(c.companyId, user, d.id, { notes: "x" } as never, meta)).rejects.toThrow(/Only a draft/);
    });
    it("groups what is owed into how-late buckets per supplier", async () => {
      const c = await setup();
      const make = async (contactId: string, billDate: string, dueDate: string, cost: string) => {
        const d = await bills.createDraft(c.companyId, user, { contactId, billDate, dueDate, lines: [line("Feed", 1, cost)] } as never, meta);
        await bills.post(c.companyId, user, d.id, meta);
      };
      await make(c.supplier.id, ymd(-100), ymd(-95), "100"); // 95 days late
      await make(c.supplier.id, ymd(-60), ymd(-45), "200"); // 45 late
      await make(c.supplier.id, ymd(-20), ymd(-10), "300"); // 10 late
      await make(c.supplier.id, ymd(-5), ymd(25), "400"); // not due yet
      await make(c.other.id, ymd(-5), ymd(0), "50"); // due today = current
      const a = await bills.aged(c.companyId);
      expect(a.totals).toMatchObject({ current: "450.00", d1_30: "300.00", d31_60: "200.00", d61_90: "0.00", d90_plus: "100.00", total: "1050.00" });
      expect(a.rows[0].contact.id).toBe(c.supplier.id);
      expect(a.rows[0]).toMatchObject({ total: "1000.00", d90_plus: "100.00" });
      expect(a.rows).toHaveLength(2);
    });
  });

  describe("the books stay in balance", () => {
    it("after bills, partial payments, voids and stock, the trial balance still balances", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const goods = await post(c, [line("Maize", 30, "120.50", { itemId: maize.id, taxCodeId: c.vat.id })]);
      const svc = await post(c, [line("Vaccines", 3, "88.33", { taxCodeId: c.claimable.id })]);
      await supplierPayments.pay(c.companyId, user, { contactId: c.supplier.id, paymentDate: ymd(-3), method: "BANK_TRANSFER", paidFromAccountId: c.bank.ledgerAccount.id, allocations: [{ billId: goods.id, amount: "1000" }, { billId: svc.id, amount: "100" }] } as never, meta);
      const dup = await post(c, [line("Freight", 1, "75")]);
      await bills.voidBill(c.companyId, user, dup.id, "Entered twice", meta);
      const tb = await prisma.$queryRaw<{ debit: unknown; credit: unknown }[]>`SELECT COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit FROM fin_journal_lines l JOIN fin_journal_entries e ON e.id = l.journalEntryId WHERE e.companyId = ${c.companyId} AND e.status IN ('POSTED','REVERSED')`;
      expect(Number(tb[0].debit)).toBe(Number(tb[0].credit));
      expect(Number(tb[0].debit)).toBeGreaterThan(0);
      const item = await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } });
      expect(Number(item.stockValue)).toBe(await roleBal(c, "inventory"));
    });
  });
});

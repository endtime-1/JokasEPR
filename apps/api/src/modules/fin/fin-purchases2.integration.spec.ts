/**
 * Finance v2 purchases slice 2 tests: expenses with approval, debit notes, attachments
 * (real MySQL/MariaDB with all fin migrations applied, triggers included):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-purchases2
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAttachmentsService, detectAttachmentType } from "./fin-attachments.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinDebitNotesService } from "./fin-debit-notes.service";
import { FinExpensesService } from "./fin-expenses.service";
import { FinItemsService } from "./fin-items.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentAccountsService, ledgerBalancePesewas } from "./fin-payment-accounts.service";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

describe("attachment file types", () => {
  it("recognises PDF, PNG and JPG by content, and nothing else", () => {
    expect(detectAttachmentType(Buffer.from("%PDF-1.7 rest"))?.mime).toBe("application/pdf");
    expect(detectAttachmentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))?.ext).toBe("png");
    expect(detectAttachmentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.ext).toBe("jpg");
    expect(detectAttachmentType(Buffer.from("<script>alert(1)</script>"))).toBeNull();
    expect(detectAttachmentType(Buffer.from("MZ executable"))).toBeNull();
  });
});

maybe("finance v2 purchases slice 2 (real database)", () => {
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
  let expenses: FinExpensesService;
  let debits: FinDebitNotesService;
  let attachments: FinAttachmentsService;
  const maker = "user-maker";
  const boss = "user-boss";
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
    expenses = new FinExpensesService(p, audit, numbering, ledger, tax);
    debits = new FinDebitNotesService(p, audit, numbering, ledger, bills, stock);
    attachments = new FinAttachmentsService(p, audit);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  let seq = 0;
  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, maker, meta);
    seq++;
    const cash = await paymentAccounts.create(companyId, maker, { name: "Cash box", type: "CASH", createLedgerAccount: true }, meta);
    const supplier = await contacts.create(companyId, maker, { name: `Feed Mill ${seq}`, isSupplier: true, isCustomer: false, paymentTermsDays: 30 }, meta);
    const claimable = await tax.create(companyId, maker, { code: "VATIN", name: "Claimable VAT", appliesTo: "PURCHASES", isRecoverable: true, ratePercent: "15", effectiveFrom: "2020-01-01" }, meta);
    const plain = await tax.create(companyId, maker, { code: "VAT", name: "VAT", appliesTo: "BOTH", ratePercent: "15", effectiveFrom: "2020-01-01" }, meta);
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    await prisma.finAccount.updateMany({ where: { companyId, code: "2180" }, data: { isActive: true } });
    return { companyId, cash, supplier, claimable, plain, acc };
  }
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const bal = async (c: Ctx, code: string) => (await ledgerBalancePesewas(prisma as never, c.companyId, await c.acc(code))) / 100;
  const roleBal = async (c: Ctx, role: string) => {
    const a = await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, systemRole: role } });
    return (await ledgerBalancePesewas(prisma as never, c.companyId, a.id)) / 100;
  };
  async function expense(c: Ctx, amount: string, over: object = {}, by = maker) {
    return expenses.create(c.companyId, by, { expenseDate: ymd(-1), accountId: await c.acc("5500"), description: "Fuel for the van", amount, payeeName: "Shell", paidFromAccountId: c.cash.ledgerAccount.id, method: "CASH", ...over } as never, meta);
  }
  const line = (description: string, quantity: number | string, unitCost: string, extra: object = {}) => ({ description, quantity, unitCost, ...extra });
  async function postBill(c: Ctx, lines: object[]) {
    const d = await bills.createDraft(c.companyId, maker, { contactId: c.supplier.id, billDate: ymd(-10), supplierRef: `INV-${randomUUID().slice(0, 5)}`, lines } as never, meta);
    await bills.post(c.companyId, maker, d.id, meta);
    return bills.get(c.companyId, d.id);
  }
  async function tracked(c: Ctx) {
    return items.create(c.companyId, maker, { sku: `MZ-${randomUUID().slice(0, 6)}`, name: "Maize, 100 kg bag", unit: "bag", sellPrice: "0", trackStock: true } as never, meta);
  }

  describe("expenses", () => {
    it("posts a small expense straight away: Dr expense, Cr the cash account", async () => {
      const c = await setup();
      const e = await expense(c, "120.50");
      expect(e.status).toBe("POSTED");
      expect(e.number).toMatch(/^EXP-/);
      expect(e.total).toBe("120.50");
      expect(await bal(c, "5500")).toBe(120.5);
      expect(await ledgerBalancePesewas(prisma as never, c.companyId, c.cash.ledgerAccount.id)).toBe(-12050);
    });
    it("holds an expense above the limit as PENDING without touching the books", async () => {
      const c = await setup();
      const e = await expense(c, "800");
      expect(e.status).toBe("PENDING");
      expect(await bal(c, "5500")).toBe(0);
      expect((await expenses.list(c.companyId, {})).totals).toMatchObject({ pendingCount: 1, pendingAmount: "800.00" });
    });
    it("lets only a different person approve it, then posts it", async () => {
      const c = await setup();
      const e = await expense(c, "800");
      await expect(expenses.approve(c.companyId, maker, e.id, meta)).rejects.toThrow(/someone else/);
      const ok = await expenses.approve(c.companyId, boss, e.id, meta);
      expect(ok.status).toBe("POSTED");
      expect(ok.approvedById).toBe(boss);
      expect(await bal(c, "5500")).toBe(800);
      await expect(expenses.approve(c.companyId, boss, e.id, meta)).rejects.toThrow(/not waiting/);
    });
    it("rejects with a reason, and a rejected or pending expense can be deleted but a posted one cannot", async () => {
      const c = await setup();
      const e = await expense(c, "800");
      const r = await expenses.reject(c.companyId, boss, e.id, "Not our cost", meta);
      expect(r.status).toBe("REJECTED");
      expect(await expenses.deletePending(c.companyId, maker, e.id, meta)).toEqual({ deleted: true });
      const posted = await expense(c, "50");
      await expect(expenses.deletePending(c.companyId, maker, posted.id, meta)).rejects.toThrow(/voided, not deleted/);
      await expect(prisma.$executeRawUnsafe(`DELETE FROM fin_expenses WHERE id = '${posted.id}'`)).rejects.toThrow(/cannot be deleted/);
    });
    it("uses the limit from settings, and 0 sends everything for approval", async () => {
      const c = await setup();
      expect((await expenses.getSettings(c.companyId)).expenseApprovalLimit).toBe("500.00");
      await expenses.setSettings(c.companyId, boss, "1000", meta);
      expect((await expense(c, "800")).status).toBe("POSTED");
      await expenses.setSettings(c.companyId, boss, "0", meta);
      expect((await expense(c, "1")).status).toBe("PENDING");
      await expect(expenses.setSettings(c.companyId, boss, "-5", meta)).rejects.toThrow();
    });
    it("claims back recoverable tax, and adds non-claimable tax to the cost", async () => {
      const c = await setup();
      const a = await expense(c, "100", { taxCodeId: c.claimable.id });
      expect(a.total).toBe("115.00");
      expect(await bal(c, "5500")).toBe(100);
      expect(await roleBal(c, "tax_payable")).toBe(15);
      const b = await expense(c, "100", { taxCodeId: c.plain.id });
      expect(b.total).toBe("115.00");
      expect(await bal(c, "5500")).toBe(215);
    });
    it("voids a posted expense with a reversal and then freezes it", async () => {
      const c = await setup();
      const e = await expense(c, "200");
      const v = await expenses.voidExpense(c.companyId, boss, e.id, "Entered twice", meta);
      expect(v.status).toBe("VOID");
      expect(await bal(c, "5500")).toBe(0);
      await expect(expenses.voidExpense(c.companyId, boss, e.id, "again", meta)).rejects.toThrow(/already void/);
      await expect(prisma.$executeRawUnsafe(`UPDATE fin_expenses SET description = 'x' WHERE id = '${e.id}'`)).rejects.toThrow(/void expense cannot be changed/);
    });
    it("refuses bad accounts, a missing payee and zero", async () => {
      const c = await setup();
      await expect(expense(c, "0")).rejects.toThrow(/above zero/);
      await expect(expense(c, "10", { payeeName: "", contactId: null })).rejects.toThrow(/who was paid/i);
      await expect(expense(c, "10", { accountId: c.cash.ledgerAccount.id })).rejects.toThrow(/not an expense|money account/);
      await expect(expense(c, "10", { paidFromAccountId: await c.acc("5500") })).rejects.toThrow();
    });
    it("the database refuses to change the amount of a waiting expense", async () => {
      const c = await setup();
      const e = await expense(c, "800");
      await expect(prisma.$executeRawUnsafe(`UPDATE fin_expenses SET total = 1.00 WHERE id = '${e.id}'`)).rejects.toThrow(/cannot be edited/);
    });
  });

  describe("debit notes", () => {
    it("sends goods back: stock out at the bill's cost, payable down, bill balance down", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b = await postBill(c, [line("Maize", 10, "180", { itemId: maize.id })]); // 1800
      const d = await debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Damaged bags", lines: [{ billLineId: b.lines[0].id, quantity: "4" }] } as never, meta);
      expect(d.number).toMatch(/^DN-/);
      expect(d.total).toBe("720.00");
      expect(await roleBal(c, "payable")).toBe(-1080);
      expect(await roleBal(c, "inventory")).toBe(1080);
      const after = await bills.get(c.companyId, b.id);
      expect(after).toMatchObject({ debitedAmount: "720.00", balanceDue: "1080.00", paymentStatus: "PARTIAL" });
      const it = await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } });
      expect(Number(it.qtyOnHand)).toBe(6);
      expect(Number(it.stockValue)).toBe(1080);
    });
    it("takes the stock out at the bill's cost even after the average has moved", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b1 = await postBill(c, [line("Maize", 10, "100", { itemId: maize.id })]); // 1000
      await postBill(c, [line("Maize", 10, "300", { itemId: maize.id })]); // 3000, average now 200
      const d = await debits.create(c.companyId, boss, { billId: b1.id, debitDate: ymd(-2), reason: "Wrong grade", lines: [{ billLineId: b1.lines[0].id, quantity: "10" }] } as never, meta);
      expect(d.total).toBe("1000.00");
      const it = await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } });
      expect(Number(it.qtyOnHand)).toBe(10);
      expect(Number(it.stockValue)).toBe(3000);
    });
    it("gives a price credit on an expense line, with claimed-back tax credited too", async () => {
      const c = await setup();
      const b = await postBill(c, [line("Vaccines", 4, "250", { taxCodeId: c.claimable.id })]); // 1000 + 150 tax
      const d = await debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Price dispute", lines: [{ billLineId: b.lines[0].id, amount: "100" }] } as never, meta);
      expect(d.total).toBe("115.00");
      expect(d.taxTotal).toBe("15.00");
      expect(await roleBal(c, "purchases")).toBe(900);
      expect(await roleBal(c, "tax_payable")).toBe(135);
      expect(await roleBal(c, "payable")).toBe(-1035);
    });
    it("refuses a price credit on a stock line, too much, too many goods, and an opening or unposted bill", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b = await postBill(c, [line("Maize", 10, "100", { itemId: maize.id }), line("Freight", 1, "50", { accountId: await c.acc("5500") })]);
      const go = (lines: object[]) => debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Test credit", lines } as never, meta);
      await expect(go([{ billLineId: b.lines[0].id, amount: "10" }])).rejects.toThrow(/stock item/);
      await expect(go([{ billLineId: b.lines[0].id, quantity: "11" }])).rejects.toThrow(/only/);
      await expect(go([{ billLineId: b.lines[1].id, amount: "60" }])).rejects.toThrow(/more than is left/);
      await expect(go([{ billLineId: b.lines[1].id }])).rejects.toThrow(/either the quantity/);
      await expect(go([{ billLineId: b.lines[1].id, amount: "5", quantity: "1" }])).rejects.toThrow(/either the quantity/);
      const draft = await bills.createDraft(c.companyId, maker, { contactId: c.supplier.id, billDate: ymd(-1), lines: [line("x", 1, "10")] } as never, meta);
      await expect(debits.create(c.companyId, boss, { billId: draft.id, debitDate: ymd(-1), reason: "Test credit", lines: [{ billLineId: draft.lines[0].id, amount: "1" }] } as never, meta)).rejects.toThrow(/posted bill/);
    });
    it("cannot credit more than was left after earlier returns, and the last return takes the exact remainder", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b = await postBill(c, [line("Maize", 3, "33.33", { itemId: maize.id })]); // 99.99
      await debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "First return", lines: [{ billLineId: b.lines[0].id, quantity: "1" }] } as never, meta);
      await debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Second return", lines: [{ billLineId: b.lines[0].id, quantity: "1" }] } as never, meta);
      const last = await debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Third return", lines: [{ billLineId: b.lines[0].id, quantity: "1" }] } as never, meta);
      const after = await bills.get(c.companyId, b.id);
      expect(after).toMatchObject({ debitedAmount: "99.99", balanceDue: "0.00", paymentStatus: "PAID" });
      expect(last.lines[0].total).toBe("33.33");
      await expect(debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Fourth return", lines: [{ billLineId: b.lines[0].id, quantity: "1" }] } as never, meta)).rejects.toThrow();
      expect(Number((await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } })).stockValue)).toBe(0);
    });
    it("cannot credit more than the bill still owes after a payment", async () => {
      const c = await setup();
      const b = await postBill(c, [line("Vaccines", 1, "1000", { accountId: await c.acc("5500") })]);
      await supplierPayments.pay(c.companyId, maker, { contactId: c.supplier.id, paymentDate: ymd(-3), method: "CASH", paidFromAccountId: c.cash.ledgerAccount.id, allocations: [{ billId: b.id, amount: "1000" }] } as never, meta);
      await expect(debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Test credit", lines: [{ billLineId: b.lines[0].id, amount: "10" }] } as never, meta)).rejects.toThrow(/still owes/);
    });
    it("voids: reversal, stock back in at the same value, bill balance restored; the bill cannot be voided while a note stands", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b = await postBill(c, [line("Maize", 10, "180", { itemId: maize.id })]);
      const d = await debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-2), reason: "Damaged bags", lines: [{ billLineId: b.lines[0].id, quantity: "4" }] } as never, meta);
      await expect(bills.voidBill(c.companyId, boss, b.id, "Cancel it", meta)).rejects.toThrow(/debit notes/);
      const v = await debits.voidNote(c.companyId, boss, d.id, "Supplier took it back", meta);
      expect(v.status).toBe("VOID");
      expect(await roleBal(c, "payable")).toBe(-1800);
      const it = await prisma.finItem.findFirstOrThrow({ where: { id: maize.id } });
      expect(Number(it.qtyOnHand)).toBe(10);
      expect(Number(it.stockValue)).toBe(1800);
      expect(await bills.get(c.companyId, b.id)).toMatchObject({ debitedAmount: "0.00", balanceDue: "1800.00", paymentStatus: "UNPAID" });
      await expect(debits.voidNote(c.companyId, boss, d.id, "again", meta)).rejects.toThrow(/already void/);
      await expect(prisma.$executeRawUnsafe(`DELETE FROM fin_debit_notes WHERE id = '${d.id}'`)).rejects.toThrow(/cannot be deleted/);
      await bills.voidBill(c.companyId, boss, b.id, "Cancel it", meta); // allowed again
    });
    it("refuses goods that were already used up", async () => {
      const c = await setup();
      const maize = await tracked(c);
      const b = await postBill(c, [line("Maize", 10, "100", { itemId: maize.id })]);
      await stock.move(prisma as never, { companyId: c.companyId, itemId: maize.id, date: ymd(-3), type: "ADJUSTMENT", quantityMilli: -8000, sourceModule: "TEST", sourceId: randomUUID(), userId: maker, allowNegative: false });
      await expect(debits.create(c.companyId, boss, { billId: b.id, debitDate: ymd(-1), reason: "Return it", lines: [{ billLineId: b.lines[0].id, quantity: "5" }] } as never, meta)).rejects.toThrow();
      expect(await bills.get(c.companyId, b.id)).toMatchObject({ debitedAmount: "0.00" });
    });
  });

  describe("attachments", () => {
    const pdf = Buffer.from("%PDF-1.4 test invoice");
    it("stores, lists, downloads and removes a file, and renames it to match its real type", async () => {
      const c = await setup();
      const e = await expense(c, "50");
      const a = await attachments.add(c.companyId, maker, "EXPENSE", e.id, { originalname: "../../evil name.exe", buffer: pdf }, meta);
      expect(a.fileName).toBe("evil name.pdf");
      expect(a.mimeType).toBe("application/pdf");
      expect(await attachments.list(c.companyId, "EXPENSE", e.id)).toHaveLength(1);
      const f = await attachments.download(c.companyId, a.id);
      expect(f.data.equals(pdf)).toBe(true);
      expect(await attachments.remove(c.companyId, maker, a.id, meta)).toEqual({ deleted: true });
      expect(await attachments.list(c.companyId, "EXPENSE", e.id)).toHaveLength(0);
    });
    it("refuses fake types, big files, a sixth file, other companies and unknown documents", async () => {
      const c = await setup();
      const other = await setup();
      const e = await expense(c, "50");
      await expect(attachments.add(c.companyId, maker, "EXPENSE", e.id, { originalname: "a.pdf", buffer: Buffer.from("<html>hi</html>") }, meta)).rejects.toThrow(/PDF, PNG and JPG/);
      await expect(attachments.add(c.companyId, maker, "EXPENSE", e.id, { originalname: "a.pdf", buffer: Buffer.concat([pdf, Buffer.alloc(5 * 1024 * 1024)]) }, meta)).rejects.toThrow(/5 MB/);
      await expect(attachments.add(c.companyId, maker, "EXPENSE", e.id, undefined, meta)).rejects.toThrow(/Choose a file/);
      for (let i = 0; i < 5; i++) await attachments.add(c.companyId, maker, "EXPENSE", e.id, { originalname: `f${i}.pdf`, buffer: pdf }, meta);
      await expect(attachments.add(c.companyId, maker, "EXPENSE", e.id, { originalname: "f6.pdf", buffer: pdf }, meta)).rejects.toThrow(/at most 5/);
      await expect(attachments.list(other.companyId, "EXPENSE", e.id)).rejects.toThrow(/does not exist/);
      await expect(attachments.add(c.companyId, maker, "INVOICE", e.id, { originalname: "a.pdf", buffer: pdf }, meta)).rejects.toThrow(/bills, expenses, debit notes and staff claims/);
      const stored = (await attachments.list(c.companyId, "EXPENSE", e.id))[0];
      await expect(attachments.download(other.companyId, stored.id)).rejects.toThrow(/not found/);
    });
    it("goes with a pending expense when that is deleted", async () => {
      const c = await setup();
      const e = await expense(c, "800");
      await attachments.add(c.companyId, maker, "EXPENSE", e.id, { originalname: "q.pdf", buffer: pdf }, meta);
      await expenses.deletePending(c.companyId, maker, e.id, meta);
      expect(await prisma.finAttachment.count({ where: { companyId: c.companyId } })).toBe(0);
    });
  });
});

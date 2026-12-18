/**
 * The documents list: every attached file with what it belongs to (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-documents-list
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAttachmentsService } from "./fin-attachments.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("documents list (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let bills: FinBillsService;
  let documents: FinAttachmentsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    const tax = new FinTaxService(p, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    bills = new FinBillsService(p, audit, numbering, new FinLedgerService(p, numbering, audit), tax, new FinStockService(p));
    documents = new FinAttachmentsService(p, audit);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  const bytes = (n: number) => Buffer.alloc(n, 1);
  let tick = 0;
  /** Files get a distinct time, newest last, so "newest first" is certain. */
  const attach = (companyId: string, entityType: string, entityId: string, fileName: string, size = 1000, mimeType = "application/pdf") =>
    prisma.finAttachment.create({ data: { companyId, entityType, entityId, fileName, mimeType, size, data: bytes(Math.min(size, 50)), createdAt: new Date(Date.UTC(2026, 11, 1, 8, 0, tick++)) } });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    const supplier = await contacts.create(companyId, user, { name: "Maize Co", isCustomer: false, isSupplier: true }, meta);
    const draft = await bills.createDraft(companyId, user, { contactId: supplier.id, billDate: "2026-11-20", dueDate: "2026-12-20", supplierRef: "MC-77", lines: [{ description: "Maize", quantity: 10, unitCost: "50" }] } as never, meta);
    await bills.post(companyId, user, draft.id, meta);
    const accounts = await prisma.finAccount.findMany({ where: { companyId, isPostable: true }, select: { id: true }, take: 2 });
    const expense = await prisma.finExpense.create({ data: { companyId, number: "EXP-0001", payeeName: "Goil Station", expenseDate: new Date("2026-11-25"), accountId: accounts[0].id, description: "Diesel for the generator", amount: "300", total: "300", paidFromAccountId: accounts[1].id, method: "CASH" } });
    const claim = await prisma.finExpenseClaim.create({ data: { companyId, number: "CLM-0001", claimant: "Ama Mensah", description: "Taxi to the bank", status: "SUBMITTED", total: "40", createdById: "u" } });
    return { companyId, bill: draft, expense, claim };
  }

  it("lists every attached file, newest first, with what it belongs to, who it is for and the amount", async () => {
    const c = await setup();
    await attach(c.companyId, "BILL", c.bill.id, "maize-invoice.pdf", 2000);
    await attach(c.companyId, "BILL", c.bill.id, "delivery-photo.jpg", 3000, "image/jpeg");
    await attach(c.companyId, "EXPENSE", c.expense.id, "diesel-receipt.png", 1500, "image/png");
    await attach(c.companyId, "CLAIM", c.claim.id, "taxi.jpg", 500, "image/jpeg");
    const r = await documents.documents(c.companyId, {});
    expect(r).toMatchObject({ total: 4, page: 1, pages: 1, totalBytes: 7000, counts: { BILL: 2, EXPENSE: 1, CLAIM: 1 } });
    expect(r.rows.map((x) => x.fileName)).toEqual(["taxi.jpg", "diesel-receipt.png", "delivery-photo.jpg", "maize-invoice.pdf"]);
    expect(r.rows[0]).toMatchObject({ type: "CLAIM", title: "Staff claim CLM-0001", party: "Ama Mensah", amount: "40", href: "/fin/purchases/claims" });
    expect(r.rows[1]).toMatchObject({ type: "EXPENSE", title: "Expense EXP-0001", party: "Goil Station", amount: "300" });
    expect(r.rows[3]).toMatchObject({ type: "BILL", party: "Maize Co", href: `/fin/purchases/bills/${c.bill.id}` });
    expect(r.rows[3].title).toMatch(/^Bill /);
    expect(r.rows[3]).not.toHaveProperty("data");
  });

  it("filters by kind, and searches the file name and the document it belongs to (number, supplier, payee, claimant)", async () => {
    const c = await setup();
    await attach(c.companyId, "BILL", c.bill.id, "maize-invoice.pdf");
    await attach(c.companyId, "BILL", c.bill.id, "scan-0042.pdf");
    await attach(c.companyId, "EXPENSE", c.expense.id, "diesel-receipt.png");
    await attach(c.companyId, "CLAIM", c.claim.id, "taxi.jpg");
    expect((await documents.documents(c.companyId, { type: "expense" })).rows.map((x) => x.fileName)).toEqual(["diesel-receipt.png"]);
    expect((await documents.documents(c.companyId, { type: "bogus" })).total).toBe(4); // an unknown kind is ignored
    expect((await documents.documents(c.companyId, { search: "taxi" })).total).toBe(1); // file name
    expect((await documents.documents(c.companyId, { search: "maize" })).rows.map((x) => x.fileName).sort()).toEqual(["maize-invoice.pdf", "scan-0042.pdf"]); // file name and supplier
    expect((await documents.documents(c.companyId, { search: "MC-77" })).total).toBe(2); // the supplier's invoice number
    expect((await documents.documents(c.companyId, { search: "goil" })).rows.map((x) => x.fileName)).toEqual(["diesel-receipt.png"]); // payee
    expect((await documents.documents(c.companyId, { search: "ama mensah" })).rows.map((x) => x.fileName)).toEqual(["taxi.jpg"]); // claimant
    expect((await documents.documents(c.companyId, { search: "EXP-0001" })).total).toBe(1);
    expect((await documents.documents(c.companyId, { search: "nothing like this" })).total).toBe(0);
    expect((await documents.documents(c.companyId, { type: "bill", search: "taxi" })).total).toBe(0);
  });

  it("pages a long list, keeps companies apart, and says so when the document was removed", async () => {
    const c = await setup();
    const other = await setup();
    await prisma.finAttachment.createMany({ data: Array.from({ length: 45 }, (_, i) => ({ companyId: c.companyId, entityType: "EXPENSE", entityId: c.expense.id, fileName: `receipt-${String(i).padStart(2, "0")}.png`, mimeType: "image/png", size: 100, data: bytes(10), createdAt: new Date(Date.UTC(2026, 11, 2, 9, 0, i)) })) });
    await attach(other.companyId, "BILL", other.bill.id, "not-yours.pdf");
    await attach(c.companyId, "BILL", randomUUID(), "orphan.pdf");
    const first = await documents.documents(c.companyId, {});
    expect(first).toMatchObject({ total: 46, pages: 2, page: 1 });
    expect(first.rows).toHaveLength(40);
    const second = await documents.documents(c.companyId, { page: "2" });
    expect(second.rows).toHaveLength(6);
    const all = [...first.rows, ...second.rows];
    expect(new Set(all.map((x) => x.id)).size).toBe(46); // no file twice, none missing
    expect(all.some((x) => x.fileName === "not-yours.pdf")).toBe(false);
    expect(all.find((x) => x.fileName === "orphan.pdf")).toMatchObject({ title: "A document that has been removed", party: null, href: null });
    expect((await documents.documents(c.companyId, { page: "99" })).rows).toHaveLength(0);
  });
});

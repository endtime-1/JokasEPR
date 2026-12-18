/**
 * Finance v2 approval inbox (real MySQL/MariaDB with all fin migrations applied). The other modules' tables are stand-ins;
 * everything finance writes is real.
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-inbox
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinExpensesService } from "./fin-expenses.service";
import { FinInboxService } from "./fin-inbox.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { FinReportsService } from "./fin-reports.service";
import { FinStockService } from "./fin-stock.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

type Rows = Record<string, unknown>[];
const other: Record<string, Rows> = { payment: [], customerPayment: [], procurementPayment: [], supplierPayment: [], supplierInvoice: [], expense: [], invoice: [], user: [], eggSale: [], soyaSalesLink: [], maintenanceCost: [], poultryCostRecord: [], revenue: [], warehouse: [] };

maybe("finance v2 approval inbox (real database)", () => {
  let prisma: PrismaClient;
  let inbox: FinInboxService;
  let chart: FinAccountsService;
  let payAccounts: FinPaymentAccountsService;
  let reports: FinReportsService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const db = new Proxy(prisma, {
      get: (t, k) => {
        const rows = other[k as string];
        if (!rows) return (t as never)[k as never];
        return {
          findMany: async ({ where }: { where: { companyId: string } }) => rows.filter((r) => r.companyId === where.companyId && !r.deletedAt).map((r) => ({ createdAt: new Date("2026-01-15T08:00:00.000Z"), ...r })),
          findFirst: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null
        };
      }
    }) as never;
    const audit = new FinAuditService(db);
    const numbering = new FinNumberingService(db, audit);
    const tax = new FinTaxService(db, audit);
    const ledger = new FinLedgerService(db, numbering, audit);
    const invoices = new FinInvoicesService(db, audit, numbering, ledger, tax);
    const contacts = new FinContactsService(db, audit, numbering);
    const bills = new FinBillsService(db, audit, numbering, ledger, tax, new FinStockService(db));
    chart = new FinAccountsService(db, audit);
    payAccounts = new FinPaymentAccountsService(db, audit);
    reports = new FinReportsService(db);
    inbox = new FinInboxService(db, audit, ledger, contacts, new FinCustomerPaymentsService(db, audit, numbering, ledger, invoices), new FinSupplierPaymentsService(db, audit, numbering, ledger, bills), new FinExpensesService(db, audit, numbering, ledger, tax), bills, invoices);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function build() {
    const companyId = randomUUID();
    const esaso = randomUUID();
    const jokas = randomUUID();
    await prisma.finBook.create({ data: { id: companyId, companyId, name: "Akoko", isDefault: true } });
    await prisma.finBook.create({ data: { id: jokas, companyId, name: "Jokas" } });
    await prisma.finBookBranch.create({ data: { companyId, bookId: jokas, branchId: esaso } });
    for (const id of [companyId, jokas]) {
      await chart.applyTemplate(id, user, meta);
      await prisma.finSettings.upsert({ where: { companyId: id }, update: { goLiveDate: new Date("2026-01-01") }, create: { companyId: id, goLiveDate: new Date("2026-01-01") } });
    }
    const bank = await payAccounts.create(companyId, user, { name: "GCB", type: "BANK", createLedgerAccount: true }, meta);
    const at = (d: string) => new Date(`${d}T00:00:00.000Z`);
    const common = { companyId, deletedAt: null, createdById: "u-ama" };
    other.user.push({ id: "u-ama", companyId, fullName: "Ama Clerk" }, { id: user, companyId, fullName: "Kwesi Accountant" });
    const paymentId = randomUUID();
    other.payment.push({ ...common, id: paymentId, paymentNumber: "PMT-1", paymentDate: at("2026-02-01"), amount: "500.00", method: "CASH", branchId: null, customer: { name: "Ama Traders" }, invoice: null });
    other.payment.push({ ...common, id: randomUUID(), paymentNumber: "PMT-OLD", paymentDate: at("2025-12-01"), amount: "70.00", method: "CASH", branchId: null, customer: { name: "Old" }, invoice: null });
    other.customerPayment.push({ ...common, id: randomUUID(), reference: "CP-1", paymentDate: at("2026-02-01"), amount: "500.00", paymentMethod: "CASH", customerName: "Ama Traders", description: "same money?", invoiceId: null });
    other.payment.push({ ...common, id: randomUUID(), paymentNumber: "PMT-ESASO", paymentDate: at("2026-02-02"), amount: "90.00", method: "CASH", branchId: esaso, customer: { name: "Kofi" }, invoice: null });
    other.supplierInvoice.push({ ...common, id: randomUUID(), invoiceNumber: "SI-9", invoiceDate: at("2026-02-03"), totalAmount: "800.00", taxAmount: "0", notes: "Maize", supplier: { name: "Maize Co" } });
    other.expense.push({ ...common, id: randomUUID(), reference: "EXP-7", expenseDate: at("2026-02-04"), amount: "60.00", paymentMethod: "CASH", vendorName: "Goil", description: "Diesel", branchId: null, category: { name: "Fuel" } });
    const acc = async (code: string) => (await prisma.finAccount.findFirstOrThrow({ where: { companyId, code } })).id;
    return { companyId, jokas, bank, acc, paymentId };
  }
  const balance = async (companyId: string, code: string) => {
    const r = (await reports.trialBalance(companyId, { asOf: "2027-12-31" })).rows.find((x) => x.code === code);
    return r ? Math.round((r.closingDebit - r.closingCredit) * 100) / 100 : 0;
  };
  const find = async (companyId: string, ref: string) => (await inbox.list(companyId, "ALL")).items.find((i) => i.sourceRef === ref)!;

  it("brings each event in once, to the right company, from the go-live date, with nothing posted", async () => {
    const c = await build();
    expect((await inbox.sync(c.companyId)).added).toBe(5);
    expect((await inbox.sync(c.companyId)).added).toBe(0);
    const mine = await inbox.list(c.companyId, "PENDING");
    expect(mine.items.map((i) => i.sourceRef).sort()).toEqual(["CP-1", "EXP-7", "PMT-1", "SI-9"]);
    expect((await inbox.list(c.jokas, "PENDING")).items.map((i) => i.sourceRef)).toEqual(["PMT-ESASO"]);
    expect(mine.items.filter((i) => i.possibleDuplicate).map((i) => i.sourceRef).sort()).toEqual(["CP-1", "PMT-1"]);
    expect((await reports.trialBalance(c.companyId, { asOf: "2027-12-31" })).rows).toHaveLength(0);
  });

  it("says who typed each record in the rest of the system, and how long it has waited", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const item = await find(c.companyId, "PMT-1");
    expect(item.enteredBy).toMatchObject({ name: "Ama Clerk" });
    expect(item.waitingDays).toBe(0);
    // an item that has sat for five days
    await prisma.finInboxItem.update({ where: { id: item.id }, data: { createdAt: new Date(Date.now() - 5 * 86_400_000 - 3_600_000) } });
    expect((await find(c.companyId, "PMT-1")).waitingDays).toBe(5);
    // once decided, it is not waiting any more
    await inbox.dismiss(c.companyId, user, item.id, "REJECTED", "Typed in twice", meta);
    expect((await find(c.companyId, "PMT-1")).waitingDays).toBe(0);
  });

  it("gives one timeline that joins what happened in the main software with what Finance did", async () => {
    const c = await build();
    await prisma.company.create({ data: { id: c.companyId, name: "Trail Test Co" } });
    await prisma.auditLog.create({ data: { companyId: c.companyId, action: "CREATE", entityType: "Payment", entityId: c.paymentId, summary: "Recorded payment PMT-1", createdAt: new Date("2026-02-01T09:00:00Z") } });
    await prisma.auditLog.create({ data: { companyId: c.companyId, action: "UPDATE", entityType: "Payment", entityId: c.paymentId, summary: "Changed the amount from 50.00 to 500.00", createdAt: new Date("2026-02-01T09:05:00Z") } });
    await inbox.sync(c.companyId);
    const item = await find(c.companyId, "PMT-1");

    const before = await inbox.trail(c.companyId, item.id);
    expect(before.entries.map((e) => [e.where, e.action])).toEqual([["Main app", "CREATE"], ["Main app", "UPDATE"], ["Finance", "RECEIVED"]]);
    expect(before.entries[1]!.summary).toMatch(/Changed the amount/);

    await inbox.accept(c.companyId, user, item.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500") }, meta);
    const after = await inbox.trail(c.companyId, item.id);
    const accepted = after.entries.find((e) => e.action === "ACCEPT")!;
    expect(accepted).toMatchObject({ where: "Finance", who: "Kwesi Accountant" });
    // oldest first, and the order is stable
    const times = after.entries.map((e) => e.at);
    expect([...times].sort()).toEqual(times);
    expect(after.entries.at(-1)!.where).toBe("Finance");
  });

  it("when the main software kept no log line for the record, the record itself still says who made it", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const item = await find(c.companyId, "EXP-7");
    const trail = await inbox.trail(c.companyId, item.id);
    expect(trail.entries[0]).toMatchObject({ where: "Main app", action: "CREATE", who: "Ama Clerk" });
    // an item from another company's inbox cannot be read
    await expect(inbox.trail(randomUUID(), item.id)).rejects.toThrow(/not in this company/);
  });

  it("notices a record changed where it was entered: a waiting item is brought up to date, an accepted one is flagged", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const waiting = await find(c.companyId, "PMT-1");
    expect(waiting.sourceChanged).toBe(false);
    const row = other.payment.find((r) => r.id === c.paymentId)!;

    row.amount = "5000.00"; // typed 500, later changed to 5000 in the sales module
    expect((await inbox.sync(c.companyId)).changed).toBe(1);
    expect((await inbox.sync(c.companyId)).changed).toBe(0); // the same change is not reported twice
    const now = await find(c.companyId, "PMT-1");
    expect(now).toMatchObject({ amount: 5000, sourceChanged: true });
    expect(now.sourceChangeNote).toMatch(/500\.00 became 5000\.00/);
    expect((await inbox.list(c.companyId, "ATTENTION")).items.map((i) => i.sourceRef)).toContain("PMT-1");

    // accepted at 5000, then changed again: what was booked stays, and the difference is flagged
    await inbox.accept(c.companyId, user, waiting.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500") }, meta);
    row.amount = "7000.00";
    expect((await inbox.sync(c.companyId)).changed).toBe(1);
    const after = await find(c.companyId, "PMT-1");
    expect(after).toMatchObject({ status: "ACCEPTED", amount: 5000, sourceChanged: true });
    expect(after.sourceChangeNote).toMatch(/5000\.00 became 7000\.00/);
    expect(await balance(c.companyId, "4500")).toBe(-5000);

    const trail = await inbox.trail(c.companyId, waiting.id);
    const flagged = trail.entries.filter((e) => e.action === "SOURCE_CHANGED");
    expect(flagged).toHaveLength(2);
    expect(flagged[1]!.summary).toMatch(/already accepted into the books/);
    expect(flagged[0]!.who).toBe("The system");
    row.amount = "500.00"; // put back for other tests
  });

  it("flags an item that was entered and accepted by the same person", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const sale = await find(c.companyId, "PMT-1");
    const fuel = await find(c.companyId, "EXP-7");
    expect(sale.selfApproved).toBe(false); // not decided yet
    await inbox.accept(c.companyId, "u-ama", sale.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500") }, meta);
    await inbox.accept(c.companyId, user, fuel.id, { action: "EXPENSE", paymentAccountId: c.bank.id, accountId: await c.acc("6320") }, meta);
    expect((await find(c.companyId, "PMT-1")).selfApproved).toBe(true);
    expect((await find(c.companyId, "EXP-7")).selfApproved).toBe(false);
  });

  it("the company decides whether people may accept what they entered themselves: flag, limit or never", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const sale = await find(c.companyId, "PMT-1"); // 500.00, typed in by u-ama
    const fuel = await find(c.companyId, "EXP-7"); // 60.00, typed in by u-ama
    const income = { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500") } as never;
    const setting = (selfApproval: string, selfApprovalLimit = "0") => prisma.finSettings.update({ where: { companyId: c.companyId }, data: { selfApproval, selfApprovalLimit } });

    // never: the person who typed it in cannot accept it, and the item is left waiting
    await setting("NEVER");
    await expect(inbox.accept(c.companyId, "u-ama", sale.id, income, meta)).rejects.toThrow(/different person/);
    expect((await find(c.companyId, "PMT-1")).status).toBe("PENDING");
    // someone else can, and so can a person allowed to approve their own work
    await inbox.accept(c.companyId, "user-1", sale.id, income, meta);
    await inbox.accept(c.companyId, "u-ama", fuel.id, { action: "EXPENSE", paymentAccountId: c.bank.id, accountId: await c.acc("6320") } as never, meta, true);
    expect((await find(c.companyId, "PMT-1")).status).toBe("ACCEPTED");
    expect((await find(c.companyId, "EXP-7")).status).toBe("ACCEPTED");

    // limit: small ones may be accepted by their own author, big ones may not
    const d = await build();
    await inbox.sync(d.companyId);
    await prisma.finSettings.update({ where: { companyId: d.companyId }, data: { selfApproval: "LIMIT", selfApprovalLimit: "100" } });
    const big = await find(d.companyId, "PMT-1");
    const small = await find(d.companyId, "EXP-7");
    await expect(inbox.accept(d.companyId, "u-ama", big.id, { action: "INCOME", paymentAccountId: d.bank.id, accountId: await d.acc("4500") } as never, meta)).rejects.toThrow(/only up to 100\.00/);
    await inbox.accept(d.companyId, "u-ama", small.id, { action: "EXPENSE", paymentAccountId: d.bank.id, accountId: await d.acc("6320") } as never, meta);
    expect((await find(d.companyId, "EXP-7")).status).toBe("ACCEPTED");

    // flag (the default): allowed, and the owner's review lists it
    const e = await build();
    await inbox.sync(e.companyId);
    const own = await find(e.companyId, "PMT-1");
    await inbox.accept(e.companyId, "u-ama", own.id, { action: "INCOME", paymentAccountId: e.bank.id, accountId: await e.acc("4500") } as never, meta);
    expect((await find(e.companyId, "PMT-1")).selfApproved).toBe(true);
  });

  it("accepts into the books once, and rejects or marks as recorded without posting", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const sale = await find(c.companyId, "PMT-1");
    await expect(inbox.accept(c.companyId, user, sale.id, { action: "EXPENSE" }, meta)).rejects.toThrow(/does not fit/);
    // A refused action gives the item back.
    await expect(inbox.accept(c.companyId, user, sale.id, { action: "INCOME", paymentAccountId: c.bank.id }, meta)).rejects.toThrow(/income account/);
    expect((await find(c.companyId, "PMT-1")).status).toBe("PENDING");
    await inbox.accept(c.companyId, user, sale.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500") }, meta);
    await expect(inbox.accept(c.companyId, user, sale.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500") }, meta)).rejects.toThrow(/already been dealt with/);
    expect(await balance(c.companyId, "4500")).toBe(-500);

    const dup = await find(c.companyId, "CP-1");
    await inbox.dismiss(c.companyId, user, dup.id, "REJECTED", "Typed in twice", meta);
    expect(await balance(c.companyId, "4500")).toBe(-500);
    await inbox.reopen(c.companyId, user, dup.id, meta);
    // The same money as a receipt with no invoice becomes customer credit.
    await inbox.accept(c.companyId, user, dup.id, { action: "RECEIPT", paymentAccountId: c.bank.id }, meta);
    expect(await balance(c.companyId, "2160")).toBe(-500);

    const fuel = await find(c.companyId, "EXP-7");
    await inbox.accept(c.companyId, user, fuel.id, { action: "EXPENSE", paymentAccountId: c.bank.id, accountId: await c.acc("6320") }, meta);
    expect(await balance(c.companyId, "6320")).toBe(60);

    const bill = await find(c.companyId, "SI-9");
    await inbox.accept(c.companyId, user, bill.id, { action: "BILL" }, meta);
    const draft = await prisma.finBill.findFirstOrThrow({ where: { companyId: c.companyId }, include: { contact: true } });
    expect(draft.status).toBe("DRAFT");
    expect(draft.contact.name).toBe("Maize Co");
    expect(Number(draft.total)).toBe(800);
    expect(await balance(c.companyId, "2110")).toBe(0); // a draft bill is not in the books until posted
  });

  it("brings in egg and soya sales: taken as money received, or as a draft invoice when sold on credit", async () => {
    const c = await build();
    const at = new Date("2026-03-01T00:00:00.000Z");
    const common = { companyId: c.companyId, deletedAt: null, createdById: null, branchId: null, saleDate: at };
    other.eggSale.push({ ...common, id: randomUUID(), saleNumber: "EGG-1", buyerName: null, quantityCrates: "10", unitPriceCrate: "50.0000", totalAmount: "500.0000" });
    other.soyaSalesLink.push({ ...common, id: randomUUID(), customerName: "Mensah", quantity: "100", unitPrice: "3.0000", totalAmount: "300.0000", product: { name: "Soya cake" } });
    await inbox.sync(c.companyId);
    const egg = await find(c.companyId, "EGG-1");
    expect(egg).toMatchObject({ kind: "SALE", partyName: "Egg buyer", amount: 500 });
    await expect(inbox.accept(c.companyId, user, egg.id, { action: "RECEIPT" }, meta)).rejects.toThrow(/does not fit/);
    await inbox.accept(c.companyId, user, egg.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4100") }, meta);
    expect(await balance(c.companyId, "4100")).toBe(-500);

    const soya = (await inbox.list(c.companyId, "PENDING")).items.find((i) => i.source === "SOYA_SALE")!;
    await inbox.accept(c.companyId, user, soya.id, { action: "INVOICE", accountId: await c.acc("4200") }, meta);
    const draft = await prisma.finInvoice.findFirstOrThrow({ where: { companyId: c.companyId }, include: { contact: true } });
    expect(draft.status).toBe("DRAFT");
    expect(draft.contact.name).toBe("Mensah");
    expect(Number(draft.total)).toBe(300);
    expect(await balance(c.companyId, "4200")).toBe(0); // not in the books until the invoice is issued
  });

  it("brings in maintenance and flock costs as expenses to approve", async () => {
    const c = await build();
    const common = { companyId: c.companyId, deletedAt: null, createdById: null, branchId: null, costDate: new Date("2026-03-05T00:00:00.000Z"), description: null };
    other.maintenanceCost.push({ ...common, id: randomUUID(), costType: "OUTSOURCED_SERVICE", amount: "150.00" });
    other.poultryCostRecord.push({ ...common, id: randomUUID(), costType: "CHICK_PURCHASE", amount: "900.00" });
    await inbox.sync(c.companyId);
    const items = (await inbox.list(c.companyId, "PENDING")).items;
    const chicks = items.find((i) => i.source === "POULTRY_COST")!;
    expect(chicks).toMatchObject({ kind: "EXPENSE", partyName: "Flock chick purchase", amount: 900 });
    expect(items.find((i) => i.source === "MAINTENANCE_COST")).toMatchObject({ partyName: "Maintenance outsourced service", amount: 150 });
    expect(chicks.detail).toMatch(/not already paid/);
  });

  it("brings in income typed by hand, not the copies sales makes of its own payments", async () => {
    const c = await build();
    const common = { companyId: c.companyId, deletedAt: null, branchId: null, revenueDate: new Date("2026-03-06T00:00:00.000Z"), paymentMethod: "CASH", customerName: null };
    other.revenue.push({ ...common, id: randomUUID(), reference: "REV-HAND", source: "SERVICE_INCOME", description: "Truck hire", invoiceRef: null, amount: "200.00" });
    other.revenue.push({ ...common, id: randomUUID(), reference: "REV-COPY", source: "PRODUCT_SALES", description: "Sales payment PMT-1", invoiceRef: "INV-1", amount: "500.00" });
    await inbox.sync(c.companyId);
    const refs = (await inbox.list(c.companyId, "PENDING")).items.map((i) => i.sourceRef);
    expect(refs).toContain("REV-HAND");
    expect(refs).not.toContain("REV-COPY");
  });

  it("takes a feed sale in one click, then its payment attaches to that invoice", async () => {
    const c = await build();
    const at = new Date("2026-04-01T00:00:00.000Z");
    const orderId = randomUUID();
    const invoiceId = randomUUID();
    other.invoice.push({ id: invoiceId, companyId: c.companyId, deletedAt: null, branchId: null, status: "ISSUED", invoiceNumber: "INV-F1", invoiceDate: at, totalAmount: "700.0000", salesOrderId: orderId, customer: { name: "Adwoa" }, salesOrder: { items: [{ quantity: "2", lineTotal: "700.0000", product: { name: "Layer Mash" } }] } });
    other.payment.push({ id: "pay-f1", companyId: c.companyId, deletedAt: null, createdById: null, branchId: null, status: "POSTED", paymentNumber: "PMT-F1", paymentDate: at, amount: "700.00", method: "CASH", customer: { name: "Adwoa" }, invoiceId, invoice: { invoiceNumber: "INV-F1", salesOrderId: orderId } });
    await inbox.sync(c.companyId);
    const sale = await find(c.companyId, "INV-F1");
    const money = await find(c.companyId, "PMT-F1");
    expect(sale).toMatchObject({ kind: "SALE", detail: "2 x Layer Mash", possibleDuplicate: false });
    await expect(inbox.accept(c.companyId, user, money.id, { action: "RECEIPT", paymentAccountId: c.bank.id }, meta)).rejects.toThrow(/Accept the sale INV-F1 first/);
    await expect(inbox.accept(c.companyId, user, sale.id, { action: "INCOME", paymentAccountId: c.bank.id }, meta)).rejects.toThrow(/does not fit/);

    await inbox.accept(c.companyId, user, sale.id, { action: "INVOICE" }, meta);
    expect(await balance(c.companyId, "4120")).toBe(-700);
    // In bulk, a payment that finds no invoice is refused instead of becoming customer credit.
    other.payment.push({ id: "pay-old", companyId: c.companyId, deletedAt: null, createdById: null, branchId: null, status: "POSTED", paymentNumber: "PMT-OLD-SALE", paymentDate: at, amount: "55.00", method: "CASH", customer: { name: "Yaa" }, invoiceId: null, invoice: null });
    await inbox.sync(c.companyId);
    const old = await find(c.companyId, "PMT-OLD-SALE");
    await expect(inbox.accept(c.companyId, user, old.id, { action: "RECEIPT", paymentAccountId: c.bank.id, requireInvoice: true }, meta)).rejects.toThrow(/No unpaid invoice/);
    expect((await find(c.companyId, "PMT-OLD-SALE")).status).toBe("PENDING"); // layer feed sales credited
    expect(await balance(c.companyId, "1210")).toBe(700);
    await inbox.accept(c.companyId, user, money.id, { action: "RECEIPT", paymentAccountId: c.bank.id }, meta);
    expect(await balance(c.companyId, "1210")).toBe(0);
    expect(await balance(c.companyId, c.bank.ledgerAccount.code)).toBe(700);
    expect(await balance(c.companyId, "2160")).toBe(0);
  });

  it("moves an item to another company, and withdraws one cancelled at its source", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const fuel = await find(c.companyId, "EXP-7");
    await expect(inbox.move(c.companyId, user, fuel.id, randomUUID(), meta)).rejects.toThrow(/another company/);
    await inbox.move(c.companyId, user, fuel.id, c.jokas, meta);
    expect(await find(c.companyId, "EXP-7")).toBeUndefined();
    expect((await find(c.jokas, "EXP-7")).status).toBe("PENDING");
    await expect(inbox.accept(c.companyId, user, fuel.id, { action: "EXPENSE" }, meta)).rejects.toThrow(/not in this company/);

    (other.payment.find((p) => p.id === c.paymentId) as { deletedAt: Date | null }).deletedAt = new Date();
    await inbox.sync(c.companyId);
    expect((await find(c.companyId, "PMT-1")).status).toBe("CANCELLED");
    expect((await inbox.sync(c.companyId)).added).toBe(0); // the moved item is not brought in again
  });

  it("accepts into a cost centre: the income line, the expense and the bill are charged to it, and a centre that does not exist gives the item back", async () => {
    const c = await build();
    await inbox.sync(c.companyId);
    const centre = await prisma.finCostCentre.create({ data: { companyId: c.companyId, code: "FARM", name: "Layer farm" } });

    const sale = await find(c.companyId, "PMT-1");
    await expect(inbox.accept(c.companyId, user, sale.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500"), costCentreId: randomUUID() }, meta)).rejects.toThrow(/does not exist/);
    expect((await find(c.companyId, "PMT-1")).status).toBe("PENDING");
    const income = await inbox.accept(c.companyId, user, sale.id, { action: "INCOME", paymentAccountId: c.bank.id, accountId: await c.acc("4500"), costCentreId: centre.id }, meta);
    const lines = await prisma.finJournalLine.findMany({ where: { journalEntryId: income.id }, include: { account: { select: { code: true } } } });
    expect(lines.filter((l) => l.costCentreId === centre.id).map((l) => l.account.code)).toEqual(["4500"]); // only the income line, not the bank

    const fuel = await find(c.companyId, "EXP-7");
    const expense = await inbox.accept(c.companyId, user, fuel.id, { action: "EXPENSE", paymentAccountId: c.bank.id, accountId: await c.acc("6320"), costCentreId: centre.id }, meta);
    expect((await prisma.finExpense.findUniqueOrThrow({ where: { id: expense.id } })).costCentreId).toBe(centre.id);

    const supplierBill = await find(c.companyId, "SI-9");
    const bill = await inbox.accept(c.companyId, user, supplierBill.id, { action: "BILL", costCentreId: centre.id }, meta);
    expect((await prisma.finBill.findUniqueOrThrow({ where: { id: bill.id } })).costCentreId).toBe(centre.id);
  });
});

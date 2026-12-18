/**
 * Importing opening balances from a file (real MySQL/MariaDB with fin migrations):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-import.integration
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinImportService } from "./fin-import.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinOpeningService } from "./fin-opening.service";
import { FinReportsService } from "./fin-reports.service";
import { FinStockService } from "./fin-stock.service";
import { FinTaxService } from "./fin-tax.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("opening balances from a file (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let contacts: FinContactsService;
  let imports: FinImportService;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const AS_AT = "2026-12-31";

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    const tax = new FinTaxService(p, audit);
    chart = new FinAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    const ledger = new FinLedgerService(p, numbering, audit);
    const invoices = new FinInvoicesService(p, audit, numbering, ledger, tax);
    const bills = new FinBillsService(p, audit, numbering, ledger, tax, new FinStockService(p));
    const opening = new FinOpeningService(p, ledger, invoices, new FinReportsService(p), audit, bills);
    imports = new FinImportService(p, contacts, opening);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function company() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, user, meta);
    return companyId;
  }
  const csv = (rows: string[][]) => rows.map((r) => r.join(",")).join("\n");

  it("books customer balances, creating missing customers and adding repeated names together", async () => {
    const companyId = await company();
    const ada = await contacts.create(companyId, user, { name: "Ada Farms" }, meta);
    const file = csv([["Customer", "Open balance", "Due date"], ["Ada Farms", "100.00", "2027-01-10"], ["ada  farms", "50.50", ""], ["New Buyer", "75", ""], ["Paid Up", "0", ""], ["TOTAL", "225.50", ""]]);

    const preview = await imports.preview(companyId, { kind: "customers", asAt: AS_AT, csv: file });
    expect(preview.counts).toEqual({ ready: 1, create: 1, skip: 1, error: 0 });
    expect(preview.total).toEqual({ amount: "225.50" });

    const r = await imports.commit(companyId, user, { kind: "customers", asAt: AS_AT, csv: file, createMissing: true }, meta);
    expect(r).toMatchObject({ createdContacts: 1, posted: 2, failed: [] });
    const inv = await prisma.finInvoice.findMany({ where: { companyId }, select: { contactId: true, total: true } });
    expect(inv.find((i) => i.contactId === ada.id)?.total.toString()).toBe("150.5");
    expect(await prisma.finContact.count({ where: { companyId, name: "New Buyer", isCustomer: true } })).toBe(1);

    // importing again books nothing twice
    const again = await imports.commit(companyId, user, { kind: "customers", asAt: AS_AT, csv: file, createMissing: true }, meta);
    expect(again.posted).toBe(0);
    expect(await prisma.finInvoice.count({ where: { companyId } })).toBe(2);
  });

  it("keeps each invoice separate with its own due date, so the ageing stays true, and books nothing twice", async () => {
    const companyId = await company();
    const file = csv([["Customer", "Invoice", "Open balance", "Due date"], ["Ada Farms", "INV-101", "100.00", "2026-10-01"], ["Ada Farms", "INV-102", "50.00", "2026-12-20"], ["Ada Farms", "INV-103", "25.50", "2027-02-01"], ["Kofi Feeds", "A-9", "10", "2026-12-31"]]);
    const preview = await imports.preview(companyId, { kind: "customers", asAt: AS_AT, csv: file, createMissing: true, separateInvoices: true });
    expect(preview.counts).toMatchObject({ create: 2, error: 0 });
    expect(preview.total).toEqual({ amount: "185.50" });
    const r = await imports.commit(companyId, user, { kind: "customers", asAt: AS_AT, csv: file, createMissing: true, separateInvoices: true }, meta);
    expect(r).toMatchObject({ createdContacts: 2, posted: 4, failed: [] });
    const inv = await prisma.finInvoice.findMany({ where: { companyId }, orderBy: { dueDate: "asc" }, select: { total: true, dueDate: true, externalRef: true, notes: true } });
    expect(inv.map((i) => [i.total.toString(), i.dueDate.toISOString().slice(0, 10)])).toEqual([["100", "2026-10-01"], ["50", "2026-12-20"], ["10", "2026-12-31"], ["25.5", "2027-02-01"]]);
    expect(inv.some((i) => (i.notes ?? "").includes("INV-101"))).toBe(true);
    // the same file again books nothing twice
    const again = await imports.commit(companyId, user, { kind: "customers", asAt: AS_AT, csv: file, createMissing: true, separateInvoices: true }, meta);
    expect(again.posted).toBe(0);
    expect(await prisma.finInvoice.count({ where: { companyId } })).toBe(4);
    // a credit line cannot be kept separate, and the lump option still adds a person's lines together
    const withCredit = csv([["Customer", "Invoice", "Open balance"], ["Ada Farms", "INV-1", "100"], ["Ada Farms", "CR-1", "-20"]]);
    const bad = await imports.preview(companyId, { kind: "customers", asAt: AS_AT, csv: withCredit, separateInvoices: true });
    expect(bad.counts.error).toBe(1);
    const lump = await imports.preview(companyId, { kind: "customers", asAt: AS_AT, csv: withCredit, separateInvoices: false });
    expect(lump.counts.error).toBe(0);
    expect(lump.total).toEqual({ amount: "80.00" });
  });

  it("books supplier invoices separately too, each named by the supplier's invoice number", async () => {
    const companyId = await company();
    const file = csv([["Supplier", "Invoice", "Balance", "Due date"], ["Maize Co", "M-1", "300", "2026-11-15"], ["Maize Co", "M-2", "200", "2027-01-15"]]);
    const r = await imports.commit(companyId, user, { kind: "suppliers", asAt: AS_AT, csv: file, createMissing: true, separateInvoices: true }, meta);
    expect(r).toMatchObject({ posted: 2, failed: [] });
    const bills = await prisma.finBill.findMany({ where: { companyId }, orderBy: { dueDate: "asc" }, select: { total: true, supplierRef: true, dueDate: true } });
    expect(bills.map((b) => [b.supplierRef, b.total.toString()])).toEqual([["M-1", "300"], ["M-2", "200"]]);
  });

  it("does not create people unless asked, and refuses a name that is a supplier only", async () => {
    const companyId = await company();
    await contacts.create(companyId, user, { name: "Only Supplier", isCustomer: false, isSupplier: true }, meta);
    const file = csv([["Customer", "Balance"], ["Only Supplier", "10"], ["Stranger", "20"]]);
    const p = await imports.preview(companyId, { kind: "customers", asAt: AS_AT, csv: file });
    expect(p.counts).toMatchObject({ error: 1, create: 1 });
    await expect(imports.commit(companyId, user, { kind: "customers", asAt: AS_AT, csv: file }, meta)).rejects.toThrow(/Fix the rows/);
  });

  it("books supplier balances as opening bills", async () => {
    const companyId = await company();
    await contacts.create(companyId, user, { name: "Feed Co", isCustomer: false, isSupplier: true }, meta);
    const file = csv([["Vendor", "Balance"], ["Feed Co", "300"], ["Brand New Vendor", "40"]]);
    const r = await imports.commit(companyId, user, { kind: "suppliers", asAt: AS_AT, csv: file, createMissing: true }, meta);
    expect(r).toMatchObject({ createdContacts: 1, posted: 2 });
    expect(await prisma.finBill.count({ where: { companyId } })).toBe(2);
  });

  it("imports a trial balance, skipping accounts that have their own step, and posts it once", async () => {
    const companyId = await company();
    const accts = await prisma.finAccount.findMany({ where: { companyId, isPostable: true, isActive: true }, select: { code: true, name: true, systemRole: true } });
    const plain = accts.filter((a) => !a.systemRole);
    const [a, b] = plain.slice(0, 2);
    const recv = accts.find((x) => x.systemRole === "receivable")!;
    const file = csv([["Account", "Debit", "Credit"], [`${a.code} ${a.name}`, "400.00", ""], [`${b.code} ${b.name}`, "", "150.00"], [`${recv.code} ${recv.name}`, "999", ""], ["Mystery account", "5", ""]]);
    const preview = await imports.preview(companyId, { kind: "accounts", asAt: AS_AT, csv: file });
    expect(preview.counts).toEqual({ ready: 2, create: 0, skip: 1, error: 1 });
    expect(preview.total).toMatchObject({ debit: "400.00", credit: "150.00" });

    const key = randomUUID();
    const done = await imports.commit(companyId, user, { kind: "accounts", asAt: AS_AT, csv: file, key }, meta);
    expect(done).toMatchObject({ booked: 2, skipped: 1, created: true });
    const again = await imports.commit(companyId, user, { kind: "accounts", asAt: AS_AT, csv: file, key }, meta);
    expect(again.created).toBe(false);
    expect(await prisma.finJournalEntry.count({ where: { companyId, type: "OPENING" } })).toBe(1);
  });

  it("turns a spreadsheet with title rows into clean CSV for the contacts importer", async () => {
    const r = await imports.toCsvText({ csv: csv([["My Company"], ["Customer List"], ["Customer", "Phone", "Email"], ["Kofi", "024", "k@x.com"]]) });
    expect(r.rows).toBe(1);
    expect(r.csv.replace(/^﻿/, "").split(/\r?\n/)[0]).toBe("Customer,Phone,Email");
  });
});

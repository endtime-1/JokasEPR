import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinExpensesService } from "./fin-expenses.service";
import { FinInvoicesService } from "./fin-invoices.service";
import { InboxEvent, readInboxEvents } from "./fin-inbox-source";
import { FinLedgerService, dayString } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, pesewasToNumber } from "./fin-money";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";

export type AcceptInput = {
  action: "RECEIPT" | "INCOME" | "PAY_BILL" | "EXPENSE" | "BILL" | "INVOICE";
  paymentAccountId?: string;
  accountId?: string;
  contactId?: string;
  invoiceId?: string;
  billId?: string;
};

const ACTIONS: Record<InboxEvent["kind"], AcceptInput["action"][]> = {
  CUSTOMER_PAYMENT: ["RECEIPT", "INCOME"],
  SUPPLIER_PAYMENT: ["PAY_BILL", "EXPENSE"],
  SUPPLIER_BILL: ["BILL"],
  EXPENSE: ["EXPENSE"],
  SALE: ["INCOME", "INVOICE"]
};
const METHODS = ["CASH", "BANK_TRANSFER", "MOBILE_MONEY", "CHEQUE"] as const;
type Item = NonNullable<Awaited<ReturnType<PrismaService["finInboxItem"]["findUnique"]>>>;

/**
 * The accountant's approval inbox. Other modules are only read. An item goes into the books once, through the same
 * finance services a person would use, and only when the accountant accepts it.
 */
@Injectable()
export class FinInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService,
    private readonly ledger: FinLedgerService,
    private readonly contacts: FinContactsService,
    private readonly receipts: FinCustomerPaymentsService,
    private readonly supplierPayments: FinSupplierPaymentsService,
    private readonly expenses: FinExpensesService,
    private readonly bills: FinBillsService,
    private readonly invoices: FinInvoicesService
  ) {}

  /** Looks for new events and files each under the books of its branch. Safe to run as often as wanted. */
  async sync(bookId: string) {
    const book = await this.prisma.finBook.findUnique({ where: { id: bookId } });
    const owner = book?.companyId ?? bookId;
    const books = await this.prisma.finBook.findMany({ where: { companyId: owner }, select: { id: true } });
    const ids = books.length ? books.map((b) => b.id) : [owner];
    const settings = await this.prisma.finSettings.findMany({ where: { companyId: { in: ids } }, select: { companyId: true, goLiveDate: true } });
    const goLive = new Map(settings.filter((s) => s.goLiveDate).map((s) => [s.companyId, s.goLiveDate as Date]));
    if (goLive.size === 0) return { added: 0, cancelled: 0, needsGoLive: true };
    const since = new Date(Math.min(...[...goLive.values()].map((d) => d.getTime())));

    const links = await this.prisma.finBookBranch.findMany({ where: { companyId: owner } });
    const bookOf = new Map(links.map((l) => [l.branchId, l.bookId]));
    const events = await readInboxEvents(this.prisma, owner, since);
    const rows = events.flatMap((e) => {
      const target = (e.branchId ? bookOf.get(e.branchId) : undefined) ?? owner;
      const from = goLive.get(target);
      if (!from || e.eventDate.getTime() < from.getTime() || Number(e.amount) <= 0) return [];
      return [{ ownerCompanyId: owner, companyId: target, kind: e.kind, source: e.source, sourceId: e.sourceId, sourceRef: e.sourceRef.slice(0, 80), eventDate: e.eventDate, partyName: e.partyName.slice(0, 160), amount: pesewasToDecimal(Math.round(Number(e.amount) * 100)), method: e.method, detail: e.detail?.slice(0, 300) ?? null }];
    });
    const added = rows.length ? (await this.prisma.finInboxItem.createMany({ data: rows, skipDuplicates: true })).count : 0;

    // A record that has since been cancelled or removed at its source is withdrawn, or flagged if already accepted.
    const present = new Set(events.map((e) => `${e.source}:${e.sourceId}`));
    const open = await this.prisma.finInboxItem.findMany({ where: { ownerCompanyId: owner, status: { in: ["PENDING", "ACCEPTED"] }, eventDate: { gte: since }, sourceGone: false }, select: { id: true, source: true, sourceId: true, status: true } });
    const gone = open.filter((i) => !present.has(`${i.source}:${i.sourceId}`));
    if (gone.length) {
      await this.prisma.finInboxItem.updateMany({ where: { id: { in: gone.filter((g) => g.status === "PENDING").map((g) => g.id) }, status: "PENDING" }, data: { status: "CANCELLED", sourceGone: true, note: "Cancelled or removed where it was recorded." } });
      await this.prisma.finInboxItem.updateMany({ where: { id: { in: gone.filter((g) => g.status === "ACCEPTED").map((g) => g.id) } }, data: { sourceGone: true } });
    }
    return { added, cancelled: gone.length, needsGoLive: false };
  }

  async list(companyId: string, status: string) {
    const where = status === "ALL" ? { companyId } : status === "ATTENTION" ? { companyId, OR: [{ sourceGone: true, status: "ACCEPTED" }, { status: "WORKING" }] } : { companyId, status };
    const items = await this.prisma.finInboxItem.findMany({ where, orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }], take: 500 });
    // Two entries of the same kind, amount and day may be one payment typed in twice.
    const key = (i: Item) => `${i.kind === "SALE" ? "CUSTOMER_PAYMENT" : i.kind === "SUPPLIER_PAYMENT" ? "EXPENSE" : i.kind}|${dayString(i.eventDate)}|${decimalToPesewas(i.amount)}`;
    const same = await this.prisma.finInboxItem.findMany({ where: { companyId, status: { in: ["PENDING", "ACCEPTED"] }, eventDate: { in: items.map((i) => i.eventDate) } } });
    const counts = new Map<string, number>();
    for (const i of same) counts.set(key(i), (counts.get(key(i)) ?? 0) + 1);
    const pending = await this.prisma.finInboxItem.count({ where: { companyId, status: "PENDING" } });
    return {
      pending,
      items: items.map((i) => ({ id: i.id, kind: i.kind, source: i.source, sourceRef: i.sourceRef, eventDate: dayString(i.eventDate), partyName: i.partyName, amount: pesewasToNumber(decimalToPesewas(i.amount)), method: i.method, detail: i.detail, status: i.status, sourceGone: i.sourceGone, note: i.note, possibleDuplicate: i.status === "PENDING" && (counts.get(key(i)) ?? 0) > 1 }))
    };
  }

  private async load(companyId: string, id: string) {
    const item = await this.prisma.finInboxItem.findFirst({ where: { id, companyId } });
    if (!item) throw new NotFoundException("That item is not in this company's inbox.");
    return item;
  }

  /** Takes the item so nobody else can, runs the finance action, and gives the item back if the action is refused. */
  async accept(companyId: string, userId: string, id: string, input: AcceptInput, meta: RequestMeta) {
    const item = await this.load(companyId, id);
    if (!ACTIONS[item.kind as InboxEvent["kind"]]?.includes(input.action)) throw new BadRequestException("That choice does not fit this kind of item.");
    const claimed = await this.prisma.finInboxItem.updateMany({ where: { id, companyId, status: "PENDING" }, data: { status: "WORKING", decidedById: userId, decidedAt: new Date() } });
    if (claimed.count !== 1) throw new BadRequestException("This item has already been dealt with.");
    let result: { type: string; id: string };
    try {
      result = await this.book(companyId, userId, item, input, meta);
    } catch (err) {
      await this.prisma.finInboxItem.update({ where: { id }, data: { status: "PENDING", decidedById: null, decidedAt: null } });
      throw err;
    }
    await this.prisma.finInboxItem.update({ where: { id }, data: { status: "ACCEPTED", resultType: result.type, resultId: result.id } });
    await this.audit.write({ companyId, userId, area: "accounting", action: "ACCEPT", entityType: "FinInboxItem", entityId: id, summary: `Accepted ${item.sourceRef} (${pesewasToDecimal(decimalToPesewas(item.amount))}) as ${result.type.toLowerCase()}`, ...meta });
    return { status: "ACCEPTED", ...result };
  }

  private async book(companyId: string, userId: string, item: Item, input: AcceptInput, meta: RequestMeta): Promise<{ type: string; id: string }> {
    const amount = pesewasToDecimal(decimalToPesewas(item.amount));
    const date = dayString(item.eventDate);
    const method = (METHODS as readonly string[]).includes(item.method ?? "") ? (item.method as (typeof METHODS)[number]) : "CASH";
    const label = `${item.partyName}: ${item.sourceRef}`;
    const money = async () => {
      const pa = input.paymentAccountId ? await this.prisma.finPaymentAccount.findFirst({ where: { id: input.paymentAccountId, companyId, isActive: true } }) : null;
      if (!pa) throw new BadRequestException("Choose the cash, bank or mobile money account.");
      return pa;
    };

    if (input.action === "RECEIPT") {
      const pa = await money();
      const contactId = input.contactId ?? (await this.contactFor(companyId, userId, item.partyName, "customer", meta));
      const invoice = input.invoiceId ? await this.prisma.finInvoice.findFirst({ where: { id: input.invoiceId, companyId } }) : null;
      if (input.invoiceId && !invoice) throw new BadRequestException("That invoice does not exist.");
      const applied = invoice ? Math.min(decimalToPesewas(invoice.balanceDue), decimalToPesewas(item.amount)) : 0;
      const receipt = await this.receipts.recordReceipt(companyId, userId, { contactId: invoice?.contactId ?? contactId, receiptDate: date, method, paymentAccountId: pa.id, amount, reference: item.sourceRef, allocations: invoice && applied > 0 ? [{ invoiceId: invoice.id, amount: pesewasToDecimal(applied) }] : [] }, meta);
      return { type: "RECEIPT", id: (receipt as { id: string }).id };
    }
    if (input.action === "INCOME") {
      const pa = await money();
      await this.refuseIfInvoiced(companyId, item);
      const account = input.accountId ? await this.prisma.finAccount.findFirst({ where: { id: input.accountId, companyId, type: "REVENUE", isActive: true, isPostable: true } }) : null;
      if (!account) throw new BadRequestException("Choose the income account.");
      const entry = await this.ledger.post({ companyId, userId, entryDate: item.eventDate, description: `Sale received, ${label}`, sourceModule: "FIN_INBOX", sourceId: item.id, lines: [{ accountId: pa.ledgerAccountId, debit: amount }, { accountId: account.id, credit: amount }], meta });
      return { type: "JOURNAL", id: entry.id };
    }
    if (input.action === "PAY_BILL") {
      const pa = await money();
      const bill = input.billId ? await this.prisma.finBill.findFirst({ where: { id: input.billId, companyId } }) : null;
      if (!bill) throw new BadRequestException("Choose the bill this paid.");
      if (decimalToPesewas(item.amount) > decimalToPesewas(bill.balanceDue)) throw new BadRequestException("The payment is more than that bill still owes. Choose another bill, or record it as an expense.");
      const payment = await this.supplierPayments.pay(companyId, userId, { contactId: bill.contactId, paymentDate: date, method, paidFromAccountId: pa.ledgerAccountId, reference: item.sourceRef, allocations: [{ billId: bill.id, amount }] }, meta);
      return { type: "PAYMENT", id: (payment as { id: string }).id };
    }
    if (input.action === "EXPENSE") {
      const pa = await money();
      if (!input.accountId) throw new BadRequestException("Choose the expense account.");
      const expense = await this.expenses.create(companyId, userId, { payeeName: item.partyName, expenseDate: date, accountId: input.accountId, description: (item.detail || label).slice(0, 300), amount, paidFromAccountId: pa.ledgerAccountId, method }, meta);
      return { type: "EXPENSE", id: (expense as { id: string }).id };
    }
    if (input.action === "INVOICE") {
      const customerId = input.contactId ?? (await this.contactFor(companyId, userId, item.partyName, "customer", meta));
      const invoice = await this.invoices.createDraft(companyId, userId, { contactId: customerId, issueDate: date, lines: [{ description: (item.detail || label).slice(0, 300), quantity: 1, unitPrice: amount, accountId: input.accountId || undefined }] }, meta, { externalRef: `INBOX:${item.id}`, sourceLabel: label.slice(0, 80), sourceTotal: amount });
      return { type: "INVOICE", id: invoice.id };
    }
    const contactId = input.contactId ?? (await this.contactFor(companyId, userId, item.partyName, "supplier", meta));
    const bill = await this.bills.createDraft(companyId, userId, { contactId, billDate: date, supplierRef: item.sourceRef, notes: item.detail ?? undefined, lines: [{ description: `Supplier invoice ${item.sourceRef}`, quantity: 1, unitCost: amount, accountId: input.accountId || undefined }] }, meta);
    return { type: "BILL", id: bill.id };
  }

  /** A payment for a sale that is already a finance invoice must pay that invoice, or the sale is counted twice. */
  private async refuseIfInvoiced(companyId: string, item: Item) {
    if (item.source !== "SALES_PAYMENT") return;
    const payment = await this.prisma.payment.findFirst({ where: { id: item.sourceId }, select: { invoice: { select: { salesOrderId: true } } } });
    const orderId = payment?.invoice?.salesOrderId;
    if (!orderId) return;
    const invoice = await this.prisma.finInvoice.findFirst({ where: { companyId, externalRef: `SO:${orderId}`, status: { not: "VOID" } }, select: { number: true } });
    if (invoice) throw new BadRequestException(`This sale is already ${invoice.number ? `invoice ${invoice.number}` : "a draft invoice"} in finance. Receive the payment against that invoice instead, so the sale is not counted twice.`);
  }

  private async contactFor(companyId: string, userId: string, name: string, kind: "customer" | "supplier", meta: RequestMeta) {
    const found = await this.prisma.finContact.findFirst({ where: { companyId, name, ...(kind === "customer" ? { isCustomer: true } : { isSupplier: true }) }, select: { id: true } });
    if (found) return found.id;
    const made = await this.contacts.create(companyId, userId, { name, isCustomer: kind === "customer", isSupplier: kind === "supplier" }, meta);
    return made.id;
  }

  /** "Do not take this" (reason kept), or "I already entered this by hand". Neither posts anything. */
  async dismiss(companyId: string, userId: string, id: string, status: "REJECTED" | "LINKED", note: string, meta: RequestMeta) {
    const item = await this.load(companyId, id);
    const done = await this.prisma.finInboxItem.updateMany({ where: { id, companyId, status: "PENDING" }, data: { status, note, decidedById: userId, decidedAt: new Date() } });
    if (done.count !== 1) throw new BadRequestException("This item has already been dealt with.");
    await this.audit.write({ companyId, userId, area: "accounting", action: status === "LINKED" ? "LINK" : "REJECT", entityType: "FinInboxItem", entityId: id, summary: `${status === "LINKED" ? "Marked as already recorded" : "Rejected"}: ${item.sourceRef}: ${note}`.slice(0, 500), ...meta });
    return { status };
  }

  /** Puts a rejected or already-recorded item back to pending. */
  async reopen(companyId: string, userId: string, id: string, meta: RequestMeta) {
    const item = await this.load(companyId, id);
    const done = await this.prisma.finInboxItem.updateMany({ where: { id, companyId, status: { in: ["REJECTED", "LINKED"] } }, data: { status: "PENDING", note: null, decidedById: null, decidedAt: null } });
    if (done.count !== 1) throw new BadRequestException("Only a rejected or already-recorded item can be brought back.");
    await this.audit.write({ companyId, userId, area: "accounting", action: "REOPEN", entityType: "FinInboxItem", entityId: id, summary: `Brought back ${item.sourceRef}`, ...meta });
    return { status: "PENDING" };
  }

  /** The item belongs to another company's books (for example it had no branch). */
  async move(companyId: string, userId: string, id: string, toBookId: string, meta: RequestMeta) {
    const item = await this.load(companyId, id);
    const target = await this.prisma.finBook.findFirst({ where: { id: toBookId, companyId: item.ownerCompanyId }, select: { id: true, name: true } });
    if (!target || target.id === companyId) throw new BadRequestException("Choose another company.");
    const done = await this.prisma.finInboxItem.updateMany({ where: { id, companyId, status: "PENDING" }, data: { companyId: target.id } });
    if (done.count !== 1) throw new BadRequestException("Only a pending item can be moved.");
    await this.audit.write({ companyId, userId, area: "accounting", action: "MOVE", entityType: "FinInboxItem", entityId: id, summary: `Moved ${item.sourceRef} to ${target.name}`, ...meta });
    return { status: "PENDING" };
  }
}

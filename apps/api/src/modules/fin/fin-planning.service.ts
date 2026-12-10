import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, pesewasToNumber, toPesewas } from "./fin-money";
import { FinNumberingService } from "./fin-numbering.service";

export type OrderLine = { itemId?: string | null; description: string; quantity: string | number; unitCost: string | number };
export type OrderInput = { contactId: string; orderDate: string; expectedDate?: string; notes?: string; lines: OrderLine[] };

/** A year's figure spread over twelve months, in pesewas; December takes what rounding leaves. */
export function spread(annual: number): number[] {
  const each = Math.floor(annual / 12);
  return Array.from({ length: 12 }, (_, i) => (i === 11 ? annual - each * 11 : each));
}

/** Budgets (planned against actual) and purchase orders. Neither writes to the ledger; a billed order becomes a draft bill. */
@Injectable()
export class FinPlanningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService,
    private readonly numbering: FinNumberingService,
    private readonly bills: FinBillsService
  ) {}

  // ─── budgets ──────────────────────────────────────────────────────────────

  /** Every income and expense account with its yearly budget, and actual against budget up to the chosen month. */
  async budget(companyId: string, year: number, upToMonth: number) {
    if (!(year >= 2000 && year <= 2100) || !(upToMonth >= 1 && upToMonth <= 12)) throw new BadRequestException("Choose a year and month.");
    const [accounts, budgets, actuals] = await Promise.all([
      this.prisma.finAccount.findMany({ where: { companyId, type: { in: ["REVENUE", "EXPENSE"] }, isPostable: true }, select: { id: true, code: true, name: true, type: true, isActive: true }, orderBy: { code: "asc" } }),
      this.prisma.finBudget.findMany({ where: { companyId, year } }),
      this.prisma.finJournalLine.groupBy({
        by: ["accountId"],
        where: { journalEntry: { companyId, status: { in: ["POSTED", "REVERSED"] }, type: { not: "CLOSING" }, entryDate: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year, upToMonth, 1)) } } },
        _sum: { debit: true, credit: true }
      })
    ]);
    const plan = new Map(budgets.map((b) => [b.accountId, b.months as unknown as number[]]));
    const actual = new Map(actuals.map((a) => [a.accountId, decimalToPesewas(a._sum.debit) - decimalToPesewas(a._sum.credit)]));
    const rows = accounts
      .filter((a) => a.isActive || plan.has(a.id) || actual.has(a.id))
      .map((a) => {
        const months = plan.get(a.id) ?? [];
        const annual = months.reduce((n, v) => n + v, 0);
        const toDate = months.slice(0, upToMonth).reduce((n, v) => n + v, 0);
        const done = (actual.get(a.id) ?? 0) * (a.type === "REVENUE" ? -1 : 1);
        // Good news is positive: more income than planned, or less spent than planned.
        const better = a.type === "REVENUE" ? done - toDate : toDate - done;
        return { accountId: a.id, code: a.code, name: a.name, type: a.type, annual: pesewasToNumber(annual), budgetToDate: pesewasToNumber(toDate), actual: pesewasToNumber(done), difference: pesewasToNumber(better), usedPct: toDate > 0 ? Math.round((done / toDate) * 100) : null };
      });
    return { year, upToMonth, rows };
  }

  /** Sets a yearly figure for an account (spread evenly). Zero removes it. */
  async setBudget(companyId: string, userId: string, dto: { year: number; accountId: string; annual: string | number }, meta: RequestMeta) {
    const account = await this.prisma.finAccount.findFirst({ where: { id: dto.accountId, companyId, type: { in: ["REVENUE", "EXPENSE"] }, isPostable: true } });
    if (!account) throw new BadRequestException("Budgets are set on income and expense accounts.");
    const annual = toPesewas(dto.annual, "The budget");
    if (annual < 0) throw new BadRequestException("A budget cannot be negative.");
    const key = { companyId_year_accountId: { companyId, year: dto.year, accountId: account.id } };
    if (annual === 0) await this.prisma.finBudget.deleteMany({ where: { companyId, year: dto.year, accountId: account.id } });
    else await this.prisma.finBudget.upsert({ where: key, update: { months: spread(annual), updatedById: userId }, create: { companyId, year: dto.year, accountId: account.id, months: spread(annual), updatedById: userId } });
    await this.audit.write({ companyId, userId, area: "accounting", action: "UPDATE", entityType: "FinBudget", entityId: account.id, summary: `Budget ${dto.year} for ${account.name}: ${pesewasToDecimal(annual)}`, ...meta });
    return { saved: true };
  }

  // ─── purchase orders ──────────────────────────────────────────────────────

  async orders(companyId: string) {
    const rows = await this.prisma.finPurchaseOrder.findMany({ where: { companyId }, orderBy: [{ orderDate: "desc" }, { createdAt: "desc" }], take: 300 });
    const contacts = await this.prisma.finContact.findMany({ where: { companyId, id: { in: rows.map((r) => r.contactId) } }, select: { id: true, name: true } });
    const nameOf = new Map(contacts.map((c) => [c.id, c.name]));
    return rows.map((r) => ({ id: r.id, number: r.number, supplier: nameOf.get(r.contactId) ?? "", orderDate: dayString(r.orderDate), expectedDate: r.expectedDate ? dayString(r.expectedDate) : null, total: pesewasToNumber(decimalToPesewas(r.total)), status: r.status, billId: r.billId, notes: r.notes, createdById: r.createdById, lines: r.lines as unknown as OrderLine[] }));
  }

  async createOrder(companyId: string, userId: string, dto: OrderInput, meta: RequestMeta) {
    const supplier = await this.prisma.finContact.findFirst({ where: { id: dto.contactId, companyId, isSupplier: true } });
    if (!supplier) throw new BadRequestException("Choose a supplier.");
    if (!dto.lines?.length) throw new BadRequestException("Add at least one line.");
    let total = 0;
    const lines = dto.lines.map((l, i) => {
      const quantity = Number(l.quantity);
      const unit = toPesewas(l.unitCost, `Line ${i + 1} price`);
      if (!(quantity > 0) || unit < 0 || !l.description?.trim()) throw new BadRequestException(`Line ${i + 1}: give a description, a quantity and a price.`);
      total += Math.round(quantity * unit);
      return { itemId: l.itemId || null, description: l.description.trim().slice(0, 300), quantity: String(l.quantity), unitCost: pesewasToDecimal(unit) };
    });
    if (total <= 0) throw new BadRequestException("The order total must be above zero.");
    const order = await this.prisma.$transaction(async (tx) => {
      const date = parseDay(dto.orderDate);
      const number = await this.numbering.next(companyId, "PURCHASE_ORDER", tx, date);
      return tx.finPurchaseOrder.create({ data: { companyId, number, contactId: supplier.id, orderDate: date, expectedDate: dto.expectedDate ? parseDay(dto.expectedDate) : null, lines: lines as unknown as Prisma.InputJsonValue, total: pesewasToDecimal(total), notes: dto.notes?.trim() || null, createdById: userId } });
    });
    await this.audit.write({ companyId, userId, area: "purchases", action: "CREATE", entityType: "FinPurchaseOrder", entityId: order.id, summary: `Purchase order ${order.number} to ${supplier.name}: ${pesewasToDecimal(total)}`, ...meta });
    return { id: order.id, number: order.number };
  }

  private async order(companyId: string, id: string) {
    const o = await this.prisma.finPurchaseOrder.findFirst({ where: { id, companyId } });
    if (!o) throw new NotFoundException("Purchase order not found.");
    return o;
  }

  private async move(companyId: string, userId: string, id: string, from: string[], data: Prisma.FinPurchaseOrderUpdateManyMutationInput, action: string, meta: RequestMeta) {
    const o = await this.order(companyId, id);
    const done = await this.prisma.finPurchaseOrder.updateMany({ where: { id, companyId, status: { in: from } }, data });
    if (done.count !== 1) throw new BadRequestException(`That cannot be done while the order is ${o.status.toLowerCase()}.`);
    await this.audit.write({ companyId, userId, area: "purchases", action, entityType: "FinPurchaseOrder", entityId: id, summary: `${action} purchase order ${o.number}`, ...meta });
  }

  async approve(companyId: string, userId: string, id: string, meta: RequestMeta, ownAllowed = false) {
    const o = await this.order(companyId, id);
    if (o.createdById === userId && !ownAllowed) throw new ForbiddenException("A purchase order must be approved by someone else, not the person who raised it.");
    await this.move(companyId, userId, id, ["DRAFT"], { status: "APPROVED", approvedById: userId }, "APPROVE", meta);
    return { status: "APPROVED" };
  }

  async cancel(companyId: string, userId: string, id: string, meta: RequestMeta) {
    await this.move(companyId, userId, id, ["DRAFT", "APPROVED"], { status: "CANCELLED" }, "VOID", meta);
    return { status: "CANCELLED" };
  }

  /** The goods and the invoice arrived: an approved order becomes a draft bill, to be checked and posted. */
  async toBill(companyId: string, userId: string, id: string, dto: { billDate: string; supplierRef?: string }, meta: RequestMeta) {
    const o = await this.order(companyId, id);
    await this.move(companyId, userId, id, ["APPROVED"], { status: "BILLED" }, "POST", meta);
    try {
      const lines = (o.lines as unknown as OrderLine[]).map((l) => ({ description: l.description, quantity: l.quantity, unitCost: l.unitCost, itemId: l.itemId ?? undefined }));
      const bill = await this.bills.createDraft(companyId, userId, { contactId: o.contactId, billDate: dto.billDate, supplierRef: dto.supplierRef, notes: `From purchase order ${o.number}`, lines }, meta, { externalRef: `PO:${o.id}` });
      await this.prisma.finPurchaseOrder.update({ where: { id }, data: { billId: bill.id } });
      return { billId: bill.id };
    } catch (err) {
      await this.prisma.finPurchaseOrder.update({ where: { id }, data: { status: "APPROVED" } });
      throw err;
    }
  }
}

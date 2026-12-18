import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { BillLineDto, BillQueryDto, CreateBillDto, UpdateBillDto } from "./dto/fin-purchases.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { baseCurrencyOf, resolveRate } from "./fin-currency.service";
import { openBalanceInBase, rateText, toBase } from "./fin-fx-math";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { assertCostCentre } from "./fin-cost-centres.service";
import { FinNumberingService } from "./fin-numbering.service";
import { isControlRole } from "./fin-control-roles";
import { DocTotals, LineMoney, addDays, computeLine, parsePercent, parseQuantity, sumLines } from "./fin-sales-math";
import { formatPercent, formatQuantity } from "./fin-sales-lines";
import { FinStockService } from "./fin-stock.service";
import { qtyToMilli } from "./fin-stock-math";
import { FinTaxService } from "./fin-tax.service";

/** Opening supplier balances are bills marked by their externalRef ("OPENING:<contact id>"), one per supplier. */
export const OPENING_BILL_PREFIX = "OPENING:";
export function isOpeningBillRef(ref: string | null | undefined): boolean {
  return !!ref && ref.startsWith(OPENING_BILL_PREFIX);
}

export type BillDisplayStatus = "DRAFT" | "OPEN" | "PARTIALLY_PAID" | "PAID" | "OVERDUE" | "VOID";

export function billDisplayStatus(b: { status: string; paymentStatus: string; dueDate: Date }, today: Date = parseDay(new Date())): BillDisplayStatus {
  if (b.status === "DRAFT") return "DRAFT";
  if (b.status === "VOID") return "VOID";
  if (b.paymentStatus === "PAID") return "PAID";
  if (b.dueDate.getTime() < today.getTime()) return "OVERDUE";
  return b.paymentStatus === "PARTIAL" ? "PARTIALLY_PAID" : "OPEN";
}

const money = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? "0.00" : pesewasToDecimal(decimalToPesewas(d)));

type PreparedBillLine = {
  lineNo: number;
  itemId: string | null;
  description: string;
  quantity: string;
  unitCost: string;
  discountPercent: string;
  discountAmount: string;
  taxCodeId: string | null;
  taxRatePercent: string;
  taxRecoverable: boolean;
  accountId: string | null;
  lineNet: string;
  lineTax: string;
  lineTotal: string;
  money: LineMoney;
};

/** Supplier bills: what a supplier invoiced us. Posting puts the cost (or stock) in the books and the debt in Payables. */
@Injectable()
export class FinBillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService,
    private readonly numbering: FinNumberingService,
    private readonly ledger: FinLedgerService,
    private readonly tax: FinTaxService,
    private readonly stock: FinStockService
  ) {}

  // ─── reading ────────────────────────────────────────────────────────────────

  async list(companyId: string, q: BillQueryDto) {
    const take = Math.min(Math.max(1, q.take ?? 50), 200);
    const page = Math.max(1, q.page ?? 1);
    const today = parseDay(new Date());
    const search = q.search?.trim();
    const unpaid = { in: ["UNPAID", "PARTIAL"] as ("UNPAID" | "PARTIAL")[] };
    const statusWhere: Prisma.FinBillWhereInput =
      q.status === "draft" ? { status: "DRAFT" }
      : q.status === "void" ? { status: "VOID" }
      : q.status === "open" ? { status: "POSTED", paymentStatus: unpaid }
      : q.status === "partial" ? { status: "POSTED", paymentStatus: "PARTIAL" }
      : q.status === "paid" ? { status: "POSTED", paymentStatus: "PAID" }
      : q.status === "overdue" ? { status: "POSTED", paymentStatus: unpaid, dueDate: { lt: today } }
      : {};
    const where: Prisma.FinBillWhereInput = {
      companyId,
      ...statusWhere,
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.from || q.to ? { billDate: { ...(q.from ? { gte: parseDay(q.from) } : {}), ...(q.to ? { lte: parseDay(q.to) } : {}) } } : {}),
      ...(search ? { OR: [{ number: { contains: search } }, { supplierRef: { contains: search } }, { contact: { name: { contains: search } } }] } : {})
    };
    // Totals are in the base currency; foreign-currency bills are totalled separately in their own currency (never added to cedis).
    const base = await baseCurrencyOf(this.prisma, companyId);
    const posted: Prisma.FinBillWhereInput = { ...where, status: "POSTED", currency: base };
    const postedForeign: Prisma.FinBillWhereInput = { ...where, status: "POSTED", currency: { not: base } };
    const [rows, total, sums, overdue, foreign] = await Promise.all([
      this.prisma.finBill.findMany({ where, include: { contact: { select: { id: true, code: true, name: true } } }, orderBy: [{ billDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * take, take }),
      this.prisma.finBill.count({ where }),
      this.prisma.finBill.aggregate({ where: posted, _sum: { total: true, paidAmount: true, debitedAmount: true, balanceDue: true } }),
      this.prisma.finBill.aggregate({ where: { ...posted, paymentStatus: unpaid, dueDate: { lt: today } }, _sum: { balanceDue: true } }),
      this.prisma.finBill.groupBy({ by: ["currency"], where: postedForeign, _sum: { total: true, balanceDue: true } })
    ]);
    return {
      rows: rows.map((r) => ({ ...presentBill(r), contact: r.contact })),
      total,
      page,
      take,
      totals: { billed: money(sums._sum.total), paid: money(sums._sum.paidAmount), debited: money(sums._sum.debitedAmount), outstanding: money(sums._sum.balanceDue), overdue: money(overdue._sum.balanceDue), baseCurrency: base, foreign: foreign.map((g) => ({ currency: g.currency, billed: money(g._sum.total), outstanding: money(g._sum.balanceDue) })) }
    };
  }

  async get(companyId: string, id: string, db: FinDb | PrismaService = this.prisma) {
    const bill = await db.finBill.findFirst({
      where: { id, companyId },
      include: {
        contact: true,
        lines: { orderBy: { lineNo: "asc" } },
        allocations: { include: { payment: { select: { id: true, number: true, paymentDate: true, status: true, method: true } } } }
      }
    });
    if (!bill) throw new NotFoundException("Bill not found.");
    // The same supplier invoice number entered twice is usually a double entry: warn, never block.
    let duplicateOf: { id: string; number: string | null } | null = null;
    if (bill.supplierRef) {
      const dup = await db.finBill.findFirst({ where: { companyId, contactId: bill.contactId, supplierRef: bill.supplierRef, id: { not: id }, status: { not: "VOID" } }, select: { id: true, number: true } });
      duplicateOf = dup ?? null;
    }
    return { ...presentBill(bill), contact: bill.contact, lines: bill.lines.map(presentBillLine), allocations: bill.allocations, duplicateOf };
  }

  /** What we owe each supplier, by how late it is (counted from the due date). Uses today's date. */
  async aged(companyId: string) {
    const today = parseDay(new Date());
    const open = await this.prisma.finBill.findMany({ where: { companyId, status: "POSTED", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, include: { contact: { select: { id: true, code: true, name: true } } }, orderBy: { dueDate: "asc" } });
    const buckets = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
    type B = (typeof buckets)[number];
    const rows = new Map<string, { contact: { id: string; code: string; name: string }; total: number } & Record<B, number>>();
    const totals: Record<B | "total", number> = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 };
    for (const b of open) {
      const owed = openBalanceInBase({ total: decimalToPesewas(b.total), baseTotal: decimalToPesewas(b.baseTotal), balanceDue: decimalToPesewas(b.balanceDue) });
      if (owed <= 0) continue;
      const late = Math.floor((today.getTime() - b.dueDate.getTime()) / 86_400_000);
      const k: B = late <= 0 ? "current" : late <= 30 ? "d1_30" : late <= 60 ? "d31_60" : late <= 90 ? "d61_90" : "d90_plus";
      const row = rows.get(b.contactId) ?? { contact: b.contact, total: 0, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
      row[k] += owed;
      row.total += owed;
      rows.set(b.contactId, row);
      totals[k] += owed;
      totals.total += owed;
    }
    const fmt = (r: Record<string, unknown>) => Object.fromEntries([...buckets, "total"].map((k) => [k, pesewasToDecimal(r[k] as number)]));
    return { asAt: dayString(today), rows: [...rows.values()].sort((a, b) => b.total - a.total).map((r) => ({ contact: r.contact, ...fmt(r) })), totals: fmt(totals) };
  }

  // ─── drafts ─────────────────────────────────────────────────────────────────

  async createDraft(companyId: string, userId: string, dto: CreateBillDto, meta: RequestMeta, extra: { externalRef?: string; recurringId?: string; recurringRunDate?: Date } = {}, db?: FinDb): Promise<Awaited<ReturnType<FinBillsService["get"]>>> {
    if (!db) return this.prisma.$transaction((tx) => this.createDraft(companyId, userId, dto, meta, extra, tx));
    const contact = await this.requireSupplier(db, companyId, dto.contactId);
    const billDate = parseDay(dto.billDate);
    const dueDate = dto.dueDate ? parseDay(dto.dueDate) : addDays(billDate, contact.paymentTermsDays);
    // An opening balance is dated on the balance date, but what it carries can already be overdue: its due date may be earlier.
    if (dueDate.getTime() < billDate.getTime() && !isOpeningBillRef(extra.externalRef)) throw new BadRequestException("The due date cannot be before the bill date.");
    const { lines, totals } = await this.prepareLines(db, companyId, dto.lines, billDate);
    const fx = await resolveRate(db, companyId, dto.currency, billDate, dto.exchangeRate);
    const created = await db.finBill.create({
      data: {
        companyId,
        contactId: contact.id,
        supplierRef: dto.supplierRef?.trim() || null,
        billDate,
        dueDate,
        currency: fx.currency,
        exchangeRate: fx.rate,
        subtotal: pesewasToDecimal(totals.subtotal),
        discountTotal: pesewasToDecimal(totals.discountTotal),
        taxTotal: pesewasToDecimal(totals.taxTotal),
        total: pesewasToDecimal(totals.total),
        balanceDue: pesewasToDecimal(totals.total),
        costCentreId: await assertCostCentre(db, companyId, dto.costCentreId),
        notes: dto.notes?.trim() || null,
        externalRef: extra.externalRef ?? null,
        recurringId: extra.recurringId ?? null,
        recurringRunDate: extra.recurringRunDate ?? null,
        createdById: userId,
        lines: { create: lines.map(rowOf) }
      },
      select: { id: true }
    });
    await this.audit.write({ companyId, userId, area: "purchases", action: "CREATE_DRAFT", entityType: "FinBill", entityId: created.id, summary: `Created a draft bill from ${contact.name}`, after: { total: pesewasToDecimal(totals.total), lines: lines.length }, ...meta }, db);
    return this.get(companyId, created.id, db);
  }

  async updateDraft(companyId: string, userId: string, id: string, dto: UpdateBillDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const bill = await this.requireDraft(tx, companyId, id);
      if (isOpeningBillRef(bill.externalRef)) throw new BadRequestException("An opening balance is changed from the Opening Balances screen.");
      const contactId = dto.contactId ?? bill.contactId;
      const contact = await this.requireSupplier(tx, companyId, contactId);
      const billDate = dto.billDate ? parseDay(dto.billDate) : bill.billDate;
      const dueDate = dto.dueDate ? parseDay(dto.dueDate) : dto.billDate || dto.contactId ? addDays(billDate, contact.paymentTermsDays) : bill.dueDate;
      if (dueDate.getTime() < billDate.getTime()) throw new BadRequestException("The due date cannot be before the bill date.");
      const data: Prisma.FinBillUncheckedUpdateInput = { contactId, billDate, dueDate, updatedById: userId };
      if (dto.supplierRef !== undefined) data.supplierRef = dto.supplierRef?.trim() || null;
      if (dto.costCentreId !== undefined) data.costCentreId = await assertCostCentre(tx, companyId, dto.costCentreId);
      if (dto.notes !== undefined) data.notes = dto.notes?.trim() || null;
      // Currency and rate: re-worked when either was sent or the date moved; otherwise kept as it was.
      if (dto.currency !== undefined || dto.exchangeRate !== undefined || dto.billDate) {
        const currencyChanged = dto.currency !== undefined && dto.currency.toUpperCase() !== bill.currency;
        const keepRate = dto.exchangeRate === undefined && !dto.billDate && !currencyChanged;
        const fx = await resolveRate(tx, companyId, dto.currency ?? bill.currency, billDate, dto.exchangeRate ?? (keepRate ? bill.exchangeRate.toString() : undefined));
        data.currency = fx.currency;
        data.exchangeRate = fx.rate;
      }
      const stored = dto.lines ? null : await tx.finBillLine.findMany({ where: { billId: id }, orderBy: { lineNo: "asc" } });
      const source: BillLineDto[] = dto.lines ?? stored!.map((l) => ({ description: l.description, quantity: l.quantity.toString(), unitCost: l.unitCost.toString(), discountPercent: l.discountPercent.toString(), taxCodeId: l.taxCodeId, accountId: l.accountId, itemId: l.itemId }));
      const { lines, totals } = await this.prepareLines(tx, companyId, source, billDate);
      await tx.finBillLine.deleteMany({ where: { billId: id } });
      await tx.finBillLine.createMany({ data: lines.map((l) => ({ ...rowOf(l), billId: id })) });
      Object.assign(data, { subtotal: pesewasToDecimal(totals.subtotal), discountTotal: pesewasToDecimal(totals.discountTotal), taxTotal: pesewasToDecimal(totals.taxTotal), total: pesewasToDecimal(totals.total), balanceDue: pesewasToDecimal(totals.total) });
      await tx.finBill.update({ where: { id }, data });
      await this.audit.write({ companyId, userId, area: "purchases", action: "UPDATE_DRAFT", entityType: "FinBill", entityId: id, summary: `Edited a draft bill from ${contact.name}`, after: { total: pesewasToDecimal(totals.total) }, ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }

  async deleteDraft(companyId: string, userId: string, id: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const bill = await this.requireDraft(tx, companyId, id);
      await tx.finBillLine.deleteMany({ where: { billId: id } });
      await tx.finBill.delete({ where: { id } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "DELETE_DRAFT", entityType: "FinBill", entityId: id, summary: `Deleted a draft bill (total ${money(bill.total)})`, ...meta }, tx);
      return { deleted: true };
    });
  }

  // ─── posting ────────────────────────────────────────────────────────────────

  /**
   * Posts the bill: numbers it and writes   Dr expense or stock (cost, plus tax that cannot be claimed back)
   *                                         Dr tax receivable (tax that can be claimed back)      Cr Accounts payable (the total).
   * Goods lines also put the stock in, at that cost, in the same transaction. Either everything happens or nothing does.
   */
  async post(companyId: string, userId: string, id: string, meta: RequestMeta, db?: FinDb): Promise<{ id: string; number: string }> {
    if (!db) return this.prisma.$transaction((tx) => this.post(companyId, userId, id, meta, tx));
    const locked = await db.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status FROM fin_bills WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`);
    if (locked.length === 0) throw new NotFoundException("Bill not found.");
    if (locked[0].status !== "DRAFT") throw new ConflictException("This bill has already been posted.");

    const bill = await db.finBill.findFirstOrThrow({ where: { id, companyId }, include: { lines: { orderBy: { lineNo: "asc" } }, contact: true } });
    if (!bill.contact.isActive) throw new BadRequestException(`${bill.contact.name} is switched off. Switch the supplier on, or choose another.`);
    const total = decimalToPesewas(bill.total);
    if (total <= 0) throw new BadRequestException("The bill total must be above zero before it can be posted.");
    await this.ledger.assertOpenPeriod(companyId, bill.billDate, db);

    // A foreign-currency bill is booked in the base currency at its rate, line by line, so the entry always balances.
    const base = await baseCurrencyOf(db, companyId);
    const isForeign = bill.currency !== base;
    const conv = (n: number) => (isForeign ? toBase(n, bill.exchangeRate.toString()) : n);

    // Work out where each line's cost goes. Stock lines go to the item's inventory account and into stock.
    const itemIds = [...new Set(bill.lines.map((l) => l.itemId).filter((x): x is string => !!x))];
    const items = itemIds.length ? await db.finItem.findMany({ where: { id: { in: itemIds }, companyId } }) : [];
    const itemById = new Map(items.map((i) => [i.id, i]));
    const costs = new Map<string, { line: FinPostLine; cost: number }>();
    const stockLines: { lineId: string; itemId: string; qtyMilli: number; cost: number; description: string }[] = [];
    let claimable = 0;
    for (const l of bill.lines) {
      const net = decimalToPesewas(l.lineNet);
      const tax = decimalToPesewas(l.lineTax);
      const cost = conv(net + (l.taxRecoverable ? 0 : tax));
      if (l.taxRecoverable) claimable += conv(tax);
      if (cost === 0) continue;
      const item = l.itemId ? itemById.get(l.itemId) : undefined;
      if (l.itemId && !item) throw new BadRequestException(`Line ${l.lineNo}: the item no longer exists.`);
      const tracked = !!item && item.trackStock && item.kind === "GOODS";
      let line: FinPostLine;
      if (tracked) line = item.inventoryAccountId ? { accountId: item.inventoryAccountId, description: "Stock bought" } : { role: "inventory", description: "Stock bought" };
      else if (l.accountId) line = { accountId: l.accountId, description: "Purchases" };
      else if (item?.cogsAccountId) line = { accountId: item.cogsAccountId, description: "Purchases" };
      else line = { role: "purchases", description: "Purchases" };
      // Stock bought is an asset, not a cost: only costs carry the cost centre.
      if (!tracked && bill.costCentreId) line = { ...line, costCentreId: bill.costCentreId };
      const key = line.accountId ?? `role:${line.role}`;
      const entry = costs.get(key) ?? { line, cost: 0 };
      entry.cost += cost;
      costs.set(key, entry);
      if (tracked) stockLines.push({ lineId: l.id, itemId: item.id, qtyMilli: qtyToMilli(l.quantity.toString(), `Line ${l.lineNo} quantity`), cost, description: l.description });
    }

    if (claimable > 0 && !isOpeningBillRef(bill.externalRef)) {
      const taxAccount = await db.finAccount.findFirst({ where: { companyId, systemRole: "tax_payable" }, select: { code: true, name: true, isActive: true } });
      if (!taxAccount || !taxAccount.isActive) {
        throw new BadRequestException(`This bill has tax that can be claimed back, which is booked to ${taxAccount ? `${taxAccount.code} ${taxAccount.name}` : "the VAT account"}. That account is switched off. Switch it on in the Chart of Accounts (the business must be registered for VAT), or choose a tax code that is not claimable.`);
      }
    }
    const baseTotal = isForeign ? [...costs.values()].reduce((n, c) => n + c.cost, 0) + claimable : total;
    if (isForeign && baseTotal <= 0) throw new BadRequestException("At this exchange rate the bill is worth nothing in the base currency. Check the rate.");
    const number = await this.numbering.next(companyId, "BILL", db, bill.billDate);
    const isOpening = isOpeningBillRef(bill.externalRef);
    const entryLines: FinPostLine[] = isOpening
      ? [
          { role: "opening_equity", debit: pesewasToDecimal(total), description: `Opening balance ${bill.contact.name}` },
          { role: "payable", credit: pesewasToDecimal(total), description: `${number} ${bill.contact.name}` }
        ]
      : [
          ...[...costs.values()].map((c) => ({ ...c.line, debit: pesewasToDecimal(c.cost) })),
          ...(claimable > 0 ? [{ role: "tax_payable", debit: pesewasToDecimal(claimable), description: "Tax claimed back on purchases" }] : []),
          { role: "payable", credit: pesewasToDecimal(baseTotal), description: `${number} ${bill.contact.name}` }
        ];
    const entry = await this.ledger.post(
      { companyId, userId, entryDate: bill.billDate, description: isOpening ? `Opening balance ${number} - ${bill.contact.name}` : `Bill ${number} - ${bill.contact.name}${isForeign ? ` (${bill.currency} ${pesewasToDecimal(total)} at ${rateText(bill.exchangeRate.toString())})` : ""}`, type: isOpening ? "OPENING" : undefined, sourceModule: "FIN_BILL", sourceId: bill.id, lines: entryLines, meta },
      db
    );
    for (const s of stockLines) {
      const moved = await this.stock.move(db, { companyId, itemId: s.itemId, date: bill.billDate, type: "PURCHASE", quantityMilli: s.qtyMilli, valuePesewas: s.cost, sourceModule: "FIN_BILL_LINE", sourceId: s.lineId, reference: number, notes: s.description, userId });
      if (moved.created) await this.stock.linkJournal(db, moved.id, entry.id);
    }
    await db.finBill.update({ where: { id }, data: { status: "POSTED", number, postedAt: new Date(), journalEntryId: entry.id, baseTotal: pesewasToDecimal(baseTotal), balanceDue: pesewasToDecimal(total), paymentStatus: "UNPAID", updatedById: userId } });
    await this.audit.write({ companyId, userId, area: "purchases", action: "POST", entityType: "FinBill", entityId: id, summary: `Posted ${number} from ${bill.contact.name} for ${pesewasToDecimal(total)}`, after: { number, total: pesewasToDecimal(total), journal: entry.reference }, ...meta }, db);
    return { id, number };
  }

  /** Cancels a posted bill with an exact reversing entry (and takes its stock back out at the same value). Refused once money has touched it. */
  async voidBill(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ status: string; paidAmount: unknown; debitedAmount: unknown }[]>(
        Prisma.sql`SELECT status, paidAmount, debitedAmount FROM fin_bills WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`
      );
      if (locked.length === 0) throw new NotFoundException("Bill not found.");
      const row = locked[0];
      if (row.status === "VOID") throw new BadRequestException("This bill is already void.");
      if (row.status === "DRAFT") throw new BadRequestException("A draft is deleted, not voided.");
      if (decimalToPesewas(row.paidAmount as never) > 0 || decimalToPesewas(row.debitedAmount as never) > 0) {
        throw new BadRequestException("This bill has payments or debit notes against it. Void those first, then void the bill.");
      }
      const bill = await tx.finBill.findFirstOrThrow({ where: { id, companyId }, include: { contact: { select: { name: true } }, lines: true } });
      // Stock first: if some of it has already been sold or used, the bill cannot be voided and nothing has changed yet.
      const moves = await tx.finStockMovement.findMany({ where: { companyId, sourceModule: "FIN_BILL_LINE", sourceId: { in: bill.lines.map((l) => l.id) } } });
      for (const m of moves) {
        await this.stock.move(tx, { companyId, itemId: m.itemId, date: parseDay(new Date()) > bill.billDate ? parseDay(new Date()) : bill.billDate, type: "PURCHASE_RETURN", quantityMilli: -qtyToMilli(m.quantity.toString()), outValuePesewas: decimalToPesewas(m.value), sourceModule: "FIN_BILL_VOID", sourceId: m.sourceId, reference: bill.number ?? undefined, notes: `Bill ${bill.number} voided`, userId });
      }
      if (bill.journalEntryId) {
        const reversal = await this.ledger.reverse(companyId, userId, bill.journalEntryId, `Bill ${bill.number} voided: ${reason}`, meta, tx);
        for (const m of moves) {
          const out = await tx.finStockMovement.findFirst({ where: { companyId, sourceModule: "FIN_BILL_VOID", sourceId: m.sourceId } });
          if (out) await this.stock.linkJournal(tx, out.id, reversal.id);
        }
      }
      await tx.finBill.update({ where: { id }, data: { status: "VOID", voidedAt: new Date(), voidReason: reason.trim(), balanceDue: "0.00", updatedById: userId } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "VOID", entityType: "FinBill", entityId: id, summary: `Voided ${bill.number} (${bill.contact.name}): ${reason}`.slice(0, 500), ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }

  // ─── payment counters (used by supplier payments) ───────────────────────────

  /** Moves money onto or off a posted bill's counters, under a row lock. It can never be paid beyond its total, nor below zero. */
  async adjustBalance(tx: FinDb, companyId: string, billId: string, delta: { paid?: number; debited?: number }) {
    const rows = await tx.$queryRaw<{ status: string; total: unknown; paidAmount: unknown; debitedAmount: unknown }[]>(
      Prisma.sql`SELECT status, total, paidAmount, debitedAmount FROM fin_bills WHERE id = ${billId} AND companyId = ${companyId} FOR UPDATE`
    );
    if (rows.length === 0) throw new NotFoundException("Bill not found.");
    const r = rows[0];
    if (r.status !== "POSTED") throw new BadRequestException("Only a posted bill can take payments.");
    const total = decimalToPesewas(r.total as never);
    const paid = decimalToPesewas(r.paidAmount as never) + (delta.paid ?? 0);
    const debited = decimalToPesewas(r.debitedAmount as never) + (delta.debited ?? 0);
    if (paid < 0 || debited < 0) throw new BadRequestException("That would take the bill's payments below zero.");
    const balance = total - paid - debited;
    if (balance < 0) throw new BadRequestException(`That is more than the bill still owes (${pesewasToDecimal(total - decimalToPesewas(r.paidAmount as never) - decimalToPesewas(r.debitedAmount as never))}).`);
    const status = balance === 0 ? "PAID" : paid + debited > 0 ? "PARTIAL" : "UNPAID";
    await tx.$executeRaw(Prisma.sql`UPDATE fin_bills SET paidAmount = ${pesewasToDecimal(paid)}, debitedAmount = ${pesewasToDecimal(debited)}, balanceDue = ${pesewasToDecimal(balance)}, paymentStatus = ${status}, updatedAt = NOW(3) WHERE id = ${billId} AND companyId = ${companyId}`);
    return { balance, paymentStatus: status };
  }

  // ─── helpers ────────────────────────────────────────────────────────────────

  private async requireDraft(db: FinDb, companyId: string, id: string) {
    const bill = await db.finBill.findFirst({ where: { id, companyId } });
    if (!bill) throw new NotFoundException("Bill not found.");
    if (bill.status !== "DRAFT") throw new BadRequestException("Only a draft can be changed. To correct a posted bill, void it and enter it again.");
    return bill;
  }

  async requireSupplier(db: FinDb | PrismaService, companyId: string, contactId: string) {
    const c = await db.finContact.findFirst({ where: { id: contactId, companyId } });
    if (!c) throw new BadRequestException("That supplier does not exist.");
    if (!c.isSupplier) throw new BadRequestException(`${c.name} is a customer only. Tick "Supplier" on the contact to record bills from them.`);
    if (!c.isActive) throw new BadRequestException(`${c.name} is switched off.`);
    return c;
  }

  /** Validates caller lines and works out every amount. The tax rate is looked up for the BILL's date and copied onto the line. */
  async prepareLines(db: FinDb | PrismaService, companyId: string, input: BillLineDto[], on: Date): Promise<{ lines: PreparedBillLine[]; totals: DocTotals }> {
    if (!input?.length) throw new BadRequestException("Add at least one line.");
    const accountIds = [...new Set(input.map((l) => l.accountId).filter((x): x is string => !!x))];
    if (accountIds.length) {
      const found = await db.finAccount.findMany({ where: { id: { in: accountIds }, companyId }, select: { id: true, code: true, name: true, type: true, isActive: true, isPostable: true, systemRole: true } });
      const byId = new Map(found.map((a) => [a.id, a]));
      for (const id of accountIds) {
        const a = byId.get(id);
        if (!a) throw new BadRequestException("One of the expense accounts does not exist.");
        if (await db.finPaymentAccount.findFirst({ where: { companyId, ledgerAccountId: a.id }, select: { id: true } })) throw new BadRequestException(`${a.code} ${a.name} is a cash, bank or mobile money account and cannot be used on a bill line.`);
        if (a.type !== "EXPENSE" && a.type !== "ASSET") throw new BadRequestException(`${a.code} ${a.name} is not an expense or asset account.`);
        if (!a.isActive || !a.isPostable) throw new BadRequestException(`${a.code} ${a.name} cannot be posted to.`);
        if (isControlRole(a.systemRole) || a.systemRole === "cash" || a.systemRole === "bank" || a.systemRole === "mobile_money" || a.systemRole === "petty_cash") throw new BadRequestException(`${a.code} ${a.name} is a control account and cannot be used on a bill line.`);
      }
    }
    const itemIds = [...new Set(input.map((l) => l.itemId).filter((x): x is string => !!x))];
    const items = itemIds.length ? await db.finItem.findMany({ where: { id: { in: itemIds }, companyId }, select: { id: true, name: true, trackStock: true, kind: true, isActive: true } }) : [];
    const itemById = new Map(items.map((i) => [i.id, i]));

    const taxCache = new Map<string, { rate: string; recoverable: boolean }>();
    const lines: PreparedBillLine[] = [];
    for (let i = 0; i < input.length; i++) {
      const l = input[i];
      const label = `Line ${i + 1}`;
      const description = (l.description ?? "").trim();
      if (!description) throw new BadRequestException(`${label}: enter a description.`);
      if (l.itemId) {
        const it = itemById.get(l.itemId);
        if (!it) throw new BadRequestException(`${label}: that item does not exist.`);
        if (!it.isActive) throw new BadRequestException(`${label}: ${it.name} is switched off.`);
        // Stock quantities keep three decimals, so a stock line cannot carry a fourth.
        if (it.trackStock && it.kind === "GOODS" && parseQuantity(l.quantity) % 10 !== 0) throw new BadRequestException(`${label}: stock quantities can have at most 3 decimals.`);
      }
      let rate = "0.0000";
      let recoverable = false;
      if (l.taxCodeId) {
        if (!taxCache.has(l.taxCodeId)) {
          const t = await this.tax.resolve(companyId, l.taxCodeId, on, db);
          if (t.appliesTo === "SALES") throw new BadRequestException(`${label}: the tax code ${t.code} is for sales only.`);
          taxCache.set(l.taxCodeId, { rate: t.ratePercent, recoverable: t.isRecoverable });
        }
        const t = taxCache.get(l.taxCodeId)!;
        rate = t.rate;
        recoverable = t.recoverable;
      }
      let m: LineMoney;
      try {
        m = computeLine({ quantity: l.quantity, unitPrice: l.unitCost, discountPercent: l.discountPercent, taxRatePercent: rate });
      } catch (e) {
        throw new BadRequestException(`${label}: ${e instanceof Error ? e.message : "invalid amount"}`);
      }
      lines.push({
        lineNo: i + 1,
        itemId: l.itemId ?? null,
        description: description.slice(0, 300),
        quantity: formatQuantity(parseQuantity(l.quantity)),
        unitCost: pesewasToDecimal(toPesewas(l.unitCost, "The unit cost")),
        discountPercent: formatPercent(parsePercent(l.discountPercent)),
        discountAmount: pesewasToDecimal(m.discount),
        taxCodeId: l.taxCodeId ?? null,
        taxRatePercent: rate,
        taxRecoverable: recoverable,
        accountId: l.itemId ? null : (l.accountId ?? null),
        lineNet: pesewasToDecimal(m.net),
        lineTax: pesewasToDecimal(m.tax),
        lineTotal: pesewasToDecimal(m.total),
        money: m
      });
    }
    return { lines, totals: sumLines(lines.map((x) => x.money)) };
  }
}

function rowOf({ money: _money, ...row }: PreparedBillLine) {
  void _money;
  return row;
}

// ─── presentation ────────────────────────────────────────────────────────────

type HeaderRow = Prisma.FinBillGetPayload<object>;

export function presentBill(b: HeaderRow) {
  return {
    id: b.id,
    number: b.number,
    supplierRef: b.supplierRef,
    contactId: b.contactId,
    billDate: dayString(b.billDate),
    dueDate: dayString(b.dueDate),
    status: b.status,
    paymentStatus: b.paymentStatus,
    displayStatus: billDisplayStatus(b),
    currency: b.currency,
    exchangeRate: rateText(b.exchangeRate.toString()),
    baseTotal: money(b.baseTotal),
    subtotal: money(b.subtotal),
    discountTotal: money(b.discountTotal),
    taxTotal: money(b.taxTotal),
    total: money(b.total),
    paidAmount: money(b.paidAmount),
    debitedAmount: money(b.debitedAmount),
    balanceDue: money(b.balanceDue),
    notes: b.notes,
    postedAt: b.postedAt,
    voidedAt: b.voidedAt,
    voidReason: b.voidReason,
    journalEntryId: b.journalEntryId,
    externalRef: b.externalRef,
    createdAt: b.createdAt
  };
}

export function presentBillLine(l: Prisma.FinBillLineGetPayload<object>) {
  return {
    id: l.id,
    lineNo: l.lineNo,
    itemId: l.itemId,
    description: l.description,
    quantity: Number(l.quantity).toFixed(4),
    unitCost: money(l.unitCost),
    discountPercent: Number(l.discountPercent).toFixed(2),
    discountAmount: money(l.discountAmount),
    taxCodeId: l.taxCodeId,
    taxRatePercent: Number(l.taxRatePercent).toFixed(4),
    taxRecoverable: l.taxRecoverable,
    accountId: l.accountId,
    lineNet: money(l.lineNet),
    lineTax: money(l.lineTax),
    lineTotal: money(l.lineTotal)
  };
}

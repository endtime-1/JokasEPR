import { randomUUID } from "crypto";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { CreateDebitNoteDto } from "./dto/fin-purchases.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { baseCurrencyOf, clearedOnBill } from "./fin-currency.service";
import { toBase } from "./fin-fx-math";
import { FinBillsService, isOpeningBillRef } from "./fin-bills.service";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { FinNumberingService } from "./fin-numbering.service";
import { parseQuantity } from "./fin-sales-math";
import { qtyToMilli } from "./fin-stock-math";
import { FinStockService } from "./fin-stock.service";
import { mulDivHalfUp, taxOnNet } from "./fin-tax-math";

const money = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? "0.00" : pesewasToDecimal(decimalToPesewas(d)));

/**
 * Supplier debit notes: a credit from a supplier against one posted bill, for goods sent back or a price reduction.
 *   Dr Accounts payable (the credit)    Cr stock or the expense the bill was booked to    Cr tax account (tax that was claimed back)
 * Goods that were stock go back out of stock at the cost they came in at, not at today's average.
 * On each line, `net` is the cost credited (including tax that could not be claimed back) and `tax` the claimed-back tax credited.
 */
@Injectable()
export class FinDebitNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService,
    private readonly numbering: FinNumberingService,
    private readonly ledger: FinLedgerService,
    private readonly bills: FinBillsService,
    private readonly stock: FinStockService
  ) {}

  async list(companyId: string, q: { billId?: string; contactId?: string; page?: number; take?: number }) {
    const take = Math.min(Math.max(1, q.take ?? 50), 200);
    const page = Math.max(1, q.page ?? 1);
    const where: Prisma.FinDebitNoteWhereInput = { companyId, ...(q.billId ? { billId: q.billId } : {}), ...(q.contactId ? { contactId: q.contactId } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.finDebitNote.findMany({ where, include: { bill: { select: { number: true, supplierRef: true } }, lines: true }, orderBy: [{ debitDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * take, take }),
      this.prisma.finDebitNote.count({ where })
    ]);
    const contacts = await this.prisma.finContact.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.contactId))] } }, select: { id: true, code: true, name: true } });
    const byId = new Map(contacts.map((c) => [c.id, c]));
    return { rows: rows.map((r) => ({ ...present(r), contact: byId.get(r.contactId) ?? null })), total, page, take };
  }

  async get(companyId: string, id: string, db: FinDb | PrismaService = this.prisma) {
    const d = await db.finDebitNote.findFirst({ where: { id, companyId }, include: { bill: { select: { number: true, supplierRef: true } }, lines: true } });
    if (!d) throw new NotFoundException("Debit note not found.");
    const contact = await db.finContact.findFirst({ where: { id: d.contactId }, select: { id: true, code: true, name: true } });
    return { ...present(d), contact };
  }

  async create(companyId: string, userId: string, dto: CreateDebitNoteDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const bill = await tx.finBill.findFirst({ where: { id: dto.billId, companyId }, include: { lines: true, contact: { select: { name: true } } } });
      if (!bill) throw new BadRequestException("That bill does not exist.");
      if (bill.status !== "POSTED") throw new BadRequestException("A debit note can only be raised against a posted bill.");
      const isForeign = bill.currency !== (await baseCurrencyOf(tx, companyId));
      if (isOpeningBillRef(bill.externalRef)) throw new BadRequestException("An opening balance has no goods to send back. Correct it on the Opening Balances screen.");
      const date = parseDay(dto.debitDate);
      if (date.getTime() < bill.billDate.getTime()) throw new BadRequestException(`The debit note cannot be dated before the bill (${dayString(bill.billDate)}).`);
      await this.ledger.assertOpenPeriod(companyId, date, tx);

      const lineById = new Map(bill.lines.map((l) => [l.id, l]));
      const itemIds = [...new Set(bill.lines.map((l) => l.itemId).filter((x): x is string => !!x))];
      const items = itemIds.length ? await tx.finItem.findMany({ where: { id: { in: itemIds }, companyId } }) : [];
      const itemById = new Map(items.map((i) => [i.id, i]));
      // What earlier (still valid) debit notes already took off each line.
      const prior = await tx.finDebitNoteLine.findMany({ where: { billLineId: { in: bill.lines.map((l) => l.id) }, debitNote: { status: "POSTED" } } });
      const used = new Map<string, { qty: number; cost: number; tax: number }>();
      for (const p of prior) {
        const u = used.get(p.billLineId) ?? { qty: 0, cost: 0, tax: 0 };
        u.qty += Math.round(Number(p.quantity) * 10_000);
        u.cost += decimalToPesewas(p.net);
        u.tax += decimalToPesewas(p.tax);
        used.set(p.billLineId, u);
      }

      const seen = new Set<string>();
      const noteId = randomUUID();
      type Prepared = { baseCost: number; baseTax: number; id: string; billLineId: string; description: string; quantity: string; cost: number; tax: number; tracked: boolean; itemId: string | null; qtyMilli: number; creditTo: FinPostLine };
      const prepared: Prepared[] = [];
      for (let i = 0; i < dto.lines.length; i++) {
        const d = dto.lines[i];
        const label = `Line ${i + 1}`;
        const bl = lineById.get(d.billLineId);
        if (!bl) throw new BadRequestException(`${label}: that line is not on this bill.`);
        if (seen.has(bl.id)) throw new BadRequestException(`${label}: the same bill line is listed twice.`);
        seen.add(bl.id);
        const hasQty = d.quantity !== undefined && d.quantity !== null && String(d.quantity).trim() !== "";
        const hasAmt = d.amount !== undefined && d.amount !== null && String(d.amount).trim() !== "";
        if (hasQty === hasAmt) throw new BadRequestException(`${label}: enter either the quantity sent back or a price credit amount, not both and not neither.`);
        const item = bl.itemId ? itemById.get(bl.itemId) : undefined;
        const tracked = !!item && item.trackStock && item.kind === "GOODS";
        const lineQty = parseQuantity(bl.quantity.toString());
        const lineNet = decimalToPesewas(bl.lineNet);
        const lineTax = decimalToPesewas(bl.lineTax);
        const costTotal = lineNet + (bl.taxRecoverable ? 0 : lineTax);
        const recTotal = bl.taxRecoverable ? lineTax : 0;
        const u = used.get(bl.id) ?? { qty: 0, cost: 0, tax: 0 };
        let cost: number;
        let tax: number;
        let qtyUnits = 0;
        if (hasQty) {
          qtyUnits = parseQuantity(d.quantity as string | number, `${label} quantity`);
          const remaining = lineQty - u.qty;
          if (qtyUnits > remaining) throw new BadRequestException(`${label}: only ${(remaining / 10_000).toFixed(4)} of ${bl.description} can still be sent back.`);
          const last = qtyUnits === remaining;
          cost = last ? costTotal - u.cost : mulDivHalfUp(costTotal, qtyUnits, lineQty);
          tax = last ? recTotal - u.tax : mulDivHalfUp(recTotal, qtyUnits, lineQty);
        } else {
          if (tracked) throw new BadRequestException(`${label}: ${bl.description} is a stock item. Send the goods back by quantity so the stock is corrected; a price credit would leave the stock value wrong.`);
          const net = toPesewas(d.amount as string | number, `${label} amount`);
          if (net <= 0) throw new BadRequestException(`${label}: enter an amount above zero.`);
          const t = bl.taxRecoverable ? taxOnNet(net, bl.taxRatePercent.toString()) : 0;
          const tn = bl.taxRecoverable ? 0 : taxOnNet(net, bl.taxRatePercent.toString());
          cost = net + tn;
          tax = t;
        }
        if (cost + tax <= 0) throw new BadRequestException(`${label}: nothing is left to credit on this line.`);
        if (u.cost + cost > costTotal || u.tax + tax > recTotal) throw new BadRequestException(`${label}: that is more than is left on ${bl.description} (${pesewasToDecimal(costTotal - u.cost + recTotal - u.tax)}).`);
        let creditTo: FinPostLine;
        if (tracked) creditTo = item!.inventoryAccountId ? { accountId: item!.inventoryAccountId, description: "Stock sent back" } : { role: "inventory", description: "Stock sent back" };
        else if (bl.accountId) creditTo = { accountId: bl.accountId, description: "Purchases credited" };
        else if (item?.cogsAccountId) creditTo = { accountId: item.cogsAccountId, description: "Purchases credited" };
        else creditTo = { role: "purchases", description: "Purchases credited" };
        prepared.push({ baseCost: 0, baseTax: 0, id: randomUUID(), billLineId: bl.id, description: bl.description, quantity: (qtyUnits / 10_000).toFixed(4), cost, tax, tracked, itemId: item?.id ?? null, qtyMilli: tracked && hasQty ? qtyToMilli((qtyUnits / 10_000).toFixed(4), `${label} quantity`) : 0, creditTo });
      }

      const costSum = prepared.reduce((s, p) => s + p.cost, 0);
      const taxSum = prepared.reduce((s, p) => s + p.tax, 0);
      const total = costSum + taxSum;
      if (total <= 0) throw new BadRequestException("The debit note total must be above zero.");
      if (total > decimalToPesewas(bill.balanceDue)) throw new BadRequestException(`That is more than the bill still owes (${money(bill.balanceDue)}). If it was already paid, void the payment first, or ask the supplier for a refund.`);
      if (taxSum > 0) {
        const a = await tx.finAccount.findFirst({ where: { companyId, systemRole: "tax_payable" }, select: { isActive: true, code: true, name: true } });
        if (!a || !a.isActive) throw new BadRequestException("This credit includes tax that was claimed back, which is booked to the VAT account. That account is switched off. Switch it on in the Chart of Accounts.");
      }

      const number = await this.numbering.next(companyId, "DEBIT_NOTE", tx, date);
      const credits = new Map<string, { line: FinPostLine; cost: number }>();
      for (const p of prepared) {
        const key = p.creditTo.accountId ?? `role:${p.creditTo.role}`;
        const e = credits.get(key) ?? { line: p.creditTo, cost: 0 };
        e.cost += p.cost;
        credits.set(key, e);
      }
      const note = `${number} ${bill.contact.name}`;
      // A foreign-currency bill: everything comes off at the bill's own rate. When this clears the last of the bill, the payable
      // is cleared exactly (any rounding pesewa goes on the first line, and the stock moves at that same figure so they agree).
      let payableDebit = total;
      let baseTaxSum = taxSum;
      if (isForeign) {
        const rate = bill.exchangeRate.toString();
        for (const p of prepared) {
          p.baseCost = toBase(p.cost, rate);
          p.baseTax = toBase(p.tax, rate);
        }
        const sum = prepared.reduce((n, p) => n + p.baseCost + p.baseTax, 0);
        const cleared = await clearedOnBill(tx, bill.id);
        const last = cleared.foreign + total >= decimalToPesewas(bill.total);
        payableDebit = last ? decimalToPesewas(bill.baseTotal) - cleared.base : sum;
        const diff = payableDebit - sum;
        if (diff !== 0) {
          const first = prepared.find((p) => p.baseCost > 0) ?? prepared[0];
          if (first.baseCost > 0) first.baseCost += diff;
          else first.baseTax += diff;
        }
        baseTaxSum = prepared.reduce((n, p) => n + p.baseTax, 0);
        credits.clear();
        for (const p of prepared) {
          const key = p.creditTo.accountId ?? `role:${p.creditTo.role}`;
          const e = credits.get(key) ?? { line: p.creditTo, cost: 0 };
          e.cost += p.baseCost;
          credits.set(key, e);
        }
      }
      const entry = await this.ledger.post(
        {
          companyId, userId, entryDate: date, description: `Debit note ${number} - ${bill.contact.name} (bill ${bill.number})${isForeign ? ` (${bill.currency} ${pesewasToDecimal(total)})` : ""}`, sourceModule: "FIN_DEBIT_NOTE", sourceId: noteId, meta,
          lines: [
            { role: "payable", debit: pesewasToDecimal(payableDebit), description: note },
            ...[...credits.values()].filter((c) => c.cost > 0).map((c) => ({ ...c.line, credit: pesewasToDecimal(c.cost) })),
            ...(baseTaxSum > 0 ? [{ role: "tax_payable", credit: pesewasToDecimal(baseTaxSum), description: "Tax claimed back on purchases, credited" } as FinPostLine] : [])
          ]
        },
        tx
      );
      await tx.finDebitNote.create({
        data: {
          id: noteId, companyId, number, billId: bill.id, contactId: bill.contactId, debitDate: date, reason: dto.reason.trim(), taxTotal: pesewasToDecimal(taxSum), total: pesewasToDecimal(total), baseApplied: pesewasToDecimal(isForeign ? payableDebit : 0), journalEntryId: entry.id, createdById: userId,
          lines: { create: prepared.map((p) => ({ id: p.id, billLineId: p.billLineId, description: p.description, quantity: p.quantity, net: pesewasToDecimal(p.cost), tax: pesewasToDecimal(p.tax), total: pesewasToDecimal(p.cost + p.tax) })) }
        }
      });
      for (const p of prepared.filter((x) => x.tracked && x.qtyMilli > 0)) {
        const moved = await this.stock.move(tx, { companyId, itemId: p.itemId!, date, type: "PURCHASE_RETURN", quantityMilli: -p.qtyMilli, outValuePesewas: isForeign ? p.baseCost : p.cost, sourceModule: "FIN_DEBIT_LINE", sourceId: p.id, reference: number, notes: `Sent back to ${bill.contact.name}: ${p.description}`, userId });
        if (moved.created) await this.stock.linkJournal(tx, moved.id, entry.id);
      }
      await this.bills.adjustBalance(tx, companyId, bill.id, { debited: total });
      await this.audit.write({ companyId, userId, area: "purchases", action: "POST_DEBIT_NOTE", entityType: "FinDebitNote", entityId: noteId, summary: `Debit note ${number}: ${pesewasToDecimal(total)} off bill ${bill.number} (${bill.contact.name})`, after: { total: pesewasToDecimal(total), journal: entry.reference }, ...meta }, tx);
      return this.get(companyId, noteId, tx);
    });
  }

  async voidNote(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status FROM fin_debit_notes WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`);
      if (rows.length === 0) throw new NotFoundException("Debit note not found.");
      if (rows[0].status !== "POSTED") throw new BadRequestException("This debit note is already void.");
      const d = await tx.finDebitNote.findFirstOrThrow({ where: { id, companyId }, include: { lines: true, bill: { select: { number: true, billDate: true } } } });
      const today = parseDay(new Date());
      const moves = await tx.finStockMovement.findMany({ where: { companyId, sourceModule: "FIN_DEBIT_LINE", sourceId: { in: d.lines.map((l) => l.id) } } });
      if (decimalToPesewas(d.baseApplied) > 0 && (await tx.finBillAllocation.count({ where: { billId: d.billId, payment: { status: "POSTED", createdAt: { gt: d.createdAt } } } })) > 0) {
        throw new BadRequestException(`Payments were recorded on bill ${d.bill.number} after this debit note, and they were worked out with it in place. Void those payments first, then this debit note.`);
      }
      const reversal = d.journalEntryId ? await this.ledger.reverse(companyId, userId, d.journalEntryId, `Debit note ${d.number} voided: ${reason}`, meta, tx) : null;
      for (const m of moves) {
        const back = await this.stock.move(tx, { companyId, itemId: m.itemId, date: today > d.debitDate ? today : d.debitDate, type: "PURCHASE", quantityMilli: -qtyToMilli(m.quantity.toString()), valuePesewas: Math.abs(decimalToPesewas(m.value)), sourceModule: "FIN_DEBIT_VOID", sourceId: m.sourceId, reference: d.number, notes: `Debit note ${d.number} voided`, userId });
        if (reversal && back.created) await this.stock.linkJournal(tx, back.id, reversal.id);
      }
      await this.bills.adjustBalance(tx, companyId, d.billId, { debited: -decimalToPesewas(d.total) });
      await tx.finDebitNote.update({ where: { id }, data: { status: "VOID", voidedAt: new Date(), voidReason: reason.trim() } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "VOID_DEBIT_NOTE", entityType: "FinDebitNote", entityId: id, summary: `Voided debit note ${d.number}: ${reason}`.slice(0, 500), ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }
}

type NoteRow = Prisma.FinDebitNoteGetPayload<{ include: { bill: { select: { number: true; supplierRef: true } }; lines: true } }>;

function present(d: NoteRow) {
  return {
    id: d.id,
    number: d.number,
    billId: d.billId,
    billNumber: d.bill.number,
    supplierRef: d.bill.supplierRef,
    contactId: d.contactId,
    debitDate: dayString(d.debitDate),
    reason: d.reason,
    taxTotal: money(d.taxTotal),
    total: money(d.total),
    status: d.status,
    voidedAt: d.voidedAt,
    voidReason: d.voidReason,
    journalEntryId: d.journalEntryId,
    createdAt: d.createdAt,
    lines: d.lines.map((l) => ({ id: l.id, billLineId: l.billLineId, description: l.description, quantity: Number(l.quantity).toFixed(4), net: money(l.net), tax: money(l.tax), total: money(l.total) }))
  };
}

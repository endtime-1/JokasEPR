import { randomUUID } from "crypto";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { PayBillsDto } from "./dto/fin-purchases.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { FinNumberingService } from "./fin-numbering.service";
import { ensureWhtAccount } from "./fin-wht";

const money = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? "0.00" : pesewasToDecimal(decimalToPesewas(d)));

/** Money paid to a supplier against one or more of their bills:   Dr Accounts payable   Cr cash / bank / mobile money. */
@Injectable()
export class FinSupplierPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService,
    private readonly numbering: FinNumberingService,
    private readonly ledger: FinLedgerService,
    private readonly bills: FinBillsService
  ) {}

  async list(companyId: string, q: { contactId?: string; page?: number; take?: number }) {
    const take = Math.min(Math.max(1, q.take ?? 50), 200);
    const page = Math.max(1, q.page ?? 1);
    const where: Prisma.FinSupplierPaymentWhereInput = { companyId, ...(q.contactId ? { contactId: q.contactId } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.finSupplierPayment.findMany({ where, include: { contact: { select: { id: true, code: true, name: true } }, allocations: { include: { bill: { select: { number: true } } } } }, orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * take, take }),
      this.prisma.finSupplierPayment.count({ where })
    ]);
    return { rows: rows.map(present), total, page, take };
  }

  async get(companyId: string, id: string, db: FinDb | PrismaService = this.prisma) {
    const p = await db.finSupplierPayment.findFirst({ where: { id, companyId }, include: { contact: { select: { id: true, code: true, name: true } }, allocations: { include: { bill: { select: { number: true } } } } } });
    if (!p) throw new NotFoundException("Payment not found.");
    return present(p);
  }

  async pay(companyId: string, userId: string, dto: PayBillsDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const contact = await tx.finContact.findFirst({ where: { id: dto.contactId, companyId } });
      if (!contact || !contact.isSupplier) throw new BadRequestException("That supplier does not exist.");
      const date = parseDay(dto.paymentDate);
      await this.ledger.assertOpenPeriod(companyId, date, tx);
      const account = await tx.finAccount.findFirst({ where: { id: dto.paidFromAccountId, companyId } });
      if (!account) throw new BadRequestException("Choose the cash, bank or mobile money account the money leaves from.");
      if (account.type !== "ASSET" || !account.isPostable || !account.isActive) throw new BadRequestException(`${account.code} ${account.name} cannot pay out money. Choose a cash, bank or mobile money account.`);
      if (account.systemRole === "receivable" || account.systemRole === "supplier_advances" || account.systemRole?.startsWith("inventory")) throw new BadRequestException(`${account.code} ${account.name} is not a cash or bank account.`);

      const seen = new Set<string>();
      const allocs = dto.allocations.map((a, i) => {
        if (seen.has(a.billId)) throw new BadRequestException(`Line ${i + 1}: the same bill is listed twice.`);
        seen.add(a.billId);
        const amount = toPesewas(a.amount, `Line ${i + 1} amount`);
        if (amount <= 0) throw new BadRequestException(`Line ${i + 1}: enter an amount above zero.`);
        return { billId: a.billId, amount };
      });
      const total = allocs.reduce((s, a) => s + a.amount, 0);
      const wht = dto.withholdingAmount === undefined || dto.withholdingAmount === null || dto.withholdingAmount === "" ? 0 : toPesewas(dto.withholdingAmount, "The withholding tax");
      if (wht < 0) throw new BadRequestException("The withholding tax cannot be negative.");
      if (wht >= total) throw new BadRequestException("The withholding tax must be less than the amount being paid.");
      if (wht > 0) await ensureWhtAccount(tx, companyId, userId, "wht_payable");
      const rows = await tx.finBill.findMany({ where: { id: { in: allocs.map((a) => a.billId) }, companyId } });
      const byId = new Map(rows.map((b) => [b.id, b]));
      for (const a of allocs) {
        const b = byId.get(a.billId);
        if (!b) throw new BadRequestException("One of the bills does not exist.");
        if (b.status !== "POSTED") throw new BadRequestException(`${b.number ?? "A draft bill"} is not open for payment.`);
        if (b.contactId !== contact.id) throw new BadRequestException(`${b.number} belongs to a different supplier.`);
        if (date.getTime() < b.billDate.getTime()) throw new BadRequestException(`The payment date cannot be before ${b.number} was dated (${dayString(b.billDate)}).`);
      }

      const id = randomUUID();
      const number = await this.numbering.next(companyId, "PAYMENT", tx, date);
      const note = `${number} ${contact.name}`;
      const entry = await this.ledger.post(
        {
          companyId, userId, entryDate: date, description: `Payment ${number} - ${contact.name}`, sourceModule: "FIN_SUPPLIER_PAYMENT", sourceId: id, meta,
          lines: [
            { role: "payable", debit: pesewasToDecimal(total), description: note },
            { accountId: account.id, credit: pesewasToDecimal(total - wht), description: note },
            ...(wht > 0 ? [{ role: "wht_payable", credit: pesewasToDecimal(wht), description: `${note} withholding tax` }] : [])
          ]
        },
        tx
      );
      await tx.finSupplierPayment.create({
        data: {
          id, companyId, number, contactId: contact.id, paymentDate: date, amount: pesewasToDecimal(total), method: dto.method, paidFromAccountId: account.id, withholdingAmount: pesewasToDecimal(wht),
          reference: dto.reference?.trim() || null, notes: dto.notes?.trim() || null, journalEntryId: entry.id, createdById: userId,
          allocations: { create: allocs.map((a) => ({ billId: a.billId, amount: pesewasToDecimal(a.amount) })) }
        }
      });
      // Always lock bills in the same order so two payments for the same bills cannot deadlock.
      for (const a of [...allocs].sort((x, y) => x.billId.localeCompare(y.billId))) await this.bills.adjustBalance(tx, companyId, a.billId, { paid: a.amount });
      await this.audit.write({ companyId, userId, area: "purchases", action: "PAY", entityType: "FinSupplierPayment", entityId: id, summary: `Payment ${number}: ${pesewasToDecimal(total)} to ${contact.name}${wht > 0 ? ` (${pesewasToDecimal(wht)} withheld as tax)` : ""}`, after: { total: pesewasToDecimal(total), withheld: pesewasToDecimal(wht), bills: allocs.length, journal: entry.reference }, ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }

  async voidPayment(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status FROM fin_supplier_payments WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`);
      if (locked.length === 0) throw new NotFoundException("Payment not found.");
      if (locked[0].status !== "POSTED") throw new BadRequestException("This payment is already void.");
      const p = await tx.finSupplierPayment.findFirstOrThrow({ where: { id, companyId }, include: { allocations: true, contact: { select: { name: true } } } });
      if (p.journalEntryId) await this.ledger.reverse(companyId, userId, p.journalEntryId, `Payment ${p.number} voided: ${reason}`, meta, tx);
      for (const a of [...p.allocations].sort((x, y) => x.billId.localeCompare(y.billId))) await this.bills.adjustBalance(tx, companyId, a.billId, { paid: -decimalToPesewas(a.amount) });
      await tx.finSupplierPayment.update({ where: { id }, data: { status: "VOID", voidedAt: new Date(), voidReason: reason.trim() } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "VOID_PAYMENT", entityType: "FinSupplierPayment", entityId: id, summary: `Voided payment ${p.number} (${p.contact.name}): ${reason}`.slice(0, 500), ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }
}

type PaymentRow = Prisma.FinSupplierPaymentGetPayload<{ include: { contact: { select: { id: true; code: true; name: true } }; allocations: { include: { bill: { select: { number: true } } } } } }>;

function present(p: PaymentRow) {
  return {
    id: p.id,
    number: p.number,
    contact: p.contact,
    paymentDate: dayString(p.paymentDate),
    amount: money(p.amount),
    withholdingAmount: money(p.withholdingAmount),
    cashPaid: pesewasToDecimal(decimalToPesewas(p.amount) - decimalToPesewas(p.withholdingAmount)),
    method: p.method,
    paidFromAccountId: p.paidFromAccountId,
    reference: p.reference,
    notes: p.notes,
    status: p.status,
    voidedAt: p.voidedAt,
    voidReason: p.voidReason,
    journalEntryId: p.journalEntryId,
    allocations: p.allocations.map((a) => ({ billId: a.billId, billNumber: a.bill.number, amount: money(a.amount) })),
    createdAt: p.createdAt
  };
}

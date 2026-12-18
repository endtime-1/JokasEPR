import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { ContactBankDto, PaymentRunDto } from "./dto/fin-payment-run.dto";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { baseCurrencyOf } from "./fin-currency.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";

type Bank = { bankName: string | null; accountNumber: string | null; accountName: string | null; momoNumber: string | null };
const EMPTY_BANK: Bank = { bankName: null, accountNumber: null, accountName: null, momoNumber: null };
const clean = (v: string | null | undefined, max: number) => (v ?? "").trim().slice(0, max) || null;

/**
 * Supplier payment runs: pay every bill that is due, across all suppliers, in one go from one account. Each supplier gets its own
 * payment (so each is recorded, numbered and voidable on its own), and the run returns a bank file listing who to pay and how much.
 * A supplier that fails does not stop the others: the run says exactly which were paid and which were not.
 */
@Injectable()
export class FinPaymentRunService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService, private readonly payments: FinSupplierPaymentsService) {}

  // ─── supplier bank details ────────────────────────────────────────────────

  async getBank(companyId: string, contactId: string): Promise<Bank> {
    await this.supplier(companyId, contactId);
    const b = await this.prisma.finContactBank.findUnique({ where: { contactId } });
    return b ? { bankName: b.bankName, accountNumber: b.accountNumber, accountName: b.accountName, momoNumber: b.momoNumber } : EMPTY_BANK;
  }

  async setBank(companyId: string, userId: string, contactId: string, dto: ContactBankDto, meta: RequestMeta): Promise<Bank> {
    const c = await this.supplier(companyId, contactId);
    const data = { bankName: clean(dto.bankName, 100), accountNumber: clean(dto.accountNumber, 40), accountName: clean(dto.accountName, 120), momoNumber: clean(dto.momoNumber, 20) };
    if (Object.values(data).every((v) => v === null)) {
      await this.prisma.finContactBank.deleteMany({ where: { contactId } });
    } else {
      await this.prisma.finContactBank.upsert({ where: { contactId }, update: { ...data, updatedById: userId }, create: { companyId, contactId, ...data, updatedById: userId } });
    }
    await this.audit.write({ companyId, userId, area: "purchases", action: "SET_SUPPLIER_BANK", entityType: "FinContact", entityId: contactId, summary: `Changed the payment details of ${c.name}`, ...meta });
    return this.getBank(companyId, contactId);
  }

  private async supplier(companyId: string, contactId: string) {
    const c = await this.prisma.finContact.findFirst({ where: { id: contactId, companyId }, select: { id: true, name: true, isSupplier: true } });
    if (!c || !c.isSupplier) throw new NotFoundException("Supplier not found.");
    return c;
  }

  // ─── the run ──────────────────────────────────────────────────────────────

  /** Every posted bill in the base currency that is due on or before `dueOn` and still owed, grouped by supplier. */
  async preview(companyId: string, dueOn: string) {
    const due = parseDay(dueOn);
    const base = await baseCurrencyOf(this.prisma, companyId);
    const bills = await this.prisma.finBill.findMany({
      where: { companyId, status: "POSTED", currency: base, dueDate: { lte: due }, paymentStatus: { in: ["UNPAID", "PARTIAL"] } },
      orderBy: [{ dueDate: "asc" }, { billDate: "asc" }],
      take: 500,
      select: { id: true, number: true, supplierRef: true, dueDate: true, balanceDue: true, contactId: true, contact: { select: { id: true, name: true, code: true } } }
    });
    const banks = await this.prisma.finContactBank.findMany({ where: { contactId: { in: [...new Set(bills.map((b) => b.contactId))] } } });
    const bankOf = new Map(banks.map((b) => [b.contactId, b]));
    const groups = new Map<string, { contactId: string; name: string; code: string; bank: Bank | null; total: number; bills: { id: string; number: string | null; supplierRef: string | null; dueDate: string; balanceDue: string }[] }>();
    for (const b of bills) {
      const owed = decimalToPesewas(b.balanceDue);
      if (owed <= 0) continue;
      const g = groups.get(b.contactId) ?? { contactId: b.contactId, name: b.contact.name, code: b.contact.code, bank: bankOf.has(b.contactId) ? this.bankOf(bankOf.get(b.contactId)!) : null, total: 0, bills: [] };
      g.total += owed;
      g.bills.push({ id: b.id, number: b.number, supplierRef: b.supplierRef, dueDate: dayString(b.dueDate), balanceDue: pesewasToDecimal(owed) });
      groups.set(b.contactId, g);
    }
    const suppliers = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)).map((g) => ({ ...g, total: pesewasToDecimal(g.total) }));
    return { dueOn: dayString(due), suppliers, total: pesewasToDecimal([...groups.values()].reduce((n, g) => n + g.total, 0)), truncated: bills.length === 500 };
  }

  private bankOf(b: { bankName: string | null; accountNumber: string | null; accountName: string | null; momoNumber: string | null }): Bank {
    return { bankName: b.bankName, accountNumber: b.accountNumber, accountName: b.accountName, momoNumber: b.momoNumber };
  }

  async execute(companyId: string, userId: string, dto: PaymentRunDto, meta: RequestMeta) {
    if (dto.suppliers.length === 0) throw new BadRequestException("Choose at least one supplier to pay.");
    const seen = new Set<string>();
    for (const s of dto.suppliers) {
      if (seen.has(s.contactId)) throw new BadRequestException("A supplier is listed twice in this run.");
      seen.add(s.contactId);
    }
    const base = await baseCurrencyOf(this.prisma, companyId);
    const paid: { supplier: string; paymentNumber: string; amount: string; bills: number; bank: Bank }[] = [];
    const failed: { supplier: string; reason: string }[] = [];
    const banks = await this.prisma.finContactBank.findMany({ where: { contactId: { in: dto.suppliers.map((s) => s.contactId) } } });
    const bankOf = new Map(banks.map((b) => [b.contactId, this.bankOf(b)]));

    for (const s of dto.suppliers) {
      const contact = await this.prisma.finContact.findFirst({ where: { id: s.contactId, companyId }, select: { name: true } });
      const name = contact?.name ?? "Unknown supplier";
      try {
        const bills = await this.prisma.finBill.findMany({ where: { id: { in: s.billIds }, companyId, contactId: s.contactId, status: "POSTED", currency: base }, select: { id: true, balanceDue: true } });
        const owed = bills.filter((b) => decimalToPesewas(b.balanceDue) > 0);
        if (owed.length === 0) throw new BadRequestException("None of the chosen bills is still owed (they may have been paid already, or are in a foreign currency).");
        if (owed.length !== new Set(s.billIds).size) throw new BadRequestException("Some of the chosen bills are not payable any more (paid, voided or in a foreign currency). Reload the run and choose again.");
        const p = await this.payments.pay(
          companyId, userId,
          { contactId: s.contactId, paymentDate: dto.paymentDate, method: dto.method, paidFromAccountId: dto.paidFromAccountId, reference: dto.reference ?? null, allocations: owed.map((b) => ({ billId: b.id, amount: pesewasToDecimal(decimalToPesewas(b.balanceDue)) })) } as never,
          meta
        );
        paid.push({ supplier: name, paymentNumber: p.number, amount: p.amount, bills: owed.length, bank: bankOf.get(s.contactId) ?? EMPTY_BANK });
      } catch (e) {
        failed.push({ supplier: name, reason: e instanceof Error ? e.message : "Could not pay this supplier." });
      }
    }
    if (paid.length > 0) {
      const total = paid.reduce((n, p) => n + decimalToPesewas(p.amount as never), 0);
      await this.audit.write({ companyId, userId, area: "purchases", action: "PAYMENT_RUN", entityType: "FinPayment", entityId: companyId, summary: `Payment run: paid ${paid.length} supplier(s), ${pesewasToDecimal(total)} in all${failed.length ? `, ${failed.length} failed` : ""}`, after: { paid: paid.length, failed: failed.length }, ...meta });
    }
    return { paid, failed, total: pesewasToDecimal(paid.reduce((n, p) => n + decimalToPesewas(p.amount as never), 0)) };
  }
}

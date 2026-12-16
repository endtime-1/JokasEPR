import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { PeriodQuery, resolvePeriod } from "./fin-analysis-period";
import { baseCurrencyOf } from "./fin-currency.service";
import { openBalanceInBase } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";

const money = (p: number) => pesewasToDecimal(Math.round(p));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const inBase = (own: unknown, base: unknown) => {
  const b = decimalToPesewas(base as never);
  return b > 0 ? b : decimalToPesewas(own as never);
};

type Entry = { date: Date; order: number; at: Date; kind: string; ref: string; description: string; debit: number; credit: number };

/**
 * A party ledger (customer or supplier account): every transaction in date order with a running balance, an opening balance
 * brought forward from before the period, and totals. Worked out from the invoices, bills, receipts, payments and credit and
 * debit notes in the books. Voided documents are left out. Amounts are in the base currency.
 *
 * Customer ledger: an invoice is a debit, money received and credit notes are credits; a positive balance is owed to us.
 * Supplier ledger: a bill is a credit, payments made and debit notes are debits; a positive balance is owed by us.
 */
@Injectable()
export class FinPartyLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async customer(companyId: string, contactId: string, q?: PeriodQuery) {
    const period = resolvePeriod(q);
    const contact = await this.prisma.finContact.findFirst({ where: { id: contactId, companyId }, select: { id: true, code: true, name: true } });
    if (!contact) throw new NotFoundException("That customer does not exist.");
    const base = await baseCurrencyOf(this.prisma, companyId);
    const [invoices, receipts, credits, deposits] = await Promise.all([
      this.prisma.finInvoice.findMany({ where: { companyId, contactId, status: "SENT" }, select: { number: true, issueDate: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, paymentStatus: true, createdAt: true } }),
      this.prisma.finReceipt.findMany({ where: { companyId, contactId, status: "POSTED" }, select: { number: true, receiptDate: true, amount: true, baseAmount: true, method: true, reference: true, createdAt: true } }),
      this.prisma.finCreditNote.findMany({ where: { companyId, contactId, status: "POSTED" }, select: { number: true, creditDate: true, total: true, reason: true, createdAt: true } }),
      // A deposit made from an overpayment or a credit note is already counted in that receipt or credit note.
      this.prisma.finCustomerDeposit.findMany({ where: { companyId, contactId, status: "POSTED", sourceReceiptId: null, sourceCreditNoteId: null }, select: { number: true, depositDate: true, amount: true, reference: true, createdAt: true } })
    ]);
    const entries: Entry[] = [
      ...invoices.map((i) => ({ date: i.issueDate, order: 0, at: i.createdAt, kind: "Invoice", ref: i.number ?? "", description: `Due ${dayString(i.dueDate)}`, debit: inBase(i.total, i.baseTotal), credit: 0 })),
      ...receipts.map((r) => ({ date: r.receiptDate, order: 1, at: r.createdAt, kind: "Receipt", ref: r.number, description: ["Payment received", r.method.replace(/_/g, " ").toLowerCase(), r.reference].filter(Boolean).join(" · "), debit: 0, credit: inBase(r.amount, r.baseAmount) })),
      ...credits.map((c) => ({ date: c.creditDate, order: 2, at: c.createdAt, kind: "Credit note", ref: c.number, description: c.reason, debit: 0, credit: decimalToPesewas(c.total) })),
      ...deposits.map((d) => ({ date: d.depositDate, order: 3, at: d.createdAt, kind: "Deposit", ref: d.number, description: ["Deposit received", d.reference].filter(Boolean).join(" · "), debit: 0, credit: decimalToPesewas(d.amount) }))
    ];
    const result = this.build(entries, period, base, contact, "customer");

    // When the period reaches today, the closing balance should equal what the customer owes less the credit we hold for them.
    let ties: boolean | null = null;
    if (period.to.getTime() >= parseDay(new Date()).getTime()) {
      const owed = sum(invoices.filter((i) => i.paymentStatus !== "PAID").map((i) => openBalanceInBase({ total: decimalToPesewas(i.total), baseTotal: decimalToPesewas(i.baseTotal), balanceDue: decimalToPesewas(i.balanceDue) })));
      const held = await this.prisma.finCustomerDeposit.findMany({ where: { companyId, contactId, status: "POSTED" }, select: { amount: true, appliedAmount: true } });
      ties = Math.round(Number(result.totals.closing) * 100) === owed - sum(held.map((d) => decimalToPesewas(d.amount) - decimalToPesewas(d.appliedAmount)));
    }
    return { ...result, tiesToBooks: ties };
  }

  async supplier(companyId: string, contactId: string, q?: PeriodQuery) {
    const period = resolvePeriod(q);
    const contact = await this.prisma.finContact.findFirst({ where: { id: contactId, companyId }, select: { id: true, code: true, name: true } });
    if (!contact) throw new NotFoundException("That supplier does not exist.");
    const base = await baseCurrencyOf(this.prisma, companyId);
    const [bills, payments, debits] = await Promise.all([
      this.prisma.finBill.findMany({ where: { companyId, contactId, status: "POSTED" }, select: { number: true, supplierRef: true, billDate: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, paymentStatus: true, createdAt: true } }),
      this.prisma.finSupplierPayment.findMany({ where: { companyId, contactId, status: "POSTED" }, select: { number: true, paymentDate: true, amount: true, baseAmount: true, method: true, reference: true, createdAt: true } }),
      this.prisma.finDebitNote.findMany({ where: { companyId, contactId, status: "POSTED" }, select: { number: true, debitDate: true, total: true, reason: true, createdAt: true } })
    ]);
    const entries: Entry[] = [
      ...bills.map((b) => ({ date: b.billDate, order: 0, at: b.createdAt, kind: "Bill", ref: b.supplierRef || b.number || "", description: `Due ${dayString(b.dueDate)}`, debit: 0, credit: inBase(b.total, b.baseTotal) })),
      ...payments.map((p) => ({ date: p.paymentDate, order: 1, at: p.createdAt, kind: "Payment", ref: p.number, description: ["Paid to supplier", p.method.replace(/_/g, " ").toLowerCase(), p.reference].filter(Boolean).join(" · "), debit: inBase(p.amount, p.baseAmount), credit: 0 })),
      ...debits.map((d) => ({ date: d.debitDate, order: 2, at: d.createdAt, kind: "Debit note", ref: d.number, description: d.reason, debit: decimalToPesewas(d.total), credit: 0 }))
    ];
    const result = this.build(entries, period, base, contact, "supplier");
    let ties: boolean | null = null;
    if (period.to.getTime() >= parseDay(new Date()).getTime()) {
      const owed = sum(bills.filter((b) => b.paymentStatus !== "PAID").map((b) => openBalanceInBase({ total: decimalToPesewas(b.total), baseTotal: decimalToPesewas(b.baseTotal), balanceDue: decimalToPesewas(b.balanceDue) })));
      ties = Math.round(Number(result.totals.closing) * 100) === owed;
    }
    return { ...result, tiesToBooks: ties };
  }

  /** Opening balance from before the period, the period's lines with a running balance, and totals. */
  private build(entries: Entry[], period: ReturnType<typeof resolvePeriod>, currency: string, contact: { id: string; code: string; name: string }, side: "customer" | "supplier") {
    // A customer's balance grows with debits; a supplier's grows with credits.
    const net = (e: Entry) => (side === "customer" ? e.debit - e.credit : e.credit - e.debit);
    const before = entries.filter((e) => e.date.getTime() < period.from.getTime());
    const within = entries
      .filter((e) => e.date.getTime() >= period.from.getTime() && e.date.getTime() <= period.to.getTime())
      .sort((a, b) => a.date.getTime() - b.date.getTime() || a.order - b.order || a.at.getTime() - b.at.getTime() || a.ref.localeCompare(b.ref));
    const opening = sum(before.map(net));
    let running = opening;
    const lines = within.map((e) => {
      running += net(e);
      return { date: dayString(e.date), kind: e.kind, ref: e.ref, description: e.description, debit: e.debit ? money(e.debit) : "", credit: e.credit ? money(e.credit) : "", balance: money(running) };
    });
    return {
      side,
      currency,
      contact,
      from: dayString(period.from),
      to: dayString(period.to),
      opening: money(opening),
      lines: lines.slice(0, 2000),
      truncated: lines.length > 2000,
      totals: { debit: money(sum(within.map((e) => e.debit))), credit: money(sum(within.map((e) => e.credit))), closing: money(running), count: lines.length }
    };
  }
}

import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { RevalueDto } from "./dto/fin-currency.dto";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { baseCurrencyOf, rateOnDay } from "./fin-currency.service";
import { rateText, revaluePayable, revalueReceivable } from "./fin-fx-math";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { ensureWhtAccount } from "./fin-wht";

export const FX_REVAL = "FIN_FX_REVAL";
export const FX_REVAL_REV = "FIN_FX_REVAL_REV";

type CurrencyResult = {
  currency: string;
  rate: string;
  rateSource: "typed" | "saved";
  receivables: { count: number; foreignOpen: string; carrying: string; adjustment: string };
  payables: { count: number; foreignOpen: string; carrying: string; adjustment: string };
};

/**
 * Period-end revaluation: open foreign-currency invoices and bills are restated at the closing rate. The difference is an
 * unrealised exchange gain or loss, posted on the closing day and reversed automatically the next day, so the real gain or
 * loss is worked out cleanly when the money actually moves (against the rate the document was first booked at).
 */
@Injectable()
export class FinRevaluationService {
  constructor(private readonly prisma: PrismaService, private readonly ledger: FinLedgerService, private readonly audit: FinAuditService) {}

  /** Receipts and credit notes that cleared foreign invoices by the closing day, as one list of (invoice, foreign amount, base value). */
  private async receiptAndCreditClearings(invoiceIds: string[], asAt: Date) {
    const [receipts, credits] = await Promise.all([
      this.prisma.finReceiptAllocation.findMany({ where: { invoiceId: { in: invoiceIds }, receipt: { status: "POSTED", receiptDate: { lte: asAt } } }, select: { invoiceId: true, amount: true, baseAmount: true } }),
      this.prisma.finCreditNote.findMany({ where: { invoiceId: { in: invoiceIds }, status: "POSTED", creditDate: { lte: asAt } }, select: { invoiceId: true, appliedToInvoice: true, baseApplied: true } })
    ]);
    return [...receipts, ...credits.map((c) => ({ invoiceId: c.invoiceId, amount: c.appliedToInvoice, baseAmount: c.baseApplied }))];
  }

  /** Payments and debit notes that cleared foreign bills by the closing day, as one list of (bill, foreign amount, base value). */
  private async paymentAndDebitClearings(billIds: string[], asAt: Date) {
    const [payments, debits] = await Promise.all([
      this.prisma.finBillAllocation.findMany({ where: { billId: { in: billIds }, payment: { status: "POSTED", paymentDate: { lte: asAt } } }, select: { billId: true, amount: true, baseAmount: true } }),
      this.prisma.finDebitNote.findMany({ where: { billId: { in: billIds }, status: "POSTED", debitDate: { lte: asAt } }, select: { billId: true, total: true, baseApplied: true } })
    ]);
    return [...payments, ...debits.map((d) => ({ billId: d.billId, amount: d.total, baseAmount: d.baseApplied }))];
  }

  /** What revaluing at the closing rates would post. Nothing is saved. */
  async preview(companyId: string, asAtStr: string, typed: Record<string, string | number> = {}) {
    const asAt = parseDay(asAtStr);
    if (asAt.getTime() > parseDay(new Date()).getTime()) throw new BadRequestException("You can only revalue up to today.");
    const base = await baseCurrencyOf(this.prisma, companyId);

    const [invoices, bills] = await Promise.all([
      this.prisma.finInvoice.findMany({ where: { companyId, status: "SENT", currency: { not: base }, issueDate: { lte: asAt } }, select: { id: true, currency: true, total: true, baseTotal: true } }),
      this.prisma.finBill.findMany({ where: { companyId, status: "POSTED", currency: { not: base }, billDate: { lte: asAt } }, select: { id: true, currency: true, total: true, baseTotal: true } })
    ]);
    // What was already paid by the closing day (a later payment does not change the position on that day).
    const [recAllocs, billAllocs] = await Promise.all([
      invoices.length ? this.receiptAndCreditClearings(invoices.map((i) => i.id), asAt) : [],
      bills.length ? this.paymentAndDebitClearings(bills.map((b) => b.id), asAt) : []
    ]);
    const paid = (rows: { amount: unknown; baseAmount: unknown }[]) => ({ foreign: rows.reduce((n, r) => n + decimalToPesewas(r.amount as never), 0), base: rows.reduce((n, r) => n + decimalToPesewas(r.baseAmount as never), 0) });

    const codes = [...new Set([...invoices, ...bills].map((d) => d.currency))].sort();
    const missing: string[] = [];
    const results: CurrencyResult[] = [];
    let arAdj = 0;
    let apAdj = 0;
    for (const code of codes) {
      let rate: string | undefined;
      let rateSource: "typed" | "saved" = "saved";
      if (typed[code] !== undefined && typed[code] !== "") {
        rate = rateText(typed[code]);
        rateSource = "typed";
      } else rate = (await rateOnDay(this.prisma, companyId, code, asAt))?.rate;
      if (!rate) {
        missing.push(code);
        continue;
      }
      const side = (docs: { id: string; currency: string; total: unknown; baseTotal: unknown }[], allocs: { id: string; amount: unknown; baseAmount: unknown }[], fn: typeof revalueReceivable) => {
        let foreignOpen = 0;
        let carrying = 0;
        let adjustment = 0;
        let count = 0;
        for (const d of docs.filter((x) => x.currency === code)) {
          const p = paid(allocs.filter((a) => a.id === d.id));
          const open = decimalToPesewas(d.total as never) - p.foreign;
          if (open <= 0) continue;
          const carry = decimalToPesewas(d.baseTotal as never) - p.base;
          foreignOpen += open;
          carrying += carry;
          adjustment += fn(open, carry, rate!);
          count++;
        }
        return { count, foreignOpen, carrying, adjustment };
      };
      const ar = side(invoices, recAllocs.map((a) => ({ id: a.invoiceId, amount: a.amount, baseAmount: a.baseAmount })), revalueReceivable);
      const ap = side(bills, billAllocs.map((a) => ({ id: a.billId, amount: a.amount, baseAmount: a.baseAmount })), revaluePayable);
      arAdj += ar.adjustment;
      apAdj += ap.adjustment;
      const f = (x: ReturnType<typeof side>) => ({ count: x.count, foreignOpen: pesewasToDecimal(x.foreignOpen), carrying: pesewasToDecimal(x.carrying), adjustment: pesewasToDecimal(x.adjustment) });
      results.push({ currency: code, rate, rateSource, receivables: f(ar), payables: f(ap) });
    }
    return { asAt: dayString(asAt), base, currencies: results, missingRates: missing, receivablesAdjustment: arAdj, payablesAdjustment: apAdj, netGain: arAdj + apAdj };
  }

  async previewPresented(companyId: string, asAt: string, typed?: Record<string, string | number>) {
    const p = await this.preview(companyId, asAt, typed);
    return { asAt: p.asAt, base: p.base, currencies: p.currencies, missingRates: p.missingRates, receivablesAdjustment: pesewasToDecimal(p.receivablesAdjustment), payablesAdjustment: pesewasToDecimal(p.payablesAdjustment), netGain: pesewasToDecimal(p.netGain) };
  }

  async post(companyId: string, userId: string, dto: RevalueDto, meta: RequestMeta) {
    const p = await this.preview(companyId, dto.asAt, dto.rates ?? {});
    if (p.missingRates.length > 0) throw new BadRequestException(`There is no exchange rate on or before ${p.asAt} for ${p.missingRates.join(", ")}. Add the rate (Settings, Currencies) or type it here.`);
    if (p.receivablesAdjustment === 0 && p.payablesAdjustment === 0) return { posted: false, message: "Nothing to adjust: the open foreign balances are already at the closing rates." };

    return this.prisma.$transaction(async (tx) => {
      const asAt = parseDay(p.asAt);
      // One live revaluation per closing day: redo it by reversing the earlier one in Journals first.
      const earlier = await tx.finJournalEntry.findMany({ where: { companyId, sourceModule: FX_REVAL, sourceId: { startsWith: p.asAt } }, select: { status: true } });
      if (earlier.some((e) => e.status === "POSTED")) throw new ConflictException(`${p.asAt} has already been revalued. Reverse that entry in Journals first if you need to redo it.`);
      const sourceId = earlier.length === 0 ? p.asAt : `${p.asAt}#${earlier.length + 1}`;

      await ensureWhtAccount(tx, companyId, userId, "fx_gain_loss");
      const lines: FinPostLine[] = [];
      if (p.receivablesAdjustment !== 0) lines.push(p.receivablesAdjustment > 0 ? { role: "receivable", debit: pesewasToDecimal(p.receivablesAdjustment), description: "Revalue foreign receivables" } : { role: "receivable", credit: pesewasToDecimal(-p.receivablesAdjustment), description: "Revalue foreign receivables" });
      if (p.payablesAdjustment !== 0) lines.push(p.payablesAdjustment > 0 ? { role: "payable", debit: pesewasToDecimal(p.payablesAdjustment), description: "Revalue foreign payables" } : { role: "payable", credit: pesewasToDecimal(-p.payablesAdjustment), description: "Revalue foreign payables" });
      lines.push(p.netGain > 0 ? { role: "fx_gain_loss", credit: pesewasToDecimal(p.netGain), description: "Unrealised exchange gain" } : { role: "fx_gain_loss", debit: pesewasToDecimal(-p.netGain), description: "Unrealised exchange loss" });
      const detail = p.currencies.map((c) => `${c.currency} at ${c.rate}`).join(", ");

      const entry = await this.ledger.post({ companyId, userId, entryDate: asAt, description: `Revaluation of foreign balances at ${p.asAt} (${detail})`.slice(0, 240), sourceModule: FX_REVAL, sourceId, lines, meta }, tx);
      // Undone the next day, so the realised gain or loss is measured against the original booking rate.
      const next = new Date(asAt.getTime() + 86_400_000);
      const reversal = await this.ledger.post(
        {
          companyId, userId, entryDate: next, description: `Reversal of the ${p.asAt} revaluation`.slice(0, 240), sourceModule: FX_REVAL_REV, sourceId, meta,
          lines: lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit, description: `Reversal: ${l.description ?? ""}`.slice(0, 240) }))
        },
        tx
      );
      await this.audit.write({ companyId, userId, area: "accounting", action: "FX_REVALUE", entityType: "FinJournalEntry", entityId: entry.id, summary: `Revalued foreign balances at ${p.asAt}: ${p.netGain >= 0 ? "gain" : "loss"} ${pesewasToDecimal(Math.abs(p.netGain))}`, after: { journal: entry.reference, reversal: reversal.reference, currencies: p.currencies.map((c) => c.currency) }, ...meta }, tx);
      return { posted: true, reference: entry.reference, reversalReference: reversal.reference, reversalDate: dayString(next), netGain: pesewasToDecimal(p.netGain) };
    });
  }
}

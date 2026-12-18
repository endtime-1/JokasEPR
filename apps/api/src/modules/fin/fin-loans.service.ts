import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { CreateLoanDto, LoanPaymentDto } from "./dto/fin-loan.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { daysBetween, interestFor, splitPayment, suggestedInstalment } from "./fin-loan-math";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { rateToBasisPoints } from "./fin-tax-math";

export const LOAN_DRAWDOWN = "FIN_LOAN";
export const LOAN_PAYMENT = "FIN_LOAN_PAYMENT";

type LoanRow = { id: string; principal: unknown; annualRatePercent: { toString(): string }; startDate: Date; termMonths: number; payments: { paymentDate: Date; principal: unknown; interestCarried: unknown; status: string }[] };

/** Where a loan stands on a given day: principal still owed and interest built up since the last payment (plus any carried over). */
function position(loan: LoanRow, asAt: string) {
  const posted = loan.payments.filter((p) => p.status === "POSTED").sort((a, b) => a.paymentDate.getTime() - b.paymentDate.getTime());
  const paidPrincipal = posted.reduce((n, p) => n + decimalToPesewas(p.principal as never), 0);
  const outstanding = decimalToPesewas(loan.principal as never) - paidPrincipal;
  const last = posted[posted.length - 1];
  const since = last ? dayString(last.paymentDate) : dayString(loan.startDate);
  const carried = last ? decimalToPesewas(last.interestCarried as never) : 0;
  const rate = loan.annualRatePercent.toString();
  const interestDue = carried + interestFor(outstanding, rate, daysBetween(since, asAt));
  return { outstanding, interestDue, since, lastPaymentDate: last ? dayString(last.paymentDate) : null };
}

/**
 * Loans the business has taken. The money received is booked when the loan is entered (bank up, loan liability up). Each repayment
 * is booked as paid and split by the system: interest first (simple daily interest on what is owed), the rest reduces the loan.
 */
@Injectable()
export class FinLoansService {
  constructor(private readonly prisma: PrismaService, private readonly ledger: FinLedgerService, private readonly audit: FinAuditService) {}

  private async account(db: FinDb | PrismaService, companyId: string, id: string, type: "ASSET" | "LIABILITY" | "EXPENSE", label: string) {
    const a = await db.finAccount.findFirst({ where: { id, companyId } });
    if (!a) throw new BadRequestException(`The ${label} account does not exist.`);
    if (a.type !== type) throw new BadRequestException(`The ${label} account must be a${type === "ASSET" ? "n asset" : type === "LIABILITY" ? " liability" : "n expense"} account.`);
    if (!a.isActive || !a.isPostable) throw new BadRequestException(`${a.code} ${a.name} cannot be posted to.`);
    return a;
  }

  async list(companyId: string) {
    const today = dayString(parseDay(new Date()));
    const loans = await this.prisma.finLoan.findMany({ where: { companyId }, orderBy: { createdAt: "desc" }, take: 100, include: { payments: { orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }] } } });
    return loans.map((l) => {
      const pos = position(l, today);
      return {
        id: l.id, lender: l.lender, description: l.description, principal: pesewasToDecimal(decimalToPesewas(l.principal)), annualRatePercent: l.annualRatePercent.toFixed(4), startDate: dayString(l.startDate), termMonths: l.termMonths, status: l.status,
        outstanding: pesewasToDecimal(pos.outstanding), interestDue: pesewasToDecimal(pos.interestDue), suggestedInstalment: pesewasToDecimal(suggestedInstalment(decimalToPesewas(l.principal), l.annualRatePercent.toString(), l.termMonths)),
        payments: l.payments.map((p) => ({ id: p.id, date: dayString(p.paymentDate), amount: p.amount.toFixed(2), interest: p.interest.toFixed(2), principal: p.principal.toFixed(2), status: p.status, reference: p.reference }))
      };
    });
  }

  async create(companyId: string, userId: string, dto: CreateLoanDto, meta: RequestMeta) {
    const principal = toPesewas(dto.principal, "principal");
    if (principal <= 0) throw new BadRequestException("The loan amount must be more than zero.");
    const bp = rateToBasisPoints(dto.annualRatePercent);
    const rate = `${Math.floor(bp / 10_000)}.${String(bp % 10_000).padStart(4, "0")}`;
    const start = parseDay(dto.startDate);
    return this.prisma.$transaction(async (tx) => {
      const received = await this.account(tx, companyId, dto.receivedIntoAccountId, "ASSET", "received-into");
      const liability = await this.account(tx, companyId, dto.liabilityAccountId, "LIABILITY", "loan");
      const interest = await this.account(tx, companyId, dto.interestAccountId, "EXPENSE", "interest");
      const loan = await tx.finLoan.create({ data: { companyId, lender: dto.lender.trim(), description: dto.description.trim(), principal: pesewasToDecimal(principal), annualRatePercent: rate, startDate: start, termMonths: dto.termMonths, liabilityAccountId: liability.id, interestAccountId: interest.id, createdById: userId } });
      const text = pesewasToDecimal(principal);
      const entry = await this.ledger.post({ companyId, userId, entryDate: start, description: `Loan from ${loan.lender}: ${loan.description}`.slice(0, 240), sourceModule: LOAN_DRAWDOWN, sourceId: loan.id, meta, lines: [{ accountId: received.id, debit: text, description: `Loan received from ${loan.lender}` }, { accountId: liability.id, credit: text, description: loan.description.slice(0, 200) }] }, tx);
      await tx.finLoan.update({ where: { id: loan.id }, data: { drawdownEntryId: entry.id } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "CREATE", entityType: "FinLoan", entityId: loan.id, summary: `Loan from ${loan.lender} of ${text} at ${rate}% for ${dto.termMonths} months`, after: { journal: entry.reference }, ...meta }, tx);
      return { id: loan.id, reference: entry.reference };
    });
  }

  async pay(companyId: string, userId: string, id: string, dto: LoanPaymentDto, meta: RequestMeta) {
    const amount = toPesewas(dto.amount, "amount");
    if (amount <= 0) throw new BadRequestException("The amount must be more than zero.");
    const date = parseDay(dto.paymentDate);
    if (date.getTime() > parseDay(new Date()).getTime()) throw new BadRequestException("A payment cannot be dated in the future.");
    return this.prisma.$transaction(async (tx) => {
      // Lock the loan row so two payments entered together cannot both read the same balance.
      await tx.$queryRaw`SELECT id FROM fin_loans WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`;
      const loan = await tx.finLoan.findFirst({ where: { id, companyId }, include: { payments: true } });
      if (!loan) throw new NotFoundException("Loan not found.");
      if (loan.status !== "ACTIVE") throw new ConflictException("This loan is fully repaid.");
      const paidFrom = await this.account(tx, companyId, dto.paidFromAccountId, "ASSET", "paid-from");
      const pos = position(loan, dayString(date));
      if (date.getTime() < loan.startDate.getTime()) throw new BadRequestException("A payment cannot be dated before the loan started.");
      if (pos.lastPaymentDate && dayString(date) < pos.lastPaymentDate) throw new BadRequestException(`Payments must be entered in date order. The last one was on ${pos.lastPaymentDate}.`);
      const split = splitPayment(amount, pos.interestDue, pos.outstanding);
      if (split.principal > pos.outstanding) throw new BadRequestException(`That is more than is owed. On ${dayString(date)} the loan has ${pesewasToDecimal(pos.outstanding)} principal and ${pesewasToDecimal(pos.interestDue)} interest to pay, ${pesewasToDecimal(pos.outstanding + pos.interestDue)} to clear it.`);

      const lines: FinPostLine[] = [];
      if (split.principal > 0) lines.push({ accountId: loan.liabilityAccountId, debit: pesewasToDecimal(split.principal), description: `Repayment to ${loan.lender}` });
      if (split.interest > 0) lines.push({ accountId: loan.interestAccountId, debit: pesewasToDecimal(split.interest), description: `Interest to ${loan.lender}` });
      lines.push({ accountId: paidFrom.id, credit: pesewasToDecimal(amount), description: `Loan payment to ${loan.lender}` });
      const row = await tx.finLoanPayment.create({ data: { loanId: id, paymentDate: date, amount: pesewasToDecimal(amount), interest: pesewasToDecimal(split.interest), principal: pesewasToDecimal(split.principal), interestCarried: pesewasToDecimal(split.interestCarried), paidFromAccountId: paidFrom.id, reference: dto.reference?.trim() || null } });
      const entry = await this.ledger.post({ companyId, userId, entryDate: date, description: `Loan payment to ${loan.lender}`.slice(0, 240), sourceModule: LOAN_PAYMENT, sourceId: row.id, meta, lines }, tx);
      await tx.finLoanPayment.update({ where: { id: row.id }, data: { journalEntryId: entry.id } });
      if (pos.outstanding - split.principal === 0 && split.interestCarried === 0) await tx.finLoan.update({ where: { id }, data: { status: "PAID" } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "LOAN_PAYMENT", entityType: "FinLoan", entityId: id, summary: `Paid ${pesewasToDecimal(amount)} to ${loan.lender}: ${pesewasToDecimal(split.principal)} principal, ${pesewasToDecimal(split.interest)} interest`, after: { journal: entry.reference }, ...meta }, tx);
      return { id: row.id, reference: entry.reference, interest: pesewasToDecimal(split.interest), principal: pesewasToDecimal(split.principal), interestCarried: pesewasToDecimal(split.interestCarried) };
    });
  }

  /** Only the latest payment can be voided, so the interest chain stays exact. Void older ones newest first. */
  async voidPayment(companyId: string, userId: string, loanId: string, paymentId: string, reason: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fin_loans WHERE id = ${loanId} AND companyId = ${companyId} FOR UPDATE`;
      const loan = await tx.finLoan.findFirst({ where: { id: loanId, companyId }, include: { payments: true } });
      if (!loan) throw new NotFoundException("Loan not found.");
      const target = loan.payments.find((p) => p.id === paymentId);
      if (!target || target.status !== "POSTED") throw new NotFoundException("Payment not found, or already voided.");
      const latest = loan.payments.filter((p) => p.status === "POSTED").sort((a, b) => b.paymentDate.getTime() - a.paymentDate.getTime() || b.createdAt.getTime() - a.createdAt.getTime())[0];
      if (latest.id !== paymentId) throw new ConflictException("Void the newest payment first: later payments depend on it.");
      if (target.journalEntryId) await this.ledger.reverse(companyId, userId, target.journalEntryId, reason, meta, tx);
      await tx.finLoanPayment.update({ where: { id: paymentId }, data: { status: "VOID" } });
      if (loan.status === "PAID") await tx.finLoan.update({ where: { id: loanId }, data: { status: "ACTIVE" } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "VOID", entityType: "FinLoanPayment", entityId: paymentId, summary: `Voided loan payment to ${loan.lender}: ${reason}`, ...meta }, tx);
      return { ok: true };
    });
  }
}

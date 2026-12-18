import { randomUUID } from "crypto";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { CreateExpenseDto, ExpenseQueryDto } from "./dto/fin-purchases.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { isControlRole } from "./fin-control-roles";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { assertCostCentre } from "./fin-cost-centres.service";
import { FinNumberingService } from "./fin-numbering.service";
import { taxOnNet } from "./fin-tax-math";
import { FinTaxService } from "./fin-tax.service";

const money = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? "0.00" : pesewasToDecimal(decimalToPesewas(d)));
export const DEFAULT_EXPENSE_LIMIT_PESEWAS = 50_000;

/**
 * Expenses: something paid for straight away from cash, bank or mobile money.
 *   Dr expense (plus tax that cannot be claimed back)   Dr tax account (tax that can be claimed back)   Cr the money account.
 * Up to the approval limit it goes straight to the books. Above it, it waits PENDING until a different person approves it.
 */
@Injectable()
export class FinExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService,
    private readonly numbering: FinNumberingService,
    private readonly ledger: FinLedgerService,
    private readonly tax: FinTaxService
  ) {}

  // ─── settings ───────────────────────────────────────────────────────────────

  async getSettings(companyId: string) {
    const s = await this.prisma.finPurchaseSettings.findUnique({ where: { companyId } });
    return { expenseApprovalLimit: s ? money(s.expenseApprovalLimit) : pesewasToDecimal(DEFAULT_EXPENSE_LIMIT_PESEWAS) };
  }

  async setSettings(companyId: string, userId: string, limit: string | number, meta: RequestMeta) {
    const pesewas = toPesewas(limit, "The approval limit");
    if (pesewas < 0) throw new BadRequestException("The approval limit cannot be negative.");
    const before = await this.getSettings(companyId);
    await this.prisma.$transaction(async (tx) => {
      await tx.finPurchaseSettings.upsert({
        where: { companyId },
        update: { expenseApprovalLimit: pesewasToDecimal(pesewas), updatedById: userId },
        create: { companyId, expenseApprovalLimit: pesewasToDecimal(pesewas), updatedById: userId }
      });
      await this.audit.write({ companyId, userId, area: "purchases", action: "SET_EXPENSE_LIMIT", entityType: "FinPurchaseSettings", entityId: companyId, summary: `Expense approval limit changed from ${before.expenseApprovalLimit} to ${pesewasToDecimal(pesewas)}`, before, after: { expenseApprovalLimit: pesewasToDecimal(pesewas) }, ...meta }, tx);
    });
    return this.getSettings(companyId);
  }

  // ─── reading ────────────────────────────────────────────────────────────────

  async list(companyId: string, q: ExpenseQueryDto) {
    const take = Math.min(Math.max(1, q.take ?? 50), 200);
    const page = Math.max(1, q.page ?? 1);
    const search = q.search?.trim();
    const status = q.status && ["PENDING", "POSTED", "REJECTED", "VOID"].includes(q.status.toUpperCase()) ? (q.status.toUpperCase() as "PENDING" | "POSTED" | "REJECTED" | "VOID") : undefined;
    const where: Prisma.FinExpenseWhereInput = {
      companyId,
      ...(status ? { status } : {}),
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.from || q.to ? { expenseDate: { ...(q.from ? { gte: parseDay(q.from) } : {}), ...(q.to ? { lte: parseDay(q.to) } : {}) } } : {}),
      ...(search ? { OR: [{ number: { contains: search } }, { payeeName: { contains: search } }, { description: { contains: search } }] } : {})
    };
    const [rows, total, pending, posted] = await Promise.all([
      this.prisma.finExpense.findMany({ where, orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * take, take }),
      this.prisma.finExpense.count({ where }),
      this.prisma.finExpense.aggregate({ where: { companyId, status: "PENDING" }, _sum: { total: true }, _count: true }),
      this.prisma.finExpense.aggregate({ where: { ...where, status: "POSTED" }, _sum: { total: true } })
    ]);
    return {
      rows: rows.map(presentExpense),
      total,
      page,
      take,
      totals: { posted: money(posted._sum.total), pendingCount: pending._count, pendingAmount: money(pending._sum.total) }
    };
  }

  async get(companyId: string, id: string, db: FinDb | PrismaService = this.prisma) {
    const e = await db.finExpense.findFirst({ where: { id, companyId }, include: { contact: { select: { id: true, code: true, name: true } } } });
    if (!e) throw new NotFoundException("Expense not found.");
    return { ...presentExpense(e), contact: e.contact };
  }

  // ─── entering ───────────────────────────────────────────────────────────────

  async create(companyId: string, userId: string, dto: CreateExpenseDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const date = parseDay(dto.expenseDate);
      const net = toPesewas(dto.amount, "The amount");
      if (net <= 0) throw new BadRequestException("Enter an amount above zero.");
      let payee = dto.payeeName?.trim() || "";
      let contactId: string | null = null;
      if (dto.contactId) {
        const c = await tx.finContact.findFirst({ where: { id: dto.contactId, companyId } });
        if (!c) throw new BadRequestException("That supplier does not exist.");
        if (!c.isActive) throw new BadRequestException(`${c.name} is switched off.`);
        contactId = c.id;
        payee = payee || c.name;
      }
      if (!payee) throw new BadRequestException("Say who was paid: choose a supplier or type a name.");

      await this.checkAccounts(tx, companyId, dto.accountId, dto.paidFromAccountId);
      const costCentreId = await assertCostCentre(tx, companyId, dto.costCentreId);

      let rate = "0.0000";
      let recoverable = false;
      if (dto.taxCodeId) {
        const t = await this.tax.resolve(companyId, dto.taxCodeId, date, tx);
        if (t.appliesTo === "SALES") throw new BadRequestException(`The tax code ${t.code} is for sales only.`);
        rate = t.ratePercent;
        recoverable = t.isRecoverable;
      }
      const taxAmt = dto.taxCodeId ? taxOnNet(net, rate) : 0;
      const total = net + taxAmt;
      if (recoverable && taxAmt > 0) await this.assertTaxAccount(tx, companyId);

      const limit = decimalToPesewas((await tx.finPurchaseSettings.findUnique({ where: { companyId } }))?.expenseApprovalLimit ?? pesewasToDecimal(DEFAULT_EXPENSE_LIMIT_PESEWAS));
      const needsApproval = total > limit;
      if (!needsApproval) await this.ledger.assertOpenPeriod(companyId, date, tx);

      const id = randomUUID();
      const number = await this.numbering.next(companyId, "EXPENSE", tx, date);
      const base = {
        id, companyId, number, contactId, payeeName: payee.slice(0, 160), expenseDate: date, accountId: dto.accountId, costCentreId,
        description: dto.description.trim(), amount: pesewasToDecimal(net), taxCodeId: dto.taxCodeId ?? null, taxRatePercent: rate, taxRecoverable: recoverable,
        taxAmount: pesewasToDecimal(taxAmt), total: pesewasToDecimal(total), paidFromAccountId: dto.paidFromAccountId, method: dto.method,
        reference: dto.reference?.trim() || null, notes: dto.notes?.trim() || null, createdById: userId
      };
      if (needsApproval) {
        await tx.finExpense.create({ data: { ...base, status: "PENDING" } });
        await this.audit.write({ companyId, userId, area: "purchases", action: "CREATE_PENDING", entityType: "FinExpense", entityId: id, summary: `Expense ${number} of ${pesewasToDecimal(total)} to ${payee} is waiting for approval`, after: { total: pesewasToDecimal(total), limit: pesewasToDecimal(limit) }, ...meta }, tx);
      } else {
        const entry = await this.postEntry(tx, companyId, userId, base, meta);
        await tx.finExpense.create({ data: { ...base, status: "POSTED", approvedAt: new Date(), journalEntryId: entry.id } });
        await this.audit.write({ companyId, userId, area: "purchases", action: "POST", entityType: "FinExpense", entityId: id, summary: `Posted expense ${number}: ${pesewasToDecimal(total)} to ${payee}`, after: { total: pesewasToDecimal(total), journal: entry.reference }, ...meta }, tx);
      }
      return this.get(companyId, id, tx);
    });
  }

  /** Posts a waiting expense. The approver must be a different person from whoever entered it. */
  async approve(companyId: string, userId: string, id: string, meta: RequestMeta, ownAllowed = false) {
    return this.prisma.$transaction(async (tx) => {
      const status = await this.lockStatus(tx, companyId, id);
      if (status !== "PENDING") throw new ConflictException("This expense is not waiting for approval.");
      const e = await tx.finExpense.findFirstOrThrow({ where: { id, companyId } });
      if (e.createdById === userId && !ownAllowed) throw new ForbiddenException("You entered this expense, so someone else has to approve it.");
      await this.ledger.assertOpenPeriod(companyId, e.expenseDate, tx);
      if (e.taxRecoverable && decimalToPesewas(e.taxAmount) > 0) await this.assertTaxAccount(tx, companyId);
      await this.checkAccounts(tx, companyId, e.accountId, e.paidFromAccountId);
      const entry = await this.postEntry(tx, companyId, userId, e, meta);
      await tx.finExpense.update({ where: { id }, data: { status: "POSTED", approvedById: userId, approvedAt: new Date(), journalEntryId: entry.id } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "APPROVE", entityType: "FinExpense", entityId: id, summary: `Approved and posted expense ${e.number}: ${money(e.total)} to ${e.payeeName}`, after: { journal: entry.reference }, ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }

  async reject(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const status = await this.lockStatus(tx, companyId, id);
      if (status !== "PENDING") throw new ConflictException("This expense is not waiting for approval.");
      const e = await tx.finExpense.findFirstOrThrow({ where: { id, companyId } });
      await tx.finExpense.update({ where: { id }, data: { status: "REJECTED", rejectedReason: reason.trim() } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "REJECT", entityType: "FinExpense", entityId: id, summary: `Rejected expense ${e.number}: ${reason}`.slice(0, 500), ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }

  /** A waiting or rejected expense never reached the books, so it can simply be deleted. */
  async deletePending(companyId: string, userId: string, id: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const status = await this.lockStatus(tx, companyId, id);
      if (status !== "PENDING" && status !== "REJECTED") throw new BadRequestException("A posted expense is voided, not deleted.");
      const e = await tx.finExpense.findFirstOrThrow({ where: { id, companyId } });
      await tx.finAttachment.deleteMany({ where: { companyId, entityType: "EXPENSE", entityId: id } });
      await tx.finExpense.delete({ where: { id } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "DELETE_PENDING", entityType: "FinExpense", entityId: id, summary: `Deleted ${status.toLowerCase()} expense ${e.number} (${money(e.total)})`, ...meta }, tx);
      return { deleted: true };
    });
  }

  async voidExpense(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const status = await this.lockStatus(tx, companyId, id);
      if (status === "VOID") throw new BadRequestException("This expense is already void.");
      if (status !== "POSTED") throw new BadRequestException("Only a posted expense can be voided. Reject or delete one that is waiting.");
      const e = await tx.finExpense.findFirstOrThrow({ where: { id, companyId } });
      if (e.journalEntryId) await this.ledger.reverse(companyId, userId, e.journalEntryId, `Expense ${e.number} voided: ${reason}`, meta, tx);
      await tx.finExpense.update({ where: { id }, data: { status: "VOID", voidedAt: new Date(), voidReason: reason.trim() } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "VOID", entityType: "FinExpense", entityId: id, summary: `Voided expense ${e.number} (${e.payeeName}): ${reason}`.slice(0, 500), ...meta }, tx);
      return this.get(companyId, id, tx);
    });
  }

  // ─── helpers ────────────────────────────────────────────────────────────────

  private async lockStatus(db: FinDb, companyId: string, id: string): Promise<string> {
    const rows = await db.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status FROM fin_expenses WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`);
    if (rows.length === 0) throw new NotFoundException("Expense not found.");
    return rows[0].status;
  }

  private async checkAccounts(db: FinDb, companyId: string, expenseAccountId: string, paidFromAccountId: string) {
    const exp = await db.finAccount.findFirst({ where: { id: expenseAccountId, companyId } });
    if (!exp) throw new BadRequestException("The expense account does not exist.");
    // A cash, bank or mobile money account is where the money comes from, never what it was spent on.
    if (await db.finPaymentAccount.findFirst({ where: { companyId, ledgerAccountId: exp.id }, select: { id: true } })) throw new BadRequestException(`${exp.code} ${exp.name} is a cash, bank or mobile money account and cannot be used as an expense account.`);
    if (exp.type !== "EXPENSE" && exp.type !== "ASSET") throw new BadRequestException(`${exp.code} ${exp.name} is not an expense or asset account.`);
    if (!exp.isActive || !exp.isPostable) throw new BadRequestException(`${exp.code} ${exp.name} cannot be posted to.`);
    if (isControlRole(exp.systemRole) || ["cash", "bank", "mobile_money", "petty_cash"].includes(exp.systemRole ?? "")) throw new BadRequestException(`${exp.code} ${exp.name} is a control or money account and cannot be used as an expense account.`);
    const from = await db.finAccount.findFirst({ where: { id: paidFromAccountId, companyId } });
    if (!from) throw new BadRequestException("Choose the cash, bank or mobile money account the money leaves from.");
    if (from.type !== "ASSET" || !from.isPostable || !from.isActive) throw new BadRequestException(`${from.code} ${from.name} cannot pay out money. Choose a cash, bank or mobile money account.`);
    if (from.systemRole === "receivable" || from.systemRole === "supplier_advances" || from.systemRole?.startsWith("inventory")) throw new BadRequestException(`${from.code} ${from.name} is not a cash or bank account.`);
  }

  private async assertTaxAccount(db: FinDb, companyId: string) {
    const a = await db.finAccount.findFirst({ where: { companyId, systemRole: "tax_payable" }, select: { code: true, name: true, isActive: true } });
    if (!a || !a.isActive) throw new BadRequestException(`This expense has tax that can be claimed back, which is booked to ${a ? `${a.code} ${a.name}` : "the VAT account"}. That account is switched off. Switch it on in the Chart of Accounts, or choose a tax code that is not claimable.`);
  }

  private async postEntry(
    tx: FinDb, companyId: string, userId: string,
    e: { id: string; number: string; payeeName: string; expenseDate: Date; accountId: string; paidFromAccountId: string; costCentreId?: string | null; amount: unknown; taxAmount: unknown; taxRecoverable: boolean; total: unknown; description: string },
    meta: RequestMeta
  ) {
    const net = decimalToPesewas(e.amount as never);
    const taxAmt = decimalToPesewas(e.taxAmount as never);
    const total = decimalToPesewas(e.total as never);
    const note = `${e.number} ${e.payeeName}`;
    const lines: FinPostLine[] = [
      { accountId: e.accountId, debit: pesewasToDecimal(net + (e.taxRecoverable ? 0 : taxAmt)), description: e.description.slice(0, 200), costCentreId: e.costCentreId },
      ...(e.taxRecoverable && taxAmt > 0 ? [{ role: "tax_payable", debit: pesewasToDecimal(taxAmt), description: "Tax claimed back on purchases" } as FinPostLine] : []),
      { accountId: e.paidFromAccountId, credit: pesewasToDecimal(total), description: note }
    ];
    return this.ledger.post({ companyId, userId, entryDate: e.expenseDate, description: `Expense ${e.number} - ${e.payeeName}`, sourceModule: "FIN_EXPENSE", sourceId: e.id, lines, meta }, tx);
  }
}

export function presentExpense(e: Prisma.FinExpenseGetPayload<object>) {
  return {
    id: e.id,
    number: e.number,
    contactId: e.contactId,
    payeeName: e.payeeName,
    expenseDate: dayString(e.expenseDate),
    accountId: e.accountId,
    description: e.description,
    amount: money(e.amount),
    taxCodeId: e.taxCodeId,
    taxRatePercent: Number(e.taxRatePercent).toFixed(4),
    taxRecoverable: e.taxRecoverable,
    taxAmount: money(e.taxAmount),
    total: money(e.total),
    paidFromAccountId: e.paidFromAccountId,
    method: e.method,
    reference: e.reference,
    notes: e.notes,
    status: e.status,
    approvedById: e.approvedById,
    approvedAt: e.approvedAt,
    rejectedReason: e.rejectedReason,
    journalEntryId: e.journalEntryId,
    voidedAt: e.voidedAt,
    voidReason: e.voidReason,
    createdById: e.createdById,
    createdAt: e.createdAt
  };
}

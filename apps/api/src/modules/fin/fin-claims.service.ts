import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { ClaimLineDto, CreateClaimDto, PayClaimDto, UpdateClaimDto } from "./dto/fin-claim.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { assertCostCentre } from "./fin-cost-centres.service";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { FinNumberingService } from "./fin-numbering.service";
import { ensureWhtAccount } from "./fin-wht";

export const CLAIM = "FIN_CLAIM";
export const CLAIM_PAY = "FIN_CLAIM_PAY";

type ClaimWithLines = { id: string; number: string; claimant: string; description: string; status: string; total: unknown; rejectedReason: string | null; submittedAt: Date | null; approvedAt: Date | null; paidAt: Date | null; paymentReference: string | null; createdById: string | null; lines: { id: string; lineNo: number; expenseDate: Date; description: string; accountId: string; amount: unknown; costCentreId: string | null }[] };

/**
 * Staff expense claims. Someone paid for something out of their own pocket: they list what they spent, a different person approves,
 * and when approved the costs are booked and the business owes the money back. Paying it back clears that debt from a bank or cash account.
 */
@Injectable()
export class FinClaimsService {
  constructor(private readonly prisma: PrismaService, private readonly ledger: FinLedgerService, private readonly numbering: FinNumberingService, private readonly audit: FinAuditService) {}

  private present(c: ClaimWithLines, accounts: Map<string, string>, receipts = 0) {
    return {
      receipts, id: c.id, number: c.number, claimant: c.claimant, description: c.description, status: c.status, total: decimalToPesewas(c.total as never) / 100,
      rejectedReason: c.rejectedReason, submittedAt: c.submittedAt, approvedAt: c.approvedAt, paidAt: c.paidAt ? dayString(c.paidAt) : null, paymentReference: c.paymentReference, createdById: c.createdById,
      lines: c.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, expenseDate: dayString(l.expenseDate), description: l.description, accountId: l.accountId, account: accounts.get(l.accountId) ?? "", amount: decimalToPesewas(l.amount as never) / 100, costCentreId: l.costCentreId }))
    };
  }
  private async names(companyId: string, claims: ClaimWithLines[]) {
    const ids = [...new Set(claims.flatMap((c) => c.lines.map((l) => l.accountId)))];
    const rows = ids.length ? await this.prisma.finAccount.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, code: true, name: true } }) : [];
    return new Map(rows.map((a) => [a.id, `${a.code} ${a.name}`]));
  }

  async list(companyId: string, status?: string) {
    const rows = await this.prisma.finExpenseClaim.findMany({ where: { companyId, ...(status && status !== "all" ? { status } : {}) }, orderBy: { createdAt: "desc" }, take: 200, include: { lines: { orderBy: { lineNo: "asc" } } } });
    const names = await this.names(companyId, rows);
    const counts = rows.length ? await this.prisma.finAttachment.groupBy({ by: ["entityId"], where: { companyId, entityType: "CLAIM", entityId: { in: rows.map((r) => r.id) } }, _count: { _all: true } }) : [];
    const receipts = new Map(counts.map((g) => [g.entityId, g._count._all]));
    return rows.map((r) => this.present(r, names, receipts.get(r.id) ?? 0));
  }

  async getRules(companyId: string) {
    const s = await this.prisma.finPurchaseSettings.findUnique({ where: { companyId }, select: { claimsRequireReceipt: true } });
    return { requireReceipt: s?.claimsRequireReceipt ?? false };
  }

  async setRules(companyId: string, userId: string, requireReceipt: boolean, meta: RequestMeta) {
    await this.prisma.$transaction(async (tx) => {
      await tx.finPurchaseSettings.upsert({ where: { companyId }, update: { claimsRequireReceipt: requireReceipt, updatedById: userId }, create: { companyId, claimsRequireReceipt: requireReceipt, updatedById: userId } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "SET_CLAIM_RULES", entityType: "FinPurchaseSettings", entityId: companyId, summary: `Claims ${requireReceipt ? "now need" : "no longer need"} a receipt before they can be submitted`, ...meta }, tx);
    });
    return this.getRules(companyId);
  }

  private async get(companyId: string, id: string, db: FinDb | PrismaService = this.prisma) {
    const c = await db.finExpenseClaim.findFirst({ where: { id, companyId }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    if (!c) throw new NotFoundException("Claim not found.");
    return c;
  }
  async getOne(companyId: string, id: string) {
    const c = await this.get(companyId, id);
    const receipts = await this.prisma.finAttachment.count({ where: { companyId, entityType: "CLAIM", entityId: id } });
    return this.present(c, await this.names(companyId, [c]), receipts);
  }

  /** Checks the lines and returns them ready to store, plus the total in pesewas. */
  private async prepareLines(db: FinDb, companyId: string, lines: ClaimLineDto[]) {
    const accountIds = [...new Set(lines.map((l) => l.accountId))];
    const accounts = await db.finAccount.findMany({ where: { companyId, id: { in: accountIds } } });
    const payment = await db.finPaymentAccount.findMany({ where: { companyId, ledgerAccountId: { in: accountIds } }, select: { ledgerAccountId: true } });
    const moneyIds = new Set(payment.map((p) => p.ledgerAccountId));
    let total = 0;
    const out = [];
    for (const [i, l] of lines.entries()) {
      const a = accounts.find((x) => x.id === l.accountId);
      if (!a) throw new BadRequestException(`Line ${i + 1}: that account does not exist.`);
      if (a.type !== "EXPENSE" && a.type !== "ASSET") throw new BadRequestException(`Line ${i + 1}: ${a.code} ${a.name} is not an expense or asset account.`);
      if (!a.isActive || !a.isPostable) throw new BadRequestException(`Line ${i + 1}: ${a.code} ${a.name} cannot be posted to.`);
      if (moneyIds.has(a.id) || ["cash", "bank", "mobile_money", "petty_cash", "receivable", "payable"].includes(a.systemRole ?? "")) throw new BadRequestException(`Line ${i + 1}: ${a.code} ${a.name} is a money or control account, not something money is spent on.`);
      const amount = toPesewas(l.amount, `Line ${i + 1} amount`);
      if (amount <= 0) throw new BadRequestException(`Line ${i + 1}: the amount must be more than zero.`);
      const day = parseDay(l.expenseDate);
      if (day.getTime() > parseDay(new Date()).getTime()) throw new BadRequestException(`Line ${i + 1}: the date cannot be in the future.`);
      total += amount;
      out.push({ lineNo: i + 1, expenseDate: day, description: l.description.trim(), accountId: a.id, amount: pesewasToDecimal(amount), costCentreId: await assertCostCentre(db, companyId, l.costCentreId) });
    }
    return { lines: out, total };
  }

  async create(companyId: string, userId: string, userName: string, dto: CreateClaimDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const { lines, total } = await this.prepareLines(tx, companyId, dto.lines);
      const number = await this.numbering.next(companyId, "CLAIM", tx);
      const row = await tx.finExpenseClaim.create({ data: { companyId, number, claimant: (dto.claimant?.trim() || userName).slice(0, 160), description: dto.description.trim(), total: pesewasToDecimal(total), createdById: userId, lines: { create: lines } } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "CREATE", entityType: "FinExpenseClaim", entityId: row.id, summary: `Started claim ${number} for ${pesewasToDecimal(total)}`, ...meta }, tx);
      return { id: row.id, number };
    });
  }

  async update(companyId: string, userId: string, id: string, dto: UpdateClaimDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.get(companyId, id, tx);
      if (c.status !== "DRAFT" && c.status !== "REJECTED") throw new ConflictException("Only a draft or rejected claim can be changed.");
      if (c.createdById !== userId) throw new ForbiddenException("Only the person who entered a claim can change it.");
      const data: { claimant?: string; description?: string; total?: string; status?: string; rejectedReason?: null } = {};
      if (dto.claimant !== undefined && dto.claimant.trim()) data.claimant = dto.claimant.trim().slice(0, 160);
      if (dto.description) data.description = dto.description.trim();
      if (dto.lines) {
        const { lines, total } = await this.prepareLines(tx, companyId, dto.lines);
        await tx.finExpenseClaimLine.deleteMany({ where: { claimId: id } });
        await tx.finExpenseClaimLine.createMany({ data: lines.map((l) => ({ ...l, claimId: id })) });
        data.total = pesewasToDecimal(total);
      }
      if (c.status === "REJECTED") { data.status = "DRAFT"; data.rejectedReason = null; }
      await tx.finExpenseClaim.update({ where: { id }, data });
      await this.audit.write({ companyId, userId, area: "purchases", action: "UPDATE", entityType: "FinExpenseClaim", entityId: id, summary: `Changed claim ${c.number}`, ...meta }, tx);
      return { ok: true };
    });
  }

  async submit(companyId: string, userId: string, id: string, meta: RequestMeta) {
    const c = await this.get(companyId, id);
    if (c.status !== "DRAFT") throw new ConflictException("Only a draft can be submitted.");
    if (c.createdById !== userId) throw new ForbiddenException("Only the person who entered a claim can submit it.");
    if ((await this.getRules(companyId)).requireReceipt && (await this.prisma.finAttachment.count({ where: { companyId, entityType: "CLAIM", entityId: id } })) === 0) throw new BadRequestException("Attach at least one receipt before submitting this claim (a photo or PDF of what was bought).");
    await this.prisma.finExpenseClaim.updateMany({ where: { id, companyId, status: "DRAFT" }, data: { status: "SUBMITTED", submittedAt: new Date() } });
    await this.audit.write({ companyId, userId, area: "purchases", action: "SUBMIT", entityType: "FinExpenseClaim", entityId: id, summary: `Submitted claim ${c.number} for approval`, ...meta });
    return { ok: true };
  }

  async remove(companyId: string, userId: string, id: string, meta: RequestMeta) {
    const c = await this.get(companyId, id);
    if (!["DRAFT", "REJECTED", "SUBMITTED"].includes(c.status)) throw new ConflictException("An approved claim has been booked. Void it instead.");
    if (c.createdById !== userId) throw new ForbiddenException("Only the person who entered a claim can delete it.");
    await this.prisma.$transaction([this.prisma.finAttachment.deleteMany({ where: { companyId, entityType: "CLAIM", entityId: id } }), this.prisma.finExpenseClaim.delete({ where: { id } })]);
    await this.audit.write({ companyId, userId, area: "purchases", action: "DELETE", entityType: "FinExpenseClaim", entityId: id, summary: `Deleted claim ${c.number}`, ...meta });
    return { deleted: true };
  }

  async reject(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    const c = await this.get(companyId, id);
    const moved = await this.prisma.finExpenseClaim.updateMany({ where: { id, companyId, status: "SUBMITTED" }, data: { status: "REJECTED", rejectedReason: reason.trim() } });
    if (moved.count !== 1) throw new ConflictException("Only a submitted claim can be rejected.");
    await this.audit.write({ companyId, userId, area: "purchases", action: "REJECT", entityType: "FinExpenseClaim", entityId: id, summary: `Rejected claim ${c.number}: ${reason.trim()}`, ...meta });
    return { ok: true };
  }

  /** Books the costs and the debt to the claimant. A different person from whoever entered it must approve. */
  async approve(companyId: string, userId: string, id: string, meta: RequestMeta, ownAllowed = false) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fin_expense_claims WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`;
      const c = await this.get(companyId, id, tx);
      if (c.status !== "SUBMITTED") throw new ConflictException("Only a submitted claim can be approved.");
      if (c.createdById === userId && !ownAllowed) throw new ForbiddenException("You entered this claim, so someone else has to approve it.");
      const total = decimalToPesewas(c.total);
      const payable = await ensureWhtAccount(tx, companyId, userId, "claims_payable");
      const lines: FinPostLine[] = c.lines.map((l) => ({ accountId: l.accountId, debit: l.amount.toString(), description: l.description.slice(0, 200), costCentreId: l.costCentreId }));
      lines.push({ accountId: payable, credit: pesewasToDecimal(total), description: `Owed to ${c.claimant}`.slice(0, 200) });
      // Dated by the latest expense, unless that period is already closed, in which case today.
      const latest = c.lines.reduce((m, l) => (l.expenseDate.getTime() > m.getTime() ? l.expenseDate : m), c.lines[0].expenseDate);
      const locked = await this.ledger.lockedThrough(companyId, tx);
      const entryDate = locked && latest.getTime() <= locked.getTime() ? parseDay(new Date()) : latest;
      const entry = await this.ledger.post({ companyId, userId, entryDate, description: `Expense claim ${c.number} - ${c.claimant}`.slice(0, 240), sourceModule: CLAIM, sourceId: c.id, lines, meta }, tx);
      await tx.finExpenseClaim.update({ where: { id }, data: { status: "APPROVED", approvedById: userId, approvedAt: new Date(), journalEntryId: entry.id } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "APPROVE", entityType: "FinExpenseClaim", entityId: id, summary: `Approved claim ${c.number}: ${pesewasToDecimal(total)} owed to ${c.claimant}`, after: { journal: entry.reference }, ...meta }, tx);
      return { ok: true, reference: entry.reference };
    });
  }

  async pay(companyId: string, userId: string, id: string, dto: PayClaimDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fin_expense_claims WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`;
      const c = await this.get(companyId, id, tx);
      if (c.status !== "APPROVED") throw new ConflictException("Only an approved claim can be paid.");
      const from = await tx.finAccount.findFirst({ where: { id: dto.paidFromAccountId, companyId } });
      if (!from || from.type !== "ASSET" || !from.isActive || !from.isPostable) throw new BadRequestException("Choose the cash, bank or mobile money account the money leaves from.");
      const day = parseDay(dto.paidOn);
      if (day.getTime() > parseDay(new Date()).getTime()) throw new BadRequestException("The payment cannot be dated in the future.");
      if (c.approvedAt && day.getTime() < parseDay(c.approvedAt).getTime()) throw new BadRequestException("The payment cannot be dated before the claim was approved.");
      const payable = await ensureWhtAccount(tx, companyId, userId, "claims_payable");
      const text = pesewasToDecimal(decimalToPesewas(c.total));
      const entry = await this.ledger.post({ companyId, userId, entryDate: day, description: `Paid claim ${c.number} to ${c.claimant}`.slice(0, 240), sourceModule: CLAIM_PAY, sourceId: c.id, meta, lines: [{ accountId: payable, debit: text, description: `Claim ${c.number}` }, { accountId: from.id, credit: text, description: `Paid ${c.claimant}`.slice(0, 200) }] }, tx);
      await tx.finExpenseClaim.update({ where: { id }, data: { status: "PAID", paidAt: day, paidFromAccountId: from.id, payEntryId: entry.id, paymentReference: dto.reference?.trim() || null } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "PAY", entityType: "FinExpenseClaim", entityId: id, summary: `Paid claim ${c.number}: ${text} to ${c.claimant}`, after: { journal: entry.reference }, ...meta }, tx);
      return { ok: true, reference: entry.reference };
    });
  }

  /** Undoes an approved claim that has not been paid yet. A paid claim needs its payment reversed first, in Journals. */
  async voidClaim(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fin_expense_claims WHERE id = ${id} AND companyId = ${companyId} FOR UPDATE`;
      const c = await this.get(companyId, id, tx);
      if (c.status === "PAID") throw new ConflictException("This claim has been paid. Reverse the payment in Journals first.");
      if (c.status !== "APPROVED") throw new ConflictException("Only an approved, unpaid claim needs voiding. Delete a draft instead.");
      const row = await tx.finExpenseClaim.findFirstOrThrow({ where: { id }, select: { journalEntryId: true } });
      if (row.journalEntryId) await this.ledger.reverse(companyId, userId, row.journalEntryId, reason, meta, tx);
      await tx.finExpenseClaim.update({ where: { id }, data: { status: "VOID", rejectedReason: reason.trim() } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "VOID", entityType: "FinExpenseClaim", entityId: id, summary: `Voided claim ${c.number}: ${reason.trim()}`, ...meta }, tx);
      return { ok: true };
    });
  }
}

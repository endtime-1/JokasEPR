import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { CreateAccrualDto, CreatePrepaymentDto } from "./dto/fin-deferral.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { buildSchedule } from "./fin-deferral-math";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";

export const DEFERRAL_RELEASE = "FIN_DEFERRAL";
export const ACCRUAL = "FIN_ACCRUAL";
export const ACCRUAL_REV = "FIN_ACCRUAL_REV";

/**
 * Prepayments: money paid ahead (insurance, rent, a licence) sits in an asset account and is released to expense a month at a time.
 * Accruals: a cost that belongs to a period but has not been billed yet is booked into that period and reversed the next day,
 * so the real bill, when it arrives, is entered normally without counting the cost twice.
 */
@Injectable()
export class FinDeferralsService {
  constructor(private readonly prisma: PrismaService, private readonly ledger: FinLedgerService, private readonly audit: FinAuditService) {}

  private async account(db: FinDb | PrismaService, companyId: string, id: string, type: "ASSET" | "LIABILITY" | "EXPENSE", label: string) {
    const a = await db.finAccount.findFirst({ where: { id, companyId } });
    if (!a) throw new BadRequestException(`The ${label} account does not exist.`);
    if (a.type !== type) throw new BadRequestException(`The ${label} account must be a${type === "ASSET" ? "n asset" : type === "LIABILITY" ? " liability" : "n expense"} account.`);
    if (!a.isActive || !a.isPostable) throw new BadRequestException(`${a.code} ${a.name} cannot be posted to.`);
    return a;
  }

  async list(companyId: string) {
    const rows = await this.prisma.finDeferral.findMany({ where: { companyId }, orderBy: { createdAt: "desc" }, take: 200, include: { runs: { orderBy: { period: "asc" } } } });
    const accounts = await this.prisma.finAccount.findMany({ where: { companyId, id: { in: [...new Set(rows.flatMap((r) => [r.balanceAccountId, r.expenseAccountId]))] } }, select: { id: true, code: true, name: true } });
    const name = new Map(accounts.map((a) => [a.id, `${a.code} ${a.name}`]));
    return rows.map((r) => {
      const released = r.runs.filter((x) => x.kind === "RELEASE").reduce((n, x) => n + decimalToPesewas(x.amount), 0);
      const total = decimalToPesewas(r.amount);
      return {
        id: r.id, kind: r.kind, description: r.description, amount: pesewasToDecimal(total), startDate: dayString(r.startDate), months: r.months, status: r.status,
        balanceAccount: name.get(r.balanceAccountId) ?? "", expenseAccount: name.get(r.expenseAccountId) ?? "",
        released: pesewasToDecimal(released), remaining: r.kind === "PREPAYMENT" && r.status !== "CANCELLED" ? pesewasToDecimal(total - released) : r.kind === "PREPAYMENT" ? pesewasToDecimal(total - released) : "0.00",
        runs: r.runs.map((x) => ({ period: x.period, kind: x.kind, entryDate: dayString(x.entryDate), amount: x.amount.toFixed(2) }))
      };
    });
  }

  async createPrepayment(companyId: string, userId: string, dto: CreatePrepaymentDto, meta: RequestMeta) {
    const total = toPesewas(dto.amount, "amount");
    let schedule;
    try {
      schedule = buildSchedule(total, dto.months, dto.startDate);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : "Invalid schedule.");
    }
    return this.prisma.$transaction(async (tx) => {
      const asset = await this.account(tx, companyId, dto.balanceAccountId, "ASSET", "prepaid");
      const expense = await this.account(tx, companyId, dto.expenseAccountId, "EXPENSE", "expense");
      const row = await tx.finDeferral.create({ data: { companyId, kind: "PREPAYMENT", description: dto.description.trim(), amount: pesewasToDecimal(total), startDate: parseDay(dto.startDate), months: dto.months, balanceAccountId: asset.id, expenseAccountId: expense.id, createdById: userId } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "CREATE", entityType: "FinDeferral", entityId: row.id, summary: `Prepayment "${row.description}" ${pesewasToDecimal(total)} over ${dto.months} months`, after: { schedule: schedule.map((s) => `${s.period}:${pesewasToDecimal(s.amount)}`) }, ...meta }, tx);
      return { id: row.id, schedule: schedule.map((s) => ({ period: s.period, entryDate: s.entryDate, amount: pesewasToDecimal(s.amount) })) };
    });
  }

  /** Posts every release that is due on or before `through` and has not been posted. Safe to run again: each month posts once. */
  async runDue(companyId: string, userId: string, through: string, meta: RequestMeta) {
    const end = parseDay(through);
    if (end.getTime() > parseDay(new Date()).getTime()) throw new BadRequestException("You can only release up to today.");
    const rows = await this.prisma.finDeferral.findMany({ where: { companyId, kind: "PREPAYMENT", status: "ACTIVE" }, include: { runs: true } });
    const posted: { description: string; period: string; amount: string; reference: string }[] = [];
    const skipped: { description: string; period: string; reason: string }[] = [];
    for (const d of rows) {
      const schedule = buildSchedule(decimalToPesewas(d.amount), d.months, dayString(d.startDate));
      const done = new Set(d.runs.filter((x) => x.kind === "RELEASE").map((x) => x.period));
      for (const s of schedule) {
        if (done.has(s.period) || parseDay(s.entryDate).getTime() > end.getTime()) continue;
        try {
          await this.prisma.$transaction(async (tx) => {
            const entry = await this.ledger.post(
              {
                companyId, userId, entryDate: parseDay(s.entryDate), description: `${d.description} - release for ${s.period}`.slice(0, 240), sourceModule: DEFERRAL_RELEASE, sourceId: `${d.id}#${s.period}`, meta,
                lines: [{ accountId: d.expenseAccountId, debit: pesewasToDecimal(s.amount) }, { accountId: d.balanceAccountId, credit: pesewasToDecimal(s.amount) }]
              },
              tx
            );
            await tx.finDeferralRun.create({ data: { deferralId: d.id, period: s.period, kind: "RELEASE", entryDate: parseDay(s.entryDate), amount: pesewasToDecimal(s.amount), journalEntryId: entry.id } });
            posted.push({ description: d.description, period: s.period, amount: pesewasToDecimal(s.amount), reference: entry.reference });
          });
        } catch (e) {
          // A closed period, say: leave it for later and tell the user, rather than stopping the other prepayments.
          skipped.push({ description: d.description, period: s.period, reason: e instanceof Error ? e.message : "Could not post." });
        }
      }
      const count = await this.prisma.finDeferralRun.count({ where: { deferralId: d.id, kind: "RELEASE" } });
      if (count >= d.months) await this.prisma.finDeferral.update({ where: { id: d.id }, data: { status: "COMPLETED" } });
    }
    if (posted.length > 0) await this.audit.write({ companyId, userId, area: "accounting", action: "DEFERRAL_RUN", entityType: "FinDeferral", entityId: companyId, summary: `Released ${posted.length} prepayment month(s) through ${through}`, ...meta });
    return { posted, skipped };
  }

  /** Stops future releases. What has already been released stays in the books; the rest is still in the prepaid account for you to deal with. */
  async cancel(companyId: string, userId: string, id: string, meta: RequestMeta) {
    const d = await this.prisma.finDeferral.findFirst({ where: { id, companyId } });
    if (!d) throw new NotFoundException("Prepayment not found.");
    if (d.status !== "ACTIVE") throw new ConflictException("Only a running prepayment can be stopped.");
    await this.prisma.finDeferral.update({ where: { id }, data: { status: "CANCELLED" } });
    await this.audit.write({ companyId, userId, area: "accounting", action: "CANCEL", entityType: "FinDeferral", entityId: id, summary: `Stopped prepayment "${d.description}"`, ...meta });
    return { ok: true };
  }

  /** Books a cost into a period before its bill arrives (expense up, accrued liability up) and reverses it the next day. */
  async createAccrual(companyId: string, userId: string, dto: CreateAccrualDto, meta: RequestMeta) {
    const amount = toPesewas(dto.amount, "amount");
    if (amount <= 0) throw new BadRequestException("The amount must be more than zero.");
    const asAt = parseDay(dto.asAt);
    if (asAt.getTime() > parseDay(new Date()).getTime()) throw new BadRequestException("You can only accrue up to today.");
    return this.prisma.$transaction(async (tx) => {
      const liability = await this.account(tx, companyId, dto.liabilityAccountId, "LIABILITY", "accrued liability");
      const expense = await this.account(tx, companyId, dto.expenseAccountId, "EXPENSE", "expense");
      const row = await tx.finDeferral.create({ data: { companyId, kind: "ACCRUAL", description: dto.description.trim(), amount: pesewasToDecimal(amount), startDate: asAt, months: 1, balanceAccountId: liability.id, expenseAccountId: expense.id, status: "COMPLETED", createdById: userId } });
      const text = pesewasToDecimal(amount);
      const entry = await this.ledger.post({ companyId, userId, entryDate: asAt, description: `Accrued: ${row.description}`.slice(0, 240), sourceModule: ACCRUAL, sourceId: row.id, meta, lines: [{ accountId: expense.id, debit: text }, { accountId: liability.id, credit: text }] }, tx);
      const next = new Date(asAt.getTime() + 86_400_000);
      const reversal = await this.ledger.post({ companyId, userId, entryDate: next, description: `Reversal of accrual: ${row.description}`.slice(0, 240), sourceModule: ACCRUAL_REV, sourceId: row.id, meta, lines: [{ accountId: liability.id, debit: text }, { accountId: expense.id, credit: text }] }, tx);
      await tx.finDeferralRun.createMany({
        data: [
          { deferralId: row.id, period: dayString(asAt).slice(0, 7), kind: "ACCRUAL", entryDate: asAt, amount: text, journalEntryId: entry.id },
          { deferralId: row.id, period: dayString(next).slice(0, 7), kind: "REVERSAL", entryDate: next, amount: text, journalEntryId: reversal.id }
        ]
      });
      await this.audit.write({ companyId, userId, area: "accounting", action: "ACCRUE", entityType: "FinDeferral", entityId: row.id, summary: `Accrued ${text} for "${row.description}" at ${dayString(asAt)}`, after: { journal: entry.reference, reversal: reversal.reference }, ...meta }, tx);
      return { id: row.id, reference: entry.reference, reversalReference: reversal.reference, reversalDate: dayString(next) };
    });
  }
}

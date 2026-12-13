import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { BillLineDto } from "./dto/fin-purchases.dto";
import { RecurringBillDto } from "./dto/fin-recurring-bill.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { FinBillsService } from "./fin-bills.service";
import { assertCostCentre } from "./fin-cost-centres.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { addDays, nthOccurrence } from "./fin-sales-math";

type StoredLine = { description: string; quantity: string; unitCost: string; discountPercent: string; taxCodeId: string | null; accountId: string | null };

/**
 * Recurring bills: costs that repeat (rent, internet, a subscription, a retainer). A template plus a schedule; a daily job turns each
 * due run into a draft (or posted) supplier bill, exactly once. Stock items are not allowed here: buying stock is a normal bill.
 */
@Injectable()
export class FinRecurringBillsService {
  private readonly logger = new Logger(FinRecurringBillsService.name);
  /** How many missed runs one job pass will create for a single schedule (the rest follow on the next days). */
  static readonly MAX_CATCH_UP = 4;

  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService, private readonly bills: FinBillsService) {}

  async list(companyId: string) {
    const rows = await this.prisma.finRecurringBill.findMany({ where: { companyId }, orderBy: [{ active: "desc" }, { nextRunDate: "asc" }] });
    const contacts = await this.prisma.finContact.findMany({ where: { companyId, id: { in: [...new Set(rows.map((r) => r.contactId))] } }, select: { id: true, code: true, name: true } });
    const byId = new Map(contacts.map((c) => [c.id, c]));
    return rows.map((r) => present(r, byId.get(r.contactId) ?? null));
  }

  private async one(companyId: string, id: string, db: FinDb | PrismaService = this.prisma) {
    const r = await db.finRecurringBill.findFirst({ where: { id, companyId } });
    if (!r) throw new NotFoundException("Recurring bill not found.");
    const c = await db.finContact.findFirst({ where: { id: r.contactId }, select: { id: true, code: true, name: true } });
    return present(r, c);
  }

  async create(companyId: string, userId: string, dto: RecurringBillDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const contact = await this.bills.requireSupplier(tx, companyId, dto.contactId);
      const start = parseDay(dto.startDate);
      if (start.getTime() < parseDay(new Date()).getTime()) throw new BadRequestException("Start on today or a future date. Past dates would create a backlog of old bills.");
      const end = dto.endDate ? parseDay(dto.endDate) : null;
      if (end && end.getTime() < start.getTime()) throw new BadRequestException("The end date cannot be before the start date.");
      if (dto.lines.some((l) => l.itemId)) throw new BadRequestException("A recurring bill is for costs such as rent or a subscription, not stock items. Enter stock purchases as normal bills.");
      await assertCostCentre(tx, companyId, dto.costCentreId);
      // Check the template now (accounts, tax codes, amounts), so a bad one fails here and not at 6am.
      const prepared = await this.bills.prepareLines(tx, companyId, dto.lines, start);
      if (prepared.totals.total <= 0) throw new BadRequestException("Each bill must come to more than zero. Check the amounts.");
      const created = await tx.finRecurringBill.create({
        data: {
          companyId, name: dto.name.trim(), contactId: contact.id, frequency: dto.frequency, startDate: start, nextRunDate: start, endDate: end,
          termsDays: dto.termsDays ?? contact.paymentTermsDays, autoPost: dto.autoPost ?? false, notes: dto.notes?.trim() || null, costCentreId: dto.costCentreId || null,
          lines: dto.lines.map(normaliseLine) as unknown as Prisma.InputJsonValue, createdById: userId
        }
      });
      await this.audit.write({ companyId, userId, area: "purchases", action: "CREATE_RECURRING", entityType: "FinRecurringBill", entityId: created.id, summary: `Set up recurring bill "${created.name}" from ${contact.name} (${dto.frequency.toLowerCase()} from ${dto.startDate})`, ...meta }, tx);
      return this.one(companyId, created.id, tx);
    });
  }

  async setActive(companyId: string, userId: string, id: string, active: boolean, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.finRecurringBill.findFirst({ where: { id, companyId } });
      if (!r) throw new NotFoundException("Recurring bill not found.");
      await tx.finRecurringBill.update({ where: { id }, data: { active } });
      await this.audit.write({ companyId, userId, area: "purchases", action: active ? "RESUME_RECURRING" : "PAUSE_RECURRING", entityType: "FinRecurringBill", entityId: id, summary: `${active ? "Resumed" : "Paused"} recurring bill "${r.name}"`, ...meta }, tx);
      return this.one(companyId, id, tx);
    });
  }

  /**
   * The daily job. For every active schedule whose next date has arrived, creates that run's bill. A unique key on (schedule, run date)
   * makes this safe to run twice. With "post automatically" the bill is posted straight away; if that fails (for example the books are
   * closed) the bill is left as a draft for someone to look at.
   */
  async runDue(today: Date = parseDay(new Date()), companyId?: string): Promise<{ created: number; posted: number; failed: number }> {
    const due = await this.prisma.finRecurringBill.findMany({ where: { active: true, nextRunDate: { lte: today }, ...(companyId ? { companyId } : {}) }, orderBy: { nextRunDate: "asc" } });
    let created = 0;
    let posted = 0;
    let failed = 0;
    for (const r of due) {
      for (let pass = 0; pass < FinRecurringBillsService.MAX_CATCH_UP; pass++) {
        const current = await this.prisma.finRecurringBill.findUnique({ where: { id: r.id } });
        if (!current || !current.active || current.nextRunDate.getTime() > today.getTime()) break;
        try {
          const outcome = await this.runOne(current.id);
          if (outcome.billId) created++;
          if (outcome.posted) posted++;
          if (outcome.failedPost) failed++;
        } catch (err) {
          failed++;
          this.logger.error(`Recurring bill ${r.id} (${r.name}) failed on ${dayString(current.nextRunDate)}: ${err instanceof Error ? err.message : err}`);
          break; // leave the schedule where it is; it is retried tomorrow
        }
      }
    }
    return { created, posted, failed };
  }

  private async runOne(id: string): Promise<{ billId: string | null; posted: boolean; failedPost: boolean }> {
    const meta = { userAgent: "scheduler" };
    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM fin_recurring_bills WHERE id = ${id} AND active = true FOR UPDATE`);
      if (rows.length === 0) return { billId: null as string | null, autoPost: false, companyId: "", userId: "" };
      const r = await tx.finRecurringBill.findUniqueOrThrow({ where: { id } });
      const runDate = r.nextRunDate;
      const userId = r.createdById ?? "scheduler";
      let billId: string | null = null;
      const already = await tx.finBill.findFirst({ where: { recurringId: r.id, recurringRunDate: runDate }, select: { id: true } });
      if (!already) {
        const lines = (r.lines as unknown as StoredLine[]).map((l) => ({ description: l.description, quantity: l.quantity, unitCost: l.unitCost, discountPercent: l.discountPercent, taxCodeId: l.taxCodeId, accountId: l.accountId }));
        const bill = await this.bills.createDraft(
          r.companyId, userId,
          { contactId: r.contactId, billDate: dayString(runDate), dueDate: dayString(addDays(runDate, r.termsDays)), notes: r.notes ?? undefined, costCentreId: r.costCentreId ?? undefined, lines } as never,
          meta, { recurringId: r.id, recurringRunDate: runDate }, tx
        );
        billId = bill.id;
      }
      // Advance from the START date and the run count, so a monthly bill on the 31st stays on the month's last day.
      const runCount = r.runCount + 1;
      const next = nthOccurrence(r.startDate, r.frequency, runCount);
      const finished = r.endDate !== null && next.getTime() > r.endDate.getTime();
      await tx.finRecurringBill.update({ where: { id }, data: { runCount, lastRunAt: new Date(), nextRunDate: next, ...(finished ? { active: false } : {}) } });
      return { billId, autoPost: r.autoPost, companyId: r.companyId, userId };
    });

    if (!result.billId || !result.autoPost) return { billId: result.billId, posted: false, failedPost: false };
    try {
      await this.bills.post(result.companyId, result.userId, result.billId, meta);
      return { billId: result.billId, posted: true, failedPost: false };
    } catch (err) {
      this.logger.warn(`Auto-post of recurring bill ${result.billId} failed, left as a draft: ${err instanceof Error ? err.message : err}`);
      return { billId: result.billId, posted: false, failedPost: true };
    }
  }
}

function normaliseLine(l: BillLineDto): StoredLine {
  return {
    description: l.description.trim(),
    quantity: String(l.quantity),
    unitCost: String(l.unitCost),
    discountPercent: l.discountPercent === null || l.discountPercent === undefined ? "0" : String(l.discountPercent),
    taxCodeId: l.taxCodeId ?? null,
    accountId: l.accountId ?? null
  };
}

type Row = Prisma.FinRecurringBillGetPayload<object>;

function present(r: Row, contact: { id: string; code: string; name: string } | null) {
  return {
    id: r.id, name: r.name, contact, frequency: r.frequency, startDate: dayString(r.startDate), nextRunDate: dayString(r.nextRunDate), endDate: r.endDate ? dayString(r.endDate) : null,
    termsDays: r.termsDays, autoPost: r.autoPost, active: r.active, notes: r.notes, costCentreId: r.costCentreId, lines: r.lines, lastRunAt: r.lastRunAt, runCount: r.runCount, createdAt: r.createdAt
  };
}

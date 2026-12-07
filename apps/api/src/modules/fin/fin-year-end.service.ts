import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { fiscalYearStart } from "./fin-financial-reports.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, pesewasToNumber } from "./fin-money";

const COUNTED: ("POSTED" | "REVERSED")[] = ["POSTED", "REVERSED"];
const SOURCE = "FIN_YEAR_END";
const DAY = 86_400_000;

/** The last day of the financial year that ends on or after `date` is `date` itself only when the next day starts a new year. */
export function isFiscalYearEnd(date: Date, startMonth: number, startDay: number): boolean {
  const next = new Date(date.getTime() + DAY);
  return fiscalYearStart(next, startMonth, startDay).getTime() === next.getTime();
}

/** One line of the closing entry per profit and loss account, plus the balancing line to retained earnings. */
export function closingLines(balances: { accountId: string; name: string; type: "REVENUE" | "EXPENSE"; credit: number; debit: number }[]) {
  const lines: { accountId?: string; role?: string; debit?: string; credit?: string; description: string }[] = [];
  let profit = 0; // pesewas, positive = profit
  for (const b of balances) {
    const net = b.credit - b.debit; // credit-positive
    if (net === 0) continue;
    profit += net;
    // Put the account back to zero: a credit balance is cleared with a debit, a debit balance with a credit.
    lines.push(net > 0 ? { accountId: b.accountId, debit: pesewasToDecimal(net), description: `Close ${b.name}` } : { accountId: b.accountId, credit: pesewasToDecimal(-net), description: `Close ${b.name}` });
  }
  if (profit > 0) lines.push({ role: "retained_earnings", credit: pesewasToDecimal(profit), description: "Profit for the year to retained earnings" });
  else if (profit < 0) lines.push({ role: "retained_earnings", debit: pesewasToDecimal(-profit), description: "Loss for the year to retained earnings" });
  return { lines, profit };
}

/**
 * Closing the books for a financial year: the year's revenue and expenses are cleared into retained earnings by one
 * CLOSING journal entry dated the last day of the year. Nothing is deleted. Reopening reverses that entry.
 */
@Injectable()
export class FinYearEndService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: FinLedgerService,
    private readonly audit: FinAuditService
  ) {}

  private async yearRule(companyId: string) {
    const s = await this.prisma.finSettings.findUnique({ where: { companyId }, select: { fiscalYearStartMonth: true, fiscalYearStartDay: true } });
    return { month: s?.fiscalYearStartMonth ?? 1, day: s?.fiscalYearStartDay ?? 1 };
  }

  /** Every finished financial year that has activity, with its profit and whether it has been closed. */
  async list(companyId: string) {
    const { month, day } = await this.yearRule(companyId);
    const first = await this.prisma.finJournalEntry.findFirst({ where: { companyId, status: { in: COUNTED }, type: { not: "CLOSING" } }, orderBy: { entryDate: "asc" }, select: { entryDate: true } });
    const today = parseDay(new Date());
    const closings = await this.prisma.finJournalEntry.findMany({ where: { companyId, type: "CLOSING", sourceModule: SOURCE }, select: { id: true, sourceId: true, status: true, reference: true, createdAt: true } });
    const years: { from: string; to: string; profit: number; closed: boolean; closingEntryId: string | null; reference: string | null; canClose: boolean; reason: string | null }[] = [];
    if (!first) return { years };

    let start = fiscalYearStart(first.entryDate, month, day);
    for (let guard = 0; guard < 60; guard++) {
      const nextStart = fiscalYearStart(new Date(start.getTime() + 370 * DAY), month, day);
      const end = new Date(nextStart.getTime() - DAY);
      if (end.getTime() >= today.getTime()) break; // this year has not finished
      const profit = await this.profitFor(companyId, start, end);
      const posted = closings.find((c) => c.status === "POSTED" && c.sourceId?.startsWith(dayString(end)));
      years.push({
        from: dayString(start),
        to: dayString(end),
        profit: pesewasToNumber(profit.net),
        closed: !!posted,
        closingEntryId: posted?.id ?? null,
        reference: posted?.reference ?? null,
        canClose: !posted && profit.accounts > 0,
        reason: posted ? null : profit.accounts === 0 ? "No revenue or expenses to close." : null
      });
      start = nextStart;
    }
    return { years: years.reverse() };
  }

  private async profitFor(companyId: string, from: Date, to: Date) {
    const rows = await this.balances(companyId, from, to);
    return { net: rows.reduce((n, r) => n + r.credit - r.debit, 0), accounts: rows.filter((r) => r.credit !== r.debit).length, rows };
  }

  /** Revenue and expense balances for a year, leaving out earlier closing entries and their reversals. */
  private async balances(companyId: string, from: Date, to: Date) {
    const closing = await this.prisma.finJournalEntry.findMany({ where: { companyId, type: "CLOSING" }, select: { id: true } });
    const closingIds = closing.map((c) => c.id);
    const grouped = await this.prisma.finJournalLine.groupBy({
      by: ["accountId"],
      where: {
        account: { type: { in: ["REVENUE", "EXPENSE"] } },
        journalEntry: {
          companyId,
          status: { in: COUNTED },
          entryDate: { gte: from, lte: to },
          type: { not: "CLOSING" },
          ...(closingIds.length ? { OR: [{ reversalOf: null }, { reversalOf: { notIn: closingIds } }] } : {})
        }
      },
      _sum: { debit: true, credit: true }
    });
    const accounts = await this.prisma.finAccount.findMany({ where: { companyId, id: { in: grouped.map((g) => g.accountId) } }, select: { id: true, name: true, type: true } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    return grouped
      .map((g) => ({ accountId: g.accountId, name: byId.get(g.accountId)?.name ?? "", type: (byId.get(g.accountId)?.type ?? "EXPENSE") as "REVENUE" | "EXPENSE", debit: decimalToPesewas(g._sum.debit), credit: decimalToPesewas(g._sum.credit) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Closes the year ending on `through`. Optionally also locks the books through that date. */
  async close(companyId: string, userId: string, through: string, lockAfter: boolean, meta: RequestMeta) {
    const end = parseDay(through);
    const { month, day } = await this.yearRule(companyId);
    if (!isFiscalYearEnd(end, month, day)) throw new BadRequestException("That is not the last day of a financial year. The year ends the day before it starts again.");
    if (end.getTime() >= parseDay(new Date()).getTime()) throw new BadRequestException("The year has not finished yet. It can be closed from the day after it ends.");
    const start = fiscalYearStart(end, month, day);

    const existing = await this.prisma.finJournalEntry.findMany({ where: { companyId, sourceModule: SOURCE, sourceId: { startsWith: through } }, select: { status: true } });
    if (existing.some((e) => e.status === "POSTED")) throw new BadRequestException("This year is already closed. Reopen it first if it needs correcting.");

    const rows = await this.balances(companyId, start, end);
    const { lines, profit } = closingLines(rows);
    if (lines.length === 0) throw new BadRequestException("There are no revenue or expenses in this year to close.");
    const re = await this.prisma.finAccount.findFirst({ where: { companyId, systemRole: "retained_earnings", isActive: true, isPostable: true } });
    if (!re) throw new BadRequestException('No active account has the role "Retained earnings". Set one in the chart of accounts first.');

    const posted = await this.ledger.post({
      companyId,
      userId,
      entryDate: end,
      description: `Close the books for the year ${dayString(start)} to ${through}`,
      type: "CLOSING",
      sourceModule: SOURCE,
      // A later reopen and re-close needs a fresh key, because the ledger will not post the same key twice.
      sourceId: `${through}#${existing.length + 1}`,
      lines,
      meta
    });
    await this.audit.write({
      companyId,
      userId,
      area: "accounting",
      action: "CLOSE_YEAR",
      entityType: "FinJournalEntry",
      entityId: posted.id,
      summary: `Closed the year ${dayString(start)} to ${through}: ${profit >= 0 ? "profit" : "loss"} of ${pesewasToDecimal(Math.abs(profit))} moved to retained earnings`,
      ...meta
    });
    if (lockAfter) await this.ledger.setLock(companyId, userId, through, `Year ended ${through} closed`, meta);
    return { entryId: posted.id, reference: posted.reference, profit: pesewasToNumber(profit), locked: lockAfter };
  }

  /** Undoes a year-end close by reversing its entry. If the books were locked through that date, unlock first. */
  async reopen(companyId: string, userId: string, through: string, reason: string, meta: RequestMeta) {
    const entry = await this.prisma.finJournalEntry.findFirst({ where: { companyId, sourceModule: SOURCE, sourceId: { startsWith: through }, status: "POSTED", type: "CLOSING" } });
    if (!entry) throw new NotFoundException("That year is not closed.");
    const lock = await this.ledger.periodStatus(companyId);
    if (lock.lockedThrough && parseDay(lock.lockedThrough).getTime() >= parseDay(through).getTime()) {
      throw new BadRequestException(`The books are locked through ${lock.lockedThrough}. Unlock the period first (Accounting > Periods), then reopen the year.`);
    }
    const reversal = await this.ledger.reverse(companyId, userId, entry.id, reason, meta);
    await this.audit.write({ companyId, userId, area: "accounting", action: "REOPEN_YEAR", entityType: "FinJournalEntry", entityId: entry.id, summary: `Reopened the year ended ${through}: ${reason}`, ...meta });
    return { reversalId: reversal.id };
  }
}

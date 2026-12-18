import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { baseCurrencyOf } from "./fin-currency.service";
import { openBalanceInBase } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";

/** The default for "nearly used up": a share of the amount planned to date. Each company can change it in Finance settings. */
export const BUDGET_WARN_AT = 0.9;

export type AttentionItem = { key: string; severity: "late" | "soon" | "info"; title: string; sub: string; href: string };

const DAY_MS = 86_400_000;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const money = (code: string, pesewas: number) => `${code} ${Number(pesewasToDecimal(pesewas)).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * "Needs your attention": what is late or waiting, in one short list for the home page. Each item is counted only for a person
 * who may act on it, and an item with nothing to do does not appear.
 */
/** Which permission lets a person see an audit entry of each area. An area not listed here is never shown on the home page. */
const AREA_PERMISSION: Record<string, string> = {
  accounting: "fin.accounting.view", purchases: "fin.purchases.view", sales: "fin.sales.view", banking: "fin.banking.view",
  settings: "fin.settings.view", payroll: "fin.payroll.view", pos: "fin.pos.view", items: "fin.items.view", contacts: "fin.contacts.view"
};

/** An inbox item waiting this long is flagged as late. The inbox page uses the same number for its own badge. */
const INBOX_STALE_DAYS = 3;

@Injectable()
export class FinAttentionService {
  constructor(private readonly prisma: PrismaService) {}

  /** The latest things done in the books, newest first: who did it, what, and when. Only entries from areas the person may see. */
  async recent(companyId: string, can: (permission: string) => boolean, take = 8) {
    const areas = Object.keys(AREA_PERMISSION).filter((a) => can(AREA_PERMISSION[a]));
    if (areas.length === 0) return { items: [] as { id: string; area: string; summary: string; who: string | null; at: Date }[] };
    const rows = await this.prisma.finAuditLog.findMany({ where: { companyId, area: { in: areas } }, orderBy: { createdAt: "desc" }, take: Math.min(Math.max(1, take), 20), select: { id: true, area: true, summary: true, userId: true, createdAt: true } });
    const ids = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids }, companyId }, select: { id: true, fullName: true } }) : [];
    const name = new Map(users.map((u) => [u.id, u.fullName]));
    return { items: rows.map((r) => ({ id: r.id, area: r.area, summary: r.summary, who: r.userId ? name.get(r.userId) ?? null : null, at: r.createdAt })) };
  }

  async list(companyId: string, can: (permission: string) => boolean): Promise<{ items: AttentionItem[] }> {
    const today = parseDay(new Date());
    const weekAhead = new Date(today.getTime() + 7 * DAY_MS);
    const base = await baseCurrencyOf(this.prisma, companyId);
    const items: AttentionItem[] = [];

    if (can("fin.sales.view")) {
      const open = await this.prisma.finInvoice.findMany({ where: { companyId, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] }, dueDate: { lt: today } }, select: { total: true, baseTotal: true, balanceDue: true } });
      if (open.length > 0) {
        const owed = open.reduce((n, r) => n + openBalanceInBase({ total: decimalToPesewas(r.total), baseTotal: decimalToPesewas(r.baseTotal), balanceDue: decimalToPesewas(r.balanceDue) }), 0);
        items.push({ key: "late-invoices", severity: "late", title: `${plural(open.length, "invoice is", "invoices are")} past due`, sub: `${money(base, owed)} still unpaid`, href: "/fin/sales/follow-up" });
      }
      const drafts = await this.prisma.finInvoice.findMany({ where: { companyId, status: "DRAFT" }, select: { createdAt: true } });
      if (drafts.length > 0) {
        const oldest = Math.max(...drafts.map((d) => Math.floor((today.getTime() - parseDay(d.createdAt).getTime()) / DAY_MS)));
        items.push({ key: "draft-invoices", severity: "info", title: `${plural(drafts.length, "draft invoice", "draft invoices")} not sent`, sub: oldest > 0 ? `The oldest is ${plural(oldest, "day", "days")} old` : "Started today", href: "/fin/sales/invoices" });
      }
    }

    if (can("fin.purchases.view")) {
      const bills = await this.prisma.finBill.findMany({ where: { companyId, status: "POSTED", paymentStatus: { in: ["UNPAID", "PARTIAL"] }, dueDate: { lte: weekAhead } }, select: { total: true, baseTotal: true, balanceDue: true, dueDate: true } });
      const owedIn = (rows: typeof bills) => rows.reduce((n, r) => n + openBalanceInBase({ total: decimalToPesewas(r.total), baseTotal: decimalToPesewas(r.baseTotal), balanceDue: decimalToPesewas(r.balanceDue) }), 0);
      const late = bills.filter((b) => b.dueDate.getTime() < today.getTime());
      const soon = bills.filter((b) => b.dueDate.getTime() >= today.getTime());
      if (late.length > 0) items.push({ key: "late-bills", severity: "late", title: `${plural(late.length, "bill is", "bills are")} overdue`, sub: `${money(base, owedIn(late))} to pay`, href: "/fin/purchases" });
      if (soon.length > 0) items.push({ key: "soon-bills", severity: "soon", title: `${plural(soon.length, "bill is", "bills are")} due in the next 7 days`, sub: `${money(base, owedIn(soon))} to pay`, href: "/fin/purchases/payment-run" });
    }

    if (can("fin.purchases.approve")) {
      const [expenses, claims] = await Promise.all([
        this.prisma.finExpense.count({ where: { companyId, status: "PENDING" } }),
        this.prisma.finExpenseClaim.count({ where: { companyId, status: "SUBMITTED" } })
      ]);
      if (expenses > 0) items.push({ key: "pending-expenses", severity: "soon", title: `${plural(expenses, "expense is", "expenses are")} waiting for approval`, sub: "Someone other than the person who entered it must approve", href: "/fin/purchases/expenses" });
      if (claims > 0) items.push({ key: "pending-claims", severity: "soon", title: `${plural(claims, "expense claim is", "expense claims are")} waiting for approval`, sub: "Check the receipts, then approve or send back", href: "/fin/purchases/claims" });
    }

    if (can("fin.reports.view")) {
      const year = today.getUTCFullYear();
      const month = today.getUTCMonth() + 1;
      const budgets = await this.prisma.finBudget.findMany({ where: { companyId, year } });
      if (budgets.length > 0) {
        const [accounts, actuals] = await Promise.all([
          this.prisma.finAccount.findMany({ where: { companyId, id: { in: budgets.map((b) => b.accountId) }, type: "EXPENSE" }, select: { id: true, name: true } }),
          this.prisma.finJournalLine.groupBy({
            by: ["accountId"],
            where: { accountId: { in: budgets.map((b) => b.accountId) }, journalEntry: { companyId, status: { in: ["POSTED", "REVERSED"] }, type: { not: "CLOSING" }, entryDate: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year, month, 1)) } } },
            _sum: { debit: true, credit: true }
          })
        ]);
        const spent = new Map(actuals.map((a) => [a.accountId, decimalToPesewas(a._sum.debit) - decimalToPesewas(a._sum.credit)]));
        const rows = accounts
          .map((a) => {
            const planned = (budgets.find((b) => b.accountId === a.id)!.months as unknown as number[]).slice(0, month).reduce((n, v) => n + v, 0);
            return { name: a.name, planned, done: spent.get(a.id) ?? 0 };
          })
          .filter((r) => r.planned > 0);
        const over = rows.filter((r) => r.done > r.planned).sort((a, b) => b.done / b.planned - a.done / a.planned);
        const warnAt = ((await this.prisma.finSettings.findUnique({ where: { companyId }, select: { budgetWarnPercent: true } }))?.budgetWarnPercent ?? BUDGET_WARN_AT * 100) / 100;
        const near = rows.filter((r) => r.done <= r.planned && r.done >= r.planned * warnAt);
        const pct = (r: { planned: number; done: number }) => `${Math.round((r.done / r.planned) * 100)}%`;
        if (over.length > 0) items.push({ key: "budget-over", severity: "late", title: `${plural(over.length, "budget is", "budgets are")} overspent`, sub: over.slice(0, 2).map((r) => `${r.name} ${pct(r)}`).join(", ") + (over.length > 2 ? ` and ${over.length - 2} more` : ""), href: "/fin/reports/budgets" });
        if (near.length > 0) items.push({ key: "budget-near", severity: "soon", title: `${plural(near.length, "budget is", "budgets are")} nearly used up`, sub: near.slice(0, 2).map((r) => `${r.name} ${pct(r)}`).join(", ") + (near.length > 2 ? ` and ${near.length - 2} more` : ""), href: "/fin/reports/budgets" });
      }
    }

    if (can("fin.accounting.view")) {
      const staleBefore = new Date(today.getTime() - INBOX_STALE_DAYS * DAY_MS);
      const [waiting, stale, changed] = await Promise.all([
        this.prisma.finInboxItem.count({ where: { companyId, status: "PENDING" } }),
        this.prisma.finInboxItem.count({ where: { companyId, status: "PENDING", createdAt: { lt: staleBefore } } }),
        this.prisma.finInboxItem.count({ where: { companyId, sourceChanged: true, status: { in: ["PENDING", "ACCEPTED"] } } })
      ]);
      // Changed after Finance saw it is the one to look at first: it may no longer match what was booked.
      if (changed > 0) items.push({ key: "inbox-changed", severity: "late", title: `${plural(changed, "record was", "records were")} changed after Finance saw ${changed === 1 ? "it" : "them"}`, sub: "Check them before they are booked, or that the books still agree", href: "/fin/inbox" });
      if (stale > 0) items.push({ key: "inbox-stale", severity: "late", title: `${plural(stale, "inbox item has", "inbox items have")} waited ${INBOX_STALE_DAYS} days or more`, sub: "Accept, reject or mark as already recorded", href: "/fin/inbox" });
      if (waiting > 0) items.push({ key: "inbox", severity: "soon", title: `${plural(waiting, "item is", "items are")} in the approval inbox`, sub: "Money recorded elsewhere, waiting to be accepted", href: "/fin/inbox" });
    }

    if (can("fin.payroll.view") && today.getUTCDate() >= 20) {
      const period = dayString(today).slice(0, 7);
      const [rates, run] = await Promise.all([this.prisma.finPayRate.count({ where: { companyId } }), this.prisma.finPayRun.findFirst({ where: { companyId, periodKey: period }, select: { id: true } })]);
      if (rates > 0 && !run) {
        const month = today.toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
        items.push({ key: "payroll", severity: "info", title: `Payroll for ${month} has not been started`, sub: "Start the pay run before pay day", href: "/fin/payroll" });
      }
    }

    const order = { late: 0, soon: 1, info: 2 } as const;
    items.sort((a, b) => order[a.severity] - order[b.severity]);
    return { items };
  }
}

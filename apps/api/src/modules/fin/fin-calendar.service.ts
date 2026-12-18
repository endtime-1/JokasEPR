import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { baseCurrencyOf } from "./fin-currency.service";
import { openBalanceInBase } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { loanDueDatesBetween, monthEndsBetween, yearEndsBetween } from "./fin-calendar-dates";
import { suggestedInstalment } from "./fin-loan-math";

export type CalendarKind = "invoice-due" | "bill-due" | "invoice-recurring" | "bill-recurring" | "promise" | "payroll" | "loan" | "po-expected" | "quote-expiry" | "month-end" | "year-end";
export type CalendarEvent = {
  date: string;
  kind: CalendarKind;
  title: string;
  sub: string;
  /** Money in the base currency. Null when the event carries no amount of its own (a schedule or a promise date). */
  amount: string | null;
  direction: "in" | "out" | null;
  overdue: boolean;
  href: string;
};

const MAX_DAYS = 62;
const MAX_EVENTS = 600;
const DAY_MS = 86_400_000;
const FREQ: Record<string, string> = { WEEKLY: "weekly", MONTHLY: "monthly", QUARTERLY: "quarterly", YEARLY: "yearly", DAILY: "daily", FORTNIGHTLY: "every two weeks" };

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * "What is due when": customer invoices and supplier bills falling due, the next run of recurring invoices and bills, the dates
 * customers promised to pay, pay days, loan instalments, expected deliveries, quotes about to expire, and the month-end and
 * year-end days. Read-only, built from what is already in the books. Each kind is shown only to a person who may see it.
 */
@Injectable()
export class FinCalendarService {
  constructor(private readonly prisma: PrismaService) {}

  async range(companyId: string, can: (permission: string) => boolean, fromRaw: string, toRaw: string) {
    const from = parseDay(fromRaw);
    const to = parseDay(toRaw);
    if (to.getTime() < from.getTime()) throw new BadRequestException("The end date is before the start date.");
    if ((to.getTime() - from.getTime()) / DAY_MS > MAX_DAYS) throw new BadRequestException(`Ask for at most ${MAX_DAYS} days at a time.`);
    const today = parseDay(new Date());
    const base = await baseCurrencyOf(this.prisma, companyId);
    const events: CalendarEvent[] = [];
    const inRange = { gte: from, lte: to };

    if (can("fin.sales.view")) {
      const invoices = await this.prisma.finInvoice.findMany({
        where: { companyId, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] }, dueDate: inRange },
        select: { id: true, number: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, contact: { select: { name: true } } },
        orderBy: { dueDate: "asc" },
        take: MAX_EVENTS
      });
      for (const i of invoices) {
        const owed = openBalanceInBase({ total: decimalToPesewas(i.total), baseTotal: decimalToPesewas(i.baseTotal), balanceDue: decimalToPesewas(i.balanceDue) });
        events.push({ date: dayString(i.dueDate), kind: "invoice-due", title: `${i.contact.name}: invoice ${i.number ?? "(unnumbered)"}`, sub: "Receivable due", amount: pesewasToDecimal(owed), direction: "in", overdue: i.dueDate.getTime() < today.getTime(), href: "/fin/sales/invoices" });
      }

      const recurring = await this.prisma.finRecurringInvoice.findMany({ where: { companyId, active: true, nextRunDate: inRange }, select: { name: true, frequency: true, nextRunDate: true, autoSend: true, contact: { select: { name: true } } }, take: 100 });
      for (const r of recurring) {
        events.push({ date: dayString(r.nextRunDate), kind: "invoice-recurring", title: `${r.name} for ${r.contact.name}`, sub: `Recurring invoice (${FREQ[r.frequency] ?? r.frequency.toLowerCase()}${r.autoSend ? ", auto-send" : ""})`, amount: null, direction: null, overdue: false, href: "/fin/sales/recurring" });
      }

      const notes = await this.prisma.finCollectionNote.findMany({ where: { companyId, kind: "PROMISE", promiseDate: inRange }, orderBy: { createdAt: "desc" }, select: { contactId: true, promiseDate: true, note: true }, take: 300 });
      if (notes.length > 0) {
        const ids = [...new Set(notes.map((n) => n.contactId))];
        const [people, stillOwing] = await Promise.all([
          this.prisma.finContact.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, name: true } }),
          this.prisma.finInvoice.findMany({ where: { companyId, contactId: { in: ids }, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, select: { contactId: true }, distinct: ["contactId"] })
        ]);
        const name = new Map(people.map((p) => [p.id, p.name]));
        const owing = new Set(stillOwing.map((s) => s.contactId));
        const seen = new Set<string>();
        for (const n of notes) {
          // Newest note per customer wins, and a customer who has since paid everything is not shown.
          if (seen.has(n.contactId) || !owing.has(n.contactId) || !n.promiseDate) continue;
          seen.add(n.contactId);
          events.push({ date: dayString(n.promiseDate), kind: "promise", title: `${name.get(n.contactId) ?? "A customer"}: promise to pay`, sub: n.note.slice(0, 120), amount: null, direction: null, overdue: n.promiseDate.getTime() < today.getTime(), href: "/fin/sales/follow-up" });
        }
      }
    }

    if (can("fin.purchases.view")) {
      const bills = await this.prisma.finBill.findMany({
        where: { companyId, status: "POSTED", paymentStatus: { in: ["UNPAID", "PARTIAL"] }, dueDate: inRange },
        select: { id: true, number: true, supplierRef: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, contact: { select: { name: true } } },
        orderBy: { dueDate: "asc" },
        take: MAX_EVENTS
      });
      for (const b of bills) {
        const owed = openBalanceInBase({ total: decimalToPesewas(b.total), baseTotal: decimalToPesewas(b.baseTotal), balanceDue: decimalToPesewas(b.balanceDue) });
        events.push({ date: dayString(b.dueDate), kind: "bill-due", title: `${b.contact.name}: bill ${b.supplierRef || b.number || "(unnumbered)"}`, sub: "Payable due", amount: pesewasToDecimal(owed), direction: "out", overdue: b.dueDate.getTime() < today.getTime(), href: "/fin/purchases" });
      }

      const recurring = await this.prisma.finRecurringBill.findMany({ where: { companyId, active: true, nextRunDate: inRange }, select: { name: true, frequency: true, nextRunDate: true, autoPost: true, contactId: true }, take: 100 });
      if (recurring.length > 0) {
        const people = await this.prisma.finContact.findMany({ where: { companyId, id: { in: [...new Set(recurring.map((r) => r.contactId))] } }, select: { id: true, name: true } });
        const name = new Map(people.map((p) => [p.id, p.name]));
        for (const r of recurring) {
          events.push({ date: dayString(r.nextRunDate), kind: "bill-recurring", title: `${r.name} from ${name.get(r.contactId) ?? "a supplier"}`, sub: `Recurring bill (${FREQ[r.frequency] ?? r.frequency.toLowerCase()}${r.autoPost ? ", auto-post" : ""})`, amount: null, direction: null, overdue: false, href: "/fin/purchases/recurring" });
        }
      }
    }

    if (can("fin.sales.view")) {
      // A quote that has been sent and is about to lapse: the moment to follow it up.
      const quotes = await this.prisma.finQuote.findMany({
        where: { companyId, status: "SENT", validUntil: inRange },
        select: { number: true, validUntil: true, contact: { select: { name: true } } },
        orderBy: { validUntil: "asc" },
        take: 100
      });
      for (const q of quotes) {
        if (!q.validUntil) continue;
        events.push({ date: dayString(q.validUntil), kind: "quote-expiry", title: `${q.contact.name}: quote ${q.number ?? "(unnumbered)"}`, sub: "Quote expires: follow it up", amount: null, direction: null, overdue: false, href: "/fin/sales/quotes" });
      }
    }

    if (can("fin.purchases.view")) {
      const orders = await this.prisma.finPurchaseOrder.findMany({
        where: { companyId, status: "APPROVED", billId: null, expectedDate: inRange },
        select: { number: true, expectedDate: true, contactId: true },
        take: 100
      });
      if (orders.length > 0) {
        const people = await this.prisma.finContact.findMany({ where: { companyId, id: { in: [...new Set(orders.map((o) => o.contactId))] } }, select: { id: true, name: true } });
        const name = new Map(people.map((p) => [p.id, p.name]));
        for (const o of orders) {
          if (!o.expectedDate) continue;
          events.push({ date: dayString(o.expectedDate), kind: "po-expected", title: `${name.get(o.contactId) ?? "A supplier"}: order ${o.number}`, sub: "Delivery expected", amount: null, direction: null, overdue: o.expectedDate.getTime() < today.getTime(), href: "/fin/purchases/orders" });
        }
      }
    }

    if (can("fin.payroll.view")) {
      const runs = await this.prisma.finPayRun.findMany({ where: { companyId, status: { in: ["DRAFT", "APPROVED"] }, payDate: inRange }, select: { id: true, period: true, payDate: true, status: true }, take: 24 });
      if (runs.length > 0) {
        const sums = await this.prisma.finPayLine.groupBy({ by: ["runId"], where: { runId: { in: runs.map((r) => r.id) } }, _sum: { net: true } });
        const net = new Map(sums.map((x) => [x.runId, x._sum.net]));
        for (const r of runs) {
          const total = net.get(r.id);
          events.push({
            date: dayString(r.payDate),
            kind: "payroll",
            title: `Pay day: payroll ${r.period}`,
            sub: r.status === "DRAFT" ? "Pay run not yet approved" : "Approved: ready to pay",
            amount: total ? pesewasToDecimal(decimalToPesewas(total)) : null,
            direction: total ? "out" : null,
            overdue: r.payDate.getTime() < today.getTime(),
            href: `/fin/payroll/${r.id}`
          });
        }
      }
    }

    if (can("fin.accounting.view")) {
      // Loan instalments. The amount is the standard repayment for the loan's size and term, so it is a guide, not a bank figure.
      const loans = await this.prisma.finLoan.findMany({ where: { companyId, status: "ACTIVE" }, select: { lender: true, principal: true, annualRatePercent: true, startDate: true, termMonths: true }, take: 50 });
      for (const l of loans) {
        const guide = pesewasToDecimal(suggestedInstalment(decimalToPesewas(l.principal), String(l.annualRatePercent), l.termMonths));
        for (const date of loanDueDatesBetween(l.startDate, l.termMonths, from, to)) {
          events.push({ date, kind: "loan", title: `${l.lender}: loan instalment`, sub: "Standard instalment (a guide)", amount: guide, direction: "out", overdue: false, href: "/fin/accounting/loans" });
        }
      }

      const settings = await this.prisma.finSettings.findUnique({ where: { companyId }, select: { fiscalYearStartMonth: true, fiscalYearStartDay: true } });
      const yearEnds = new Set(yearEndsBetween(from, to, settings?.fiscalYearStartMonth ?? 1, settings?.fiscalYearStartDay ?? 1));
      for (const date of monthEndsBetween(from, to)) {
        const month = MONTH_NAMES[Number(date.slice(5, 7)) - 1];
        if (yearEnds.has(date)) {
          events.push({ date, kind: "year-end", title: "Financial year-end", sub: `Last day of the year: finish ${month}, then close the year`, amount: null, direction: null, overdue: false, href: "/fin/accounting/year-end" });
        } else {
          events.push({ date, kind: "month-end", title: `Month-end: ${month}`, sub: "Reconcile the bank, post accruals, lock the period", amount: null, direction: null, overdue: false, href: "/fin/accounting/periods" });
        }
      }
      // A year end that is not also a month end (a year starting mid-month).
      for (const date of yearEnds) {
        if (events.some((e) => e.kind === "year-end" && e.date === date)) continue;
        events.push({ date, kind: "year-end", title: "Financial year-end", sub: "Last day of the financial year", amount: null, direction: null, overdue: false, href: "/fin/accounting/year-end" });
      }
    }

    events.sort((a, b) => (a.date === b.date ? a.kind.localeCompare(b.kind) : a.date < b.date ? -1 : 1));
    let moneyIn = 0;
    let moneyOut = 0;
    for (const e of events) {
      if (!e.amount) continue;
      const p = Math.round(Number(e.amount) * 100);
      if (e.direction === "in") moneyIn += p;
      else if (e.direction === "out") moneyOut += p;
    }
    return {
      from: dayString(from),
      to: dayString(to),
      today: dayString(today),
      currency: base,
      events: events.slice(0, MAX_EVENTS),
      totals: { dueIn: pesewasToDecimal(moneyIn), dueOut: pesewasToDecimal(moneyOut), overdue: events.filter((e) => e.overdue && e.amount).length }
    };
  }
}

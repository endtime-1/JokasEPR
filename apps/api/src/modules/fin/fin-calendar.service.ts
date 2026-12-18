import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { baseCurrencyOf } from "./fin-currency.service";
import { openBalanceInBase } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";

export type CalendarKind = "invoice-due" | "bill-due" | "invoice-recurring" | "bill-recurring" | "promise";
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

/**
 * "What is due when": customer invoices and supplier bills falling due, the next run of recurring invoices and bills, and the dates
 * customers promised to pay. Read-only, built from what is already in the books. Each kind is shown only to a person who may see it.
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

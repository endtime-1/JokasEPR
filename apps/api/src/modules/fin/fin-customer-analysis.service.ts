import { NotFoundException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { baseCurrencyOf } from "./fin-currency.service";
import { openBalanceInBase } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { PeriodQuery, inPeriod as within, resolvePeriod } from "./fin-analysis-period";

const DAY_MS = 86_400_000;
const money = (p: number) => pesewasToDecimal(Math.round(p));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const daysBetween = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / DAY_MS);
const monthKey = (d: Date) => d.toISOString().slice(0, 7);

/** What an invoice or receipt is worth in the base currency (old and base-currency documents carry no base figure, so they use their own total). */
const inBase = (own: unknown, base: unknown) => {
  const b = decimalToPesewas(base as never);
  return b > 0 ? b : decimalToPesewas(own as never);
};

export function clampMonths(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(36, Math.max(3, Math.round(n))) : 12;
}

/** The last `months` calendar months ending with the current one, oldest first, as "YYYY-MM". */
export function lastMonths(months: number, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = months - 1; i >= 0; i--) out.push(monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))));
  return out;
}

/**
 * Customer analysis: who buys what, who pays how, and where each customer stands. Read-only, worked out from the invoices, receipts,
 * credit notes and deposits already in the books. Everything is in the base currency.
 */
@Injectable()
export class FinCustomerAnalysisService {
  constructor(private readonly prisma: PrismaService) {}

  /** Every customer with activity, biggest first: sales over the period, what they owe now, and how long since they last bought. */
  async ranking(companyId: string, q?: PeriodQuery) {
    const period = resolvePeriod(q);
    const today = parseDay(new Date());
    const since = period.from;
    const base = await baseCurrencyOf(this.prisma, companyId);
    const [invoices, people] = await Promise.all([
      this.prisma.finInvoice.findMany({
        where: { companyId, status: "SENT", OR: [{ issueDate: { gte: since, lte: period.to } }, { paymentStatus: { in: ["UNPAID", "PARTIAL"] } }] },
        select: { contactId: true, issueDate: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, paymentStatus: true }
      }),
      this.prisma.finContact.findMany({ where: { companyId, isCustomer: true }, select: { id: true, code: true, name: true, isActive: true } })
    ]);
    const lastOrder = await this.prisma.finInvoice.groupBy({ by: ["contactId"], where: { companyId, status: "SENT" }, _max: { issueDate: true } });
    const last = new Map(lastOrder.map((l) => [l.contactId, l._max.issueDate]));
    const rows = new Map<string, { sales: number; orders: number; owed: number; overdue: number }>();
    for (const i of invoices) {
      const r = rows.get(i.contactId) ?? { sales: 0, orders: 0, owed: 0, overdue: 0 };
      if (within(i.issueDate, since, period.to)) {
        r.sales += inBase(i.total, i.baseTotal);
        r.orders++;
      }
      if (i.paymentStatus !== "PAID") {
        const open = openBalanceInBase({ total: decimalToPesewas(i.total), baseTotal: decimalToPesewas(i.baseTotal), balanceDue: decimalToPesewas(i.balanceDue) });
        r.owed += open;
        if (i.dueDate.getTime() < today.getTime()) r.overdue += open;
      }
      rows.set(i.contactId, r);
    }
    const byId = new Map(people.map((p) => [p.id, p]));
    const totalSales = sum([...rows.values()].map((r) => r.sales));
    const list = [...rows.entries()]
      .filter(([id]) => byId.has(id))
      .map(([id, r]) => {
        const p = byId.get(id)!;
        const l = last.get(id) ?? null;
        return { contactId: id, code: p.code, name: p.name, isActive: p.isActive, sales: money(r.sales), orders: r.orders, share: totalSales > 0 ? Math.round((r.sales / totalSales) * 1000) / 10 : 0, owed: money(r.owed), overdue: money(r.overdue), lastOrder: l ? dayString(l) : null, daysSinceOrder: l ? daysBetween(today, l) : null };
      })
      .sort((a, b) => Number(b.sales) - Number(a.sales) || Number(b.owed) - Number(a.owed));
    const topFive = sum(list.slice(0, 5).map((r) => Math.round(Number(r.sales) * 100)));
    return {
      currency: base,
      months: period.keys.length,
      from: dayString(period.from),
      to: dayString(period.to),
      customers: list.slice(0, 200),
      totals: { sales: money(totalSales), customers: list.length, owed: money(sum([...rows.values()].map((r) => r.owed))), overdue: money(sum([...rows.values()].map((r) => r.overdue))), topFiveShare: totalSales > 0 ? Math.round((topFive / totalSales) * 1000) / 10 : 0 }
    };
  }

  async analysis(companyId: string, contactId: string, q?: PeriodQuery) {
    const period = resolvePeriod(q);
    const today = parseDay(new Date());
    const keys = period.keys;
    const since = period.from;
    const contact = await this.prisma.finContact.findFirst({ where: { id: contactId, companyId } });
    if (!contact) throw new NotFoundException("That customer does not exist.");
    const base = await baseCurrencyOf(this.prisma, companyId);

    const [invoices, receipts, credits, deposits, bills] = await Promise.all([
      this.prisma.finInvoice.findMany({ where: { companyId, contactId, status: "SENT" }, orderBy: { issueDate: "asc" }, select: { id: true, number: true, issueDate: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, paymentStatus: true, creditedAmount: true } }),
      this.prisma.finReceipt.findMany({ where: { companyId, contactId, status: "POSTED" }, orderBy: { receiptDate: "asc" }, select: { id: true, number: true, receiptDate: true, amount: true, baseAmount: true, allocations: { select: { invoiceId: true } } } }),
      this.prisma.finCreditNote.findMany({ where: { companyId, contactId, status: "POSTED" }, orderBy: { creditDate: "asc" }, select: { number: true, creditDate: true, total: true } }),
      this.prisma.finCustomerDeposit.findMany({ where: { companyId, contactId, status: "POSTED" }, select: { amount: true, appliedAmount: true } }),
      this.prisma.finBill.findMany({ where: { companyId, contactId, status: "POSTED", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, select: { dueDate: true, total: true, baseTotal: true, balanceDue: true } })
    ]);

    // ── what they owe us, and how late ──
    const open = invoices.filter((i) => i.paymentStatus !== "PAID").map((i) => ({ ...i, owed: openBalanceInBase({ total: decimalToPesewas(i.total), baseTotal: decimalToPesewas(i.baseTotal), balanceDue: decimalToPesewas(i.balanceDue) }) }));
    const bucket = (late: number) => (late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4);
    const ageing = [0, 0, 0, 0, 0];
    let oldestLate = 0;
    for (const i of open) {
      const late = daysBetween(today, i.dueDate);
      ageing[bucket(late)] += i.owed;
      oldestLate = Math.max(oldestLate, late);
    }
    const owed = sum(open.map((i) => i.owed));
    const overdue = sum(ageing.slice(1));

    // ── what we owe them ──
    const held = sum(deposits.map((d) => decimalToPesewas(d.amount) - decimalToPesewas(d.appliedAmount)));
    const weOwe = sum(bills.map((b) => openBalanceInBase({ total: decimalToPesewas(b.total), baseTotal: decimalToPesewas(b.baseTotal), balanceDue: decimalToPesewas(b.balanceDue) })));
    const creditLimit = contact.creditLimit ? decimalToPesewas(contact.creditLimit) : null;

    // ── how they pay: days from invoice to the last receipt that cleared it ──
    const lastReceiptFor = new Map<string, Date>();
    for (const r of receipts) for (const a of r.allocations) {
      const cur = lastReceiptFor.get(a.invoiceId);
      if (!cur || r.receiptDate.getTime() > cur.getTime()) lastReceiptFor.set(a.invoiceId, r.receiptDate);
    }
    const paid = invoices.filter((i) => i.paymentStatus === "PAID" && within(i.issueDate, since, period.to) && lastReceiptFor.has(i.id));
    const toPay = paid.map((i) => daysBetween(lastReceiptFor.get(i.id)!, i.issueDate));
    const lateBy = paid.map((i) => daysBetween(lastReceiptFor.get(i.id)!, i.dueDate));
    const avgDaysToPay = toPay.length ? Math.round(sum(toPay) / toPay.length) : null;
    const avgDaysLate = lateBy.length ? Math.round(sum(lateBy) / lateBy.length) : null;
    const onTime = lateBy.length ? Math.round((lateBy.filter((d) => d <= 0).length / lateBy.length) * 100) : null;

    // ── order trends ──
    const inPeriod = invoices.filter((i) => within(i.issueDate, since, period.to));
    const salesBy = new Map(keys.map((k) => [k, { sales: 0, orders: 0, collected: 0 }]));
    for (const i of inPeriod) { const m = salesBy.get(monthKey(i.issueDate)); if (m) { m.sales += inBase(i.total, i.baseTotal); m.orders++; } }
    for (const r of receipts) { const m = salesBy.get(monthKey(r.receiptDate)); if (m) m.collected += inBase(r.amount, r.baseAmount); }
    const series = keys.map((k) => ({ month: k, sales: money(salesBy.get(k)!.sales), orders: salesBy.get(k)!.orders, collected: money(salesBy.get(k)!.collected) }));
    const orderValues = inPeriod.map((i) => inBase(i.total, i.baseTotal));
    const sales = sum(orderValues);
    const dates = invoices.map((i) => i.issueDate);
    const gaps = dates.slice(1).map((d, i) => daysBetween(d, dates[i]));
    const lastOrder = dates.length ? dates[dates.length - 1] : null;
    const previousSales = sum(invoices.filter((i) => within(i.issueDate, period.previousFrom, period.previousTo)).map((i) => inBase(i.total, i.baseTotal)));
    const growth = previousSales > 0 ? Math.round(((sales - previousSales) / previousSales) * 1000) / 10 : null;
    const credited = sum(credits.filter((c) => within(c.creditDate, since, period.to)).map((c) => decimalToPesewas(c.total)));

    // ── what they buy ──
    const lines = inPeriod.length
      ? await this.prisma.finInvoiceLine.findMany({ where: { invoiceId: { in: inPeriod.map((i) => i.id) }, isCharge: false }, select: { description: true, quantity: true, lineNet: true } })
      : [];
    const products = new Map<string, { name: string; quantity: number; revenue: number; orders: number }>();
    for (const l of lines) {
      const key = l.description.trim().toLowerCase();
      const p = products.get(key) ?? { name: l.description.trim(), quantity: 0, revenue: 0, orders: 0 };
      p.quantity += Number(l.quantity);
      p.revenue += decimalToPesewas(l.lineNet);
      p.orders++;
      products.set(key, p);
    }
    const lineTotal = sum([...products.values()].map((p) => p.revenue));
    const topProducts = [...products.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 8).map((p) => ({ name: p.name, quantity: Math.round(p.quantity * 100) / 100, revenue: money(p.revenue), share: lineTotal > 0 ? Math.round((p.revenue / lineTotal) * 1000) / 10 : 0, orders: p.orders }));

    // ── recent activity, newest first ──
    const recent = [
      ...invoices.map((i) => ({ date: i.issueDate, kind: "Invoice", ref: i.number ?? "", amount: money(inBase(i.total, i.baseTotal)), note: i.paymentStatus === "PAID" ? "Paid" : i.paymentStatus === "PARTIAL" ? "Part paid" : i.dueDate.getTime() < today.getTime() ? "Overdue" : "Open" })),
      ...receipts.map((r) => ({ date: r.receiptDate, kind: "Receipt", ref: r.number, amount: money(inBase(r.amount, r.baseAmount)), note: "Payment received" })),
      ...credits.map((c) => ({ date: c.creditDate, kind: "Credit note", ref: c.number, amount: money(decimalToPesewas(c.total)), note: "Credit given" }))
    ].filter((r) => within(r.date, since, period.to)).sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, 15).map((r) => ({ ...r, date: dayString(r.date) }));

    // ── a plain-language read of the customer ──
    const flags: { tone: "good" | "warn" | "bad"; text: string }[] = [];
    if (overdue > 0) flags.push({ tone: oldestLate > 60 ? "bad" : "warn", text: `${plain(overdue, base)} is past due, the oldest ${oldestLate} days late` });
    if (creditLimit !== null && creditLimit > 0 && owed > creditLimit) flags.push({ tone: "bad", text: `Over the credit limit by ${plain(owed - creditLimit, base)}` });
    if (avgDaysLate !== null && avgDaysLate > 14) flags.push({ tone: "warn", text: `Usually pays ${avgDaysLate} days after the due date` });
    if (onTime !== null && onTime >= 80 && paid.length >= 3) flags.push({ tone: "good", text: `Pays on time ${onTime}% of the time` });
    if (lastOrder && daysBetween(today, lastOrder) > 90 && gaps.length >= 2 && daysBetween(today, lastOrder) > 2 * (sum(gaps) / gaps.length)) flags.push({ tone: "warn", text: `No order for ${daysBetween(today, lastOrder)} days, longer than they usually wait` });
    if (growth !== null && growth <= -25) flags.push({ tone: "warn", text: `Buying ${Math.abs(growth)}% less than the previous period` });
    if (growth !== null && growth >= 25) flags.push({ tone: "good", text: `Buying ${growth}% more than the previous period` });
    if (held > 0) flags.push({ tone: "good", text: `Holds ${plain(held, base)} of credit or deposit with us` });

    return {
      currency: base,
      months: keys.length,
      from: dayString(period.from),
      to: dayString(period.to),
      contact: { id: contact.id, code: contact.code, name: contact.name, isCustomer: contact.isCustomer, isSupplier: contact.isSupplier, phone: contact.phone, email: contact.email, paymentTermsDays: contact.paymentTermsDays, creditLimit: creditLimit === null ? null : money(creditLimit), customerSince: dates.length ? dayString(dates[0]) : null },
      position: {
        receivable: money(owed), overdue: money(overdue), oldestDaysLate: oldestLate, depositsHeld: money(held), payable: money(weOwe),
        net: money(owed - held - weOwe),
        creditUsed: creditLimit && creditLimit > 0 ? Math.round((owed / creditLimit) * 100) : null,
        ageing: [{ label: "Not yet due", amount: money(ageing[0]) }, { label: "1 to 30 days late", amount: money(ageing[1]) }, { label: "31 to 60 days late", amount: money(ageing[2]) }, { label: "61 to 90 days late", amount: money(ageing[3]) }, { label: "Over 90 days late", amount: money(ageing[4]) }]
      },
      behaviour: { avgDaysToPay, avgDaysLate, onTimePercent: onTime, invoicesPaid: paid.length },
      orders: { count: inPeriod.length, sales: money(sales), average: inPeriod.length ? money(sales / inPeriod.length) : "0.00", largest: orderValues.length ? money(Math.max(...orderValues)) : "0.00", lastOrder: lastOrder ? dayString(lastOrder) : null, daysSinceOrder: lastOrder ? daysBetween(today, lastOrder) : null, avgGapDays: gaps.length ? Math.round(sum(gaps) / gaps.length) : null, growthPercent: growth, previousSales: money(previousSales), credited: money(credited), creditedPercent: sales > 0 ? Math.round((credited / sales) * 1000) / 10 : 0 },
      series,
      topProducts,
      recent,
      flags
    };
  }
}

function plain(pesewas: number, currency: string) {
  return `${currency} ${Number(pesewasToDecimal(Math.round(pesewas))).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

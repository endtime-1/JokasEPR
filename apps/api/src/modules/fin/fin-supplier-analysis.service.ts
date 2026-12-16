import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { baseCurrencyOf } from "./fin-currency.service";
import { PeriodQuery, inPeriod as within, resolvePeriod } from "./fin-analysis-period";
import { openBalanceInBase } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";

const DAY_MS = 86_400_000;
const money = (p: number) => pesewasToDecimal(Math.round(p));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const daysBetween = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / DAY_MS);
const monthKey = (d: Date) => d.toISOString().slice(0, 7);
const inBase = (own: unknown, base: unknown) => {
  const b = decimalToPesewas(base as never);
  return b > 0 ? b : decimalToPesewas(own as never);
};
const plain = (pesewas: number, currency: string) => `${currency} ${Number(pesewasToDecimal(Math.round(pesewas))).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Supplier analysis, the mirror of the customer analysis: what we buy and from whom, what we owe and how late, how we pay, price trends.
 * Read-only, worked out from the bills, supplier payments and debit notes already in the books. Everything is in the base currency.
 */
@Injectable()
export class FinSupplierAnalysisService {
  constructor(private readonly prisma: PrismaService) {}

  async ranking(companyId: string, q?: PeriodQuery) {
    const period = resolvePeriod(q);
    const today = parseDay(new Date());
    const since = period.from;
    const base = await baseCurrencyOf(this.prisma, companyId);
    const [bills, people, last] = await Promise.all([
      this.prisma.finBill.findMany({ where: { companyId, status: "POSTED", OR: [{ billDate: { gte: since, lte: period.to } }, { paymentStatus: { in: ["UNPAID", "PARTIAL"] } }] }, select: { contactId: true, billDate: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, paymentStatus: true } }),
      this.prisma.finContact.findMany({ where: { companyId, isSupplier: true }, select: { id: true, code: true, name: true, isActive: true } }),
      this.prisma.finBill.groupBy({ by: ["contactId"], where: { companyId, status: "POSTED" }, _max: { billDate: true } })
    ]);
    const lastBill = new Map(last.map((l) => [l.contactId, l._max.billDate]));
    const rows = new Map<string, { spend: number; bills: number; owed: number; overdue: number }>();
    for (const b of bills) {
      const r = rows.get(b.contactId) ?? { spend: 0, bills: 0, owed: 0, overdue: 0 };
      if (within(b.billDate, since, period.to)) { r.spend += inBase(b.total, b.baseTotal); r.bills++; }
      if (b.paymentStatus !== "PAID") {
        const open = openBalanceInBase({ total: decimalToPesewas(b.total), baseTotal: decimalToPesewas(b.baseTotal), balanceDue: decimalToPesewas(b.balanceDue) });
        r.owed += open;
        if (b.dueDate.getTime() < today.getTime()) r.overdue += open;
      }
      rows.set(b.contactId, r);
    }
    const byId = new Map(people.map((p) => [p.id, p]));
    const total = sum([...rows.values()].map((r) => r.spend));
    const list = [...rows.entries()].filter(([id]) => byId.has(id)).map(([id, r]) => {
      const p = byId.get(id)!;
      const l = lastBill.get(id) ?? null;
      return { contactId: id, code: p.code, name: p.name, isActive: p.isActive, spend: money(r.spend), bills: r.bills, share: total > 0 ? Math.round((r.spend / total) * 1000) / 10 : 0, owed: money(r.owed), overdue: money(r.overdue), lastBill: l ? dayString(l) : null, daysSinceBill: l ? daysBetween(today, l) : null };
    }).sort((a, b) => Number(b.spend) - Number(a.spend) || Number(b.owed) - Number(a.owed));
    const topFive = sum(list.slice(0, 5).map((r) => Math.round(Number(r.spend) * 100)));
    return {
      currency: base, months: period.keys.length, from: dayString(period.from), to: dayString(period.to), suppliers: list.slice(0, 200),
      totals: { spend: money(total), suppliers: list.length, owed: money(sum([...rows.values()].map((r) => r.owed))), overdue: money(sum([...rows.values()].map((r) => r.overdue))), topFiveShare: total > 0 ? Math.round((topFive / total) * 1000) / 10 : 0 }
    };
  }

  async analysis(companyId: string, contactId: string, q?: PeriodQuery) {
    const period = resolvePeriod(q);
    const today = parseDay(new Date());
    const keys = period.keys;
    const since = period.from;
    const contact = await this.prisma.finContact.findFirst({ where: { id: contactId, companyId } });
    if (!contact) throw new NotFoundException("That supplier does not exist.");
    const base = await baseCurrencyOf(this.prisma, companyId);

    const [bills, payments, debits, invoices] = await Promise.all([
      this.prisma.finBill.findMany({ where: { companyId, contactId, status: "POSTED" }, orderBy: { billDate: "asc" }, select: { id: true, number: true, supplierRef: true, billDate: true, dueDate: true, total: true, baseTotal: true, balanceDue: true, paymentStatus: true } }),
      this.prisma.finSupplierPayment.findMany({ where: { companyId, contactId, status: "POSTED" }, orderBy: { paymentDate: "asc" }, select: { number: true, paymentDate: true, amount: true, baseAmount: true, allocations: { select: { billId: true } } } }),
      this.prisma.finDebitNote.findMany({ where: { companyId, contactId, status: "POSTED" }, orderBy: { debitDate: "asc" }, select: { number: true, debitDate: true, total: true } }),
      this.prisma.finInvoice.findMany({ where: { companyId, contactId, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, select: { total: true, baseTotal: true, balanceDue: true } })
    ]);

    // ── what we owe them, and how late we are ──
    const open = bills.filter((b) => b.paymentStatus !== "PAID").map((b) => ({ ...b, owed: openBalanceInBase({ total: decimalToPesewas(b.total), baseTotal: decimalToPesewas(b.baseTotal), balanceDue: decimalToPesewas(b.balanceDue) }) }));
    const bucket = (late: number) => (late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4);
    const ageing = [0, 0, 0, 0, 0];
    let oldestLate = 0;
    for (const b of open) { const late = daysBetween(today, b.dueDate); ageing[bucket(late)] += b.owed; oldestLate = Math.max(oldestLate, late); }
    const owed = sum(open.map((b) => b.owed));
    const overdue = sum(ageing.slice(1));
    const theyOwe = sum(invoices.map((i) => openBalanceInBase({ total: decimalToPesewas(i.total), baseTotal: decimalToPesewas(i.baseTotal), balanceDue: decimalToPesewas(i.balanceDue) })));

    // ── how we pay them ──
    const lastPaymentFor = new Map<string, Date>();
    for (const p of payments) for (const a of p.allocations) {
      const cur = lastPaymentFor.get(a.billId);
      if (!cur || p.paymentDate.getTime() > cur.getTime()) lastPaymentFor.set(a.billId, p.paymentDate);
    }
    const paid = bills.filter((b) => b.paymentStatus === "PAID" && within(b.billDate, since, period.to) && lastPaymentFor.has(b.id));
    const toPay = paid.map((b) => daysBetween(lastPaymentFor.get(b.id)!, b.billDate));
    const lateBy = paid.map((b) => daysBetween(lastPaymentFor.get(b.id)!, b.dueDate));
    const avgDaysToPay = toPay.length ? Math.round(sum(toPay) / toPay.length) : null;
    const avgDaysLate = lateBy.length ? Math.round(sum(lateBy) / lateBy.length) : null;
    const onTime = lateBy.length ? Math.round((lateBy.filter((d) => d <= 0).length / lateBy.length) * 100) : null;

    // ── spending trend ──
    const inPeriod = bills.filter((b) => within(b.billDate, since, period.to));
    const by = new Map(keys.map((k) => [k, { spend: 0, bills: 0, paid: 0 }]));
    for (const b of inPeriod) { const m = by.get(monthKey(b.billDate)); if (m) { m.spend += inBase(b.total, b.baseTotal); m.bills++; } }
    for (const p of payments) { const m = by.get(monthKey(p.paymentDate)); if (m) m.paid += inBase(p.amount, p.baseAmount); }
    const series = keys.map((k) => ({ month: k, spend: money(by.get(k)!.spend), bills: by.get(k)!.bills, paid: money(by.get(k)!.paid) }));
    const values = inPeriod.map((b) => inBase(b.total, b.baseTotal));
    const spend = sum(values);
    const previousSpend = sum(bills.filter((b) => within(b.billDate, period.previousFrom, period.previousTo)).map((b) => inBase(b.total, b.baseTotal)));
    const growth = previousSpend > 0 ? Math.round(((spend - previousSpend) / previousSpend) * 1000) / 10 : null;
    const lastBill = bills.length ? bills[bills.length - 1].billDate : null;
    const debited = sum(debits.filter((d) => within(d.debitDate, since, period.to)).map((d) => decimalToPesewas(d.total)));

    // ── what we buy, and what we pay for it ──
    const lines = inPeriod.length ? await this.prisma.finBillLine.findMany({ where: { billId: { in: inPeriod.map((b) => b.id) } }, select: { billId: true, description: true, quantity: true, lineNet: true } }) : [];
    const dateOf = new Map(inPeriod.map((b) => [b.id, b.billDate]));
    const items = new Map<string, { name: string; quantity: number; cost: number; bills: number; byMonth: Map<string, { qty: number; cost: number }> }>();
    for (const l of lines) {
      const key = l.description.trim().toLowerCase();
      const it = items.get(key) ?? { name: l.description.trim(), quantity: 0, cost: 0, bills: 0, byMonth: new Map() };
      const qty = Number(l.quantity);
      const cost = decimalToPesewas(l.lineNet);
      it.quantity += qty; it.cost += cost; it.bills++;
      const mk = monthKey(dateOf.get(l.billId)!);
      const m = it.byMonth.get(mk) ?? { qty: 0, cost: 0 };
      m.qty += qty; m.cost += cost;
      it.byMonth.set(mk, m);
      items.set(key, it);
    }
    const itemTotal = sum([...items.values()].map((i) => i.cost));
    const top = [...items.values()].sort((a, b) => b.cost - a.cost).slice(0, 8);
    const topItems = top.map((i) => {
      const months2 = [...i.byMonth.entries()].filter(([, v]) => v.qty > 0).sort(([a], [b]) => (a < b ? -1 : 1));
      const unit = (v: { qty: number; cost: number }) => v.cost / v.qty;
      const firstU = months2.length ? unit(months2[0][1]) : 0;
      const lastU = months2.length ? unit(months2[months2.length - 1][1]) : 0;
      return {
        name: i.name, quantity: Math.round(i.quantity * 100) / 100, cost: money(i.cost), share: itemTotal > 0 ? Math.round((i.cost / itemTotal) * 1000) / 10 : 0, bills: i.bills,
        averageUnitCost: i.quantity > 0 ? money(i.cost / i.quantity) : "0.00",
        latestUnitCost: months2.length ? money(lastU) : null,
        priceChangePercent: months2.length >= 2 && firstU > 0 ? Math.round(((lastU - firstU) / firstU) * 1000) / 10 : null,
        priceTrend: months2.map(([month, v]) => ({ month, unitCost: money(unit(v)) }))
      };
    });

    const recent = [
      ...bills.map((b) => ({ date: b.billDate, kind: "Bill", ref: b.supplierRef || b.number || "", amount: money(inBase(b.total, b.baseTotal)), note: b.paymentStatus === "PAID" ? "Paid" : b.paymentStatus === "PARTIAL" ? "Part paid" : b.dueDate.getTime() < today.getTime() ? "Overdue" : "Open" })),
      ...payments.map((p) => ({ date: p.paymentDate, kind: "Payment", ref: p.number, amount: money(inBase(p.amount, p.baseAmount)), note: "Paid to supplier" })),
      ...debits.map((d) => ({ date: d.debitDate, kind: "Debit note", ref: d.number, amount: money(decimalToPesewas(d.total)), note: "Credit received" }))
    ].filter((r) => within(r.date, since, period.to)).sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, 15).map((r) => ({ ...r, date: dayString(r.date) }));

    const flags: { tone: "good" | "warn" | "bad"; text: string }[] = [];
    if (overdue > 0) flags.push({ tone: oldestLate > 60 ? "bad" : "warn", text: `We are ${plain(overdue, base)} past due with them, the oldest ${oldestLate} days late` });
    if (avgDaysLate !== null && avgDaysLate > 7) flags.push({ tone: "warn", text: `We usually pay ${avgDaysLate} days after the due date` });
    if (onTime !== null && onTime >= 80 && paid.length >= 3) flags.push({ tone: "good", text: `We pay on time ${onTime}% of the time` });
    for (const t of topItems.slice(0, 3)) {
      if (t.priceChangePercent !== null && t.priceChangePercent >= 10) flags.push({ tone: "warn", text: `${t.name}: unit cost up ${t.priceChangePercent}% over the period` });
      if (t.priceChangePercent !== null && t.priceChangePercent <= -10) flags.push({ tone: "good", text: `${t.name}: unit cost down ${Math.abs(t.priceChangePercent)}% over the period` });
    }
    if (growth !== null && growth >= 30) flags.push({ tone: "warn", text: `Spending ${growth}% more than the previous period` });
    if (theyOwe > 0) flags.push({ tone: "warn", text: `They also owe us ${plain(theyOwe, base)} as a customer` });

    return {
      currency: base, months: keys.length, from: dayString(period.from), to: dayString(period.to),
      contact: { id: contact.id, code: contact.code, name: contact.name, isCustomer: contact.isCustomer, isSupplier: contact.isSupplier, phone: contact.phone, email: contact.email, paymentTermsDays: contact.paymentTermsDays, supplierSince: bills.length ? dayString(bills[0].billDate) : null },
      position: {
        payable: money(owed), overdue: money(overdue), oldestDaysLate: oldestLate, receivable: money(theyOwe), net: money(owed - theyOwe),
        ageing: [{ label: "Not yet due", amount: money(ageing[0]) }, { label: "1 to 30 days late", amount: money(ageing[1]) }, { label: "31 to 60 days late", amount: money(ageing[2]) }, { label: "61 to 90 days late", amount: money(ageing[3]) }, { label: "Over 90 days late", amount: money(ageing[4]) }]
      },
      behaviour: { avgDaysToPay, avgDaysLate, onTimePercent: onTime, billsPaid: paid.length },
      purchases: { count: inPeriod.length, spend: money(spend), average: inPeriod.length ? money(spend / inPeriod.length) : "0.00", largest: values.length ? money(Math.max(...values)) : "0.00", lastBill: lastBill ? dayString(lastBill) : null, daysSinceBill: lastBill ? daysBetween(today, lastBill) : null, growthPercent: growth, previousSpend: money(previousSpend), debited: money(debited) },
      series, topItems, recent, flags
    };
  }
}

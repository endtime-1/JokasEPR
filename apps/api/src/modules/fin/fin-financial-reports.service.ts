import { openBalanceInBase, toBase } from "./fin-fx-math";
import { baseCurrencyOf } from "./fin-currency.service";
import { breakdownPesewas } from "./fin-tax.service";
import { BadRequestException, Injectable } from "@nestjs/common";
import { FinAccountType, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToNumber } from "./fin-money";

/** Entries that count in the books: posted ones, and originals later reversed (their reversal offsets them). */
const COUNTED: ("POSTED" | "REVERSED")[] = ["POSTED", "REVERSED"];
const GL_LIMIT = 20_000;

type Acct = { id: string; code: string; name: string; type: FinAccountType; parentId: string | null; systemRole: string | null; isPostable: boolean };
type Sums = Map<string, { debit: number; credit: number }>;

// ─── pure helpers (unit tested) ─────────────────────────────────────────────────────────

/** First day of the financial year that contains `date`, given the month and day the year starts. */
export function fiscalYearStart(date: Date, startMonth: number, startDay: number): Date {
  const make = (year: number) => {
    const lastDay = new Date(Date.UTC(year, startMonth, 0)).getUTCDate();
    return new Date(Date.UTC(year, startMonth - 1, Math.min(startDay, lastDay)));
  };
  const candidate = make(date.getUTCFullYear());
  return candidate.getTime() > date.getTime() ? make(date.getUTCFullYear() - 1) : candidate;
}

/** The day before a date. */
export function dayBefore(date: Date): Date {
  return new Date(date.getTime() - 86_400_000);
}

export const AGE_BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

/** Which age bucket an amount falls in, counting days past the due date. */
export function ageBucket(today: Date, due: Date): AgeBucket {
  const late = Math.floor((today.getTime() - due.getTime()) / 86_400_000);
  return late <= 0 ? "current" : late <= 30 ? "d1_30" : late <= 60 ? "d31_60" : late <= 90 ? "d61_90" : "d90_plus";
}

export type CashSection = "operating" | "investing" | "financing";

/** Where the other side of a cash movement belongs in the cash flow statement. */
export function cashSection(account: Acct, ancestorCodes: string[]): CashSection {
  if (account.type === "EQUITY") return "financing";
  if (account.type === "LIABILITY" && ancestorCodes.some((c) => c.startsWith("22"))) return "financing";
  if (account.type === "ASSET" && (account.systemRole === "accumulated_depreciation" || ancestorCodes.some((c) => c.startsWith("16")))) return "investing";
  return "operating";
}

/** The kind of document a tax-account line came from, so the return can show sales, purchases and so on apart. */
export function taxBucket(sourceModule: string | null): "sales" | "creditNotes" | "purchases" | "expenses" | "debitNotes" | "opening" | "other" {
  switch (sourceModule) {
    case "FIN_INVOICE":
      return "sales";
    case "FIN_CREDIT_NOTE":
      return "creditNotes";
    case "FIN_BILL":
      return "purchases";
    case "FIN_EXPENSE":
      return "expenses";
    case "FIN_DEBIT_NOTE":
      return "debitNotes";
    default:
      return sourceModule?.startsWith("FIN_OPENING") ? "opening" : "other";
  }
}

@Injectable()
export class FinFinancialReportsService {
  constructor(private readonly prisma: PrismaService) {}

  // ─── shared ───────────────────────────────────────────────────────────────────────────

  private async accounts(companyId: string): Promise<Map<string, Acct>> {
    const rows = await this.prisma.finAccount.findMany({ where: { companyId }, select: { id: true, code: true, name: true, type: true, parentId: true, systemRole: true, isPostable: true } });
    return new Map(rows.map((r) => [r.id, r]));
  }

  private ancestors(map: Map<string, Acct>, id: string): Acct[] {
    const chain: Acct[] = [];
    let cur = map.get(id);
    for (let i = 0; cur && i < 20; i++) {
      chain.push(cur);
      cur = cur.parentId ? map.get(cur.parentId) : undefined;
    }
    return chain; // the account first, its top-level heading last
  }

  private root(map: Map<string, Acct>, id: string): Acct {
    const chain = this.ancestors(map, id);
    return chain[chain.length - 1];
  }

  private async sums(companyId: string, date: Prisma.DateTimeFilter, opts: { excludeClosing?: boolean } = {}): Promise<Sums> {
    // A year-end closing entry, and the reversal of one (when a year is reopened), are bookkeeping moves, not trading.
    let notClosing: Prisma.FinJournalEntryWhereInput = {};
    if (opts.excludeClosing) {
      const closing = await this.prisma.finJournalEntry.findMany({ where: { companyId, type: "CLOSING" }, select: { id: true } });
      notClosing = { type: { not: "CLOSING" }, ...(closing.length ? { OR: [{ reversalOf: null }, { reversalOf: { notIn: closing.map((c) => c.id) } }] } : {}) };
    }
    const grouped = await this.prisma.finJournalLine.groupBy({
      by: ["accountId"],
      where: { journalEntry: { companyId, status: { in: COUNTED }, entryDate: date, ...notClosing } },
      _sum: { debit: true, credit: true }
    });
    return new Map(grouped.map((g) => [g.accountId, { debit: decimalToPesewas(g._sum.debit), credit: decimalToPesewas(g._sum.credit) }]));
  }

  private async yearStart(companyId: string, asOf: Date): Promise<Date> {
    const s = await this.prisma.finSettings.findUnique({ where: { companyId }, select: { fiscalYearStartMonth: true, fiscalYearStartDay: true } });
    return fiscalYearStart(asOf, s?.fiscalYearStartMonth ?? 1, s?.fiscalYearStartDay ?? 1);
  }

  private range(from?: string, to?: string): { from: Date; to: Date } {
    const end = to ? parseDay(to) : parseDay(new Date());
    const start = from ? parseDay(from) : new Date(Date.UTC(end.getUTCFullYear(), 0, 1));
    if (start.getTime() > end.getTime()) throw new BadRequestException("The start date is after the end date.");
    return { from: start, to: end };
  }

  // ─── profit and loss ─────────────────────────────────────────────────────────────────

  /** Revenue less expenses for a period, grouped under the chart's own headings. Year-end closing entries are left out so a closed year still shows its profit. */
  async profitAndLoss(companyId: string, q: { from?: string; to?: string; compareFrom?: string; compareTo?: string }) {
    const { from, to } = this.range(q.from, q.to);
    const compare = q.compareFrom && q.compareTo ? this.range(q.compareFrom, q.compareTo) : null;
    const map = await this.accounts(companyId);
    const [cur, prev] = await Promise.all([
      this.sums(companyId, { gte: from, lte: to }, { excludeClosing: true }),
      compare ? this.sums(companyId, { gte: compare.from, lte: compare.to }, { excludeClosing: true }) : Promise.resolve(null)
    ]);

    type Row = { accountId: string; code: string; name: string; amount: number; compare: number | null };
    const sections = new Map<string, { code: string; label: string; type: FinAccountType; rows: Row[]; total: number; compareTotal: number }>();
    const net = (a: Acct, s: Sums | null) => {
      const v = s?.get(a.id);
      if (!v) return 0;
      return a.type === "REVENUE" ? v.credit - v.debit : v.debit - v.credit;
    };
    for (const a of map.values()) {
      if (a.type !== "REVENUE" && a.type !== "EXPENSE") continue;
      const amount = net(a, cur);
      const prior = prev ? net(a, prev) : 0;
      if (amount === 0 && prior === 0) continue;
      const root = this.root(map, a.id);
      const sec = sections.get(root.id) ?? { code: root.code, label: root.name, type: a.type, rows: [], total: 0, compareTotal: 0 };
      sec.rows.push({ accountId: a.id, code: a.code, name: a.name, amount, compare: prev ? prior : null });
      sec.total += amount;
      sec.compareTotal += prior;
      sections.set(root.id, sec);
    }
    const list = [...sections.values()].sort((a, b) => a.code.localeCompare(b.code));
    for (const s of list) s.rows.sort((a, b) => a.code.localeCompare(b.code));

    const sum = (pred: (s: (typeof list)[number]) => boolean, key: "total" | "compareTotal") => list.filter(pred).reduce((n, s) => n + s[key], 0);
    const isRevenue = (s: (typeof list)[number]) => s.type === "REVENUE";
    const isCost = (s: (typeof list)[number]) => s.type === "EXPENSE" && s.code.startsWith("5");
    const isOperating = (s: (typeof list)[number]) => s.type === "EXPENSE" && !s.code.startsWith("5");
    const figures = (key: "total" | "compareTotal") => {
      const revenue = sum(isRevenue, key);
      const costOfSales = sum(isCost, key);
      const operatingExpenses = sum(isOperating, key);
      return { revenue, costOfSales, grossProfit: revenue - costOfSales, operatingExpenses, netProfit: revenue - costOfSales - operatingExpenses };
    };
    const fmt = (f: ReturnType<typeof figures>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, pesewasToNumber(v)])) as ReturnType<typeof figures>;
    return {
      from: dayString(from),
      to: dayString(to),
      compare: compare ? { from: dayString(compare.from), to: dayString(compare.to) } : null,
      sections: list.map((s) => ({
        code: s.code,
        label: s.label,
        type: s.type,
        total: pesewasToNumber(s.total),
        compareTotal: compare ? pesewasToNumber(s.compareTotal) : null,
        rows: s.rows.map((r) => ({ ...r, amount: pesewasToNumber(r.amount), compare: r.compare === null ? null : pesewasToNumber(r.compare) }))
      })),
      totals: fmt(figures("total")),
      compareTotals: compare ? fmt(figures("compareTotal")) : null
    };
  }

  // ─── balance sheet ───────────────────────────────────────────────────────────────────

  /** What the company owns, owes and is worth on a date. Profit not yet rolled into retained earnings is shown on its own lines so the sheet always balances. */
  async balanceSheet(companyId: string, q: { asOf?: string }) {
    const asOf = q.asOf ? parseDay(q.asOf) : parseDay(new Date());
    const map = await this.accounts(companyId);
    const fyStart = await this.yearStart(companyId, asOf);
    const [all, thisYear] = await Promise.all([this.sums(companyId, { lte: asOf }), this.sums(companyId, { gte: fyStart, lte: asOf })]);

    type Row = { accountId: string | null; code: string; name: string; amount: number };
    const secs = new Map<string, { code: string; label: string; type: FinAccountType; rows: Row[]; total: number }>();
    for (const a of map.values()) {
      if (a.type === "REVENUE" || a.type === "EXPENSE") continue;
      const v = all.get(a.id);
      if (!v) continue;
      const amount = a.type === "ASSET" ? v.debit - v.credit : v.credit - v.debit;
      if (amount === 0) continue;
      const root = this.root(map, a.id);
      const s = secs.get(root.id) ?? { code: root.code, label: root.name, type: a.type, rows: [], total: 0 };
      s.rows.push({ accountId: a.id, code: a.code, name: a.name, amount });
      s.total += amount;
      secs.set(root.id, s);
    }

    // Profit and loss accounts that have not been closed into retained earnings yet.
    let allProfit = 0;
    let yearProfit = 0;
    for (const a of map.values()) {
      if (a.type !== "REVENUE" && a.type !== "EXPENSE") continue;
      const v = all.get(a.id);
      const y = thisYear.get(a.id);
      if (v) allProfit += v.credit - v.debit;
      if (y) yearProfit += y.credit - y.debit;
    }
    const priorProfit = allProfit - yearProfit;

    const sections = [...secs.values()].sort((a, b) => a.code.localeCompare(b.code));
    for (const s of sections) s.rows.sort((a, b) => a.code.localeCompare(b.code));
    const sectionTotal = (type: FinAccountType) => sections.filter((s) => s.type === type).reduce((n, s) => n + s.total, 0);
    const assets = sectionTotal("ASSET");
    const liabilities = sectionTotal("LIABILITY");
    const equityAccounts = sectionTotal("EQUITY");
    const equity = equityAccounts + priorProfit + yearProfit;
    const out = (type: FinAccountType) =>
      sections
        .filter((s) => s.type === type)
        .map((s) => ({ code: s.code, label: s.label, total: pesewasToNumber(s.total), rows: s.rows.map((r) => ({ ...r, amount: pesewasToNumber(r.amount) })) }));
    return {
      asOf: dayString(asOf),
      yearStart: dayString(fyStart),
      assets: { sections: out("ASSET"), total: pesewasToNumber(assets) },
      liabilities: { sections: out("LIABILITY"), total: pesewasToNumber(liabilities) },
      equity: {
        sections: out("EQUITY"),
        priorYearsProfit: pesewasToNumber(priorProfit),
        currentYearProfit: pesewasToNumber(yearProfit),
        total: pesewasToNumber(equity)
      },
      liabilitiesAndEquity: pesewasToNumber(liabilities + equity),
      balanced: assets === liabilities + equity,
      difference: pesewasToNumber(assets - liabilities - equity)
    };
  }

  // ─── cash flow ───────────────────────────────────────────────────────────────────────

  /** Where cash came from and went, from the other side of every entry that touched a cash, bank or mobile money account. */
  async cashFlow(companyId: string, q: { from?: string; to?: string }) {
    const { from, to } = this.range(q.from, q.to);
    const map = await this.accounts(companyId);
    const payAccounts = await this.prisma.finPaymentAccount.findMany({ where: { companyId }, select: { ledgerAccountId: true } });
    const cashIds = new Set<string>(payAccounts.map((p) => p.ledgerAccountId));
    for (const a of map.values()) if (a.systemRole && ["cash", "petty_cash", "bank", "mobile_money", "payment_clearing"].includes(a.systemRole)) cashIds.add(a.id);

    const balanceAt = async (date: Date | null) => {
      if (cashIds.size === 0) return 0;
      const s = await this.sums(companyId, date ? { lte: date } : { lt: from });
      let n = 0;
      for (const id of cashIds) {
        const v = s.get(id);
        if (v) n += v.debit - v.credit;
      }
      return n;
    };
    const opening = await balanceAt(null);
    const closing = await balanceAt(to);

    const flows = new Map<string, number>(); // other-side account -> cash it brought in (negative = paid out)
    if (cashIds.size > 0) {
      const touched = await this.prisma.finJournalLine.findMany({
        where: { accountId: { in: [...cashIds] }, journalEntry: { companyId, status: { in: COUNTED }, entryDate: { gte: from, lte: to } } },
        select: { journalEntryId: true },
        distinct: ["journalEntryId"]
      });
      const ids = touched.map((t) => t.journalEntryId);
      for (let i = 0; i < ids.length; i += 1000) {
        const lines = await this.prisma.finJournalLine.findMany({ where: { journalEntryId: { in: ids.slice(i, i + 1000) } }, select: { accountId: true, debit: true, credit: true } });
        for (const l of lines) {
          if (cashIds.has(l.accountId)) continue;
          // Credit on the other side means cash came in; a debit means it went out.
          flows.set(l.accountId, (flows.get(l.accountId) ?? 0) + decimalToPesewas(l.credit) - decimalToPesewas(l.debit));
        }
      }
    }

    const sections: Record<CashSection, { account: string; code: string; amount: number }[]> = { operating: [], investing: [], financing: [] };
    for (const [accountId, amount] of flows) {
      if (amount === 0) continue;
      const a = map.get(accountId);
      if (!a) continue;
      const codes = this.ancestors(map, accountId).map((x) => x.code);
      sections[cashSection(a, codes)].push({ account: a.name, code: a.code, amount });
    }
    for (const k of Object.keys(sections) as CashSection[]) sections[k].sort((x, y) => x.code.localeCompare(y.code));
    const total = (k: CashSection) => sections[k].reduce((n, r) => n + r.amount, 0);
    const net = total("operating") + total("investing") + total("financing");
    const out = (k: CashSection) => ({ total: pesewasToNumber(total(k)), rows: sections[k].map((r) => ({ ...r, amount: pesewasToNumber(r.amount) })) });
    return {
      from: dayString(from),
      to: dayString(to),
      openingCash: pesewasToNumber(opening),
      operating: out("operating"),
      investing: out("investing"),
      financing: out("financing"),
      netChange: pesewasToNumber(net),
      closingCash: pesewasToNumber(closing),
      // Opening plus net change must equal closing. A difference means something posted to cash in a way this statement cannot place.
      reconciles: opening + net === closing,
      difference: pesewasToNumber(closing - opening - net)
    };
  }

  // ─── aged receivables ─────────────────────────────────────────────────────────────────

  /** What customers owe us, by how late it is (counted from the due date). Uses today's date. */
  async agedReceivables(companyId: string) {
    const today = parseDay(new Date());
    const open = await this.prisma.finInvoice.findMany({
      where: { companyId, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] } },
      select: { balanceDue: true, total: true, baseTotal: true, dueDate: true, contactId: true, contact: { select: { id: true, code: true, name: true } } },
      orderBy: { dueDate: "asc" }
    });
    type Row = { contact: { id: string; code: string; name: string }; total: number } & Record<AgeBucket, number>;
    const rows = new Map<string, Row>();
    const totals: Record<AgeBucket | "total", number> = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 };
    for (const inv of open) {
      // A foreign-currency invoice is aged at its value in the base currency, so the report ties to the ledger.
      const owed = openBalanceInBase({ total: decimalToPesewas(inv.total), baseTotal: decimalToPesewas(inv.baseTotal), balanceDue: decimalToPesewas(inv.balanceDue) });
      if (owed <= 0) continue;
      const k = ageBucket(today, inv.dueDate);
      const row = rows.get(inv.contactId) ?? { contact: inv.contact, total: 0, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
      row[k] += owed;
      row.total += owed;
      rows.set(inv.contactId, row);
      totals[k] += owed;
      totals.total += owed;
    }
    const fmt = (r: Record<AgeBucket | "total", number>) => Object.fromEntries([...AGE_BUCKETS, "total"].map((k) => [k, pesewasToNumber(r[k as AgeBucket | "total"])])) as Record<AgeBucket | "total", number>;
    return { asAt: dayString(today), rows: [...rows.values()].sort((a, b) => b.total - a.total).map((r) => ({ contact: r.contact, ...fmt(r) })), totals: fmt(totals) };
  }

  // ─── tax (VAT and levies) ──────────────────────────────────────────────────────────────

  /** Read from the tax account in the ledger, so it always agrees with the books. Voids are counted with the document they undo. */
  async taxReport(companyId: string, q: { from?: string; to?: string }) {
    const { from, to } = this.range(q.from, q.to);
    const taxAccounts = await this.prisma.finAccount.findMany({ where: { companyId, systemRole: "tax_payable" }, select: { id: true, code: true, name: true, isActive: true } });
    const ids = taxAccounts.map((a) => a.id);
    const empty = { sales: 0, creditNotes: 0, purchases: 0, expenses: 0, debitNotes: 0, opening: 0, other: 0 };
    if (ids.length === 0) {
      return { from: dayString(from), to: dayString(to), configured: false, active: false, accounts: [], openingBalance: 0, closingBalance: 0, buckets: empty, outputTax: 0, inputTax: 0, netPayable: 0, otherMovements: 0 };
    }
    const lines = await this.prisma.finJournalLine.findMany({
      where: { accountId: { in: ids }, journalEntry: { companyId, status: { in: COUNTED }, entryDate: { gte: from, lte: to } } },
      select: { debit: true, credit: true, journalEntry: { select: { sourceModule: true, reversalOf: true } } }
    });
    const originalIds = [...new Set(lines.map((l) => l.journalEntry.reversalOf).filter((x): x is string => !!x))];
    const originals = originalIds.length ? await this.prisma.finJournalEntry.findMany({ where: { companyId, id: { in: originalIds } }, select: { id: true, sourceModule: true } }) : [];
    const originalModule = new Map(originals.map((o) => [o.id, o.sourceModule]));
    const buckets = { ...empty };
    for (const l of lines) {
      const module = l.journalEntry.reversalOf ? (originalModule.get(l.journalEntry.reversalOf) ?? null) : l.journalEntry.sourceModule;
      buckets[taxBucket(module)] += decimalToPesewas(l.credit) - decimalToPesewas(l.debit);
    }
    const before = await this.prisma.finJournalLine.aggregate({ where: { accountId: { in: ids }, journalEntry: { companyId, status: { in: COUNTED }, entryDate: { lt: from } } }, _sum: { debit: true, credit: true } });
    const upTo = await this.prisma.finJournalLine.aggregate({ where: { accountId: { in: ids }, journalEntry: { companyId, status: { in: COUNTED }, entryDate: { lte: to } } }, _sum: { debit: true, credit: true } });
    const outputTax = buckets.sales + buckets.creditNotes;
    const inputTax = -(buckets.purchases + buckets.expenses + buckets.debitNotes);
    const m = pesewasToNumber;
    return {
      from: dayString(from),
      to: dayString(to),
      configured: true,
      active: taxAccounts.some((a) => a.isActive),
      accounts: taxAccounts.map((a) => ({ code: a.code, name: a.name, isActive: a.isActive })),
      openingBalance: m(decimalToPesewas(before._sum.credit) - decimalToPesewas(before._sum.debit)),
      closingBalance: m(decimalToPesewas(upTo._sum.credit) - decimalToPesewas(upTo._sum.debit)),
      buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, m(v)])) as typeof empty,
      outputTax: m(outputTax),
      inputTax: m(inputTax),
      netPayable: m(outputTax - inputTax),
      otherMovements: m(buckets.opening + buckets.other)
    };
  }

  /**
   * Withholding tax in the period: tax customers held back from what they paid us (a credit we claim from the tax authority)
   * and tax we held back from suppliers (owed to the tax authority). Posted documents only.
   */
  async withholdingReport(companyId: string, q: { from?: string; to?: string }) {
    const { from, to } = this.range(q.from, q.to);
    const [receipts, payments] = await Promise.all([
      this.prisma.finReceipt.findMany({ where: { companyId, status: "POSTED", withholdingAmount: { gt: 0 }, receiptDate: { gte: from, lte: to } }, orderBy: [{ receiptDate: "asc" }, { number: "asc" }], select: { id: true, number: true, receiptDate: true, amount: true, withholdingAmount: true, contact: { select: { name: true, tin: true } } } }),
      this.prisma.finSupplierPayment.findMany({ where: { companyId, status: "POSTED", withholdingAmount: { gt: 0 }, paymentDate: { gte: from, lte: to } }, orderBy: [{ paymentDate: "asc" }, { number: "asc" }], select: { id: true, number: true, paymentDate: true, amount: true, withholdingAmount: true, contact: { select: { name: true, tin: true } } } })
    ]);
    const m = pesewasToNumber;
    const sum = (rows: { withholdingAmount: Prisma.Decimal }[]) => rows.reduce((n, r) => n + decimalToPesewas(r.withholdingAmount), 0);
    const present = (rows: { id: string; number: string; amount: Prisma.Decimal; withholdingAmount: Prisma.Decimal; contact: { name: string; tin: string | null } }[], dateOf: (r: never) => Date) =>
      rows.map((r) => ({ id: r.id, number: r.number, date: dayString(dateOf(r as never)), party: r.contact.name, tin: r.contact.tin, settled: m(decimalToPesewas(r.amount)), withheld: m(decimalToPesewas(r.withholdingAmount)) }));
    return {
      from: dayString(from),
      to: dayString(to),
      heldByCustomers: { total: m(sum(receipts)), rows: present(receipts, (r: { receiptDate: Date }) => r.receiptDate) },
      heldFromSuppliers: { total: m(sum(payments)), rows: present(payments, (r: { paymentDate: Date }) => r.paymentDate) }
    };
  }

  /**
   * The tax return by part (VAT, NHIL, GETFund...): output tax from issued invoices, input tax from posted bills (claimable tax only).
   * The ledger remains the authority: whatever it holds that is not in these documents (credit notes, expenses, adjustments) is shown
   * as "not split by part", so the two always reconcile.
   */
  async taxByPart(companyId: string, q: { from?: string; to?: string }) {
    const { from, to } = this.range(q.from, q.to);
    const ledger = await this.taxReport(companyId, q);
    const codes = await this.prisma.finTaxCode.findMany({ where: { companyId }, include: { rates: true } });
    const byId = new Map(codes.map((c) => [c.id, c]));
    const [invoices, bills] = await Promise.all([
      this.prisma.finInvoice.findMany({ where: { companyId, status: "SENT", issueDate: { gte: from, lte: to } }, select: { issueDate: true, exchangeRate: true, currency: true, lines: { select: { taxCodeId: true, lineTax: true } } } }),
      this.prisma.finBill.findMany({ where: { companyId, status: "POSTED", billDate: { gte: from, lte: to } }, select: { billDate: true, exchangeRate: true, currency: true, lines: { where: { taxRecoverable: true }, select: { taxCodeId: true, lineTax: true } } } })
    ]);
    const base = await baseCurrencyOf(this.prisma, companyId);
    const gather = (docs: { exchangeRate: { toString(): string }; currency: string; lines: { taxCodeId: string | null; lineTax: unknown }[] }[], dateOf: (d: never) => Date) => {
      const totals = new Map<string, number>();
      for (const d of docs) {
        for (const p of breakdownPesewas(byId as never, dateOf(d as never), d.lines as never)) {
          const value = d.currency === base ? p.pesewas : toBase(p.pesewas, d.exchangeRate.toString());
          totals.set(p.name, (totals.get(p.name) ?? 0) + value);
        }
      }
      return totals;
    };
    const out = gather(invoices as never, (d: { issueDate: Date }) => d.issueDate as never);
    const inn = gather(bills as never, (d: { billDate: Date }) => d.billDate as never);
    const m = pesewasToNumber;
    const rows = (t: Map<string, number>) => [...t.entries()].map(([name, p]) => ({ name, amount: m(p) }));
    const sum = (t: Map<string, number>) => [...t.values()].reduce((n, x) => n + x, 0);
    const outSum = sum(out);
    const inSum = sum(inn);
    return {
      from: dayString(from),
      to: dayString(to),
      configured: ledger.configured,
      output: { parts: rows(out), total: m(outSum) },
      input: { parts: rows(inn), total: m(inSum) },
      ledgerOutputTax: ledger.outputTax,
      ledgerInputTax: ledger.inputTax,
      outputNotSplit: Math.round((ledger.outputTax - m(outSum)) * 100) / 100,
      inputNotSplit: Math.round((ledger.inputTax - m(inSum)) * 100) / 100
    };
  }

  // ─── general ledger export ─────────────────────────────────────────────────────────────

  /** Every posted line in the period, ready to export. Stops at 20,000 lines and says so. */
  async generalLedger(companyId: string, q: { from?: string; to?: string }) {
    const { from, to } = this.range(q.from, q.to);
    const lines = await this.prisma.finJournalLine.findMany({
      where: { journalEntry: { companyId, status: { in: COUNTED }, entryDate: { gte: from, lte: to } } },
      include: { account: { select: { code: true, name: true } }, journalEntry: { select: { reference: true, entryDate: true, description: true, status: true, type: true } } },
      orderBy: [{ journalEntry: { entryDate: "asc" } }, { journalEntry: { reference: "asc" } }, { lineNo: "asc" }],
      take: GL_LIMIT + 1
    });
    const truncated = lines.length > GL_LIMIT;
    return {
      from: dayString(from),
      to: dayString(to),
      truncated,
      rows: lines.slice(0, GL_LIMIT).map((l) => ({
        date: dayString(l.journalEntry.entryDate),
        reference: l.journalEntry.reference,
        type: l.journalEntry.type,
        status: l.journalEntry.status,
        accountCode: l.account.code,
        accountName: l.account.name,
        description: l.description ?? l.journalEntry.description,
        debit: pesewasToNumber(decimalToPesewas(l.debit)),
        credit: pesewasToNumber(decimalToPesewas(l.credit))
      }))
    };
  }

  // ─── dashboard ───────────────────────────────────────────────────────────────────────────

  /** The few figures an owner wants first: cash, who owes us, whom we owe, and how this month and year are going. */
  /**
   * Home-page snapshots for the financial year to date: where the income comes from and where the money goes, the biggest customers
   * and suppliers, how old what is owed and owing is, and how cash moved over the last six months. Read-only, all in the base currency.
   */
  async snapshots(companyId: string) {
    const DAY = 86_400_000;
    const today = parseDay(new Date());
    const map = await this.accounts(companyId);
    const fyStart = await this.yearStart(companyId, today);
    const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
    const sumOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const base = (own: Prisma.Decimal, inBase: Prisma.Decimal) => (decimalToPesewas(inBase) > 0 ? decimalToPesewas(inBase) : decimalToPesewas(own));

    const openWhere = { companyId, paymentStatus: { in: ["UNPAID" as const, "PARTIAL" as const] } };
    const [yearSums, payAccounts, invoices, bills, openInvoices, openBills] = await Promise.all([
      this.sums(companyId, { gte: fyStart, lte: today }, { excludeClosing: true }),
      this.prisma.finPaymentAccount.findMany({ where: { companyId, isActive: true }, select: { ledgerAccountId: true } }),
      this.prisma.finInvoice.findMany({ where: { companyId, status: "SENT", issueDate: { gte: fyStart, lte: today } }, select: { contactId: true, total: true, baseTotal: true } }),
      this.prisma.finBill.findMany({ where: { companyId, status: "POSTED", billDate: { gte: fyStart, lte: today } }, select: { contactId: true, total: true, baseTotal: true } }),
      this.prisma.finInvoice.findMany({ where: { ...openWhere, status: "SENT" }, select: { total: true, baseTotal: true, balanceDue: true, dueDate: true } }),
      this.prisma.finBill.findMany({ where: { ...openWhere, status: "POSTED" }, select: { total: true, baseTotal: true, balanceDue: true, dueDate: true } })
    ]);

    // Income and spending by account: the biggest six, the rest together as "Other".
    const mix = (type: "REVENUE" | "EXPENSE") => {
      const rows: { name: string; amount: number }[] = [];
      for (const [id, v] of yearSums) {
        const a = map.get(id);
        if (!a || a.type !== type) continue;
        const amount = type === "REVENUE" ? v.credit - v.debit : v.debit - v.credit;
        if (amount > 0) rows.push({ name: a.name, amount });
      }
      rows.sort((x, y) => y.amount - x.amount);
      const total = sumOf(rows.map((r) => r.amount));
      const top = rows.slice(0, 6);
      const rest = sumOf(rows.slice(6).map((r) => r.amount));
      if (rest > 0) top.push({ name: "Other", amount: rest });
      return { total: pesewasToNumber(total), items: top.map((r) => ({ name: r.name, amount: pesewasToNumber(r.amount), share: share(r.amount, total) })) };
    };

    const topParties = async (rows: { contactId: string; total: Prisma.Decimal; baseTotal: Prisma.Decimal }[]) => {
      const by = new Map<string, number>();
      for (const r of rows) by.set(r.contactId, (by.get(r.contactId) ?? 0) + base(r.total, r.baseTotal));
      const total = sumOf([...by.values()]);
      const top = [...by.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
      const people = top.length ? await this.prisma.finContact.findMany({ where: { companyId, id: { in: top.map((t) => t[0]) } }, select: { id: true, name: true } }) : [];
      const name = new Map(people.map((p) => [p.id, p.name]));
      return { total: pesewasToNumber(total), parties: by.size, items: top.map(([id, amount]) => ({ id, name: name.get(id) ?? "Unknown", amount: pesewasToNumber(amount), share: share(amount, total) })) };
    };

    // How long past its due date each open balance is.
    const ageing = (rows: { total: Prisma.Decimal; baseTotal: Prisma.Decimal; balanceDue: Prisma.Decimal; dueDate: Date }[]) => {
      const buckets = [0, 0, 0, 0, 0];
      for (const r of rows) {
        const owed = openBalanceInBase({ total: decimalToPesewas(r.total), baseTotal: decimalToPesewas(r.baseTotal), balanceDue: decimalToPesewas(r.balanceDue) });
        const late = Math.floor((today.getTime() - r.dueDate.getTime()) / DAY);
        buckets[late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4] += owed;
      }
      const labels = ["Not yet due", "1 to 30 days late", "31 to 60 days late", "61 to 90 days late", "Over 90 days late"];
      const total = sumOf(buckets);
      return { total: pesewasToNumber(total), buckets: buckets.map((amount, i) => ({ label: labels[i], amount: pesewasToNumber(amount), share: share(amount, total) })) };
    };

    // Cash and bank at the end of each of the last six months (the latest is today).
    const ends: { label: string; to: Date }[] = [];
    for (let i = 5; i >= 0; i--) {
      const monthEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i + 1, 0));
      ends.push({ label: monthEnd.toISOString().slice(0, 7), to: i === 0 ? today : monthEnd });
    }
    const ledgerIds = new Set(payAccounts.map((p) => p.ledgerAccountId));
    const cash = await Promise.all(ends.map(async (e) => {
      const s = await this.sums(companyId, { lte: e.to });
      let total = 0;
      for (const [id, v] of s) if (ledgerIds.has(id)) total += v.debit - v.credit;
      return { month: e.label, balance: pesewasToNumber(total) };
    }));

    return {
      from: fyStart.toISOString().slice(0, 10),
      to: today.toISOString().slice(0, 10),
      income: mix("REVENUE"),
      spending: mix("EXPENSE"),
      customers: await topParties(invoices),
      suppliers: await topParties(bills),
      receivablesAgeing: ageing(openInvoices),
      payablesAgeing: ageing(openBills),
      cash
    };
  }

  async dashboard(companyId: string) {
    const today = parseDay(new Date());
    const map = await this.accounts(companyId);
    const fyStart = await this.yearStart(companyId, today);
    const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));

    const [payAccounts, allSums, invoices, bills] = await Promise.all([
      this.prisma.finPaymentAccount.findMany({ where: { companyId, isActive: true }, select: { id: true, name: true, type: true, ledgerAccountId: true }, orderBy: { name: "asc" } }),
      this.sums(companyId, { lte: today }),
      this.prisma.finInvoice.findMany({ where: { companyId, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, select: { balanceDue: true, total: true, baseTotal: true, dueDate: true } }),
      this.prisma.finBill.findMany({ where: { companyId, status: "POSTED", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }, select: { balanceDue: true, total: true, baseTotal: true, dueDate: true } })
    ]);
    const cash = payAccounts.map((p) => {
      const v = allSums.get(p.ledgerAccountId);
      return { id: p.id, name: p.name, type: p.type, balance: pesewasToNumber(v ? v.debit - v.credit : 0) };
    });

    const open = (rows: { balanceDue: Prisma.Decimal; total: Prisma.Decimal; baseTotal: Prisma.Decimal; dueDate: Date }[]) => {
      let total = 0;
      let overdue = 0;
      for (const r of rows) {
        const owed = openBalanceInBase({ total: decimalToPesewas(r.total), baseTotal: decimalToPesewas(r.baseTotal), balanceDue: decimalToPesewas(r.balanceDue) });
        total += owed;
        if (r.dueDate.getTime() < today.getTime()) overdue += owed;
      }
      return { total: pesewasToNumber(total), overdue: pesewasToNumber(overdue), count: rows.length };
    };

    const plFor = async (from: Date, to: Date) => {
      const s = await this.sums(companyId, { gte: from, lte: to }, { excludeClosing: true });
      let revenue = 0;
      let expenses = 0;
      for (const [id, v] of s) {
        const a = map.get(id);
        if (!a) continue;
        if (a.type === "REVENUE") revenue += v.credit - v.debit;
        else if (a.type === "EXPENSE") expenses += v.debit - v.credit;
      }
      return { revenue: pesewasToNumber(revenue), expenses: pesewasToNumber(expenses), profit: pesewasToNumber(revenue - expenses) };
    };

    const months: { month: string; revenue: number; expenses: number; profit: number }[] = [];
    const jobs: Promise<void>[] = [];
    for (let i = 5; i >= 0; i--) {
      const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
      const slot = 5 - i;
      jobs.push(plFor(start, end).then((r) => void (months[slot] = { month: dayString(start).slice(0, 7), ...r })));
    }
    const [thisMonth, thisYear] = await Promise.all([plFor(monthStart, today), plFor(fyStart, today), Promise.all(jobs)]);

    return {
      asAt: dayString(today),
      cash: { accounts: cash, total: pesewasToNumber(cash.reduce((n, c) => n + Math.round(c.balance * 100), 0)) },
      receivables: open(invoices),
      payables: open(bills),
      thisMonth,
      thisYear: { ...thisYear, from: dayString(fyStart) },
      months
    };
  }
}

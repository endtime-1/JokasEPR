import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { BookUser, FinBooksService } from "./fin-books.service";
import { FinFinancialReportsService } from "./fin-financial-reports.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas } from "./fin-money";
import { toBaseAmount } from "./fin-fx-math";

const words = (name: string) => name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !["farm", "farms", "solution", "solutions", "company", "limited", "enterprise", "ventures"].includes(w));

/** Does this contact look like one of our other companies? Decided by a distinctive word of that company's name. */
export function looksLike(contactName: string, companyName: string): boolean {
  const mine = new Set(words(contactName));
  return words(companyName).some((w) => mine.has(w));
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * The mother company's view: each company's figures side by side and added up, with their dealings with each other taken
 * out. Which contacts count as "the other company" is suggested by name and shown, so it can be unticked.
 */
@Injectable()
export class FinGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly books: FinBooksService,
    private readonly reports: FinFinancialReportsService
  ) {}

  async report(user: BookUser, q: { from?: string; to?: string; keep?: string }) {
    const books = await this.books.listFor(user);
    const to = q.to ? parseDay(q.to) : parseDay(new Date());
    const from = q.from ? parseDay(q.from) : new Date(Date.UTC(to.getUTCFullYear(), 0, 1));
    const kept = new Set((q.keep ?? "").split(",").filter(Boolean)); // contacts the reader says are outsiders

    type Figures = Record<"revenue" | "costOfSales" | "operatingExpenses" | "netProfit" | "cash" | "assets" | "liabilities" | "equity", number>;
    const companies: { id: string; name: string; figures: Figures; balanced: boolean; internalReceivable: number; internalPayable: number }[] = [];
    const internal: { contactId: string; contact: string; company: string; other: string; sales: number; purchases: number; owedToThem: number; theyOwe: number; included: boolean }[] = [];
    for (const book of books) {
      const [pl, bs, cash, contacts] = await Promise.all([
        this.reports.profitAndLoss(book.id, { from: dayString(from), to: dayString(to) }),
        this.reports.balanceSheet(book.id, { asOf: dayString(to) }),
        this.reports.cashFlow(book.id, { from: dayString(from), to: dayString(to) }),
        this.prisma.finContact.findMany({ where: { companyId: book.id }, select: { id: true, name: true } })
      ]);
      let receivables = 0;
      let payables = 0;
      for (const c of contacts) {
        const other = books.find((b) => b.id !== book.id && looksLike(c.name, b.name));
        if (!other) continue;
        const [invoices, bills] = await Promise.all([
          this.prisma.finInvoice.findMany({ where: { companyId: book.id, contactId: c.id, status: "SENT", issueDate: { lte: to } }, select: { issueDate: true, total: true, baseTotal: true, taxTotal: true, balanceDue: true } }),
          this.prisma.finBill.findMany({ where: { companyId: book.id, contactId: c.id, status: "POSTED", billDate: { lte: to } }, select: { billDate: true, total: true, baseTotal: true, taxTotal: true, balanceDue: true } })
        ]);
        // Every amount is counted in the base currency at the rate its document was booked, so a foreign-currency invoice is never added to cedis as if it were cedis.
        type Doc = { total: unknown; baseTotal: unknown; taxTotal: unknown; balanceDue: unknown };
        const inBase = (x: Doc, amount: number) => toBaseAmount({ total: decimalToPesewas(x.total as never), baseTotal: decimalToPesewas(x.baseTotal as never) }, amount);
        const net = (list: Doc[]) => list.reduce((n, x) => n + inBase(x, decimalToPesewas(x.total as never) - decimalToPesewas(x.taxTotal as never)), 0) / 100;
        const open = (list: Doc[]) => list.reduce((n, x) => n + inBase(x, decimalToPesewas(x.balanceDue as never)), 0) / 100;
        const row = {
          contactId: c.id,
          contact: c.name,
          company: book.name,
          other: other.name,
          sales: net(invoices.filter((i) => i.issueDate >= from)),
          purchases: net(bills.filter((b) => b.billDate >= from)),
          owedToThem: open(invoices),
          theyOwe: open(bills),
          included: !kept.has(c.id)
        };
        if (row.sales || row.purchases || row.owedToThem || row.theyOwe) internal.push(row);
        if (row.included) {
          receivables += row.owedToThem;
          payables += row.theyOwe;
        }
      }
      companies.push({
        id: book.id,
        name: book.name,
        figures: {
          revenue: pl.totals.revenue,
          costOfSales: pl.totals.costOfSales,
          operatingExpenses: pl.totals.operatingExpenses,
          netProfit: pl.totals.netProfit,
          cash: cash.closingCash,
          assets: bs.assets.total,
          liabilities: bs.liabilities.total,
          equity: bs.equity.total
        },
        balanced: bs.balanced,
        internalReceivable: round(receivables),
        internalPayable: round(payables)
      });
    }

    const used = internal.filter((i) => i.included);
    const sum = (list: number[]) => round(list.reduce((a, b) => a + b, 0));
    const sales = sum(used.map((i) => i.sales));
    const purchases = sum(used.map((i) => i.purchases));
    const owed = sum(used.map((i) => i.owedToThem));
    const owing = sum(used.map((i) => i.theyOwe));
    const keys = ["revenue", "costOfSales", "operatingExpenses", "netProfit", "cash", "assets", "liabilities", "equity"] as const;
    const added = Object.fromEntries(keys.map((k) => [k, sum(companies.map((c) => c.figures[k]))])) as Record<(typeof keys)[number], number>;
    // A purchase from the other company sits in cost of sales or expenses: take it out of the costs it was booked to.
    const fromCost = round(Math.min(purchases, added.costOfSales));
    const remove = {
      revenue: sales,
      costOfSales: fromCost,
      operatingExpenses: round(purchases - fromCost),
      netProfit: round(sales - purchases),
      cash: 0,
      assets: owed,
      liabilities: owing,
      equity: round(owed - owing)
    };
    const group = Object.fromEntries(keys.map((k) => [k, round(added[k] - remove[k])])) as Record<(typeof keys)[number], number>;

    return {
      from: dayString(from),
      to: dayString(to),
      companies,
      added,
      remove,
      group,
      internal,
      // The two sides of an internal dealing should be equal; a difference means one company has not recorded something.
      mismatch: { salesVersusPurchases: round(sales - purchases), owedVersusOwing: round(owed - owing) }
    };
  }
}

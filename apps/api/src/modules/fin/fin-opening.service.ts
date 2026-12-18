import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { OpeningCashDto, OpeningCustomersDto, OpeningOtherDto, OpeningSuppliersDto } from "./dto/fin-opening.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { FinBillsService, OPENING_BILL_PREFIX } from "./fin-bills.service";
import { isControlRole } from "./fin-control-roles";
import { FinInvoicesService, OPENING_INVOICE_PREFIX } from "./fin-invoices.service";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { FinReportsService } from "./fin-reports.service";

const COUNTED: ("POSTED" | "REVERSED")[] = ["POSTED", "REVERSED"];
export const OPENING_CASH = "FIN_OPENING_CASH";
export const OPENING_OTHER = "FIN_OPENING_OTHER";
const STOCK_OPENING = "FIN_STOCK_OPENING";

export { isControlRole };

/**
 * Opening balances: what the business owned and owed on the day before the new books start.
 * Everything posts through FinLedgerService.post() (type OPENING), balanced against "Opening Balance Equity".
 * Nothing here keeps state of its own: the posted entries and the opening invoices ARE the state, so a
 * double click or a retry can never book anything twice.
 */
/** The part of an old invoice number that goes into a document's source reference: short, with no odd characters. */
export function refPiece(ref: string | undefined | null): string {
  return (ref ?? "").trim().slice(0, 40).replace(/[^A-Za-z0-9 _.-]+/g, "_");
}

@Injectable()
export class FinOpeningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: FinLedgerService,
    private readonly invoices: FinInvoicesService,
    private readonly reports: FinReportsService,
    private readonly audit: FinAuditService,
    private readonly bills: FinBillsService
  ) {}

  // ─── status ─────────────────────────────────────────────────────────────────

  async status(companyId: string) {
    const [entries, paymentAccounts, openingInvoices, openingBills, equity, locked] = await Promise.all([
      this.prisma.finJournalEntry.findMany({
        where: { companyId, type: "OPENING", status: { in: COUNTED } },
        select: { id: true, reference: true, entryDate: true, description: true, status: true, sourceModule: true, sourceId: true, totalDebit: true, lines: { select: { accountId: true, debit: true, credit: true } } },
        orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }]
      }),
      this.prisma.finPaymentAccount.findMany({ where: { companyId }, include: { ledgerAccount: { select: { id: true, code: true, name: true } } }, orderBy: [{ isActive: "desc" }, { name: "asc" }] }),
      this.prisma.finInvoice.findMany({ where: { companyId, externalRef: { startsWith: OPENING_INVOICE_PREFIX } }, select: { id: true, number: true, status: true, total: true, issueDate: true, contact: { select: { id: true, code: true, name: true } } }, orderBy: { createdAt: "asc" } }),
      this.prisma.finBill.findMany({ where: { companyId, externalRef: { startsWith: OPENING_BILL_PREFIX } }, select: { id: true, number: true, status: true, total: true, billDate: true, contact: { select: { id: true, code: true, name: true } } }, orderBy: { createdAt: "asc" } }),
      this.prisma.finAccount.findFirst({ where: { companyId, systemRole: "opening_equity" }, select: { id: true, code: true, name: true } }),
      this.ledger.lockedThrough(companyId)
    ]);

    // A reversed original is offset by its reversal, so only POSTED entries describe what is in the books now.
    const live = entries.filter((e) => e.status === "POSTED");
    const dates = [...new Set(live.map((e) => dayString(e.entryDate)))];
    const asAt = dates[0] ?? null;

    const cash = paymentAccounts.map((p) => {
      let posted = 0;
      for (const e of live.filter((x) => x.sourceModule === OPENING_CASH)) {
        for (const l of e.lines) if (l.accountId === p.ledgerAccountId) posted += decimalToPesewas(l.debit) - decimalToPesewas(l.credit);
      }
      const postedHere = live.some((e) => e.sourceModule === OPENING_CASH && e.lines.some((l) => l.accountId === p.ledgerAccountId));
      return { paymentAccountId: p.id, name: p.name, type: p.type, isActive: p.isActive, ledgerCode: p.ledgerAccount.code, ledgerName: p.ledgerAccount.name, posted: postedHere, openingBalance: pesewasToDecimal(posted) };
    });

    const liveInvoices = openingInvoices.filter((i) => i.status === "SENT");
    const customersTotal = liveInvoices.reduce((s, i) => s + decimalToPesewas(i.total), 0);

    const liveBills = openingBills.filter((b) => b.status === "POSTED");
    const suppliersTotal = liveBills.reduce((s, b) => s + decimalToPesewas(b.total), 0);

    let stock = 0;
    for (const e of live.filter((x) => x.sourceModule === STOCK_OPENING)) stock += decimalToPesewas(e.totalDebit);

    const other = live.filter((e) => e.sourceModule === OPENING_OTHER).map((e) => ({ id: e.id, reference: e.reference, date: dayString(e.entryDate), description: e.description, total: pesewasToDecimal(decimalToPesewas(e.totalDebit)) }));

    // Opening Balance Equity: its credit balance is the owners' stake that balances everything entered so far.
    let equityPesewas = 0;
    if (equity) {
      const agg = await this.prisma.finJournalLine.aggregate({ where: { accountId: equity.id, journalEntry: { companyId, status: { in: COUNTED } } }, _sum: { debit: true, credit: true } });
      equityPesewas = decimalToPesewas(agg._sum.credit) - decimalToPesewas(agg._sum.debit);
    }

    const tb = asAt ? await this.reports.trialBalance(companyId, { asOf: asAt }) : null;

    return {
      asAt,
      mixedDates: dates.length > 1,
      dates,
      lockedThrough: locked ? dayString(locked) : null,
      cash,
      customers: { count: liveInvoices.length, total: pesewasToDecimal(customersTotal), rows: openingInvoices.map((i) => ({ id: i.id, number: i.number, status: i.status, total: pesewasToDecimal(decimalToPesewas(i.total)), customer: i.contact })) },
      stock: { total: pesewasToDecimal(stock) },
      other,
      suppliers: { available: true, count: liveBills.length, total: pesewasToDecimal(suppliersTotal), rows: openingBills.map((b) => ({ id: b.id, number: b.number, status: b.status, total: pesewasToDecimal(decimalToPesewas(b.total)), supplier: b.contact })) },
      equity: { account: equity, balance: pesewasToDecimal(equityPesewas) },
      trialBalance: tb ? { balanced: tb.balanced, totals: tb.totals } : null
    };
  }

  // ─── suppliers ──────────────────────────────────────────────────────────────

  /** One opening bill per supplier: what the business still owed them on the balance date. Dr Opening Balance Equity, Cr Accounts payable. */
  async postSuppliers(companyId: string, userId: string, dto: OpeningSuppliersDto, meta: RequestMeta) {
    const asAt = parseDay(dto.asAt);
    await this.assertSameDate(companyId, asAt);
    const seen = new Set<string>();
    for (const row of dto.rows) {
      const key = `${row.contactId}|${refPiece(row.invoiceRef)}`;
      if (seen.has(key)) throw new BadRequestException(row.invoiceRef ? `Invoice ${row.invoiceRef} is listed twice for the same supplier.` : "A supplier is listed twice. Add their amounts together, or give each invoice its own number.");
      seen.add(key);
    }
    const posted: { supplier: string; number: string; amount: string }[] = [];
    const skipped: { supplier: string; reason: string }[] = [];
    const failed: { supplier: string; reason: string }[] = [];
    for (const row of dto.rows) {
      const contact = await this.prisma.finContact.findFirst({ where: { id: row.contactId, companyId }, select: { id: true, name: true, isSupplier: true } });
      if (!contact) throw new BadRequestException("One of the suppliers does not exist.");
      const amount = toPesewas(row.amount, `The amount for ${contact.name}`);
      if (amount === 0) {
        skipped.push({ supplier: contact.name, reason: "Zero, nothing to book." });
        continue;
      }
      if (amount < 0) throw new BadRequestException(`${contact.name}: money a supplier owes you (a prepayment or credit) is not an opening bill. Enter it in the "Everything else" step against Supplier Advances.`);
      if (!contact.isSupplier) throw new BadRequestException(`${contact.name} is not marked as a supplier.`);
      const base = `${OPENING_BILL_PREFIX}${contact.id}${row.invoiceRef ? `:${refPiece(row.invoiceRef)}` : ""}`;
      try {
        await this.prisma.$transaction(async (tx) => {
          const found = await tx.finBill.findMany({ where: { companyId, OR: [{ externalRef: base }, { externalRef: { startsWith: `${base}#` } }] }, select: { id: true, status: true, externalRef: true } });
          if (found.some((b) => b.status === "POSTED")) {
            skipped.push({ supplier: contact.name, reason: "An opening balance is already booked. Void that bill first to change it." });
            return;
          }
          // A draft left by an earlier try is finished; otherwise a voided one is corrected under a new versioned reference.
          const draftLeft = found.find((b) => b.status === "DRAFT");
          const ref = found.length === 0 ? base : `${base}#${found.length + 1}`;
          let billId = draftLeft?.id;
          if (!billId) {
            const draft = await this.bills.createDraft(
              companyId, userId,
              {
                contactId: contact.id,
                billDate: dayString(asAt),
                dueDate: row.dueDate ? dayString(parseDay(row.dueDate)) : dayString(asAt),
                supplierRef: row.invoiceRef?.trim() || "Opening balance",
                notes: row.reference?.trim() || (row.invoiceRef ? `Opening balance: supplier invoice ${row.invoiceRef.trim()}` : `Balance brought forward as at ${dayString(asAt)}`),
                lines: [{ description: row.invoiceRef ? `Opening balance: supplier invoice ${row.invoiceRef.trim()}` : `Balance brought forward as at ${dayString(asAt)}`, quantity: 1, unitCost: pesewasToDecimal(amount) }]
              } as never,
              meta, { externalRef: ref }, tx
            );
            billId = draft.id;
          }
          const post = await this.bills.post(companyId, userId, billId, meta, tx);
          posted.push({ supplier: contact.name, number: post.number, amount: pesewasToDecimal(amount) });
        });
      } catch (e) {
        failed.push({ supplier: contact.name, reason: e instanceof Error ? e.message : "Could not book this supplier." });
      }
    }
    await this.audit.write({ companyId, userId, area: "accounting", action: "OPENING_SUPPLIERS", entityType: "FinOpening", summary: `Booked opening balances for ${posted.length} supplier(s) as at ${dayString(asAt)}`, after: { posted: posted.length, skipped: skipped.length, failed: failed.length }, ...meta });
    return { asAt: dayString(asAt), posted, skipped, failed };
  }

  // ─── cash, bank, mobile money ───────────────────────────────────────────────

  async postCash(companyId: string, userId: string, dto: OpeningCashDto, meta: RequestMeta) {
    const asAt = parseDay(dto.asAt);
    await this.assertSameDate(companyId, asAt);
    const posted: { name: string; reference: string; amount: string }[] = [];
    const skipped: { name: string; reason: string }[] = [];
    const seen = new Set<string>();
    for (const row of dto.rows) {
      if (seen.has(row.paymentAccountId)) throw new BadRequestException("The same account is listed twice.");
      seen.add(row.paymentAccountId);
    }
    for (const row of dto.rows) {
      const pa = await this.prisma.finPaymentAccount.findFirst({ where: { id: row.paymentAccountId, companyId } });
      if (!pa) throw new BadRequestException("One of the accounts does not exist.");
      const amount = toPesewas(row.amount, `The amount for ${pa.name}`);
      if (amount === 0) {
        skipped.push({ name: pa.name, reason: "Zero, nothing to book." });
        continue;
      }
      if (!pa.isActive) throw new BadRequestException(`${pa.name} is switched off. Switch it on first.`);
      await this.prisma.$transaction(async (tx) => {
        const sourceId = await this.freshSourceId(tx, companyId, OPENING_CASH, pa.id);
        if (!sourceId) {
          skipped.push({ name: pa.name, reason: "An opening balance is already booked. Reverse it first to change it." });
          return;
        }
        const abs = Math.abs(amount);
        const lines: FinPostLine[] = [
          amount > 0 ? { accountId: pa.ledgerAccountId, debit: pesewasToDecimal(abs), description: `Opening balance ${pa.name}` } : { accountId: pa.ledgerAccountId, credit: pesewasToDecimal(abs), description: `Opening balance ${pa.name} (overdrawn)` },
          amount > 0 ? { role: "opening_equity", credit: pesewasToDecimal(abs), description: `Opening balance ${pa.name}` } : { role: "opening_equity", debit: pesewasToDecimal(abs), description: `Opening balance ${pa.name}` }
        ];
        const entry = await this.ledger.post({ companyId, userId, entryDate: asAt, description: `Opening balance - ${pa.name}`, type: "OPENING", sourceModule: OPENING_CASH, sourceId, lines, meta }, tx);
        posted.push({ name: pa.name, reference: entry.reference, amount: pesewasToDecimal(amount) });
      });
    }
    await this.audit.write({ companyId, userId, area: "accounting", action: "OPENING_CASH", entityType: "FinOpening", summary: `Booked opening balances for ${posted.length} cash/bank account(s) as at ${dayString(asAt)}`, after: { posted, skipped }, ...meta });
    return { asAt: dayString(asAt), posted, skipped };
  }

  // ─── customers ──────────────────────────────────────────────────────────────

  async postCustomers(companyId: string, userId: string, dto: OpeningCustomersDto, meta: RequestMeta) {
    const asAt = parseDay(dto.asAt);
    await this.assertSameDate(companyId, asAt);
    const seen = new Set<string>();
    for (const row of dto.rows) {
      const key = `${row.contactId}|${refPiece(row.invoiceRef)}`;
      if (seen.has(key)) throw new BadRequestException(row.invoiceRef ? `Invoice ${row.invoiceRef} is listed twice for the same customer.` : "A customer is listed twice. Add their amounts together, or give each invoice its own number.");
      seen.add(key);
    }
    const posted: { customer: string; number: string; amount: string }[] = [];
    const skipped: { customer: string; reason: string }[] = [];
    const failed: { customer: string; reason: string }[] = [];
    for (const row of dto.rows) {
      const contact = await this.prisma.finContact.findFirst({ where: { id: row.contactId, companyId }, select: { id: true, name: true, isCustomer: true } });
      if (!contact) throw new BadRequestException("One of the customers does not exist.");
      const amount = toPesewas(row.amount, `The amount for ${contact.name}`);
      if (amount === 0) {
        skipped.push({ customer: contact.name, reason: "Zero, nothing to book." });
        continue;
      }
      if (amount < 0) throw new BadRequestException(`${contact.name}: a customer who has paid in advance is a customer deposit (Sales, Deposits), not an opening balance.`);
      if (!contact.isCustomer) throw new BadRequestException(`${contact.name} is not marked as a customer.`);
      const base = `${OPENING_INVOICE_PREFIX}${contact.id}${row.invoiceRef ? `:${refPiece(row.invoiceRef)}` : ""}`;
      try {
        await this.prisma.$transaction(async (tx) => {
          const found = await tx.finInvoice.findMany({ where: { companyId, OR: [{ externalRef: base }, { externalRef: { startsWith: `${base}#` } }] }, select: { id: true, status: true, externalRef: true } });
          if (found.some((i) => i.status === "SENT")) {
            skipped.push({ customer: contact.name, reason: "An opening balance is already booked. Void that invoice first to change it." });
            return;
          }
          // A draft left by an earlier try is finished; otherwise a voided one is corrected under a new
          // versioned reference (the database never lets an invoice's source reference change).
          const draftLeft = found.find((i) => i.status === "DRAFT");
          const ref = found.length === 0 ? base : `${base}#${found.length + 1}`;
          let invoiceId = draftLeft?.id;
          if (!invoiceId) {
            const draft = await this.invoices.createDraft(
              companyId, userId,
              {
                contactId: contact.id,
                issueDate: dayString(asAt),
                dueDate: row.dueDate ? dayString(parseDay(row.dueDate)) : dayString(asAt),
                notes: row.reference?.trim() || (row.invoiceRef ? `Opening balance: old invoice ${row.invoiceRef.trim()}` : `Balance brought forward as at ${dayString(asAt)}`),
                lines: [{ description: row.invoiceRef ? `Opening balance: old invoice ${row.invoiceRef.trim()}` : `Balance brought forward as at ${dayString(asAt)}`, quantity: 1, unitPrice: pesewasToDecimal(amount) }]
              } as never,
              meta, { externalRef: ref, sourceLabel: "Opening balance" }, tx
            );
            invoiceId = draft.id;
          }
          const sent = await this.invoices.send(companyId, userId, invoiceId, meta, tx);
          posted.push({ customer: contact.name, number: sent.number, amount: pesewasToDecimal(amount) });
        });
      } catch (e) {
        failed.push({ customer: contact.name, reason: e instanceof Error ? e.message : "Could not book this customer." });
      }
    }
    await this.audit.write({ companyId, userId, area: "accounting", action: "OPENING_CUSTOMERS", entityType: "FinOpening", summary: `Booked opening balances for ${posted.length} customer(s) as at ${dayString(asAt)}`, after: { posted: posted.length, skipped: skipped.length, failed: failed.length }, ...meta });
    return { asAt: dayString(asAt), posted, skipped, failed };
  }

  // ─── everything else ────────────────────────────────────────────────────────

  async postOther(companyId: string, userId: string, dto: OpeningOtherDto, meta: RequestMeta) {
    const asAt = parseDay(dto.asAt);
    await this.assertSameDate(companyId, asAt);
    const ids = [...new Set(dto.lines.map((l) => l.accountId))];
    const accounts = await this.prisma.finAccount.findMany({ where: { id: { in: ids }, companyId }, select: { id: true, code: true, name: true, systemRole: true, isActive: true, isPostable: true } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const paymentLedgerIds = new Set((await this.prisma.finPaymentAccount.findMany({ where: { companyId }, select: { ledgerAccountId: true } })).map((p) => p.ledgerAccountId));

    const lines: FinPostLine[] = [];
    let net = 0;
    dto.lines.forEach((l, i) => {
      const a = byId.get(l.accountId);
      const label = `Line ${i + 1}`;
      if (!a) throw new BadRequestException(`${label}: that account does not exist.`);
      if (!a.isActive || !a.isPostable) throw new BadRequestException(`${label}: ${a.code} ${a.name} cannot be posted to.`);
      if (a.systemRole === "receivable") throw new BadRequestException(`${label}: ${a.code} ${a.name} holds customer balances. Enter those in the Customers step so every customer's statement ties to the books.`);
      if (a.systemRole === "payable") throw new BadRequestException(`${label}: ${a.code} ${a.name} holds supplier balances. They are entered as opening bills once Purchases is available.`);
      if (a.systemRole === "customer_credit") throw new BadRequestException(`${label}: ${a.code} ${a.name} holds customer deposits. Enter those under Sales, Deposits.`);
      if (a.systemRole === "opening_equity") throw new BadRequestException(`${label}: ${a.code} ${a.name} balances automatically. Leave it out.`);
      if (isControlRole(a.systemRole)) throw new BadRequestException(`${label}: ${a.code} ${a.name} is stock. Enter opening stock through Items (import with opening quantities) so quantities tie to the value.`);
      if (paymentLedgerIds.has(a.id)) throw new BadRequestException(`${label}: ${a.code} ${a.name} is a cash/bank account. Enter it in the Cash and bank step.`);
      const debit = toPesewas(l.debit, `${label} debit`);
      const credit = toPesewas(l.credit, `${label} credit`);
      if (debit < 0 || credit < 0) throw new BadRequestException(`${label}: amounts cannot be negative.`);
      if ((debit > 0) === (credit > 0)) throw new BadRequestException(`${label}: enter either a debit or a credit, not both and not neither.`);
      net += debit - credit;
      lines.push({ accountId: a.id, ...(debit > 0 ? { debit: pesewasToDecimal(debit) } : { credit: pesewasToDecimal(credit) }), description: l.description?.trim() || "Opening balance" });
    });
    // Opening Balance Equity takes the other side, so the entry always balances (no line when they already do).
    if (net !== 0) lines.push(net > 0 ? { role: "opening_equity", credit: pesewasToDecimal(net), description: "Opening balances" } : { role: "opening_equity", debit: pesewasToDecimal(-net), description: "Opening balances" });
    const entry = await this.ledger.post({ companyId, userId, entryDate: asAt, description: (dto.note?.trim() || "Opening balances").slice(0, 240), type: "OPENING", sourceModule: OPENING_OTHER, sourceId: dto.key, lines, meta });
    if (entry.created) {
      await this.audit.write({ companyId, userId, area: "accounting", action: "OPENING_OTHER", entityType: "FinJournalEntry", entityId: entry.id, summary: `Booked opening balances for ${dto.lines.length} account(s) as at ${dayString(asAt)}`, after: { reference: entry.reference, lines: dto.lines.length, equityBalancing: pesewasToDecimal(net) }, ...meta });
    }
    return { asAt: dayString(asAt), reference: entry.reference, created: entry.created };
  }

  // ─── helpers ────────────────────────────────────────────────────────────────

  /** Every opening entry must carry the same balance date, or the books would start on two different days. */
  private async assertSameDate(companyId: string, asAt: Date) {
    const first = await this.prisma.finJournalEntry.findFirst({ where: { companyId, type: "OPENING", status: "POSTED" }, orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }], select: { entryDate: true } });
    if (first && dayString(first.entryDate) !== dayString(asAt)) {
      throw new BadRequestException(`Opening balances are already dated ${dayString(first.entryDate)}. Use the same date, or reverse the earlier opening entries first.`);
    }
  }

  /**
   * The source id to post under. A reversed entry still owns its source id (an event posts once), so after a
   * reversal the correction posts under "<id>#2", "<id>#3"... Returns null when a live opening entry exists.
   */
  private async freshSourceId(db: FinDb, companyId: string, sourceModule: string, base: string): Promise<string | null> {
    const found = await db.finJournalEntry.findMany({ where: { companyId, sourceModule, OR: [{ sourceId: base }, { sourceId: { startsWith: `${base}#` } }] }, select: { status: true } });
    if (found.some((e) => e.status === "POSTED")) return null;
    return found.length === 0 ? base : `${base}#${found.length + 1}`;
  }
}

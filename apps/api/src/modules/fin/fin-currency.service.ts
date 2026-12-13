import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { AddRateDto, CreateCurrencyDto, RateRowDto, UpdateCurrencyDto } from "./dto/fin-currency.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { rateText } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";

const code3 = (c: string) => c.trim().toUpperCase();

/** The currencies a business trades in, and the exchange rates between them and the base currency. */
@Injectable()
export class FinCurrencyService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService) {}

  /** The currency the books are kept in (Settings). */
  baseCurrency(db: FinDb | PrismaService, companyId: string): Promise<string> {
    return baseCurrencyOf(db, companyId);
  }

  async list(companyId: string) {
    const base = await this.baseCurrency(this.prisma, companyId);
    const rows = await this.prisma.finCurrency.findMany({ where: { companyId }, orderBy: { code: "asc" } });
    const withRate = await Promise.all(rows.map(async (c) => {
      const latest = await this.rateOn(this.prisma, companyId, c.code, parseDay(new Date()));
      return { id: c.id, code: c.code, name: c.name, symbol: c.symbol, isActive: c.isActive, latestRate: latest?.rate ?? null, latestRateDate: latest?.rateDate ?? null };
    }));
    return { base, currencies: withRate };
  }

  async create(companyId: string, userId: string, dto: CreateCurrencyDto, meta: RequestMeta) {
    const code = code3(dto.code);
    const base = await this.baseCurrency(this.prisma, companyId);
    if (code === base) throw new BadRequestException(`${code} is already your base currency.`);
    if (await this.prisma.finCurrency.findFirst({ where: { companyId, code } })) throw new ConflictException(`${code} is already in your list.`);
    const created = await this.prisma.finCurrency.create({ data: { companyId, code, name: dto.name.trim(), symbol: dto.symbol?.trim() || null, createdById: userId } });
    await this.audit.write({ companyId, userId, area: "settings", action: "CURRENCY_ADD", entityType: "FinCurrency", entityId: created.id, summary: `Added the currency ${code} (${created.name})`, ...meta });
    return created;
  }

  async update(companyId: string, userId: string, id: string, dto: UpdateCurrencyDto, meta: RequestMeta) {
    const c = await this.prisma.finCurrency.findFirst({ where: { id, companyId } });
    if (!c) throw new NotFoundException("Currency not found.");
    const updated = await this.prisma.finCurrency.update({
      where: { id },
      data: { ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.symbol !== undefined ? { symbol: dto.symbol.trim() || null } : {}), ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}) }
    });
    await this.audit.write({ companyId, userId, area: "settings", action: "CURRENCY_UPDATE", entityType: "FinCurrency", entityId: id, summary: `Updated the currency ${c.code}${dto.isActive === false ? " (switched off)" : ""}`, ...meta });
    return updated;
  }

  // ─── rates ──────────────────────────────────────────────────────────────────

  rateOn(db: FinDb | PrismaService, companyId: string, currency: string, date: Date) {
    return rateOnDay(db, companyId, currency, date);
  }

  async listRates(companyId: string, currency?: string) {
    const rows = await this.prisma.finExchangeRate.findMany({ where: { companyId, ...(currency ? { currency: code3(currency) } : {}) }, orderBy: [{ rateDate: "desc" }, { createdAt: "desc" }], take: 300 });
    return rows.map((r) => ({ id: r.id, currency: r.currency, rateDate: dayString(r.rateDate), rate: rateText(r.rate.toString()), source: r.source, note: r.note, createdAt: r.createdAt }));
  }

  async addRate(companyId: string, userId: string, dto: AddRateDto, meta: RequestMeta) {
    const row = await this.addRateRow(this.prisma, companyId, userId, dto, "MANUAL");
    await this.audit.write({ companyId, userId, area: "settings", action: "RATE_ADD", entityType: "FinExchangeRate", entityId: row.id, summary: `Rate ${row.currency} = ${rateText(row.rate.toString())} from ${dayString(row.rateDate)}`, ...meta });
    return { id: row.id, currency: row.currency, rateDate: dayString(row.rateDate), rate: rateText(row.rate.toString()) };
  }

  async addRates(companyId: string, userId: string, rows: RateRowDto[], meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      let added = 0;
      for (const [i, r] of rows.entries()) {
        try {
          await this.addRateRow(tx, companyId, userId, r, "IMPORT");
          added++;
        } catch (e) {
          throw new BadRequestException(`Row ${i + 1} (${r.currency} ${r.rateDate}): ${e instanceof Error ? e.message : "not valid"}. Nothing was saved.`);
        }
      }
      await this.audit.write({ companyId, userId, area: "settings", action: "RATES_IMPORT", entityType: "FinExchangeRate", summary: `Added ${added} exchange rate(s)`, ...meta }, tx);
      return { added };
    });
  }

  private async addRateRow(db: FinDb | PrismaService, companyId: string, userId: string, dto: { currency: string; rateDate: string; rate: string | number; note?: string }, source: string) {
    const currency = code3(dto.currency);
    const known = await db.finCurrency.findFirst({ where: { companyId, code: currency } });
    if (!known) throw new BadRequestException(`${currency} is not in your currency list. Add the currency first.`);
    const date = parseDay(dto.rateDate);
    if (date.getTime() > parseDay(new Date()).getTime() + 86_400_000) throw new BadRequestException("A rate cannot be dated in the future.");
    return db.finExchangeRate.create({ data: { companyId, currency, rateDate: date, rate: rateText(dto.rate), source, note: dto.note?.trim() || null, createdById: userId } });
  }

  resolve(db: FinDb | PrismaService, companyId: string, currency: string | undefined, date: Date, explicitRate?: string | number | null) {
    return resolveRate(db, companyId, currency, date, explicitRate);
  }
}

/** The currency the books are kept in (Settings). */
export async function baseCurrencyOf(db: FinDb | PrismaService, companyId: string): Promise<string> {
  const s = await db.finSettings.findFirst({ where: { companyId }, select: { currency: true } });
  return (s?.currency || "GHS").toUpperCase();
}

/** The newest rate on or before a day (a correction entered later for the same day wins). */
export async function rateOnDay(db: FinDb | PrismaService, companyId: string, currency: string, date: Date): Promise<{ rate: string; rateDate: string } | null> {
  const r = await db.finExchangeRate.findFirst({ where: { companyId, currency: code3(currency), rateDate: { lte: date } }, orderBy: [{ rateDate: "desc" }, { createdAt: "desc" }] });
  return r ? { rate: rateText(r.rate.toString()), rateDate: dayString(r.rateDate) } : null;
}

/**
 * The currency and rate a document is booked at. The base currency is always 1. For another currency: the rate typed on the
 * document, else the newest saved rate on or before the document date. Never guessed: with neither, the document is refused.
 */
export async function resolveRate(db: FinDb | PrismaService, companyId: string, currency: string | undefined, date: Date, explicitRate?: string | number | null): Promise<{ currency: string; rate: string; isForeign: boolean }> {
  const base = await baseCurrencyOf(db, companyId);
  const code = code3(currency || base);
  if (code === base) return { currency: base, rate: "1.00000000", isForeign: false };
  const known = await db.finCurrency.findFirst({ where: { companyId, code } });
  if (!known) throw new BadRequestException(`${code} is not in your currency list. Add it under Settings, Currencies.`);
  if (!known.isActive) throw new BadRequestException(`${code} is switched off.`);
  if (explicitRate !== undefined && explicitRate !== null && explicitRate !== "") return { currency: code, rate: rateText(explicitRate), isForeign: true };
  const found = await rateOnDay(db, companyId, code, date);
  if (!found) throw new BadRequestException(`There is no exchange rate for ${code} on or before ${dayString(date)}. Add one under Settings, Currencies, or type the rate on the document.`);
  return { currency: code, rate: found.rate, isForeign: true };
}

/**
 * How much of a foreign-currency invoice has been cleared so far, in its own currency and in the base value it was carried at:
 * receipts and credit notes together. A payment that clears the rest of the invoice takes whatever base value is left.
 */
export async function clearedOnInvoice(db: FinDb | PrismaService, invoiceId: string): Promise<{ foreign: number; base: number }> {
  const [receipts, credits] = await Promise.all([
    db.finReceiptAllocation.aggregate({ where: { invoiceId, receipt: { status: "POSTED" } }, _sum: { amount: true, baseAmount: true } }),
    db.finCreditNote.aggregate({ where: { invoiceId, status: "POSTED" }, _sum: { appliedToInvoice: true, baseApplied: true } })
  ]);
  const p = (v: unknown) => Math.round(Number(v ?? 0) * 100);
  return { foreign: p(receipts._sum.amount) + p(credits._sum.appliedToInvoice), base: p(receipts._sum.baseAmount) + p(credits._sum.baseApplied) };
}

/** The supplier-side twin of clearedOnInvoice: payments and debit notes together, in the bill's currency and in base value. */
export async function clearedOnBill(db: FinDb | PrismaService, billId: string): Promise<{ foreign: number; base: number }> {
  const [payments, debits] = await Promise.all([
    db.finBillAllocation.aggregate({ where: { billId, payment: { status: "POSTED" } }, _sum: { amount: true, baseAmount: true } }),
    db.finDebitNote.aggregate({ where: { billId, status: "POSTED" }, _sum: { total: true, baseApplied: true } })
  ]);
  const p = (v: unknown) => Math.round(Number(v ?? 0) * 100);
  return { foreign: p(payments._sum.amount) + p(debits._sum.total), base: p(payments._sum.baseAmount) + p(debits._sum.baseApplied) };
}

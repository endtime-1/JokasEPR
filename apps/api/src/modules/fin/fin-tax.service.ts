import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { AddTaxRateDto, CreateTaxCodeDto, UpdateTaxCodeDto } from "./dto/fin.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { TaxPart, effectiveBasisPoints, rateOn, rateToBasisPoints, splitTaxByParts } from "./fin-tax-math";

const NONE_CODE = "NONE";
const EPOCH = new Date("2000-01-01T00:00:00.000Z");

/**
 * A document's tax shown part by part (VAT, NHIL, GETFund...). Each line's tax is split by the parts of its code's rate on the document date,
 * to the pesewa, so the parts always add up to the tax charged. Lines on a single-rate code appear under the code's name.
 */
export async function taxBreakdown(db: FinDb | PrismaService, companyId: string, on: Date, lines: { taxCodeId: string | null; lineTax: { toString(): string } }[]): Promise<{ name: string; amount: string }[]> {
  const ids = [...new Set(lines.filter((l) => l.taxCodeId).map((l) => l.taxCodeId as string))];
  if (ids.length === 0) return [];
  const codes = await db.finTaxCode.findMany({ where: { companyId, id: { in: ids } }, include: { rates: true } });
  const parts = breakdownPesewas(new Map(codes.map((c) => [c.id, c])), on, lines);
  return parts.map((p) => ({ name: p.name, amount: pesewasToDecimal(p.pesewas) }));
}

type CodeWithRates = { name: string; rates: { effectiveFrom: Date; ratePercent: { toString(): string }; parts: unknown }[] };

/** The same split, in pesewas, from codes already loaded (so a report over many documents loads them once). */
export function breakdownPesewas(byId: Map<string, CodeWithRates>, on: Date, lines: { taxCodeId: string | null; lineTax: { toString(): string } }[]): { name: string; pesewas: number }[] {
  const totals = new Map<string, number>();
  const order: string[] = [];
  const add = (name: string, p: number) => {
    if (!totals.has(name)) order.push(name);
    totals.set(name, (totals.get(name) ?? 0) + p);
  };
  for (const l of lines) {
    const tax = decimalToPesewas(l.lineTax as never);
    if (!l.taxCodeId || tax === 0) continue;
    const code = byId.get(l.taxCodeId);
    const rate = code ? rateOn(code.rates, on) : null;
    const parts = rate && Array.isArray(rate.parts) ? (rate.parts as TaxPart[]) : null;
    if (parts && parts.length > 1) {
      const split = splitTaxByParts(tax, parts.map((p) => ({ ratePercent: p.ratePercent, onTop: p.onTop })));
      parts.forEach((p, i) => add(p.name, split[i]));
    } else add(code?.name ?? "Tax", tax);
  }
  return order.map((name) => ({ name, pesewas: totals.get(name) ?? 0 }));
}

/** "15" -> "15.0000": normalised for the DECIMAL(7,4) column, validated 0-100 with at most 4 decimals. */
function normaliseRate(value: unknown): string {
  const bp = rateToBasisPoints(typeof value === "number" ? String(value) : String(value ?? ""));
  return `${Math.floor(bp / 10_000)}.${String(bp % 10_000).padStart(4, "0")}`;
}

/** Checks a composite code's parts and returns them tidy together with the single percentage they add up to. */
export function resolveParts(input: { name: string; ratePercent: string | number; onTop?: boolean }[]): { parts: TaxPart[]; ratePercent: string } {
  if (input.length < 2) throw new BadRequestException("A composite tax needs at least two parts (for example VAT and NHIL). For one tax, just enter its rate.");
  const parts = input.map((p, i) => {
    const name = (p.name ?? "").trim();
    if (!name) throw new BadRequestException(`Part ${i + 1}: enter a name.`);
    if (i === 0 && p.onTop) throw new BadRequestException("The first part cannot be charged on top of earlier parts, because there are none.");
    return { name, ratePercent: normaliseRate(p.ratePercent), onTop: !!p.onTop };
  });
  const bp = effectiveBasisPoints(parts);
  if (bp > 1_000_000) throw new BadRequestException("The parts add up to more than 100%.");
  return { parts, ratePercent: `${Math.floor(bp / 10_000)}.${String(bp % 10_000).padStart(4, "0")}` };
}

@Injectable()
export class FinTaxService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService) {}

  /** A fresh company gets one code, "No tax" at 0%. Real taxes (and their rates) are added by the user, never assumed. */
  async ensureDefaults(companyId: string) {
    const count = await this.prisma.finTaxCode.count({ where: { companyId } });
    if (count > 0) return;
    try {
      await this.prisma.finTaxCode.create({
        data: {
          companyId,
          code: NONE_CODE,
          name: "No tax",
          appliesTo: "BOTH",
          description: "For sales and purchases with no tax",
          rates: { create: { ratePercent: "0.0000", effectiveFrom: EPOCH, note: "Default" } }
        }
      });
    } catch (err) {
      if ((err as { code?: string })?.code !== "P2002") throw err; // someone else created it at the same moment
    }
  }

  async list(companyId: string) {
    await this.ensureDefaults(companyId);
    const codes = await this.prisma.finTaxCode.findMany({
      where: { companyId },
      orderBy: { code: "asc" },
      include: { rates: { orderBy: { effectiveFrom: "desc" } } }
    });
    const today = parseDay(new Date());
    return codes.map((c) => {
      const current = rateOn(c.rates, today);
      return {
        id: c.id,
        code: c.code,
        name: c.name,
        appliesTo: c.appliesTo,
        isRecoverable: c.isRecoverable,
        isActive: c.isActive,
        description: c.description,
        currentRate: current ? current.ratePercent.toFixed(4) : null,
        isComposite: c.rates.some((r) => Array.isArray(r.parts)),
        currentParts: current && Array.isArray(current.parts) ? (current.parts as TaxPart[]) : null,
        rates: c.rates.map((r) => ({ id: r.id, ratePercent: r.ratePercent.toFixed(4), effectiveFrom: dayString(r.effectiveFrom), note: r.note, parts: Array.isArray(r.parts) ? (r.parts as TaxPart[]) : null, createdAt: r.createdAt }))
      };
    });
  }

  async create(companyId: string, userId: string, dto: CreateTaxCodeDto, meta: RequestMeta) {
    let rate: string;
    let parts: TaxPart[] | null = null;
    if (dto.parts && dto.parts.length > 0) {
      const r = resolveParts(dto.parts);
      rate = r.ratePercent;
      parts = r.parts;
    } else {
      if (dto.ratePercent === undefined || dto.ratePercent === "") throw new BadRequestException("Enter the tax rate (for example 15 or 2.5).");
      rate = normaliseRate(dto.ratePercent);
    }
    const from = dto.effectiveFrom ? parseDay(dto.effectiveFrom) : parseDay(new Date());
    return this.prisma.$transaction(async (tx) => {
      const dup = await tx.finTaxCode.findFirst({ where: { companyId, code: dto.code }, select: { id: true } });
      if (dup) throw new ConflictException(`The tax code ${dto.code} already exists.`);
      const created = await tx.finTaxCode.create({
        data: {
          companyId,
          code: dto.code,
          name: dto.name.trim(),
          appliesTo: dto.appliesTo ?? "BOTH",
          isRecoverable: dto.isRecoverable ?? false,
          description: dto.description ?? null,
          createdById: userId,
          rates: { create: { ratePercent: rate, effectiveFrom: from, createdById: userId, note: parts ? "First rate (composite)" : "First rate", ...(parts ? { parts: parts as never } : {}) } }
        }
      });
      await this.audit.write(
        { companyId, userId, area: "settings", action: "CREATE_TAX_CODE", entityType: "FinTaxCode", entityId: created.id, summary: `Created tax code ${created.code} at ${rate}% from ${dayString(from)}`, after: { code: created.code, name: created.name, appliesTo: created.appliesTo, isRecoverable: created.isRecoverable, ratePercent: rate, effectiveFrom: dayString(from) }, ...meta },
        tx
      );
      return created;
    });
  }

  async update(companyId: string, userId: string, id: string, dto: UpdateTaxCodeDto, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.finTaxCode.findFirst({ where: { id, companyId } });
      if (!current) throw new NotFoundException("Tax code not found.");
      const updated = await tx.finTaxCode.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedById: userId
        }
      });
      await this.audit.write(
        { companyId, userId, area: "settings", action: "UPDATE_TAX_CODE", entityType: "FinTaxCode", entityId: id, summary: `Updated tax code ${current.code}`, before: { name: current.name, description: current.description, isActive: current.isActive }, after: { name: updated.name, description: updated.description, isActive: updated.isActive }, ...meta },
        tx
      );
      return updated;
    });
  }

  /** Adds a new percentage from a date. History is never edited: a change is a new row that takes over from its date. */
  async addRate(companyId: string, userId: string, id: string, dto: AddTaxRateDto, meta: RequestMeta) {
    let rate: string;
    let parts: TaxPart[] | null = null;
    if (dto.parts && dto.parts.length > 0) {
      const r = resolveParts(dto.parts);
      rate = r.ratePercent;
      parts = r.parts;
    } else {
      if (dto.ratePercent === undefined || dto.ratePercent === "") throw new BadRequestException("Enter the new rate.");
      rate = normaliseRate(dto.ratePercent);
    }
    const from = parseDay(dto.effectiveFrom);
    return this.prisma.$transaction(async (tx) => {
      const code = await tx.finTaxCode.findFirst({ where: { id, companyId }, include: { rates: { orderBy: { effectiveFrom: "desc" }, take: 1 } } });
      if (!code) throw new NotFoundException("Tax code not found.");
      const latest = code.rates[0];
      if (latest && from.getTime() <= latest.effectiveFrom.getTime()) {
        throw new BadRequestException(`The new rate must start after the latest one (${dayString(latest.effectiveFrom)}). Past rates are never changed, so earlier documents keep the rate they were issued with.`);
      }
      if (latest && Array.isArray(latest.parts) && !parts) throw new BadRequestException(`${code.code} is a composite code. Enter its parts again so the levies stay shown separately.`);
      const row = await tx.finTaxRate.create({ data: { taxCodeId: id, ratePercent: rate, effectiveFrom: from, note: dto.note ?? null, createdById: userId, ...(parts ? { parts: parts as never } : {}) } });
      await this.audit.write(
        { companyId, userId, area: "settings", action: "ADD_TAX_RATE", entityType: "FinTaxCode", entityId: id, summary: `${code.code}: new rate ${rate}% from ${dayString(from)}`, before: latest ? { ratePercent: latest.ratePercent.toFixed(4), effectiveFrom: dayString(latest.effectiveFrom) } : undefined, after: { ratePercent: rate, effectiveFrom: dayString(from) }, ...meta },
        tx
      );
      return row;
    });
  }

  /**
   * For the sales and purchases modules: the code and the percentage in force on a document's date.
   * Refuses an unknown or inactive code and a date before the first rate, so a document can never be taxed by guesswork.
   */
  async resolve(companyId: string, taxCodeId: string, on: Date, db: FinDb | PrismaService = this.prisma) {
    const code = await db.finTaxCode.findFirst({ where: { id: taxCodeId, companyId }, include: { rates: true } });
    if (!code) throw new BadRequestException("That tax code does not exist.");
    if (!code.isActive) throw new BadRequestException(`The tax code ${code.code} is switched off.`);
    const rate = rateOn(code.rates, parseDay(on));
    if (!rate) throw new BadRequestException(`The tax code ${code.code} has no rate for ${dayString(parseDay(on))}.`);
    return { id: code.id, code: code.code, name: code.name, appliesTo: code.appliesTo, isRecoverable: code.isRecoverable, ratePercent: rate.ratePercent.toFixed(4) };
  }
}

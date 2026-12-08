import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, pesewasToNumber, toPesewas } from "./fin-money";
import { FinNumberingService } from "./fin-numbering.service";

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const lastDayOf = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 0));
const monthOf = (d: Date) => dayString(d).slice(0, 7);
const nextMonth = (period: string) => monthOf(new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 1)));

/**
 * One month's straight-line charge, in pesewas: an equal share of (cost less what it will be worth at the end) over its
 * life. The last charge takes whatever is left, so it never goes past the end value and nothing is lost to rounding.
 */
export function monthlyCharge(cost: number, salvage: number, lifeMonths: number, alreadyCharged: number): number {
  const left = cost - salvage - alreadyCharged;
  if (left <= 0) return 0;
  const share = Math.round((cost - salvage) / lifeMonths);
  return left - share < Math.max(1, Math.floor(share / 2)) ? left : share;
}

export type AssetInput = {
  name: string;
  accountId: string;
  purchaseDate: string;
  cost: string | number;
  salvage?: string | number;
  lifeMonths: number;
  /** PAID posts the purchase now; RECORDED means it is already in the books (a bill, journal or opening balance). */
  acquisition: "PAID" | "RECORDED";
  paymentAccountId?: string;
  openingDepreciation?: string | number;
  startPeriod?: string;
  notes?: string;
};

/** The fixed asset register: buildings, machines, vehicles and equipment, their depreciation and their disposal. */
@Injectable()
export class FinAssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService,
    private readonly numbering: FinNumberingService,
    private readonly ledger: FinLedgerService
  ) {}

  async list(companyId: string) {
    const assets = await this.prisma.finAsset.findMany({ where: { companyId }, include: { depreciations: { select: { amount: true, period: true } } }, orderBy: { code: "asc" } });
    const accounts = await this.prisma.finAccount.findMany({ where: { companyId, id: { in: assets.map((a) => a.accountId) } }, select: { id: true, name: true } });
    const nameOf = new Map(accounts.map((a) => [a.id, a.name]));
    return assets.map((a) => {
      const charged = decimalToPesewas(a.openingDepreciation) + a.depreciations.reduce((n, d) => n + decimalToPesewas(d.amount), 0);
      const cost = decimalToPesewas(a.cost);
      return {
        id: a.id,
        code: a.code,
        name: a.name,
        category: nameOf.get(a.accountId) ?? "",
        purchaseDate: dayString(a.purchaseDate),
        cost: pesewasToNumber(cost),
        salvage: pesewasToNumber(decimalToPesewas(a.salvage)),
        lifeMonths: a.lifeMonths,
        depreciation: pesewasToNumber(charged),
        bookValue: a.status === "DISPOSED" ? 0 : pesewasToNumber(cost - charged),
        lastPeriod: a.depreciations.map((d) => d.period).sort().pop() ?? null,
        status: a.status,
        disposalDate: a.disposalDate ? dayString(a.disposalDate) : null,
        disposalProceeds: a.disposalProceeds ? pesewasToNumber(decimalToPesewas(a.disposalProceeds)) : null
      };
    });
  }

  private async assetAccount(companyId: string, id: string) {
    const account = await this.prisma.finAccount.findFirst({ where: { id, companyId, type: "ASSET", isActive: true, isPostable: true } });
    if (!account || account.systemRole) throw new BadRequestException("Choose a fixed asset account, such as buildings, machinery, equipment or vehicles.");
    return account;
  }

  private async money(companyId: string, id?: string) {
    const pa = id ? await this.prisma.finPaymentAccount.findFirst({ where: { id, companyId, isActive: true } }) : null;
    if (!pa) throw new BadRequestException("Choose the cash, bank or mobile money account.");
    return pa;
  }

  async create(companyId: string, userId: string, dto: AssetInput, meta: RequestMeta) {
    const cost = toPesewas(dto.cost, "The cost");
    const salvage = toPesewas(dto.salvage ?? 0, "The value at the end");
    const opening = toPesewas(dto.openingDepreciation ?? 0, "Depreciation already charged");
    if (cost <= 0) throw new BadRequestException("Enter what the asset cost.");
    if (salvage < 0 || opening < 0 || salvage + opening > cost) throw new BadRequestException("The end value plus depreciation already charged cannot be more than the cost.");
    if (!Number.isInteger(dto.lifeMonths) || dto.lifeMonths < 1 || dto.lifeMonths > 1200) throw new BadRequestException("Enter how many months it is expected to last.");
    if (dto.acquisition === "PAID" && opening > 0) throw new BadRequestException("An asset bought now has no depreciation yet.");
    const date = parseDay(dto.purchaseDate);
    const start = dto.startPeriod ?? monthOf(date);
    if (!PERIOD.test(start) || start < monthOf(date)) throw new BadRequestException("Depreciation cannot start before the month it was bought.");
    const account = await this.assetAccount(companyId, dto.accountId);
    const pa = dto.acquisition === "PAID" ? await this.money(companyId, dto.paymentAccountId) : null;

    const id = await this.prisma.$transaction(async (tx) => {
      const code = await this.numbering.next(companyId, "ASSET", tx);
      const asset = await tx.finAsset.create({
        data: { companyId, code, name: dto.name.trim(), accountId: account.id, purchaseDate: date, cost: pesewasToDecimal(cost), salvage: pesewasToDecimal(salvage), lifeMonths: dto.lifeMonths, openingDepreciation: pesewasToDecimal(opening), startPeriod: start, notes: dto.notes?.trim() || null, createdById: userId }
      });
      if (pa) {
        const entry = await this.ledger.post({ companyId, userId, entryDate: date, description: `Bought ${dto.name.trim()} (${code})`, sourceModule: "FIN_ASSET", sourceId: asset.id, lines: [{ accountId: account.id, debit: pesewasToDecimal(cost) }, { accountId: pa.ledgerAccountId, credit: pesewasToDecimal(cost) }], meta }, tx);
        await tx.finAsset.update({ where: { id: asset.id }, data: { acquisitionEntryId: entry.id } });
      }
      await this.audit.write({ companyId, userId, area: "accounting", action: "CREATE", entityType: "FinAsset", entityId: asset.id, summary: `Added asset ${code} ${dto.name.trim()} at ${pesewasToDecimal(cost)}`, ...meta }, tx);
      return asset.id;
    });
    return { id };
  }

  /** Removes an asset typed in by mistake: only while nothing about it has been posted. */
  async remove(companyId: string, userId: string, id: string, meta: RequestMeta) {
    const asset = await this.prisma.finAsset.findFirst({ where: { id, companyId }, include: { depreciations: { take: 1 } } });
    if (!asset) throw new NotFoundException("Asset not found.");
    if (asset.acquisitionEntryId || asset.disposalEntryId || asset.depreciations.length) throw new BadRequestException("This asset has entries in the books. Reverse them or dispose of it instead.");
    await this.prisma.finAsset.delete({ where: { id } });
    await this.audit.write({ companyId, userId, area: "accounting", action: "DELETE", entityType: "FinAsset", entityId: id, summary: `Removed asset ${asset.code} ${asset.name}`, ...meta });
    return { deleted: true };
  }

  /** What a month's run would charge, without posting. */
  async preview(companyId: string, period: string) {
    if (!PERIOD.test(period)) throw new BadRequestException("Choose the month as YYYY-MM.");
    const assets = await this.prisma.finAsset.findMany({ where: { companyId, status: "ACTIVE", startPeriod: { lte: period } }, include: { depreciations: { select: { amount: true, period: true } } }, orderBy: { code: "asc" } });
    const lines = assets.flatMap((a) => {
      if (a.depreciations.some((d) => d.period >= period)) return [];
      const charged = decimalToPesewas(a.openingDepreciation) + a.depreciations.reduce((n, d) => n + decimalToPesewas(d.amount), 0);
      const charge = monthlyCharge(decimalToPesewas(a.cost), decimalToPesewas(a.salvage), a.lifeMonths, charged);
      return charge > 0 ? [{ assetId: a.id, code: a.code, name: a.name, charge, last: a.depreciations.map((d) => d.period).sort().pop(), start: a.startPeriod }] : [];
    });
    // A month skipped would never be charged, so say which assets are behind.
    const behind = lines.filter((l) => (l.last ? nextMonth(l.last) : l.start) < period).map((l) => `${l.code} ${l.name}`);
    return { period, behind, total: pesewasToNumber(lines.reduce((n, l) => n + l.charge, 0)), lines: lines.map((l) => ({ assetId: l.assetId, code: l.code, name: l.name, amount: pesewasToNumber(l.charge) })) };
  }

  /** Charges one month: one journal entry, Dr depreciation expense, Cr accumulated depreciation. */
  async run(companyId: string, userId: string, period: string, meta: RequestMeta) {
    const p = await this.preview(companyId, period);
    if (period > monthOf(parseDay(new Date()))) throw new BadRequestException("That month has not started yet.");
    if (p.behind.length) throw new BadRequestException(`Charge the earlier months first. Behind: ${p.behind.slice(0, 5).join(", ")}.`);
    if (p.lines.length === 0) throw new BadRequestException("There is nothing to charge for that month.");
    const total = pesewasToDecimal(Math.round(p.total * 100));
    const before = await this.prisma.finJournalEntry.count({ where: { companyId, sourceModule: "FIN_DEPRECIATION", sourceId: { startsWith: period } } });
    await this.prisma.$transaction(async (tx) => {
      const entry = await this.ledger.post({ companyId, userId, entryDate: lastDayOf(period) > parseDay(new Date()) ? parseDay(new Date()) : lastDayOf(period), description: `Depreciation for ${period}`, sourceModule: "FIN_DEPRECIATION", sourceId: `${period}#${before + 1}`, lines: [{ role: "depreciation_expense", debit: total }, { role: "accumulated_depreciation", credit: total }], meta }, tx);
      // The unique (asset, month) rule makes a second run of the same month fail as a whole.
      for (const l of p.lines) await tx.finAssetDepreciation.create({ data: { companyId, assetId: l.assetId, period, amount: pesewasToDecimal(Math.round(l.amount * 100)), journalEntryId: entry.id } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "POST", entityType: "FinAssetDepreciation", summary: `Charged depreciation for ${period}: ${total}`, ...meta }, tx);
    });
    return { period, total: p.total, assets: p.lines.length };
  }

  async periods(companyId: string) {
    const rows = await this.prisma.finAssetDepreciation.findMany({ where: { companyId }, select: { period: true, amount: true, journalEntryId: true } });
    const map = new Map<string, { period: string; journalEntryId: string; amount: number; assets: number }>();
    for (const r of rows) {
      const m = map.get(r.journalEntryId) ?? { period: r.period, journalEntryId: r.journalEntryId, amount: 0, assets: 0 };
      m.amount += decimalToPesewas(r.amount);
      m.assets += 1;
      map.set(r.journalEntryId, m);
    }
    return [...map.values()].map((m) => ({ ...m, amount: pesewasToNumber(m.amount) })).sort((a, b) => b.period.localeCompare(a.period));
  }

  /** Undoes the latest month charged: the entry is reversed and the month can be run again. */
  async undoRun(companyId: string, userId: string, period: string, reason: string, meta: RequestMeta) {
    const rows = await this.prisma.finAssetDepreciation.findMany({ where: { companyId, period }, include: { asset: { select: { status: true } } } });
    if (rows.length === 0) throw new NotFoundException("Nothing was charged for that month.");
    if (await this.prisma.finAssetDepreciation.findFirst({ where: { companyId, period: { gt: period } } })) throw new BadRequestException("A later month has been charged. Undo that one first.");
    if (rows.some((r) => r.asset.status !== "ACTIVE")) throw new BadRequestException("An asset in that month has since been disposed of. Undo the disposal first.");
    await this.prisma.$transaction(async (tx) => {
      for (const entryId of new Set(rows.map((r) => r.journalEntryId))) await this.ledger.reverse(companyId, userId, entryId, reason, meta, tx);
      await tx.finAssetDepreciation.deleteMany({ where: { companyId, period } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "VOID", entityType: "FinAssetDepreciation", summary: `Undid depreciation for ${period}: ${reason}`, ...meta }, tx);
    });
    return { period };
  }

  /** Sold or scrapped: the asset and its depreciation leave the books; any difference from the money received is a gain or loss. */
  async dispose(companyId: string, userId: string, id: string, dto: { date: string; proceeds: string | number; paymentAccountId?: string }, meta: RequestMeta) {
    const asset = await this.prisma.finAsset.findFirst({ where: { id, companyId }, include: { depreciations: { select: { amount: true } } } });
    if (!asset) throw new NotFoundException("Asset not found.");
    if (asset.status !== "ACTIVE") throw new BadRequestException("This asset has already been disposed of.");
    const proceeds = toPesewas(dto.proceeds ?? 0, "The money received");
    if (proceeds < 0) throw new BadRequestException("The money received cannot be negative.");
    const date = parseDay(dto.date);
    if (date.getTime() < asset.purchaseDate.getTime()) throw new BadRequestException("It cannot be disposed of before it was bought.");
    const pa = proceeds > 0 ? await this.money(companyId, dto.paymentAccountId) : null;
    const cost = decimalToPesewas(asset.cost);
    const charged = decimalToPesewas(asset.openingDepreciation) + asset.depreciations.reduce((n, d) => n + decimalToPesewas(d.amount), 0);
    const result = proceeds - (cost - charged); // positive is a gain
    const d = pesewasToDecimal;
    const lines: FinPostLine[] = [{ accountId: asset.accountId, credit: d(cost), description: "Asset removed at cost" }];
    if (charged > 0) lines.push({ role: "accumulated_depreciation", debit: d(charged), description: "Its depreciation" });
    if (pa) lines.push({ accountId: pa.ledgerAccountId, debit: d(proceeds), description: "Money received" });
    if (result > 0) lines.push({ role: "other_income", credit: d(result), description: "Gain on disposal" });
    if (result < 0) lines.push({ role: "general_expense", debit: d(-result), description: "Loss on disposal" });
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.finAsset.updateMany({ where: { id, status: "ACTIVE" }, data: { status: "DISPOSED", disposalDate: date, disposalProceeds: d(proceeds), disposals: { increment: 1 } } });
      if (claimed.count !== 1) throw new BadRequestException("This asset has just been changed by someone else.");
      const entry = await this.ledger.post({ companyId, userId, entryDate: date, description: `Disposed of ${asset.name} (${asset.code})`, sourceModule: "FIN_ASSET_DISPOSAL", sourceId: `${id}#${asset.disposals + 1}`, lines, meta }, tx);
      await tx.finAsset.update({ where: { id }, data: { disposalEntryId: entry.id } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "UPDATE", entityType: "FinAsset", entityId: id, summary: `Disposed of ${asset.code} for ${d(proceeds)}`, ...meta }, tx);
    });
    return { gain: pesewasToNumber(result) };
  }

  async undoDisposal(companyId: string, userId: string, id: string, reason: string, meta: RequestMeta) {
    const asset = await this.prisma.finAsset.findFirst({ where: { id, companyId } });
    if (!asset || asset.status !== "DISPOSED" || !asset.disposalEntryId) throw new NotFoundException("That asset is not disposed of.");
    await this.prisma.$transaction(async (tx) => {
      await this.ledger.reverse(companyId, userId, asset.disposalEntryId!, reason, meta, tx);
      await tx.finAsset.update({ where: { id }, data: { status: "ACTIVE", disposalDate: null, disposalProceeds: null, disposalEntryId: null } });
      await this.audit.write({ companyId, userId, area: "accounting", action: "VOID", entityType: "FinAsset", entityId: id, summary: `Undid the disposal of ${asset.code}: ${reason}`, ...meta }, tx);
    });
    return { status: "ACTIVE" };
  }
}

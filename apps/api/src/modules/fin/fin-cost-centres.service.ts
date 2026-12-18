import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { CreateCostCentreDto, UpdateCostCentreDto } from "./dto/fin-cost-centre.dto";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToNumber } from "./fin-money";

/** Checks a cost centre id sent with a document: it must be one of this company's switched-on centres. Blank is allowed (tagging is optional). */
export async function assertCostCentre(db: FinDb | PrismaService, companyId: string, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const c = await db.finCostCentre.findFirst({ where: { id, companyId }, select: { id: true, isActive: true, name: true } });
  if (!c) throw new BadRequestException("That cost centre does not exist.");
  if (!c.isActive) throw new BadRequestException(`The cost centre ${c.name} is switched off.`);
  return c.id;
}

/**
 * Cost centres: a tag on income and expense lines (a farm, a flock, a department) so profit can be read for each part of the
 * business. Tagging is optional; untagged lines appear as "Unassigned" in the report, so the report always adds up to the profit and loss.
 */
@Injectable()
export class FinCostCentresService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService) {}

  async list(companyId: string) {
    const rows = await this.prisma.finCostCentre.findMany({ where: { companyId }, orderBy: { code: "asc" } });
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, isActive: r.isActive }));
  }

  async create(companyId: string, userId: string, dto: CreateCostCentreDto, meta: RequestMeta) {
    const code = dto.code.trim().toUpperCase();
    if (await this.prisma.finCostCentre.findFirst({ where: { companyId, code } })) throw new ConflictException(`The code ${code} is already used.`);
    const row = await this.prisma.finCostCentre.create({ data: { companyId, code, name: dto.name.trim() } });
    await this.audit.write({ companyId, userId, area: "accounting", action: "CREATE", entityType: "FinCostCentre", entityId: row.id, summary: `Added cost centre ${code} ${row.name}`, ...meta });
    return { id: row.id, code: row.code, name: row.name, isActive: row.isActive };
  }

  async update(companyId: string, userId: string, id: string, dto: UpdateCostCentreDto, meta: RequestMeta) {
    const row = await this.prisma.finCostCentre.findFirst({ where: { id, companyId } });
    if (!row) throw new NotFoundException("Cost centre not found.");
    const updated = await this.prisma.finCostCentre.update({ where: { id }, data: { ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}) } });
    await this.audit.write({ companyId, userId, area: "accounting", action: "UPDATE", entityType: "FinCostCentre", entityId: id, summary: `Updated cost centre ${row.code}`, ...meta });
    return { id: updated.id, code: updated.code, name: updated.name, isActive: updated.isActive };
  }

  /** Income, expenses and profit for each cost centre over a period. Posted and reversed entries both count; the reversals cancel the originals. */
  async report(companyId: string, q: { from?: string; to?: string }) {
    const end = q.to ? parseDay(q.to) : parseDay(new Date());
    const start = q.from ? parseDay(q.from) : new Date(Date.UTC(end.getUTCFullYear(), 0, 1));
    if (start.getTime() > end.getTime()) throw new BadRequestException("The start date is after the end date.");
    const groups = await this.prisma.finJournalLine.groupBy({
      by: ["costCentreId", "accountId"],
      where: { account: { companyId, type: { in: ["REVENUE", "EXPENSE"] } }, journalEntry: { companyId, status: { in: ["POSTED", "REVERSED"] }, entryDate: { gte: start, lte: end } } },
      _sum: { debit: true, credit: true }
    });
    const accounts = await this.prisma.finAccount.findMany({ where: { companyId, id: { in: [...new Set(groups.map((g) => g.accountId))] } }, select: { id: true, type: true } });
    const type = new Map(accounts.map((a) => [a.id, a.type]));
    const centres = await this.prisma.finCostCentre.findMany({ where: { companyId }, orderBy: { code: "asc" } });
    const acc = new Map<string, { income: number; expenses: number }>();
    for (const g of groups) {
      const key = g.costCentreId ?? "";
      const cur = acc.get(key) ?? { income: 0, expenses: 0 };
      const net = decimalToPesewas(g._sum.credit) - decimalToPesewas(g._sum.debit);
      if (type.get(g.accountId) === "REVENUE") cur.income += net;
      else cur.expenses -= net;
      acc.set(key, cur);
    }
    const make = (id: string, code: string, name: string) => {
      const v = acc.get(id) ?? { income: 0, expenses: 0 };
      return { id: id || null, code, name, income: pesewasToNumber(v.income), expenses: pesewasToNumber(v.expenses), profit: pesewasToNumber(v.income - v.expenses) };
    };
    const rows = [...centres.filter((c) => acc.has(c.id) || c.isActive).map((c) => make(c.id, c.code, c.name))];
    if (acc.has("")) rows.push(make("", "", "Unassigned"));
    const total = rows.reduce((t, r) => ({ income: t.income + r.income, expenses: t.expenses + r.expenses, profit: t.profit + r.profit }), { income: 0, expenses: 0, profit: 0 });
    return { from: dayString(start), to: dayString(end), rows, total: { income: Math.round(total.income * 100) / 100, expenses: Math.round(total.expenses * 100) / 100, profit: Math.round(total.profit * 100) / 100 } };
  }
}

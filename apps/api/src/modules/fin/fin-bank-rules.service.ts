import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { CreateBankRuleDto, UpdateBankRuleDto } from "./dto/fin-banking.dto";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { firstRule, LineShape, RuleShape } from "./fin-bank-rules-math";
import { decimalToPesewas, pesewasToDecimal, toPesewas } from "./fin-money";
import { FinReconciliationService } from "./fin-reconciliation.service";

const MAX_AT_ONCE = 200;

type RuleRow = {
  id: string; name: string; paymentAccountId: string | null; direction: string; contains: string;
  minAmount: { toString(): string } | null; maxAmount: { toString(): string } | null; counterAccountId: string; priority: number; isActive: boolean; createdAt: Date;
};

/** Standing instructions for the bank statement. A rule only suggests; money is posted when a person applies it. */
@Injectable()
export class FinBankRulesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService, private readonly recon: FinReconciliationService) {}

  async list(companyId: string) {
    const rows = await this.prisma.finBankRule.findMany({ where: { companyId }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
    const accountIds = [...new Set(rows.map((r) => r.counterAccountId))];
    const accounts = accountIds.length ? await this.prisma.finAccount.findMany({ where: { companyId, id: { in: accountIds } }, select: { id: true, code: true, name: true } }) : [];
    const byId = new Map(accounts.map((a) => [a.id, a]));
    return rows.map((r) => ({ ...present(r), counterAccount: byId.get(r.counterAccountId) ? `${byId.get(r.counterAccountId)!.code} ${byId.get(r.counterAccountId)!.name}` : "(account removed)" }));
  }

  async create(companyId: string, userId: string, dto: CreateBankRuleDto, meta: RequestMeta) {
    await this.checkRefs(companyId, dto.counterAccountId, dto.paymentAccountId);
    const [min, max] = range(dto.minAmount, dto.maxAmount);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.finBankRule.create({
        data: { companyId, name: dto.name.trim(), contains: cleanWords(dto.contains), direction: dto.direction ?? "ANY", paymentAccountId: dto.paymentAccountId ?? null, minAmount: min === null ? null : pesewasToDecimal(min), maxAmount: max === null ? null : pesewasToDecimal(max), counterAccountId: dto.counterAccountId, priority: dto.priority ?? 100, createdById: userId }
      });
      await this.audit.write({ companyId, userId, area: "banking", action: "CREATE_BANK_RULE", entityType: "FinBankRule", entityId: created.id, summary: `Bank rule "${created.name}": lines containing ${created.contains}`, ...meta }, tx);
      return created;
    });
    return present(row);
  }

  async update(companyId: string, userId: string, id: string, dto: UpdateBankRuleDto, meta: RequestMeta) {
    const current = await this.prisma.finBankRule.findFirst({ where: { id, companyId } });
    if (!current) throw new NotFoundException("Rule not found.");
    if (dto.counterAccountId || dto.paymentAccountId) await this.checkRefs(companyId, dto.counterAccountId ?? current.counterAccountId, dto.paymentAccountId ?? undefined);
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.contains !== undefined) data.contains = cleanWords(dto.contains);
    if (dto.direction !== undefined) data.direction = dto.direction;
    if (dto.paymentAccountId !== undefined) data.paymentAccountId = dto.paymentAccountId || null;
    if (dto.counterAccountId !== undefined) data.counterAccountId = dto.counterAccountId;
    if (dto.priority !== undefined) data.priority = dto.priority;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.minAmount !== undefined || dto.maxAmount !== undefined) {
      const [min, max] = range(dto.minAmount !== undefined ? dto.minAmount : current.minAmount?.toString(), dto.maxAmount !== undefined ? dto.maxAmount : current.maxAmount?.toString());
      data.minAmount = min === null ? null : pesewasToDecimal(min);
      data.maxAmount = max === null ? null : pesewasToDecimal(max);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.finBankRule.update({ where: { id }, data });
      await this.audit.write({ companyId, userId, area: "banking", action: "UPDATE_BANK_RULE", entityType: "FinBankRule", entityId: id, summary: `Changed bank rule "${updated.name}"`, ...meta }, tx);
      return updated;
    });
    return present(row);
  }

  /** A rule is only an instruction (entries it made stay), so it can be deleted outright. */
  async remove(companyId: string, userId: string, id: string, meta: RequestMeta) {
    const current = await this.prisma.finBankRule.findFirst({ where: { id, companyId } });
    if (!current) throw new NotFoundException("Rule not found.");
    await this.prisma.$transaction(async (tx) => {
      await tx.finBankRule.delete({ where: { id } });
      await this.audit.write({ companyId, userId, area: "banking", action: "DELETE_BANK_RULE", entityType: "FinBankRule", entityId: id, summary: `Deleted bank rule "${current.name}"`, ...meta }, tx);
    });
    return { id };
  }

  /** For each line: the first active rule that fits, with the account it would post to. Used to label lines and to apply them. */
  async suggest(companyId: string, lines: { id: string; paymentAccountId: string; description: string; reference: string | null; amount: { toString(): string } }[]) {
    const out = new Map<string, { ruleId: string; ruleName: string; counterAccountId: string; counterAccount: string }>();
    if (lines.length === 0) return out;
    const rules = await this.prisma.finBankRule.findMany({ where: { companyId, isActive: true }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
    if (rules.length === 0) return out;
    const accounts = await this.prisma.finAccount.findMany({ where: { companyId, id: { in: [...new Set(rules.map((r) => r.counterAccountId))] } }, select: { id: true, code: true, name: true } });
    const label = new Map(accounts.map((a) => [a.id, `${a.code} ${a.name}`]));
    const shaped = rules.map((r) => ({ ...shape(r), name: r.name, counterAccountId: r.counterAccountId }));
    for (const l of lines) {
      const line: LineShape = { paymentAccountId: l.paymentAccountId, description: l.description, reference: l.reference, amount: decimalToPesewas(l.amount) };
      const hit = firstRule(shaped, line);
      if (hit) out.set(l.id, { ruleId: hit.id, ruleName: hit.name, counterAccountId: hit.counterAccountId, counterAccount: label.get(hit.counterAccountId) ?? "" });
    }
    return out;
  }

  /** Posts every unmatched line of an account that has a rule, each as its own entry. A line that cannot be posted is reported and skipped. */
  async apply(companyId: string, userId: string, paymentAccountId: string, meta: RequestMeta) {
    const lines = await this.prisma.finStatementLine.findMany({ where: { companyId, paymentAccountId, status: "UNMATCHED" }, orderBy: [{ txnDate: "asc" }, { lineNo: "asc" }], take: 2000 });
    const hits = await this.suggest(companyId, lines);
    const todo = lines.filter((l) => hits.has(l.id));
    const batch = todo.slice(0, MAX_AT_ONCE);
    let posted = 0;
    const failed: { lineId: string; description: string; message: string }[] = [];
    for (const l of batch) {
      const hit = hits.get(l.id)!;
      try {
        await this.recon.createFromLine(companyId, userId, l.id, { counterAccountId: hit.counterAccountId, description: undefined }, meta);
        posted++;
      } catch (e) {
        failed.push({ lineId: l.id, description: l.description, message: e instanceof Error ? e.message : "Could not post." });
      }
    }
    if (posted > 0) await this.audit.write({ companyId, userId, area: "banking", action: "APPLY_BANK_RULES", entityType: "FinPaymentAccount", entityId: paymentAccountId, summary: `Posted ${posted} statement line${posted === 1 ? "" : "s"} using bank rules`, ...meta });
    return { posted, failed, remaining: todo.length - batch.length };
  }

  private async checkRefs(companyId: string, counterAccountId: string, paymentAccountId?: string) {
    const acc = await this.prisma.finAccount.findFirst({ where: { id: counterAccountId, companyId } });
    if (!acc) throw new BadRequestException("That account does not exist.");
    if (!acc.isPostable || !acc.isActive) throw new BadRequestException(`${acc.code} ${acc.name} cannot be posted to.`);
    if (paymentAccountId) {
      const pa = await this.prisma.finPaymentAccount.findFirst({ where: { id: paymentAccountId, companyId }, select: { id: true } });
      if (!pa) throw new BadRequestException("That payment account does not exist.");
    }
  }
}

function cleanWords(raw: string): string {
  const words = raw.split(",").map((w) => w.trim()).filter(Boolean);
  if (words.length === 0) throw new BadRequestException("Enter at least one word to look for.");
  return words.join(", ").slice(0, 200);
}

/** Both limits optional; when both are given the smaller must not exceed the larger. */
function range(min: unknown, max: unknown): [number | null, number | null] {
  const a = min === null || min === undefined || min === "" ? null : toPesewas(min as string | number, "The smallest amount");
  const b = max === null || max === undefined || max === "" ? null : toPesewas(max as string | number, "The largest amount");
  if (a !== null && a < 0) throw new BadRequestException("The smallest amount cannot be negative.");
  if (b !== null && b < 0) throw new BadRequestException("The largest amount cannot be negative.");
  if (a !== null && b !== null && a > b) throw new BadRequestException("The smallest amount is more than the largest.");
  return [a, b];
}

function shape(r: { id: string; paymentAccountId: string | null; direction: string; contains: string; minAmount: { toString(): string } | null; maxAmount: { toString(): string } | null; priority: number }): RuleShape {
  return { id: r.id, paymentAccountId: r.paymentAccountId, direction: r.direction, contains: r.contains, minAmount: r.minAmount === null ? null : decimalToPesewas(r.minAmount), maxAmount: r.maxAmount === null ? null : decimalToPesewas(r.maxAmount), priority: r.priority };
}

function present(r: RuleRow) {
  return { id: r.id, name: r.name, paymentAccountId: r.paymentAccountId, direction: r.direction, contains: r.contains, minAmount: r.minAmount === null ? null : pesewasToDecimal(decimalToPesewas(r.minAmount)), maxAmount: r.maxAmount === null ? null : pesewasToDecimal(decimalToPesewas(r.maxAmount)), counterAccountId: r.counterAccountId, priority: r.priority, isActive: r.isActive };
}

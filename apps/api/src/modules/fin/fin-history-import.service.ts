import { createHash } from "crypto";
import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { HistoryImportDto } from "./dto/fin-import.dto";
import { RequestMeta } from "./fin-audit.service";
import { nameKey } from "./fin-contacts.service";
import { HistoryEntry, parseJournalHistory } from "./fin-history-parse";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { pesewasToDecimal } from "./fin-money";
import { ParseNote } from "./fin-import-parse";
import { readGrid } from "./fin-statement-parser";

export const HISTORY_SOURCE = "FIN_HISTORY";
const MAX_ENTRIES = 3000;

export type HistoryRow = {
  line: number;
  date: string;
  label: string;
  lines: number;
  amount: string;
  status: "ready" | "skip" | "error";
  message?: string;
};

const BLOCKED = (role: string | null | undefined) => role === "receivable" || role === "payable" || role === "customer_credit" || role === "inventory" || (!!role && role.startsWith("inventory_"));

type Planned = { row: HistoryRow; entry: HistoryEntry; accountIds: string[]; sourceId: string };

/**
 * Brings past transactions into the books as journal entries (type STANDARD, source FIN_HISTORY).
 * Safe to run twice: each entry carries a fingerprint of its date, number and lines, so a repeated file books nothing again.
 * History must not overlap opening balances (that would count the same money twice) or a locked period.
 */
@Injectable()
export class FinHistoryImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: FinLedgerService
  ) {}

  async preview(companyId: string, dto: HistoryImportDto) {
    const plan = await this.plan(companyId, dto);
    return this.summary(plan.planned, plan.notes, plan.openingDay, plan.lockedDay, plan.entriesInFile);
  }

  async commit(companyId: string, userId: string, dto: HistoryImportDto, meta: RequestMeta) {
    const plan = await this.plan(companyId, dto);
    if (plan.planned.some((p) => p.row.status === "error")) throw new BadRequestException("Fix the entries marked as errors first (see the preview), then import again.");
    const ready = plan.planned.filter((p) => p.row.status === "ready");
    if (ready.length === 0) throw new BadRequestException("Nothing in the file can be booked. Check the preview for the reasons.");
    let posted = 0;
    let alreadyThere = 0;
    const failed: { line: number; reason: string }[] = [];
    for (const p of ready) {
      try {
        const r = await this.ledger.post(
          {
            companyId,
            userId,
            entryDate: p.entry.date,
            description: p.row.label,
            type: "STANDARD",
            sourceModule: HISTORY_SOURCE,
            sourceId: p.sourceId,
            notes: `Imported history, file line ${p.entry.line}`,
            lines: p.entry.lines.map((l, i) => ({ accountId: p.accountIds[i], ...(l.debit > 0 ? { debit: pesewasToDecimal(l.debit) } : { credit: pesewasToDecimal(l.credit) }), description: l.memo || undefined })),
            meta
          }
        );
        if (r.created) posted++;
        else alreadyThere++;
      } catch (e) {
        failed.push({ line: p.entry.line, reason: e instanceof Error ? e.message : "Could not be booked." });
      }
    }
    return { posted, alreadyThere, skipped: plan.planned.filter((p) => p.row.status === "skip").length, failed };
  }

  private async plan(companyId: string, dto: HistoryImportDto) {
    const grid = await readGrid({ csv: dto.csv, fileBase64: dto.fileBase64 });
    let parsed;
    try {
      parsed = parseJournalHistory(grid);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : "Could not read the file.");
    }
    const from = dto.from ? dayString(parseDay(dto.from)) : null;
    const to = dto.to ? dayString(parseDay(dto.to)) : null;
    const inRange = parsed.entries.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
    if (inRange.length > MAX_ENTRIES) throw new BadRequestException(`That is ${inRange.length} transactions. Bring in at most ${MAX_ENTRIES} at a time: use the From and To dates to split the file.`);

    const [accounts, openingEntry, locked] = await Promise.all([
      this.prisma.finAccount.findMany({ where: { companyId }, select: { id: true, code: true, name: true, systemRole: true, isActive: true, isPostable: true } }),
      this.prisma.finJournalEntry.findFirst({ where: { companyId, type: "OPENING", status: "POSTED" }, orderBy: { entryDate: "desc" }, select: { entryDate: true } }),
      this.ledger.lockedThrough(companyId)
    ]);
    const openingDay = openingEntry ? dayString(openingEntry.entryDate) : null;
    const lockedDay = locked ? dayString(locked) : null;
    const byCode = new Map(accounts.map((a) => [a.code.toLowerCase(), a]));
    const byName = new Map<string, (typeof accounts)[number][]>();
    for (const a of accounts) byName.set(nameKey(a.name), [...(byName.get(nameKey(a.name)) ?? []), a]);
    const find = (code: string | null, name: string) => {
      const c = code ? byCode.get(code.toLowerCase()) : undefined;
      if (c) return { account: c };
      // QuickBooks prints sub-accounts as "Parent:Child"; the child is the account.
      const candidates = [name, name.includes(":") ? name.slice(name.lastIndexOf(":") + 1).trim() : ""].filter(Boolean);
      for (const n of candidates) {
        const h = byName.get(nameKey(n));
        if (h && h.length === 1) return { account: h[0] };
        if (h && h.length > 1) return { many: true as const };
      }
      return {};
    };

    const seen = new Map<string, number>();
    const planned: Planned[] = [];
    for (const e of inRange) {
      const label = [e.type, e.num, e.party, e.memo].filter(Boolean).join(" · ").slice(0, 200) || "Imported transaction";
      const base = { line: e.line, date: e.date, label, lines: e.lines.length, amount: pesewasToDecimal(e.debit) };
      const fingerprint = createHash("sha1").update([e.date, e.type, e.num, ...e.lines.map((l) => `${(l.code ?? l.name).toLowerCase()}:${l.debit}:${l.credit}`)].join("|")).digest("hex").slice(0, 40);
      const n = (seen.get(fingerprint) ?? 0) + 1;
      seen.set(fingerprint, n);
      const sourceId = n === 1 ? fingerprint : `${fingerprint}#${n}`;
      const mk = (status: HistoryRow["status"], message?: string, accountIds: string[] = []) => planned.push({ row: { ...base, status, ...(message ? { message } : {}) }, entry: e, accountIds, sourceId });

      if (e.debit !== e.credit) {
        mk("error", `Does not balance: debits ${pesewasToDecimal(e.debit)}, credits ${pesewasToDecimal(e.credit)}. Check the lines of this transaction in the file.`);
        continue;
      }
      if (e.lines.length < 2) {
        mk("error", "A transaction needs at least two lines.");
        continue;
      }
      if (openingDay && e.date <= openingDay) {
        mk("error", `Your books already start with opening balances on ${openingDay}. History on or before that day would count the same money twice. Bring in only later dates, or void the opening entries first.`);
        continue;
      }
      if (lockedDay && e.date <= lockedDay) {
        mk("error", `The period is locked through ${lockedDay}.`);
        continue;
      }
      const ids: string[] = [];
      let problem = "";
      let blocked = "";
      for (const l of e.lines) {
        const f = find(l.code, l.name);
        if (!f.account) {
          problem = "many" in f && f.many ? `Several accounts share the name "${l.name}". Add the account code column.` : `No account in your chart matches "${l.code ? l.code + " " : ""}${l.name}". Add it in Chart of Accounts or fix the name.`;
          break;
        }
        if (!f.account.isActive || !f.account.isPostable) {
          problem = `${f.account.code} ${f.account.name} cannot be posted to.`;
          break;
        }
        if (BLOCKED(f.account.systemRole) && !dto.allowControlAccounts) blocked = `${f.account.code} ${f.account.name} is a control account (customers, suppliers or stock). Customer and supplier history comes in through their own steps; tick the box to bring this entry in anyway.`;
        ids.push(f.account.id);
      }
      if (problem) mk("error", problem);
      else if (blocked) mk("skip", blocked);
      else mk("ready", undefined, ids);
    }
    return { planned, notes: parsed.notes, openingDay, lockedDay, entriesInFile: parsed.entries.length };
  }

  private summary(planned: Planned[], notes: ParseNote[], openingDay: string | null, lockedDay: string | null, entriesInFile: number) {
    const rows = planned.map((p) => p.row);
    const count = (s: HistoryRow["status"]) => rows.filter((r) => r.status === s).length;
    const ready = rows.filter((r) => r.status === "ready");
    const dates = ready.map((r) => r.date).sort();
    let money = 0;
    for (const r of ready) money += Math.round(Number(r.amount) * 100);
    return {
      rows: rows.slice(0, 600),
      truncated: rows.length > 600,
      notes: notes.slice(0, 50),
      entriesInFile,
      counts: { ready: count("ready"), skip: count("skip"), error: count("error") },
      total: pesewasToDecimal(money),
      firstDate: dates[0] ?? null,
      lastDate: dates[dates.length - 1] ?? null,
      openingDay,
      lockedDay
    };
  }
}

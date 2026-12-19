import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { readOrigins, userNames } from "./fin-inbox-origin";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { isPrivileged, reviewAccounts } from "./fin-account-hygiene";

const DAY_MS = 86_400_000;
const MAX_DAYS = 92;
/** Shown per section; the count says how many there really are. */
const SHOWN = 25;
/** An inbox item waiting this long is "waiting too long" (the same number the inbox page and the home page use). */
const STALE_DAYS = 3;
/** Finance work done outside these hours (Accra time, which has no daylight saving) is listed. Working hours should become a setting. */
const WORK_FROM_HOUR = 6;
const WORK_TO_HOUR = 20;

export type ControlItem = { at: string; who: string; what: string; amount: string | null; href: string | null };
export type ControlSection = { key: string; title: string; why: string; count: number; items: ControlItem[]; /** Shown for information: it is not a problem found, so it does not count towards "found something". */ info?: boolean };

/**
 * The owner's review of how the books are being handled: the things an auditor would ask about first. It reads what is already
 * recorded and changes nothing. Each section says why it matters; "nothing found" is a result too.
 */
@Injectable()
export class FinControlsService {
  constructor(private readonly prisma: PrismaService) {}

  async review(companyId: string, fromRaw: string | undefined, toRaw: string | undefined) {
    const today = parseDay(new Date());
    const to = toRaw ? parseDay(toRaw) : today;
    const from = fromRaw ? parseDay(fromRaw) : new Date(to.getTime() - 6 * DAY_MS);
    if (to.getTime() < from.getTime()) throw new BadRequestException("The end date is before the start date.");
    if ((to.getTime() - from.getTime()) / DAY_MS > MAX_DAYS) throw new BadRequestException(`Ask for at most ${MAX_DAYS} days at a time.`);
    const toEnd = new Date(to.getTime() + DAY_MS); // up to the end of the last day
    const inRange = { gte: from, lt: toEnd };

    const book = await this.prisma.finBook.findUnique({ where: { id: companyId }, select: { companyId: true } });
    const owner = book?.companyId ?? companyId;

    const [accepted, changed, waiting, journals, reversals, handled, audit, looked, accountRows, roleRows] = await Promise.all([
      this.prisma.finInboxItem.findMany({ where: { companyId, status: "ACCEPTED", decidedAt: inRange }, orderBy: { decidedAt: "asc" }, take: 500 }),
      this.prisma.finInboxItem.findMany({ where: { companyId, sourceChanged: true, status: { in: ["PENDING", "ACCEPTED"] } }, orderBy: { createdAt: "asc" }, take: 200 }),
      this.prisma.finInboxItem.findMany({ where: { companyId, status: "PENDING", createdAt: { lt: new Date(Date.now() - STALE_DAYS * DAY_MS) } }, orderBy: { createdAt: "asc" }, take: 200 }),
      this.prisma.finJournalEntry.findMany({ where: { companyId, status: { in: ["POSTED", "REVERSED"] }, type: { in: ["STANDARD", "ADJUSTMENT"] }, sourceModule: null, postedAt: inRange }, orderBy: { postedAt: "asc" }, take: 200, select: { id: true, reference: true, description: true, totalDebit: true, postedById: true, postedAt: true } }),
      this.prisma.finJournalEntry.findMany({ where: { companyId, type: "REVERSAL", postedAt: inRange }, orderBy: { postedAt: "asc" }, take: 200, select: { id: true, reference: true, description: true, totalDebit: true, postedById: true, postedAt: true } }),
      this.prisma.finInboxItem.findMany({ where: { companyId, status: { in: ["REJECTED", "LINKED"] }, decidedAt: inRange }, orderBy: { decidedAt: "asc" }, take: 200 }),
      this.prisma.finAuditLog.findMany({ where: { companyId, createdAt: inRange, userId: { not: null } }, orderBy: { createdAt: "asc" }, take: 5000, select: { createdAt: true, userId: true, action: true, summary: true } }),
      // Who opened staff and payroll records (kept in the company's own log, not the book's).
      this.prisma.sensitiveAccessLog.findMany({ where: { companyId: owner, createdAt: inRange }, orderBy: { createdAt: "desc" }, take: 500, select: { createdAt: true, userId: true, area: true, action: true, summary: true } }),
      // The sign-in accounts, for the "one login per person" check.
      this.prisma.user.findMany({
        where: { companyId: owner, deletedAt: null, status: "ACTIVE" },
        select: { id: true, fullName: true, lastLoginAt: true, createdAt: true, totpEnabledAt: true, roles: { select: { role: { select: { name: true, level: true, permissions: { select: { key: true } } } } } } },
        take: 500
      }),
      this.prisma.role.findMany({ where: { companyId: owner, deletedAt: null }, select: { name: true } })
    ]);
    const accounts = reviewAccounts(
      accountRows.map((u) => {
        const roles = u.roles ?? [];
        return {
          id: u.id,
          fullName: u.fullName,
          lastLoginAt: u.lastLoginAt ?? null,
          createdAt: u.createdAt,
          hasTwoFactor: !!u.totpEnabledAt,
          roleNames: roles.map((r) => r.role.name),
          privileged: isPrivileged({ hasGlobalAccess: roles.some((r) => r.role.level === "SUPER_ADMIN" || r.role.level === "CEO"), permissionKeys: roles.flatMap((r) => r.role.permissions.map((p) => p.key)) })
        };
      }),
      (roleRows ?? []).map((r) => r.name)
    );

    // Entered and accepted by one person: the origin of each accepted item, compared with who accepted it.
    const origins = accepted.length ? await readOrigins(this.prisma, owner, accepted) : new Map();
    const same = accepted.filter((i) => {
      const o = origins.get(`${i.source}:${i.sourceId}`);
      return !!o?.userId && o.userId === i.decidedById;
    });

    const outOfHours = audit.filter((a) => a.createdAt.getUTCHours() < WORK_FROM_HOUR || a.createdAt.getUTCHours() >= WORK_TO_HOUR);
    const voids = audit.filter((a) => /^(VOID|DELETE)/.test(a.action));

    const names = await userNames(this.prisma, owner, [
      ...accepted.map((i) => i.decidedById), ...journals.map((j) => j.postedById), ...reversals.map((j) => j.postedById), ...handled.map((i) => i.decidedById),
      ...outOfHours.map((a) => a.userId), ...voids.map((a) => a.userId), ...looked.map((l) => l.userId)
    ]);
    const who = (id: string | null | undefined) => (id ? names.get(id) ?? "A user who has since been removed" : "The system");
    const money = (d: { toString(): string }) => pesewasToDecimal(decimalToPesewas(d as never));
    const iso = (d: Date | null) => (d ?? new Date(0)).toISOString();
    const itemLine = (i: (typeof accepted)[number], at: Date | null, what: string): ControlItem => ({ at: iso(at), who: who(i.decidedById), what, amount: money(i.amount), href: "/fin/inbox" });
    const section = (key: string, title: string, why: string, items: ControlItem[]): ControlSection => ({ key, title, why, count: items.length, items: items.slice(0, SHOWN) });

    const sections: ControlSection[] = [
      section("same-person", "Entered and accepted by the same person", "Nobody else looked at the money. Fine in a small team below a limit, but it should be a choice, not an accident.",
        same.map((i) => itemLine(i, i.decidedAt, `${i.partyName}: ${i.sourceRef} (entered by ${origins.get(`${i.source}:${i.sourceId}`)?.name ?? "the same person"})`))),
      section("changed", "Changed after Finance saw it", "The record was altered where it was first entered. If it was already booked, the books may no longer match.",
        changed.map((i) => ({ at: iso(i.createdAt), who: i.status === "ACCEPTED" ? who(i.decidedById) : "Not yet decided", what: `${i.partyName}: ${i.sourceRef}. ${i.sourceChangeNote ?? ""}`.trim(), amount: money(i.amount), href: "/fin/inbox" }))),
      section("waiting", `Waiting ${STALE_DAYS} days or more`, "Money recorded elsewhere that nobody in Finance has dealt with yet.",
        waiting.map((i) => ({ at: iso(i.createdAt), who: "Not yet decided", what: `${i.partyName}: ${i.sourceRef}`, amount: money(i.amount), href: "/fin/inbox" }))),
      section("manual-journals", "Manual journal entries", "Hand-made entries move money in the books with no sales, purchase or payment behind them.",
        journals.map((j) => ({ at: iso(j.postedAt), who: who(j.postedById), what: `${j.reference}: ${j.description}`, amount: money(j.totalDebit), href: "/fin/accounting/journals" }))),
      section("reversals", "Reversals", "A posted entry cannot be edited, only reversed. A reversal is how a mistake (or a cover-up) shows.",
        reversals.map((j) => ({ at: iso(j.postedAt), who: who(j.postedById), what: `${j.reference}: ${j.description}`, amount: money(j.totalDebit), href: "/fin/accounting/journals" }))),
      section("voids", "Voided or deleted documents", "Something that existed was cancelled. Check the reason is written down.",
        voids.map((a) => ({ at: iso(a.createdAt), who: who(a.userId), what: a.summary, amount: null, href: null }))),
      section("handled", "Rejected or marked as already recorded", "Items Finance chose not to book. A pattern of rejecting one person's entries, or one kind of entry, is worth a conversation.",
        handled.map((i) => ({ at: iso(i.decidedAt), who: who(i.decidedById), what: `${i.status === "LINKED" ? "Already recorded" : "Rejected"}: ${i.partyName} ${i.sourceRef}${i.note ? `: ${i.note}` : ""}`, amount: money(i.amount), href: "/fin/inbox" }))),
      section("after-hours", "Work done outside working hours", `Finance changes made before ${WORK_FROM_HOUR}:00 or from ${WORK_TO_HOUR}:00. Often innocent, but fraud tends to happen when nobody is watching.`,
        outOfHours.map((a) => ({ at: iso(a.createdAt), who: who(a.userId), what: a.summary, amount: null, href: null }))),
      section("accounts", "Sign-in accounts to look at", "One login per person is what makes the audit trail mean something: an account named after a job is shared, so nobody can say who did what. Unused accounts are doors left open.",
        accounts.map((a) => ({ at: iso(a.at), who: a.name, what: a.reasons.join(". "), amount: null, href: "/identity/users" }))),
      { ...section("sensitive-views", "Who looked at staff and payroll records", "Pay and personal details are the most sensitive information in the system. This shows who opened them, so someone looking at what they have no reason to can be seen. Most lines here are ordinary work.",
        looked.map((l) => ({ at: iso(l.createdAt), who: who(l.userId), what: l.summary, amount: null, href: null }))), info: true }
    ];

    return { from: dayString(from), to: dayString(to), workingHours: `${WORK_FROM_HOUR}:00 to ${WORK_TO_HOUR}:00`, sections, anyFound: sections.some((s) => s.count > 0 && !s.info) };
  }
}

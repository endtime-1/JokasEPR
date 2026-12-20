import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { AuditService } from "../audit/audit.service";
import { NO_BRANCH } from "../../common/business-scope";
import { PrismaService } from "../prisma/prisma.service";
import { BookLite, branchesOfBook, canEnter, effectiveBranches } from "./business-access";

export const BUSINESS_SETTING_KEY = "business.settings";
const CACHE_MS = 30_000;

type Snapshot = {
  at: number;
  enabled: boolean;
  apps: Record<string, string[]>;
  books: Array<BookLite & { branches: string[]; legalName: string | null; currency: string; tin: string | null }>;
  branchNames: Map<string, string>;
};

/**
 * The businesses of a company (the same records as the finance "companies"/books, so one setting drives both): which exist,
 * which a person may enter, and which branches each one covers. Separate businesses are switched on by the owner; until
 * then nothing changes for anybody.
 */
@Injectable()
export class BusinessesService {
  private cache = new Map<string, Snapshot>();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async snapshot(companyId: string): Promise<Snapshot> {
    const hit = this.cache.get(companyId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit;
    const [setting, books, branches] = await Promise.all([
      this.prisma.systemSetting.findFirst({ where: { companyId, key: BUSINESS_SETTING_KEY, deletedAt: null }, select: { value: true } }),
      this.prisma.finBook.findMany({ where: { companyId }, include: { branches: { select: { branchId: true } }, users: { select: { userId: true } } }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
      this.prisma.branch.findMany({ where: { companyId, deletedAt: null }, select: { id: true, name: true } }),
    ]);
    const lites: BookLite[] = books.map((b) => ({ id: b.id, name: b.name, isDefault: b.isDefault, branchIds: b.branches.map((x) => x.branchId), userIds: b.users.map((x) => x.userId) }));
    const profile = await this.prisma.finSettings.findMany({ where: { companyId: { in: books.map((b) => b.id) } }, select: { companyId: true, legalName: true, currency: true, tin: true } });
    const everyBranch = branches.map((b) => b.id);
    const snap: Snapshot = {
      at: Date.now(),
      enabled: !!(setting?.value as { enabled?: boolean } | null)?.enabled,
      apps: ((setting?.value as { apps?: Record<string, string[]> } | null)?.apps) ?? {},
      books: lites.map((l) => {
        const p = profile.find((x) => x.companyId === l.id);
        return { ...l, branches: branchesOfBook(l, lites, everyBranch), legalName: p?.legalName ?? null, currency: p?.currency ?? "GHS", tin: p?.tin ?? null };
      }),
      branchNames: new Map(branches.map((b) => [b.id, b.name]))
    };
    this.cache.set(companyId, snap);
    return snap;
  }

  invalidate(companyId: string) { this.cache.delete(companyId); }

  async isEnabled(companyId: string) { return (await this.snapshot(companyId)).enabled; }

  /** The businesses this person may enter, with what each covers. */
  async listFor(user: AuthenticatedUser) {
    const s = await this.snapshot(user.companyId);
    const who = { id: user.id, hasGlobalAccess: user.hasGlobalAccess, branchIds: user.branchIds ?? [] };
    const mine = s.books.filter((b) => canEnter(who, b, b.branches));
    return {
      enabled: s.enabled,
      canSeeAll: user.hasGlobalAccess,
      businesses: mine.map((b) => ({
        id: b.id, name: b.name, legalName: b.legalName, currency: b.currency, isDefault: b.isDefault,
        apps: s.apps[b.id] ?? null,
        branches: b.branches.map((id) => ({ id, name: s.branchNames.get(id) ?? id }))
      }))
    };
  }

  /**
   * What to limit a request to, or null for "no limit". Null when separate businesses are off and for an owner who has not
   * chosen one (or chose "all"). The choice only narrows: a missing, stale or not-allowed choice falls back to what the
   * person may enter, so a wrong choice can never lock anyone out or show them more than they were given.
   */
  async resolve(user: AuthenticatedUser, requested: string | undefined): Promise<{ id?: string; name?: string; branchIds: string[] } | null> {
    const s = await this.snapshot(user.companyId);
    if (!s.enabled) return null;
    const who = { id: user.id, hasGlobalAccess: user.hasGlobalAccess, branchIds: user.branchIds ?? [] };
    const book = requested && requested !== "all" ? s.books.find((b) => b.id === requested) : undefined;
    if (book && canEnter(who, book, book.branches)) return { id: book.id, name: book.name, branchIds: effectiveBranches(who, book, book.branches) };
    if (user.hasGlobalAccess) return null;
    const mine = s.books.filter((b) => canEnter(who, b, b.branches));
    if (!mine.length) return null;
    const branchIds = [...new Set(mine.flatMap((b) => effectiveBranches(who, b, b.branches)))].filter((id) => id !== NO_BRANCH);
    const only = mine.length === 1 ? mine[0] : undefined;
    return { id: only?.id, name: only?.name, branchIds: branchIds.length ? branchIds : [NO_BRANCH] };
  }

  async setEnabled(user: AuthenticatedUser, enabled: boolean, ctx: { ipAddress?: string; userAgent?: string }) {
    if (!user.hasGlobalAccess) throw new ForbiddenException("Only the owner can switch separate businesses on or off.");
    if (enabled && (await this.snapshot(user.companyId)).books.length < 2) throw new BadRequestException("Set up at least two businesses first (Finance > Settings > Companies), with their branches and people.");
    const existing = await this.prisma.systemSetting.findFirst({ where: { companyId: user.companyId, key: BUSINESS_SETTING_KEY, deletedAt: null } });
    const value = { ...((existing?.value as object | null) ?? {}), enabled };
    const row = existing
      ? await this.prisma.systemSetting.update({ where: { id: existing.id }, data: { value, updatedById: user.id } })
      : await this.prisma.systemSetting.create({ data: { companyId: user.companyId, key: BUSINESS_SETTING_KEY, value, description: "Separate businesses", createdById: user.id } });
    this.invalidate(user.companyId);
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "UPDATE", entityType: "SystemSetting", entityId: row.id, summary: enabled ? "Separate businesses switched on" : "Separate businesses switched off", metadata: { key: BUSINESS_SETTING_KEY } as never, ...ctx });
    return this.listFor(user);
  }

  /** Which apps a business shows in its launcher and menu (null = all of them). A choice for management, not fixed logic. */
  async setApps(user: AuthenticatedUser, businessId: string, apps: string[] | null, ctx: { ipAddress?: string; userAgent?: string }) {
    if (!user.hasGlobalAccess) throw new ForbiddenException("Only the owner can choose which apps each business shows.");
    const s = await this.snapshot(user.companyId);
    if (!s.books.some((b) => b.id === businessId)) throw new BadRequestException("That business does not exist.");
    const existing = await this.prisma.systemSetting.findFirst({ where: { companyId: user.companyId, key: BUSINESS_SETTING_KEY, deletedAt: null } });
    const current = (existing?.value as { enabled?: boolean; apps?: Record<string, string[]> } | null) ?? {};
    const next = { ...(current.apps ?? {}) };
    if (apps === null) delete next[businessId]; else next[businessId] = [...new Set(apps.filter((a) => /^\/[a-z0-9\-\/]*$/i.test(a)))];
    const value = { enabled: !!current.enabled, apps: next };
    const row = existing
      ? await this.prisma.systemSetting.update({ where: { id: existing.id }, data: { value, updatedById: user.id } })
      : await this.prisma.systemSetting.create({ data: { companyId: user.companyId, key: BUSINESS_SETTING_KEY, value, description: "Separate businesses", createdById: user.id } });
    this.invalidate(user.companyId);
    const name = s.books.find((b) => b.id === businessId)?.name ?? "";
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "UPDATE", entityType: "SystemSetting", entityId: row.id, summary: apps === null ? `${name} now shows every app` : `${name} now shows ${next[businessId].length} app(s)`, metadata: { key: BUSINESS_SETTING_KEY } as never, ...ctx });
    return this.listFor(user);
  }
}

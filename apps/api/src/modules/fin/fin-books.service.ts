import { randomUUID } from "crypto";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";

export type BookUser = { id: string; companyId: string; hasGlobalAccess: boolean };

/**
 * Separate sets of books under one company. Every finance record is stored under a BOOK id. The first book of a company
 * has the company's own id, so records made before books existed already belong to it.
 */
@Injectable()
export class FinBooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService
  ) {}

  /** Creates the default book the first time it is needed. */
  private async ensureDefault(companyId: string) {
    const found = await this.prisma.finBook.findUnique({ where: { id: companyId } });
    if (found) return found;
    const [company, settings] = await Promise.all([
      this.prisma.company.findUnique({ where: { id: companyId }, select: { name: true } }),
      this.prisma.finSettings.findUnique({ where: { companyId }, select: { businessName: true } })
    ]);
    const name = (settings?.businessName?.trim() || company?.name || "Main books").slice(0, 120);
    return this.prisma.finBook.upsert({ where: { id: companyId }, update: {}, create: { id: companyId, companyId, name, isDefault: true } });
  }

  /**
   * The books this person may open: owners see all; others see the ones they were given. The default book is open to every
   * finance user until the owner names people for it; from then on only they (and owners) may open it.
   */
  async listFor(user: BookUser) {
    await this.ensureDefault(user.companyId);
    const books = await this.prisma.finBook.findMany({
      where: { companyId: user.companyId, ...(user.hasGlobalAccess ? {} : { OR: [{ isDefault: true, users: { none: {} } }, { users: { some: { userId: user.id } } }] }) },
      include: { branches: { select: { branchId: true } }, users: { select: { userId: true } } },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }]
    });
    return books.map((b) => ({
      id: b.id,
      name: b.name,
      isDefault: b.isDefault,
      branchIds: b.branches.map((x) => x.branchId),
      userIds: user.hasGlobalAccess ? b.users.map((x) => x.userId) : []
    }));
  }

  /** The book id to work in. Refuses a book of another company, or one this person was not given. */
  async resolve(user: BookUser, requested: string | undefined): Promise<string> {
    const wanted = requested || user.companyId;
    // An owner in the default books, and companies with no books set up, need no look-up.
    if (user.hasGlobalAccess && wanted === user.companyId) return user.companyId;
    const books = await this.prisma.finBook.findMany({
      where: { companyId: user.companyId },
      select: { id: true, isDefault: true, name: true, users: { select: { userId: true } } },
      orderBy: { name: "asc" }
    });
    const allowed = (x: (typeof books)[number]) => user.hasGlobalAccess || x.users.some((u) => u.userId === user.id) || (x.isDefault && x.users.length === 0);
    if (wanted === user.companyId && books.length === 0) return user.companyId;
    const book = books.find((x) => x.id === wanted);
    if (book && allowed(book)) return book.id;
    // Nothing chosen on screen, and the default books are closed to this person: open the first company they do have.
    const first = requested ? undefined : books.find(allowed);
    if (first) return first.id;
    throw new ForbiddenException("You have not been given access to these books. Ask the owner to tick your name under Finance > Settings > Companies.");
  }

  /** Branches and staff to choose from when setting books up. */
  async options(user: BookUser) {
    this.ownerOnly(user);
    const [branches, users] = await Promise.all([
      this.prisma.branch.findMany({ where: { companyId: user.companyId, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.user.findMany({ where: { companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, email: true }, orderBy: { fullName: "asc" } })
    ]);
    return { branches, users };
  }

  async create(user: BookUser, name: string, meta: RequestMeta) {
    this.ownerOnly(user);
    await this.ensureDefault(user.companyId);
    const clean = await this.freeName(user.companyId, name);
    const id = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await tx.finBook.create({ data: { id, companyId: user.companyId, name: clean, createdById: user.id } });
      await tx.finSettings.create({ data: { companyId: id, businessName: clean.slice(0, 160) } });
      await this.audit.write({ companyId: id, userId: user.id, area: "settings", action: "CREATE", entityType: "FinBook", entityId: id, summary: `Created the books for ${clean}`, ...meta }, tx);
    });
    return this.listFor(user);
  }

  /** Renames a book and/or sets which branches and staff belong to it. A branch moves out of its old book. */
  async update(user: BookUser, bookId: string, dto: { name?: string; branchIds?: string[]; userIds?: string[] }, meta: RequestMeta) {
    this.ownerOnly(user);
    await this.ensureDefault(user.companyId);
    const book = await this.prisma.finBook.findFirst({ where: { id: bookId, companyId: user.companyId } });
    if (!book) throw new NotFoundException("Those books do not exist.");
    const name = dto.name !== undefined && dto.name.trim() !== book.name ? await this.freeName(user.companyId, dto.name) : undefined;
    const branchIds = dto.branchIds ? [...new Set(dto.branchIds)] : undefined;
    const userIds = dto.userIds ? [...new Set(dto.userIds)] : undefined;
    if (branchIds?.length) {
      const n = await this.prisma.branch.count({ where: { companyId: user.companyId, id: { in: branchIds } } });
      if (n !== branchIds.length) throw new BadRequestException("One of those branches does not exist.");
    }
    if (userIds?.length) {
      const n = await this.prisma.user.count({ where: { companyId: user.companyId, id: { in: userIds } } });
      if (n !== userIds.length) throw new BadRequestException("One of those people does not exist.");
    }
    await this.prisma.$transaction(async (tx) => {
      if (name) await tx.finBook.update({ where: { id: bookId }, data: { name } });
      if (branchIds) {
        await tx.finBookBranch.deleteMany({ where: { companyId: user.companyId, OR: [{ bookId }, { branchId: { in: branchIds } }] } });
        for (const branchId of branchIds) await tx.finBookBranch.create({ data: { companyId: user.companyId, bookId, branchId } });
      }
      if (userIds) {
        await tx.finBookUser.deleteMany({ where: { bookId } });
        for (const userId of userIds) await tx.finBookUser.create({ data: { bookId, userId } });
      }
      await this.audit.write({ companyId: bookId, userId: user.id, area: "settings", action: "UPDATE", entityType: "FinBook", entityId: bookId, summary: `Changed the books of ${name ?? book.name}`, after: { name: name ?? null, branchIds: branchIds ?? null, userIds: userIds ?? null }, ...meta }, tx);
    });
    return this.listFor(user);
  }

  private ownerOnly(user: BookUser) {
    if (!user.hasGlobalAccess) throw new ForbiddenException("Only the owner can set up companies' books.");
  }

  private async freeName(companyId: string, name: string) {
    const clean = name.trim().slice(0, 120);
    if (clean.length < 2) throw new BadRequestException("Give the company a name.");
    const dup = await this.prisma.finBook.findFirst({ where: { companyId, name: clean } });
    if (dup) throw new BadRequestException("There are already books with that name.");
    return clean;
  }
}

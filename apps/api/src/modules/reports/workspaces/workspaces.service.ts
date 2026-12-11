import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { AuditService } from "../../audit/audit.service";
import { PrismaService } from "../../prisma/prisma.service";
import { REPORT_MODULES } from "../books/modules";
import { importFile } from "./workspace.import";
import { unpack, writeWorkspace } from "./workspace.workbook";

const MAX_PER_PERSON = 100;
/** A file the person brought themselves, so no report's permission applies. */
const UPLOAD = "upload";
type Meta = { ipAddress?: string; userAgent?: string };

// A workspace belongs to one person. Nobody else can list, open or change it.
@Injectable()
export class WorkspacesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // It holds a report's figures, so opening it needs the same permission the report does, today.
  private allowed(user: AuthenticatedUser, module: string) {
    if (module === UPLOAD) return true;
    const found = REPORT_MODULES.find((m) => m.key === module);
    return Boolean(found && (user.hasGlobalAccess || user.permissions.includes(found.permission)));
  }

  private mine(user: AuthenticatedUser) {
    return { companyId: user.companyId, userId: user.id, deletedAt: null };
  }

  private async own(user: AuthenticatedUser, id: string) {
    const found = await this.prisma.reportWorkspace.findFirst({ where: { ...this.mine(user), id } });
    if (!found) throw new NotFoundException("That workspace was not found.");
    if (!this.allowed(user, found.module)) throw new ForbiddenException("You no longer have permission to view this report.");
    return found;
  }

  private record(user: AuthenticatedUser, action: "CREATE" | "DELETE" | "EXPORT", summary: string, meta: Meta, entityId?: string) {
    return this.audit.write({ companyId: user.companyId, actorUserId: user.id, action, entityType: "ReportWorkspace", entityId, summary, ipAddress: meta.ipAddress, userAgent: meta.userAgent });
  }

  async list(user: AuthenticatedUser) {
    const rows = await this.prisma.reportWorkspace.findMany({
      where: this.mine(user), orderBy: { updatedAt: "desc" }, take: MAX_PER_PERSON,
      select: { id: true, name: true, module: true, updatedAt: true },
    });
    return rows.filter((r) => this.allowed(user, r.module));
  }

  async get(user: AuthenticatedUser, id: string) {
    const { name, module, data, updatedAt } = await this.own(user, id);
    return { id, name, module, data, updatedAt };
  }

  async create(user: AuthenticatedUser, input: { module: string; name: string; data: string }, meta: Meta = {}) {
    if (!this.allowed(user, input.module)) throw new ForbiddenException("You do not have permission to view this report.");
    if ((await this.prisma.reportWorkspace.count({ where: this.mine(user) })) >= MAX_PER_PERSON) {
      throw new ForbiddenException(`You have ${MAX_PER_PERSON} saved workspaces. Delete one you no longer need first.`);
    }
    const created = await this.prisma.reportWorkspace.create({
      data: { companyId: user.companyId, userId: user.id, module: input.module, name: input.name.trim() || "Workspace", data: input.data },
      select: { id: true, name: true, module: true, updatedAt: true },
    });
    await this.record(user, "CREATE", `Saved the report workspace "${created.name}"`, meta, created.id);
    return created;
  }

  async upload(user: AuthenticatedUser, file: { buffer: Buffer; originalname: string }, meta: Meta = {}) {
    const { name, data } = await importFile(file.buffer, file.originalname);
    return this.create(user, { module: UPLOAD, name, data }, meta);
  }

  async update(user: AuthenticatedUser, id: string, input: { name?: string; data?: string }) {
    await this.own(user, id);
    return this.prisma.reportWorkspace.update({
      where: { id },
      data: { ...(input.name?.trim() ? { name: input.name.trim() } : {}), ...(input.data ? { data: input.data } : {}) },
      select: { id: true, name: true, module: true, updatedAt: true },
    });
  }

  async remove(user: AuthenticatedUser, id: string, meta: Meta = {}) {
    const found = await this.own(user, id);
    await this.prisma.reportWorkspace.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.record(user, "DELETE", `Deleted the report workspace "${found.name}"`, meta, id);
    return { id };
  }

  async excel(user: AuthenticatedUser, input: { name: string; data: string }, meta: Meta = {}) {
    const buffer = await writeWorkspace(unpack(input.data));
    await this.record(user, "EXPORT", `Downloaded the report workspace "${input.name}" as Excel`, meta);
    return { buffer, filename: `${input.name.trim() || "workspace"}.xlsx` };
  }
}

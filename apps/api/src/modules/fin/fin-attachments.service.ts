import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, FinDb, RequestMeta } from "./fin-audit.service";

export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_MAX_PER_ENTITY = 5;
export const ATTACHMENT_ENTITY_TYPES = ["BILL", "EXPENSE", "DEBIT_NOTE", "CLAIM"] as const;
export type AttachmentEntityType = (typeof ATTACHMENT_ENTITY_TYPES)[number];

/** What the file really is, from its first bytes (the name and the browser's claim can be anything). */
export function detectAttachmentType(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  return null;
}

/** Scans and photos of supplier invoices and receipts, kept in the database so a normal backup carries them. */
@Injectable()
export class FinAttachmentsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService) {}

  private async requireEntity(db: FinDb | PrismaService, companyId: string, type: string, id: string) {
    if (!(ATTACHMENT_ENTITY_TYPES as readonly string[]).includes(type)) throw new BadRequestException("Attachments can be added to bills, expenses, debit notes and staff claims.");
    const found =
      type === "BILL" ? await db.finBill.findFirst({ where: { id, companyId }, select: { id: true } })
      : type === "EXPENSE" ? await db.finExpense.findFirst({ where: { id, companyId }, select: { id: true } })
      : type === "CLAIM" ? await db.finExpenseClaim.findFirst({ where: { id, companyId }, select: { id: true } })
      : await db.finDebitNote.findFirst({ where: { id, companyId }, select: { id: true } });
    if (!found) throw new NotFoundException("That document does not exist.");
  }

  /**
   * A receipt is evidence for a claim, so only the person who entered the claim can add or remove one, and only while it can still
   * change. Once the claim is approved its receipts are frozen.
   */
  private async assertClaimEditable(db: FinDb | PrismaService, companyId: string, claimId: string, userId: string) {
    const c = await db.finExpenseClaim.findFirst({ where: { id: claimId, companyId }, select: { status: true, createdById: true, number: true } });
    if (!c) throw new NotFoundException("That claim does not exist.");
    if (c.createdById !== userId) throw new ForbiddenException("Only the person who entered a claim can add or remove its receipts.");
    if (!["DRAFT", "REJECTED", "SUBMITTED"].includes(c.status)) throw new ConflictException(`Claim ${c.number} has been approved, so its receipts can no longer change.`);
  }

  async list(companyId: string, type: string, entityId: string) {
    await this.requireEntity(this.prisma, companyId, type, entityId);
    const rows = await this.prisma.finAttachment.findMany({ where: { companyId, entityType: type, entityId }, select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true, uploadedById: true }, orderBy: { createdAt: "asc" } });
    return rows;
  }

  async add(companyId: string, userId: string, type: string, entityId: string, file: { originalname?: string; buffer?: Buffer; size?: number } | undefined, meta: RequestMeta) {
    if (!file || !file.buffer || file.buffer.length === 0) throw new BadRequestException("Choose a file to attach.");
    if (file.buffer.length > ATTACHMENT_MAX_BYTES) throw new BadRequestException("That file is larger than 5 MB. Take a smaller photo or scan.");
    const buf = Buffer.from(file.buffer);
    const kind = detectAttachmentType(buf);
    if (!kind) throw new BadRequestException("Only PDF, PNG and JPG files can be attached.");
    return this.prisma.$transaction(async (tx) => {
      await this.requireEntity(tx, companyId, type, entityId);
      if (type === "CLAIM") await this.assertClaimEditable(tx, companyId, entityId, userId);
      const count = await tx.finAttachment.count({ where: { companyId, entityType: type, entityId } });
      if (count >= ATTACHMENT_MAX_PER_ENTITY) throw new BadRequestException(`A document can have at most ${ATTACHMENT_MAX_PER_ENTITY} attachments.`);
      // Keep only a safe file name: no folders, no odd characters; the extension always matches the real type.
      const base = (file.originalname ?? "attachment").split(/[/\\]/).pop()!.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9 _.-]+/g, "_").trim().slice(0, 150) || "attachment";
      const created = await tx.finAttachment.create({ data: { companyId, entityType: type, entityId, fileName: `${base}.${kind.ext}`, mimeType: kind.mime, size: buf.length, data: buf, uploadedById: userId }, select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "ATTACH", entityType: type, entityId, summary: `Attached ${created.fileName} (${Math.ceil(created.size / 1024)} KB)`, ...meta }, tx);
      return created;
    });
  }

  async download(companyId: string, id: string) {
    const a = await this.prisma.finAttachment.findFirst({ where: { id, companyId } });
    if (!a) throw new NotFoundException("Attachment not found.");
    return { fileName: a.fileName, mimeType: a.mimeType, data: Buffer.from(a.data) };
  }

  async remove(companyId: string, userId: string, id: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.finAttachment.findFirst({ where: { id, companyId }, select: { id: true, fileName: true, entityType: true, entityId: true } });
      if (!a) throw new NotFoundException("Attachment not found.");
      if (a.entityType === "CLAIM") await this.assertClaimEditable(tx, companyId, a.entityId, userId);
      await tx.finAttachment.delete({ where: { id } });
      await this.audit.write({ companyId, userId, area: "purchases", action: "DETACH", entityType: a.entityType, entityId: a.entityId, summary: `Removed attachment ${a.fileName}`, ...meta }, tx);
      return { deleted: true };
    });
  }
}

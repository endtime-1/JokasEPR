import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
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

  /**
   * Every file kept with a bill, expense, debit note or staff claim, newest first, with what it is attached to. Searches the file name
   * and the document it belongs to (number, supplier or payee, claimant). The files themselves are not loaded here, only their details.
   */
  async documents(companyId: string, q: { type?: string; search?: string; page?: number | string }) {
    const take = 40;
    const page = Math.max(1, Math.floor(Number(q.page)) || 1);
    const type = q.type && (ATTACHMENT_ENTITY_TYPES as readonly string[]).includes(q.type.toUpperCase()) ? q.type.toUpperCase() : undefined;
    const search = q.search?.trim().slice(0, 80);
    const where: Prisma.FinAttachmentWhereInput = { companyId, ...(type ? { entityType: type } : {}) };
    if (search) {
      const like = { contains: search };
      const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
      const [bills, expenses, claims, notes] = await Promise.all([
        this.prisma.finBill.findMany({ where: { companyId, OR: [{ number: like }, { supplierRef: like }, { contact: { name: like } }] }, select: { id: true }, take: 300 }),
        this.prisma.finExpense.findMany({ where: { companyId, OR: [{ number: like }, { payeeName: like }, { description: like }] }, select: { id: true }, take: 300 }),
        this.prisma.finExpenseClaim.findMany({ where: { companyId, OR: [{ number: like }, { claimant: like }, { description: like }] }, select: { id: true }, take: 300 }),
        this.prisma.finDebitNote.findMany({ where: { companyId, OR: [{ number: like }, { reason: like }, { bill: { contact: { name: like } } }] }, select: { id: true }, take: 300 })
      ]);
      where.OR = [
        { fileName: like },
        { entityType: "BILL", entityId: { in: ids(bills) } },
        { entityType: "EXPENSE", entityId: { in: ids(expenses) } },
        { entityType: "CLAIM", entityId: { in: ids(claims) } },
        { entityType: "DEBIT_NOTE", entityId: { in: ids(notes) } }
      ];
    }
    const [rows, total, sum, counts] = await Promise.all([
      this.prisma.finAttachment.findMany({ where, select: { id: true, entityType: true, entityId: true, fileName: true, mimeType: true, size: true, uploadedById: true, createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take, skip: (page - 1) * take }),
      this.prisma.finAttachment.count({ where }),
      this.prisma.finAttachment.aggregate({ where, _sum: { size: true } }),
      this.prisma.finAttachment.groupBy({ by: ["entityType"], where: { companyId }, _count: { _all: true } })
    ]);

    const of = (t: string) => [...new Set(rows.filter((r) => r.entityType === t).map((r) => r.entityId))];
    const [bills, expenses, claims, notes, users] = await Promise.all([
      of("BILL").length ? this.prisma.finBill.findMany({ where: { companyId, id: { in: of("BILL") } }, select: { id: true, number: true, supplierRef: true, total: true, contact: { select: { name: true } } } }) : [],
      of("EXPENSE").length ? this.prisma.finExpense.findMany({ where: { companyId, id: { in: of("EXPENSE") } }, select: { id: true, number: true, payeeName: true, total: true } }) : [],
      of("CLAIM").length ? this.prisma.finExpenseClaim.findMany({ where: { companyId, id: { in: of("CLAIM") } }, select: { id: true, number: true, claimant: true, total: true } }) : [],
      of("DEBIT_NOTE").length ? this.prisma.finDebitNote.findMany({ where: { companyId, id: { in: of("DEBIT_NOTE") } }, select: { id: true, number: true, total: true, bill: { select: { contact: { select: { name: true } } } } } }) : [],
      // Who added it is a nicety: if the name cannot be looked up the file is still listed.
      (async () => {
        const wanted = [...new Set(rows.map((r) => r.uploadedById).filter((x): x is string => !!x))];
        if (wanted.length === 0) return [] as { id: string; fullName: string }[];
        try { return await this.prisma.user.findMany({ where: { id: { in: wanted }, companyId }, select: { id: true, fullName: true } }); } catch { return []; }
      })()
    ]);
    const label = new Map<string, { title: string; party: string | null; amount: string | null; href: string }>();
    for (const b of bills) label.set(`BILL:${b.id}`, { title: `Bill ${b.number ?? b.supplierRef ?? "(draft)"}`, party: b.contact.name, amount: b.total.toString(), href: `/fin/purchases/bills/${b.id}` });
    for (const e of expenses) label.set(`EXPENSE:${e.id}`, { title: `Expense ${e.number}`, party: e.payeeName, amount: e.total.toString(), href: "/fin/purchases/expenses" });
    for (const c of claims) label.set(`CLAIM:${c.id}`, { title: `Staff claim ${c.number}`, party: c.claimant, amount: c.total.toString(), href: "/fin/purchases/claims" });
    for (const n of notes) label.set(`DEBIT_NOTE:${n.id}`, { title: `Debit note ${n.number}`, party: n.bill?.contact?.name ?? null, amount: n.total.toString(), href: "/fin/purchases/debit-notes" });
    const who = new Map(users.map((u) => [u.id, u.fullName]));

    return {
      page,
      pages: Math.max(1, Math.ceil(total / take)),
      total,
      totalBytes: sum._sum.size ?? 0,
      counts: Object.fromEntries(counts.map((c) => [c.entityType, c._count._all])),
      rows: rows.map((r) => {
        const l = label.get(`${r.entityType}:${r.entityId}`);
        return { id: r.id, fileName: r.fileName, mimeType: r.mimeType, size: r.size, addedAt: r.createdAt, addedBy: r.uploadedById ? who.get(r.uploadedById) ?? null : null, type: r.entityType, title: l?.title ?? "A document that has been removed", party: l?.party ?? null, amount: l?.amount ?? null, href: l?.href ?? null };
      })
    };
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

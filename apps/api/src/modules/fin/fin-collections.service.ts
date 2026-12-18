import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { AddCollectionNoteDto } from "./dto/fin-collections.dto";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { baseCurrencyOf } from "./fin-currency.service";
import { openBalanceInBase } from "./fin-fx-math";
import { dayString, parseDay } from "./fin-ledger.service";
import { FinLinksService } from "./fin-links.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { FinSettingsService } from "./fin-settings.service";

const DAY_MS = 86_400_000;
export type FollowUpStatus = "BROKEN" | "NEW" | "CONTACTED" | "PROMISED";
const RANK: Record<FollowUpStatus, number> = { BROKEN: 0, NEW: 1, CONTACTED: 2, PROMISED: 3 };
const num = (p: number) => Number(pesewasToDecimal(p));

/**
 * The follow-up list: every customer with money overdue, in the order to chase them. A broken promise comes first, then customers
 * nobody has chased yet, then those already contacted, and customers with a promise still to come last. Within each group the
 * bigger and older the debt, the higher it sits.
 */
@Injectable()
export class FinCollectionsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService, private readonly links: FinLinksService, private readonly settings: FinSettingsService) {}

  async list(companyId: string) {
    const today = parseDay(new Date());
    const base = await baseCurrencyOf(this.prisma, companyId);
    const biz = await this.settings.get(companyId);
    const invoices = await this.prisma.finInvoice.findMany({
      where: { companyId, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] }, dueDate: { lt: today } },
      orderBy: { dueDate: "asc" },
      take: 2000,
      select: { id: true, number: true, contactId: true, dueDate: true, currency: true, total: true, baseTotal: true, balanceDue: true, linkEnabled: true, linkVersion: true, contact: { select: { id: true, name: true, phone: true, email: true, portalEnabled: true, portalVersion: true } } }
    });
    const ids = invoices.map((i) => i.id);
    const contactIds = [...new Set(invoices.map((i) => i.contactId))];
    const [notes, reminders] = await Promise.all([
      contactIds.length ? this.prisma.finCollectionNote.findMany({ where: { companyId, contactId: { in: contactIds } }, orderBy: { createdAt: "desc" } }) : [],
      ids.length ? this.prisma.finReminderLog.findMany({ where: { invoiceId: { in: ids }, status: "SENT" }, select: { invoiceId: true, createdAt: true } }) : []
    ]);

    const rows = contactIds.map((cid) => {
      const mine = invoices.filter((i) => i.contactId === cid);
      const c = mine[0].contact;
      const owed = mine.reduce((n, i) => n + openBalanceInBase({ total: decimalToPesewas(i.total), baseTotal: decimalToPesewas(i.baseTotal), balanceDue: decimalToPesewas(i.balanceDue) }), 0);
      const daysLate = (d: Date) => Math.round((today.getTime() - d.getTime()) / DAY_MS);
      const oldest = Math.max(...mine.map((i) => daysLate(i.dueDate)));
      const myNotes = notes.filter((n) => n.contactId === cid);
      const last = myNotes[0] ?? null;
      const promise = myNotes.find((n) => n.kind === "PROMISE" && n.promiseDate) ?? null;
      const status: FollowUpStatus = promise && promise.promiseDate!.getTime() < today.getTime() ? "BROKEN" : promise ? "PROMISED" : myNotes.length === 0 ? "NEW" : "CONTACTED";
      const lastReminder = reminders.filter((r) => mine.some((i) => i.id === r.invoiceId)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;

      // The message the customer would get: their own portal page if it is on, otherwise the oldest invoice's own page.
      const first = mine[0];
      const link = c.portalEnabled ? this.links.portalLink(c.id, c.portalVersion) : first.linkEnabled ? this.links.invoiceLink(first.id, first.linkVersion) : null;
      const amount = `${base} ${num(owed).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const count = mine.length === 1 ? "1 invoice is" : `${mine.length} invoices are`;
      const message = `Hello ${c.name}, this is ${biz.businessName || "us"}. ${count} past due, ${amount} in all. ${link ? `You can see them and pay here: ${link}. ` : ""}If you have already paid, please ignore this message. Thank you.`;

      return {
        contactId: cid, name: c.name, phone: c.phone, email: c.email, status,
        overdue: num(owed), invoiceCount: mine.length, oldestDaysLate: oldest,
        lastNote: last ? { kind: last.kind, note: last.note, at: last.createdAt, promiseDate: last.promiseDate ? dayString(last.promiseDate) : null } : null,
        promiseDate: promise?.promiseDate ? dayString(promise.promiseDate) : null,
        lastReminderAt: lastReminder?.createdAt ?? null,
        message,
        whatsappUrl: c.phone ? this.links.whatsappUrl(c.phone, message) : null,
        invoices: mine.map((i) => ({ id: i.id, number: i.number, dueDate: dayString(i.dueDate), daysLate: daysLate(i.dueDate), currency: i.currency, balanceDue: pesewasToDecimal(decimalToPesewas(i.balanceDue)) })),
        score: num(owed) * (1 + oldest / 30)
      };
    });

    rows.sort((a, b) => RANK[a.status] - RANK[b.status] || b.score - a.score);
    const count = (s: FollowUpStatus) => rows.filter((r) => r.status === s).length;
    return {
      currency: base,
      totals: { overdue: Math.round(rows.reduce((n, r) => n + r.overdue, 0) * 100) / 100, customers: rows.length, broken: count("BROKEN"), new: count("NEW"), contacted: count("CONTACTED"), promised: count("PROMISED") },
      rows: rows.map(({ score: _score, ...r }) => r)
    };
  }

  async history(companyId: string, contactId: string) {
    await this.contact(companyId, contactId);
    const rows = await this.prisma.finCollectionNote.findMany({ where: { companyId, contactId }, orderBy: { createdAt: "desc" }, take: 50 });
    return rows.map((n) => ({ id: n.id, kind: n.kind, note: n.note, promiseDate: n.promiseDate ? dayString(n.promiseDate) : null, createdAt: n.createdAt, createdById: n.createdById }));
  }

  async add(companyId: string, userId: string, contactId: string, dto: AddCollectionNoteDto, meta: RequestMeta) {
    const c = await this.contact(companyId, contactId);
    let promiseDate: Date | null = null;
    if (dto.kind === "PROMISE") {
      if (!dto.promiseDate) throw new BadRequestException("Say the date the customer promised to pay by.");
      promiseDate = parseDay(dto.promiseDate);
      if (promiseDate.getTime() < parseDay(new Date()).getTime()) throw new BadRequestException("A promise date cannot be in the past.");
    }
    const row = await this.prisma.finCollectionNote.create({ data: { companyId, contactId, kind: dto.kind, note: dto.note.trim(), promiseDate, createdById: userId } });
    await this.audit.write({ companyId, userId, area: "sales", action: "FOLLOW_UP", entityType: "FinContact", entityId: contactId, summary: `${dto.kind === "PROMISE" ? `Promise to pay by ${dto.promiseDate}` : dto.kind === "CALL" ? "Called" : dto.kind === "MESSAGE" ? "Sent a message to" : "Noted on"} ${c.name}: ${dto.note.trim()}`.slice(0, 480), ...meta });
    return { id: row.id };
  }

  private async contact(companyId: string, contactId: string) {
    const c = await this.prisma.finContact.findFirst({ where: { id: contactId, companyId, isCustomer: true }, select: { id: true, name: true } });
    if (!c) throw new NotFoundException("Customer not found.");
    return c;
  }
}

import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { EmailService } from "../notifications/email.service";
import { SmsService } from "../notifications/sms.service";
import { WhatsAppService } from "../notifications/whatsapp.service";
import { PrismaService } from "../prisma/prisma.service";
import { Channel, DEFAULT_TEMPLATES, fillTemplate, normalizePhone, textToHtml, validEmail } from "./comms-render";
import { LogQueryDto, SaveCampaignDto, SaveTemplateDto, SendMessageDto } from "./dto/comms.dto";

const CAMPAIGN_LIMIT = 2000;

export interface Recipient {
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  owing: number;
}

@Injectable()
export class CommsService {
  private readonly logger = new Logger(CommsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly sms: SmsService,
    private readonly whatsapp: WhatsAppService
  ) {}

  channelStatus() {
    return { EMAIL: this.email.isConfigured, SMS: this.sms.isConfigured, WHATSAPP: this.whatsapp.isConfigured };
  }

  /** The name mail goes out under: the business the person is working in, else the company. */
  private async senderName(user: AuthenticatedUser): Promise<string> {
    return (user as { businessName?: string }).businessName || (await this.companyName(user.companyId));
  }

  private async companyName(companyId: string): Promise<string> {
    const c = await this.prisma.company.findUnique({ where: { id: companyId }, select: { name: true } });
    return c?.name ?? "";
  }

  /** Validate the address for the channel; returns the cleaned address or throws. */
  private cleanAddress(channel: string, to: string): string {
    if (channel === "EMAIL") {
      const a = to.trim();
      if (!validEmail(a)) throw new BadRequestException(`"${to}" is not a valid email address.`);
      return a;
    }
    const p = normalizePhone(to);
    if (!p) throw new BadRequestException(`"${to}" is not a valid phone number.`);
    return p;
  }

  /** Send one message through the right channel and record it in the history. Never throws on provider failure. */
  async deliver(
    companyId: string,
    msg: {
      channel: string; to: string; toName?: string | null; subject?: string | null; body: string;
      templateKey?: string | null; entityType?: string | null; entityId?: string | null;
      customerId?: string | null; campaignId?: string | null; sentById?: string | null;
      attachment?: { filename: string; content: Buffer } | null; companyName?: string;
    }
  ) {
    const address = this.cleanAddress(msg.channel, msg.to);
    let ok = false;
    let error: string | null = null;
    try {
      if (msg.channel === "EMAIL") {
        if (!this.email.isConfigured) error = "Email is not set up on the server yet.";
        else {
          const html = textToHtml(msg.body, msg.companyName);
          const subject = msg.subject || "Message";
          ok = msg.attachment
            ? await this.email.sendWithAttachment(address, subject, html, msg.attachment)
            : await this.email.send(address, subject, html);
          if (!ok) error = "The mail server refused the message.";
        }
      } else if (msg.channel === "SMS") {
        if (!this.sms.isConfigured) error = "SMS is not set up on the server yet.";
        else {
          ok = await this.sms.send("+" + address, msg.body);
          if (!ok) error = "The SMS provider refused the message.";
        }
      } else {
        if (!this.whatsapp.isConfigured) error = "WhatsApp is not set up on the server yet.";
        else {
          ok = await this.whatsapp.send(address, msg.body);
          if (!ok) error = "WhatsApp refused the message.";
        }
      }
    } catch (e) {
      error = (e as Error).message.slice(0, 280);
    }
    return this.prisma.messageLog.create({
      data: {
        companyId, channel: msg.channel, toName: msg.toName ?? null, toAddress: address,
        subject: msg.channel === "EMAIL" ? (msg.subject ?? null) : null, body: msg.body,
        status: ok ? "SENT" : "FAILED", error, templateKey: msg.templateKey ?? null,
        entityType: msg.entityType ?? null, entityId: msg.entityId ?? null, customerId: msg.customerId ?? null,
        campaignId: msg.campaignId ?? null, attachmentName: msg.attachment?.filename ?? null,
        sentById: msg.sentById ?? null, sentAt: ok ? new Date() : null
      }
    });
  }

  async send(user: AuthenticatedUser, dto: SendMessageDto) {
    if (dto.channel === "EMAIL" && !dto.subject?.trim()) throw new BadRequestException("Add a subject for the email.");
    const company = await this.senderName(user);
    let vars: Record<string, string> = { company, name: dto.toName ?? "" };
    if (dto.customerId) {
      const c = await this.prisma.customer.findFirst({ where: { id: dto.customerId, companyId: user.companyId }, select: { name: true } });
      if (c) vars = { ...vars, name: c.name };
    }
    return this.deliver(user.companyId, {
      ...dto, body: fillTemplate(dto.body, vars), subject: dto.subject ? fillTemplate(dto.subject, vars) : null,
      sentById: user.id, companyName: company
    });
  }

  // ── Templates ──

  async listTemplates(user: AuthenticatedUser) {
    const count = await this.prisma.messageTemplate.count({ where: { companyId: user.companyId } });
    if (count === 0) {
      await this.prisma.messageTemplate.createMany({
        data: DEFAULT_TEMPLATES.map((t) => ({ companyId: user.companyId, key: t.key, name: t.name, channel: t.channel, subject: t.subject ?? null, body: t.body, createdById: user.id })),
        skipDuplicates: true
      });
    }
    return this.prisma.messageTemplate.findMany({ where: { companyId: user.companyId }, orderBy: [{ name: "asc" }, { channel: "asc" }] });
  }

  async saveTemplate(user: AuthenticatedUser, dto: SaveTemplateDto) {
    if (dto.channel === "EMAIL" && !dto.subject?.trim()) throw new BadRequestException("An email template needs a subject.");
    const key = dto.key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
    return this.prisma.messageTemplate.upsert({
      where: { companyId_key_channel: { companyId: user.companyId, key, channel: dto.channel } },
      create: { companyId: user.companyId, key, name: dto.name, channel: dto.channel, subject: dto.subject ?? null, body: dto.body, createdById: user.id },
      update: { name: dto.name, subject: dto.subject ?? null, body: dto.body, active: true }
    });
  }

  async deleteTemplate(user: AuthenticatedUser, id: string) {
    const t = await this.prisma.messageTemplate.findFirst({ where: { id, companyId: user.companyId } });
    if (!t) throw new NotFoundException("Template not found.");
    await this.prisma.messageTemplate.delete({ where: { id } });
    return { ok: true };
  }

  // ── History ──

  async log(user: AuthenticatedUser, q: LogQueryDto) {
    return this.prisma.messageLog.findMany({
      where: {
        companyId: user.companyId,
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.entityType ? { entityType: q.entityType } : {}),
        ...(q.entityId ? { entityId: q.entityId } : {}),
        ...(q.campaignId ? { campaignId: q.campaignId } : {}),
        ...(q.status ? { status: q.status } : {})
      },
      orderBy: { createdAt: "desc" },
      take: 300
    });
  }

  // ── Campaigns ──

  async resolveAudience(companyId: string, audience: string, groupId?: string | null): Promise<Recipient[]> {
    const customers = await this.prisma.customer.findMany({
      where: { companyId, deletedAt: null, status: "ACTIVE", ...(audience === "GROUP" && groupId ? { customerGroupId: groupId } : {}) },
      select: { id: true, name: true, email: true, phone: true },
      take: CAMPAIGN_LIMIT + 1
    });
    const owing = new Map<string, number>();
    const inv = await this.prisma.invoice.groupBy({
      by: ["customerId"],
      where: { companyId, status: { in: ["ISSUED", "PARTIALLY_PAID", "OVERDUE"] }, balanceDue: { gt: 0 } },
      _sum: { balanceDue: true }
    });
    for (const r of inv) owing.set(r.customerId, Number(r._sum.balanceDue ?? 0));
    let rows: Recipient[] = customers.map((c) => ({ customerId: c.id, name: c.name, email: c.email, phone: c.phone, owing: owing.get(c.id) ?? 0 }));
    if (audience === "DEBTORS") rows = rows.filter((r) => r.owing > 0);
    return rows;
  }

  /** Can this customer be reached on the channel? */
  reachable(channel: string, r: Recipient): string | null {
    if (channel === "EMAIL") return r.email && validEmail(r.email.trim()) ? r.email.trim() : null;
    return r.phone ? normalizePhone(r.phone) : null;
  }

  async previewAudience(user: AuthenticatedUser, channel: string, audience: string, groupId?: string) {
    const all = await this.resolveAudience(user.companyId, audience, groupId);
    const reach = all.filter((r) => this.reachable(channel, r));
    return { total: all.length, reachable: reach.length, withoutContact: all.length - reach.length, overLimit: all.length > CAMPAIGN_LIMIT };
  }

  async listCampaigns(user: AuthenticatedUser) {
    return this.prisma.messageCampaign.findMany({ where: { companyId: user.companyId }, orderBy: { createdAt: "desc" }, take: 100 });
  }

  async createCampaign(user: AuthenticatedUser, dto: SaveCampaignDto) {
    if (dto.channel === "EMAIL" && !dto.subject?.trim()) throw new BadRequestException("Add a subject for the email.");
    if (dto.audience === "GROUP" && !dto.groupId) throw new BadRequestException("Pick a customer group.");
    return this.prisma.messageCampaign.create({
      data: { companyId: user.companyId, name: dto.name, channel: dto.channel, subject: dto.subject ?? null, body: dto.body, audience: dto.audience, groupId: dto.groupId ?? null, createdById: user.id }
    });
  }

  /** Start sending. Returns at once; the loop continues in the background and updates the counts. */
  async sendCampaign(user: AuthenticatedUser, id: string) {
    const camp = await this.prisma.messageCampaign.findFirst({ where: { id, companyId: user.companyId } });
    if (!camp) throw new NotFoundException("Campaign not found.");
    if (camp.status !== "DRAFT") throw new BadRequestException("This campaign was already sent.");
    if (!this.channelStatus()[camp.channel as Channel]) throw new BadRequestException(`${camp.channel} is not set up on the server yet, so nothing can be sent.`);
    const all = await this.resolveAudience(user.companyId, camp.audience, camp.groupId);
    if (all.length > CAMPAIGN_LIMIT) throw new BadRequestException(`This audience has more than ${CAMPAIGN_LIMIT} customers. Narrow it to a group.`);
    const targets = all.map((r) => ({ r, to: this.reachable(camp.channel, r) })).filter((x): x is { r: Recipient; to: string } => !!x.to);
    if (!targets.length) throw new BadRequestException("None of these customers has a usable contact for this channel.");
    // claim the campaign so a double click cannot send twice
    const claimed = await this.prisma.messageCampaign.updateMany({ where: { id, status: "DRAFT" }, data: { status: "SENDING", totalCount: targets.length } });
    if (claimed.count !== 1) throw new BadRequestException("This campaign was already sent.");
    void this.runCampaign(user.companyId, user.id, camp, targets, await this.senderName(user));
    return { started: true, total: targets.length };
  }

  private async runCampaign(companyId: string, userId: string, camp: { id: string; channel: string; subject: string | null; body: string }, targets: Array<{ r: Recipient; to: string }>, company: string) {
    let sent = 0;
    let failed = 0;
    try {
      for (const { r, to } of targets) {
        const vars = { company, name: r.name, amount: r.owing > 0 ? r.owing.toFixed(2) : "" };
        const row = await this.deliver(companyId, {
          channel: camp.channel, to, toName: r.name, subject: camp.subject ? fillTemplate(camp.subject, vars) : null,
          body: fillTemplate(camp.body, vars), customerId: r.customerId, campaignId: camp.id, sentById: userId, companyName: company
        });
        if (row.status === "SENT") sent++; else failed++;
        if ((sent + failed) % 20 === 0) await this.prisma.messageCampaign.update({ where: { id: camp.id }, data: { sentCount: sent, failedCount: failed } });
      }
    } catch (e) {
      this.logger.error(`Campaign ${camp.id} stopped: ${(e as Error).message}`);
    } finally {
      await this.prisma.messageCampaign.update({ where: { id: camp.id }, data: { status: "SENT", sentCount: sent, failedCount: failed, sentAt: new Date() } });
    }
  }
}

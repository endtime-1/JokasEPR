import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { FinLinksService } from "./fin-links.service";
import { dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";
import { FinSettingsService } from "./fin-settings.service";

const DAY_MS = 86_400_000;

/**
 * The customer portal: one private link per customer that always shows where they stand today (what they still owe, invoice by
 * invoice, with each invoice's own pay-now page, and what they have paid recently). It is the same kind of link as an invoice
 * link: unguessable, nothing secret stored, and the business can switch it off or replace it at any time.
 */
@Injectable()
export class FinPortalService {
  constructor(private readonly prisma: PrismaService, private readonly audit: FinAuditService, private readonly links: FinLinksService, private readonly settings: FinSettingsService) {}

  private async customer(companyId: string, contactId: string) {
    const c = await this.prisma.finContact.findFirst({ where: { id: contactId, companyId }, select: { id: true, name: true, isCustomer: true, portalEnabled: true, portalVersion: true } });
    if (!c) throw new NotFoundException("Customer not found.");
    return c;
  }

  /** What the staff screen shows: whether the link is on, and the link itself while it is. */
  async status(companyId: string, contactId: string) {
    const c = await this.customer(companyId, contactId);
    return { enabled: c.portalEnabled, link: c.portalEnabled ? this.links.portalLink(c.id, c.portalVersion) : null };
  }

  async setEnabled(companyId: string, userId: string, contactId: string, enabled: boolean, meta: RequestMeta) {
    const c = await this.customer(companyId, contactId);
    if (!c.isCustomer) throw new NotFoundException("Only customers have a portal.");
    await this.prisma.finContact.update({ where: { id: contactId }, data: { portalEnabled: enabled } });
    await this.audit.write({ companyId, userId, area: "sales", action: enabled ? "PORTAL_ON" : "PORTAL_OFF", entityType: "FinContact", entityId: contactId, summary: `Customer portal ${enabled ? "switched on" : "switched off"} for ${c.name}`, ...meta });
    return this.status(companyId, contactId);
  }

  /** A new link: the old one stops working at once. Also switches the portal on. */
  async replaceLink(companyId: string, userId: string, contactId: string, meta: RequestMeta) {
    const c = await this.customer(companyId, contactId);
    if (!c.isCustomer) throw new NotFoundException("Only customers have a portal.");
    await this.prisma.finContact.update({ where: { id: contactId }, data: { portalEnabled: true, portalVersion: { increment: 1 } } });
    await this.audit.write({ companyId, userId, area: "sales", action: "PORTAL_NEW_LINK", entityType: "FinContact", entityId: contactId, summary: `New customer portal link made for ${c.name}; the old link no longer works`, ...meta });
    return this.status(companyId, contactId);
  }

  /** The public page. Anything wrong with the token, the customer or the switch looks the same: "not found". */
  async view(token: string) {
    const parsed = this.links.parsePortalToken(token);
    if (!parsed) throw new NotFoundException("This link is not valid.");
    const c = await this.prisma.finContact.findFirst({ where: { id: parsed.contactId }, select: { id: true, companyId: true, name: true, isCustomer: true, isActive: true, portalEnabled: true, portalVersion: true } });
    if (!c || !c.isCustomer || !c.isActive || !c.portalEnabled || !this.links.verifyPortal(parsed, c.portalVersion)) throw new NotFoundException("This link is not valid.");

    const today = parseDay(new Date());
    const [s, invoices, receipts] = await Promise.all([
      this.settings.get(c.companyId),
      this.prisma.finInvoice.findMany({
        where: { companyId: c.companyId, contactId: c.id, status: "SENT", paymentStatus: { in: ["UNPAID", "PARTIAL"] } },
        orderBy: [{ dueDate: "asc" }, { issueDate: "asc" }],
        take: 100,
        select: { id: true, number: true, issueDate: true, dueDate: true, currency: true, total: true, balanceDue: true, linkEnabled: true, linkVersion: true }
      }),
      this.prisma.finReceipt.findMany({ where: { companyId: c.companyId, contactId: c.id, status: "POSTED" }, orderBy: [{ receiptDate: "desc" }, { createdAt: "desc" }], take: 10, select: { number: true, receiptDate: true, amount: true, currency: true } })
    ]);

    const owing = new Map<string, { outstanding: number; overdue: number }>();
    const open = invoices.map((i) => {
      const bal = decimalToPesewas(i.balanceDue);
      const late = i.dueDate.getTime() < today.getTime();
      const o = owing.get(i.currency) ?? { outstanding: 0, overdue: 0 };
      o.outstanding += bal;
      if (late) o.overdue += bal;
      owing.set(i.currency, o);
      return {
        number: i.number, issueDate: dayString(i.issueDate), dueDate: dayString(i.dueDate), currency: i.currency, total: pesewasToDecimal(decimalToPesewas(i.total)), balanceDue: pesewasToDecimal(bal),
        daysOverdue: late ? Math.round((today.getTime() - i.dueDate.getTime()) / DAY_MS) : 0,
        // The invoice's own page (with its pay-now button) is offered only while that invoice's link is switched on.
        invoiceToken: i.linkEnabled ? this.links.invoiceToken(i.id, i.linkVersion) : null
      };
    });
    const from = dayString(new Date(today.getTime() - 90 * DAY_MS));
    return {
      business: { businessName: s.businessName || "Your supplier", tin: s.tin, addressLine1: s.addressLine1, addressLine2: s.addressLine2, city: s.city, region: s.region, country: s.country, phone: s.phone, email: s.email, logoDataUrl: s.logoDataUrl, currency: s.currency },
      customer: { name: c.name },
      owing: [...owing.entries()].map(([currency, v]) => ({ currency, outstanding: pesewasToDecimal(v.outstanding), overdue: pesewasToDecimal(v.overdue) })),
      invoices: open,
      moreInvoices: invoices.length === 100,
      recentPayments: receipts.map((r) => ({ number: r.number, date: dayString(r.receiptDate), amount: pesewasToDecimal(decimalToPesewas(r.amount)), currency: r.currency })),
      // A 90-day statement as a PDF, built when it is opened.
      statementToken: this.links.statementToken(c.id, from, dayString(today))
    };
  }
}

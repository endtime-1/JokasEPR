import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { renderLetterheadDocument } from "../../common/pdf-document";
import { CommsService } from "../comms/comms.service";
import { PrismaService } from "../prisma/prisma.service";
import { SalesService } from "../sales/sales.service";

export const DOC_TYPES = ["purchase-order", "egg-sale", "batch-sheet", "invoice", "quote", "receipt", "delivery-note"] as const;
export type DocType = (typeof DOC_TYPES)[number];

const PERMS: Record<DocType, { read: string; manage: string }> = {
  "purchase-order": { read: "procurement.read", manage: "procurement.manage" },
  "egg-sale": { read: "egg-sales.read", manage: "egg-sales.manage" },
  "batch-sheet": { read: "feed.read", manage: "feed.manage" },
  invoice: { read: "sales.read", manage: "sales.manage" },
  quote: { read: "sales.read", manage: "sales.manage" },
  receipt: { read: "sales.read", manage: "sales.manage" },
  "delivery-note": { read: "sales.read", manage: "sales.manage" }
};

const LABEL: Record<DocType, string> = {
  "purchase-order": "Purchase order", "egg-sale": "Egg sale receipt", "batch-sheet": "Production batch sheet",
  invoice: "Invoice", quote: "Proforma invoice", receipt: "Receipt", "delivery-note": "Delivery note"
};

export type BuiltDoc = {
  buffer: Buffer; filename: string; label: string; number: string;
  to: string | null; toName: string | null; customerId: string | null; entityType: string;
};

const day = (d: Date | string) => new Date(d).toLocaleDateString("en-GH", { day: "2-digit", month: "short", year: "numeric" });
const num = (n: unknown, dp = 2) => Number(n ?? 0).toLocaleString("en-GH", { minimumFractionDigits: dp, maximumFractionDigits: dp });

@Injectable()
export class DocumentsService {
  constructor(private readonly prisma: PrismaService, private readonly sales: SalesService, private readonly comms: CommsService) {}

  isType(t: string): t is DocType { return (DOC_TYPES as readonly string[]).includes(t); }

  private need(user: AuthenticatedUser, type: DocType, level: "read" | "manage") {
    if (!user.permissions?.includes(PERMS[type][level])) throw new ForbiddenException("You do not have access to this document.");
  }

  private async currency(companyId: string): Promise<string> {
    const s = await this.prisma.finSettings.findFirst({ where: { companyId }, select: { currency: true } }).catch(() => null);
    return s?.currency && /^[A-Za-z]{3}$/.test(s.currency) ? s.currency.toUpperCase() : "GHS";
  }

  async build(user: AuthenticatedUser, type: DocType, id: string): Promise<BuiltDoc> {
    this.need(user, type, "read");
    switch (type) {
      case "purchase-order": return this.purchaseOrder(user, id);
      case "egg-sale": return this.eggSale(user, id);
      case "batch-sheet": return this.batchSheet(user, id);
      default: return this.salesDoc(user, type, id);
    }
  }

  private async salesDoc(user: AuthenticatedUser, type: DocType, id: string): Promise<BuiltDoc> {
    const co = user.companyId;
    let r: { buffer: Buffer; filename: string };
    let customer: { id: string; name: string; email: string | null } | null = null;
    let number = "";
    if (type === "invoice") {
      r = await this.sales.invoicePdf(user, id);
      const x = await this.prisma.invoice.findFirst({ where: { id, companyId: co }, select: { invoiceNumber: true, customer: { select: { id: true, name: true, email: true } } } });
      customer = x?.customer ?? null; number = x?.invoiceNumber ?? "";
    } else if (type === "quote") {
      r = await this.sales.quotePdf(user, id);
      const x = await this.prisma.salesQuote.findFirst({ where: { id, companyId: co }, select: { quoteNumber: true, customer: { select: { id: true, name: true, email: true } } } });
      customer = x?.customer ?? null; number = x?.quoteNumber ?? "";
    } else if (type === "receipt") {
      r = await this.sales.receiptPdf(user, id);
      const x = await this.prisma.receipt.findFirst({ where: { id, companyId: co }, select: { receiptNumber: true, customer: { select: { id: true, name: true, email: true } } } });
      customer = x?.customer ?? null; number = x?.receiptNumber ?? "";
    } else {
      r = await this.sales.deliveryNotePdf(user, id);
      const x = await this.prisma.deliveryNote.findFirst({ where: { id, companyId: co }, select: { deliveryNumber: true, salesOrder: { select: { customer: { select: { id: true, name: true, email: true } } } } } });
      customer = x?.salesOrder?.customer ?? null; number = x?.deliveryNumber ?? "";
    }
    return { ...r, label: LABEL[type], number, to: customer?.email ?? null, toName: customer?.name ?? null, customerId: customer?.id ?? null, entityType: type };
  }

  private async purchaseOrder(user: AuthenticatedUser, id: string): Promise<BuiltDoc> {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { supplier: true, items: { orderBy: { sequence: "asc" } } } });
    if (!po) throw new NotFoundException("Purchase order was not found.");
    const cur = po.currency || (await this.currency(user.companyId));
    const m = (n: unknown) => `${cur} ${num(n)}`;
    const buffer = await renderLetterheadDocument({
      title: "PURCHASE ORDER",
      number: po.reference,
      status: { text: po.status.replace(/_/g, " "), tone: po.status === "CANCELLED" ? "bad" : po.status === "DRAFT" || po.status === "PENDING_APPROVAL" ? "warn" : "good" },
      meta: [
        { label: "Order date", value: day(po.orderDate) },
        ...(po.expectedDelivery ? [{ label: "Delivery by", value: day(po.expectedDelivery) }] : []),
        ...(po.paymentTermsDays ? [{ label: "Payment terms", value: `${po.paymentTermsDays} days` }] : [])
      ],
      parties: [{ label: "Supplier", name: po.supplier.name, lines: [po.supplier.contactPerson, po.supplier.address, po.supplier.phone, po.supplier.email] }, ...(po.deliveryAddress ? [{ label: "Deliver to", name: po.deliveryAddress }] : [])],
      table: {
        columns: [{ title: "#", weight: 5 }, { title: "Item", weight: 43 }, { title: "Qty", weight: 12, align: "right" }, { title: "Unit", weight: 8 }, { title: "Unit cost", weight: 15, align: "right" }, { title: "Total", weight: 17, align: "right" }],
        rows: po.items.map((it, i) => [String(i + 1), it.productName + (it.description ? ` - ${it.description}` : ""), num(it.quantity, 2), it.uomCode ?? "", num(it.unitCost), num(it.lineTotal)])
      },
      totals: [
        { label: "Subtotal", value: m(po.subtotal) },
        ...(Number(po.taxAmount) ? [{ label: "Tax", value: m(po.taxAmount) }] : []),
        { label: "Total", value: m(po.totalAmount), highlight: true }
      ],
      notes: po.notes ? { title: "Notes", text: po.notes } : null,
      signatures: ["Authorised by", "Supplier acknowledgement"],
      watermark: po.status === "CANCELLED" ? "CANCELLED" : po.status === "DRAFT" || po.status === "PENDING_APPROVAL" ? "DRAFT" : null
    });
    return { buffer, filename: `purchase-order-${po.reference}.pdf`, label: LABEL["purchase-order"], number: po.reference, to: po.supplier.email, toName: po.supplier.name, customerId: null, entityType: "purchase-order" };
  }

  private async eggSale(user: AuthenticatedUser, id: string): Promise<BuiltDoc> {
    const s = await this.prisma.eggSale.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!s) throw new NotFoundException("Egg sale was not found.");
    const cur = await this.currency(user.companyId);
    const buffer = await renderLetterheadDocument({
      title: "EGG SALE RECEIPT",
      number: s.saleNumber,
      meta: [{ label: "Date", value: day(s.saleDate) }],
      parties: [{ label: "Sold to", name: s.buyerName || "Walk-in customer" }],
      table: {
        columns: [{ title: "Item", weight: 34 }, { title: "Crates", weight: 14, align: "right" }, { title: "Pieces", weight: 14, align: "right" }, { title: "Price per crate", weight: 20, align: "right" }, { title: "Amount", weight: 18, align: "right" }],
        rows: [["Eggs", num(s.quantityCrates, 2), String(s.quantityPieces), `${cur} ${num(s.unitPriceCrate)}`, `${cur} ${num(s.totalAmount)}`]]
      },
      totals: [{ label: "Total", value: `${cur} ${num(s.totalAmount)}`, highlight: true }],
      notes: s.notes ? { title: "Notes", text: s.notes } : null,
      footerNote: "Thank you for your business."
    });
    return { buffer, filename: `egg-sale-${s.saleNumber}.pdf`, label: LABEL["egg-sale"], number: s.saleNumber, to: null, toName: s.buyerName, customerId: null, entityType: "egg-sale" };
  }

  private async batchSheet(user: AuthenticatedUser, id: string): Promise<BuiltDoc> {
    const b = await this.prisma.feedProductionBatch.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null },
      include: { finishedProduct: true, productionSite: true, rawMaterialUsages: { where: { deletedAt: null }, include: { rawMaterial: true } }, qualityChecks: { where: { deletedAt: null }, orderBy: { checkedAt: "desc" }, take: 1 }, costs: { where: { deletedAt: null }, orderBy: { createdAt: "desc" }, take: 1 } }
    });
    if (!b) throw new NotFoundException("Production batch was not found.");
    const cur = await this.currency(user.companyId);
    const inputKg = b.rawMaterialUsages.reduce((s, u) => s + Number(u.quantityKg), 0);
    const q = b.qualityChecks[0];
    const c = b.costs[0];
    const totalCost = c ? Number(c.rawMaterialCost) + Number(c.laborCost) + Number(c.packagingCost) + Number(c.overheadCost) : null;
    const buffer = await renderLetterheadDocument({
      title: "PRODUCTION BATCH SHEET",
      number: b.batchNumber,
      status: { text: b.status.replace(/_/g, " "), tone: "neutral" },
      meta: [{ label: "Production date", value: day(b.productionDate) }, { label: "Site", value: b.productionSite.name }],
      sections: [
        { heading: "Output", rows: [
          { label: "Product", value: b.finishedProduct.name },
          { label: "Produced", value: `${num(b.producedQuantityKg)} kg`, strong: true },
          { label: "Wastage", value: `${num(b.wastageKg)} kg` },
          { label: "Total ingredients used", value: `${num(inputKg)} kg` }
        ] },
        { heading: "Quality check", rows: q
          ? [{ label: "Result", value: q.status.replace(/_/g, " ") }, { label: "Moisture", value: q.moisturePercent !== null ? `${num(q.moisturePercent)} %` : "-" }, { label: "Protein", value: q.proteinPercent !== null ? `${num(q.proteinPercent)} %` : "-" }, { label: "Checked", value: day(q.checkedAt) }]
          : [{ label: "Result", value: "Not checked yet" }] }
      ],
      table: {
        columns: [{ title: "Ingredient", weight: 46 }, { title: "Quantity (kg)", weight: 18, align: "right" }, { title: "Share", weight: 12, align: "right" }, { title: "Unit cost", weight: 12, align: "right" }, { title: "Wastage (kg)", weight: 12, align: "right" }],
        rows: b.rawMaterialUsages.map((u) => [u.rawMaterial.name, num(u.quantityKg), inputKg ? `${num((Number(u.quantityKg) / inputKg) * 100, 1)} %` : "-", num(u.unitCost), num(u.wastageKg)])
      },
      totals: totalCost !== null && Number(b.producedQuantityKg) > 0
        ? [{ label: "Total cost", value: `${cur} ${num(totalCost)}` }, { label: "Cost per kg", value: `${cur} ${num(totalCost / Number(b.producedQuantityKg))}`, highlight: true }]
        : undefined,
      signatures: ["Produced by", "Quality approved by", "Store received by"]
    });
    return { buffer, filename: `batch-sheet-${b.batchNumber}.pdf`, label: LABEL["batch-sheet"], number: b.batchNumber, to: null, toName: null, customerId: null, entityType: "batch-sheet" };
  }

  /** Email a document as a PDF attachment, through the communication hub (so it is also kept in the message history). */
  async email(user: AuthenticatedUser, type: DocType, id: string, body: { to: string; subject?: string; message?: string }) {
    this.need(user, type, "manage");
    const doc = await this.build(user, type, id);
    if (!body.to?.trim()) throw new BadRequestException("Enter the email address to send it to.");
    const company = { name: (user as { businessName?: string }).businessName || (await this.prisma.company.findUnique({ where: { id: user.companyId }, select: { name: true } }))?.name || "" };
    const name = doc.toName || "";
    const text = body.message?.trim() || `Dear ${name || "Sir/Madam"},\n\nPlease find attached ${doc.label.toLowerCase()} ${doc.number}.\n\nThank you,\n${company?.name ?? ""}`;
    return this.comms.deliver(user.companyId, {
      channel: "EMAIL", to: body.to, toName: doc.toName, subject: body.subject?.trim() || `${doc.label} ${doc.number} from ${company?.name ?? ""}`.trim(),
      body: text, templateKey: `doc_${type}`, entityType: type, entityId: id, customerId: doc.customerId, sentById: user.id,
      attachment: { filename: doc.filename, content: doc.buffer }, companyName: company?.name
    });
  }
}

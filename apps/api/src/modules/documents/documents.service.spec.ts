import { ForbiddenException } from "@nestjs/common";
import { DocumentsService } from "./documents.service";

const user: any = { id: "u", companyId: "co", permissions: ["procurement.read", "procurement.manage", "egg-sales.read", "feed.read"] };

function make() {
  const sent: any[] = [];
  const prisma: any = {
    finSettings: { findFirst: async () => ({ currency: "GHS" }) },
    company: { findUnique: async () => ({ name: "Akoko" }) },
    purchaseOrder: { findFirst: async () => ({ id: "p", reference: "PO-1", status: "SENT_TO_SUPPLIER", orderDate: new Date(), expectedDelivery: null, paymentTermsDays: 30, deliveryAddress: null, currency: "GHS", subtotal: 100, taxAmount: 0, totalAmount: 100, notes: null,
      supplier: { name: "Feeds Ltd", email: "s@feeds.com", contactPerson: null, address: null, phone: null },
      items: [{ productName: "Maize", description: null, quantity: 10, uomCode: "kg", unitCost: 10, lineTotal: 100 }] }) },
    eggSale: { findFirst: async () => ({ saleNumber: "E-1", saleDate: new Date(), buyerName: "Ama", quantityCrates: 2, quantityPieces: 60, unitPriceCrate: 50, totalAmount: 100, notes: null }) },
    feedProductionBatch: { findFirst: async () => ({ batchNumber: "B-1", status: "COMPLETED", productionDate: new Date(), productionSite: { name: "Mill" }, finishedProduct: { name: "Layer mash" }, producedQuantityKg: 1000, wastageKg: 5,
      rawMaterialUsages: [{ rawMaterial: { name: "Maize" }, quantityKg: 600, unitCost: 2, wastageKg: 1 }, { rawMaterial: { name: "Soya" }, quantityKg: 400, unitCost: 3, wastageKg: 0 }],
      qualityChecks: [{ status: "APPROVED", moisturePercent: 11, proteinPercent: 17, checkedAt: new Date() }], costs: [{ rawMaterialCost: 2400, laborCost: 100, packagingCost: 50, overheadCost: 50 }] }) }
  };
  const comms: any = { deliver: async (_c: string, m: any) => { sent.push(m); return { status: "SENT", error: null }; } };
  return { svc: new DocumentsService(prisma, {} as any, comms), sent };
}

describe("DocumentsService", () => {
  it("builds a purchase order PDF with the supplier as default recipient", async () => {
    const { svc } = make();
    const d = await svc.build(user, "purchase-order", "p");
    expect(d.buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(d).toMatchObject({ to: "s@feeds.com", toName: "Feeds Ltd", filename: "purchase-order-PO-1.pdf" });
  });
  it("builds an egg receipt and a batch sheet", async () => {
    const { svc } = make();
    expect((await svc.build(user, "egg-sale", "e")).buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect((await svc.build(user, "batch-sheet", "b")).filename).toBe("batch-sheet-B-1.pdf");
  });
  it("emails the PDF as an attachment through the hub and records the document", async () => {
    const { svc, sent } = make();
    await svc.email(user, "purchase-order", "p", { to: "s@feeds.com" });
    expect(sent[0]).toMatchObject({ channel: "EMAIL", entityType: "purchase-order", entityId: "p" });
    expect(sent[0].attachment.filename).toBe("purchase-order-PO-1.pdf");
    expect(sent[0].subject).toContain("PO-1");
  });
  it("refuses without the right permission", async () => {
    const { svc } = make();
    await expect(svc.build({ ...user, permissions: [] }, "purchase-order", "p")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.email({ ...user, permissions: ["egg-sales.read"] }, "egg-sale", "e", { to: "a@b.com" })).rejects.toBeInstanceOf(ForbiddenException);
  });
});

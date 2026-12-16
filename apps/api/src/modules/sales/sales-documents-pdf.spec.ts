import { AuthenticatedUser } from "@jokas/shared";
import { SalesService } from "./sales.service";

/** The main-app sales documents render as real PDFs on the shared design (no database: the lookups are stubs). */
const customer = { name: "Ada Farms Ltd", code: "C-0021", address: "12 Market Road, Kumasi", phone: "+233 20 111 2222", email: "accounts@adafarms.com" };
const product = { name: "Layer feed, 50 kg bag", sku: "LF50" };
const item = { productId: "p1", product, quantity: 20, unitPrice: 285, discountAmount: 0, lineTotal: 5700 };

const mockPrisma = {
  invoice: { findFirst: jest.fn() },
  receipt: { findFirst: jest.fn() },
  deliveryNote: { findFirst: jest.fn() },
  salesQuote: { findFirst: jest.fn() }
};
const user = { id: "u1", companyId: "company-1", email: "u@x.com", fullName: "U", roles: [], permissions: [], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [], hasGlobalAccess: true } as AuthenticatedUser;
const service = () => new SalesService(mockPrisma as never, { write: jest.fn() } as never);
const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;

describe("sales documents as PDFs", () => {
  beforeEach(() => jest.clearAllMocks());

  it("makes the invoice, with its lines, totals and status", async () => {
    mockPrisma.invoice.findFirst.mockResolvedValue({
      id: "i1", branchId: "b1", invoiceNumber: "INV-1", invoiceDate: new Date("2026-12-16"), dueDate: new Date("2027-01-15"), status: "PARTIALLY_PAID",
      subtotal: 5700, discountAmount: 0, taxAmount: 0, totalAmount: 5700, paidAmount: 2000, balanceDue: 3700,
      customer, salesOrder: { orderNumber: "SO-1", items: [item] }
    });
    const r = await service().invoicePdf(user, "i1");
    expect(r.filename).toBe("invoice-INV-1.pdf");
    expect(r.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages(r.buffer)).toBe(1);
  });

  it("makes an invoice that has no order lines, and a voided one", async () => {
    mockPrisma.invoice.findFirst.mockResolvedValue({
      id: "i2", branchId: "b1", invoiceNumber: "INV-2", invoiceDate: new Date("2026-12-16"), dueDate: null, status: "VOID",
      subtotal: 100, discountAmount: 10, taxAmount: 5, totalAmount: 95, paidAmount: 0, balanceDue: 95, customer: { ...customer, address: null, phone: null, email: null }, salesOrder: null
    });
    expect((await service().invoicePdf(user, "i2")).buffer.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("makes the proforma invoice, the delivery note and the receipt", async () => {
    mockPrisma.salesQuote.findFirst.mockResolvedValue({ id: "q1", branchId: "b1", quoteNumber: "QT-1", quoteDate: new Date("2026-12-16"), validUntil: new Date("2027-01-10"), subtotal: 5700, discountAmount: 0, taxAmount: 0, totalAmount: 5700, notes: "Delivery included.", customer, items: [item] });
    const quote = await service().quotePdf(user, "q1");
    expect(quote.filename).toBe("proforma-QT-1.pdf");
    expect(pages(quote.buffer)).toBe(1);

    mockPrisma.deliveryNote.findFirst.mockResolvedValue({ id: "d1", branchId: "b1", deliveryNumber: "DN-1", deliveryDate: new Date("2026-12-16"), status: "DELIVERED", recipientName: "Kwame", notes: null, warehouse: { name: "Main store" }, salesOrder: { orderNumber: "SO-1", customer, items: [item] } });
    const note = await service().deliveryNotePdf(user, "d1");
    expect(note.filename).toBe("delivery-note-DN-1.pdf");
    expect(pages(note.buffer)).toBe(1);

    mockPrisma.receipt.findFirst.mockResolvedValue({ id: "r1", branchId: "b1", receiptNumber: "RCT-1", receiptDate: new Date("2026-12-16"), amount: 2000, customer, invoice: { invoiceNumber: "INV-1" }, payment: { method: "MOBILE_MONEY", reference: "MoMo 551" } });
    const receipt = await service().receiptPdf(user, "r1");
    expect(receipt.filename).toBe("receipt-RCT-1.pdf");
    expect(pages(receipt.buffer)).toBe(1);
  });

  it("says so when a document does not exist", async () => {
    mockPrisma.invoice.findFirst.mockResolvedValue(null);
    await expect(service().invoicePdf(user, "nope")).rejects.toThrow("Invoice was not found.");
  });
});

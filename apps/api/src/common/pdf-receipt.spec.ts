import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { ReceiptPdfData, renderReceiptPdf } from "./pdf-receipt";

const business = { name: "Jokas Farms Ltd", legalName: "Jokas Farms Limited", tin: "C0012345678", addressLines: ["P.O. Box 123, Kumasi", "Ashanti Region, Ghana"], contactLine: "+233 24 000 0000  ·  accounts@jokasfarms.com", logo: null };
const base: ReceiptPdfData = {
  business, number: "RCT-000123", date: "2026-12-16", status: "POSTED", currency: "GHS", amount: "1250.50",
  receivedFrom: { name: "Ada Farms", lines: ["12 Market Road, Kumasi", "+233 20 111 2222"] },
  method: "Mobile money", reference: "MTN 884411", applied: [{ label: "INV-000045", amount: "1000.00" }, { label: "INV-000046", amount: "250.50" }], notes: "Payment for the November egg deliveries."
};

const pageCount = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;
const mediaBox = (pdf: Buffer) => /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(pdf.toString("latin1"))?.slice(1, 3).map(Number);
const samples = process.env.RECEIPT_SAMPLES_DIR;
const save = (name: string, pdf: Buffer) => { if (samples) { mkdirSync(samples, { recursive: true }); writeFileSync(join(samples, name), pdf); } };

describe("renderReceiptPdf", () => {
  it("makes a one-page A5 receipt", async () => {
    const pdf = await renderReceiptPdf(base);
    save("receipt-business.pdf", pdf);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pageCount(pdf)).toBe(1);
    const [w, h] = mediaBox(pdf)!;
    expect(Math.round(w)).toBe(420);
    expect(Math.round(h)).toBe(595);
  });

  it("sits on the company letterhead, scaled to A5, for the main-app receipt", async () => {
    const pdf = await renderReceiptPdf({ ...base, business: null, applied: [{ label: "Invoice INV-0001", amount: "1250.50" }], notes: null });
    save("receipt-letterhead.pdf", pdf);
    expect(pageCount(pdf)).toBe(1);
    expect(Math.round(mediaBox(pdf)![0])).toBe(420);
  });

  it("marks a voided receipt, and keeps going onto a second page when many invoices were paid", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ label: `INV-${String(i + 1).padStart(6, "0")}`, amount: "10.00" }));
    const pdf = await renderReceiptPdf({ ...base, status: "VOID", amount: "400.00", applied: many, creditKept: "5.00" });
    save("receipt-void-many.pdf", pdf);
    expect(pageCount(pdf)).toBeGreaterThan(1);
    const noInvoices = await renderReceiptPdf({ ...base, applied: [], reference: null, notes: null });
    expect(pageCount(noInvoices)).toBe(1);
  });
});

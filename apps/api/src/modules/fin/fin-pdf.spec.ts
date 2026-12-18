import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { FinPdfService, PdfBusiness, PdfInvoice } from "./fin-pdf.service";
import type { Statement } from "./fin-statement.service";

const pdf = new FinPdfService();
const samples = process.env.FIN_PDF_SAMPLES_DIR;
const save = (name: string, buf: Buffer) => { if (samples) { mkdirSync(samples, { recursive: true }); writeFileSync(join(samples, name), buf); } };
const pages = (b: Buffer) => (b.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;

// A one-pixel orange PNG stands in for the logo: it exercises the logo path without a real image file.
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const business: PdfBusiness = { businessName: "Jokas Farms Ltd", legalName: "Jokas Farms Limited", tin: "C0012345678", addressLine1: "P.O. Box 123", addressLine2: null, city: "Kumasi", region: "Ashanti", country: "Ghana", phone: "+233 24 000 0000", email: "accounts@jokasfarms.com", logoDataUrl: PIXEL, currency: "GHS" };
const contact = { name: "Ada Farms Ltd", code: "C-0021", email: "accounts@adafarms.com", phone: "+233 20 111 2222", tin: "C0098765432", addressLine1: "12 Market Road", addressLine2: null, city: "Kumasi", region: "Ashanti" };
const line = (i: number) => ({ description: `Layer feed, 50 kg bag, batch ${i}`, quantity: String(i), unitPrice: "285.00", discountPercent: i % 3 === 0 ? "5" : "0", taxRatePercent: "15", lineNet: (285 * i).toFixed(2), isCharge: i === 4 });
const invoice = (rows: number, over: Partial<PdfInvoice> = {}): PdfInvoice => ({
  number: "INV-2026-000412", displayStatus: "PARTIAL", issueDate: "2026-12-16", dueDate: "2027-01-15", subtotal: "4860.00", discountTotal: "30.00", taxTotal: "729.00",
  taxBreakdown: [{ name: "VAT 15%", amount: "607.50" }, { name: "NHIL 2.5%", amount: "121.50" }], total: "5559.00", paidAmount: "2000.00", creditedAmount: "0", balanceDue: "3559.00",
  notes: "Delivery to the farm gate is included.", terms: "Payment within 30 days. Late payments may attract interest.", contact, lines: Array.from({ length: rows }, (_, i) => line(i + 1)), ...over
});
const statement = (rows: number): Statement => ({
  currency: "GHS", contact: { id: "c1", code: "C-0021", name: "Ada Farms Ltd", email: "accounts@adafarms.com", phone: "+233 20 111 2222", address: ["12 Market Road", "Kumasi"] },
  from: "2026-10-01", to: "2026-12-16", openingBalance: "1200.00", closingBalance: "3559.00", totalDebits: "5559.00", totalCredits: "3200.00", unappliedDeposits: "40.00",
  rows: Array.from({ length: rows }, (_, i) => ({ date: `2026-11-${String((i % 27) + 1).padStart(2, "0")}`, type: i % 3 === 2 ? ("RECEIPT" as const) : ("INVOICE" as const), reference: i % 3 === 2 ? `RCT-${i}` : `INV-${i}`, description: i % 3 === 2 ? "Payment received, mobile money" : "Due 2026-12-15", debit: i % 3 === 2 ? "" : "950.00", credit: i % 3 === 2 ? "950.00" : "", balance: String(1200 + i * 10) + ".00" }))
});

describe("finance invoice and statement PDFs", () => {
  it("makes a one-page invoice with the business header, status, tax parts, notes and terms", async () => {
    const buf = await pdf.invoice(business, invoice(4));
    save("fin-invoice.pdf", buf);
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages(buf)).toBe(1);
  });

  it("carries a long invoice onto more pages, and handles a draft, a paid one, a voided one and a business without a logo", async () => {
    const long = await pdf.invoice(business, invoice(48));
    save("fin-invoice-long.pdf", long);
    expect(pages(long)).toBeGreaterThan(1);
    for (const status of ["DRAFT", "PAID", "VOID", "OVERDUE"]) {
      const b = await pdf.invoice({ ...business, logoDataUrl: null }, invoice(2, { displayStatus: status, number: status === "DRAFT" ? null : "INV-9", taxBreakdown: undefined, notes: null, terms: null, paidAmount: "0", discountTotal: "0" }));
      if (status === "PAID") save("fin-invoice-paid.pdf", b);
      expect(pages(b)).toBe(1);
    }
  });

  it("makes a statement with an opening balance, running balance and totals, on one page or several", async () => {
    const one = await pdf.statement(business, statement(6));
    save("fin-statement.pdf", one);
    expect(pages(one)).toBe(1);
    const many = await pdf.statement(business, statement(70));
    expect(pages(many)).toBeGreaterThan(1);
    expect(pages(await pdf.statement(business, statement(0)))).toBe(1);
  });
});

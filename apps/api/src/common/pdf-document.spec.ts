import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { LetterheadDoc, renderLetterheadDocument } from "./pdf-document";

const pageCount = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;
const samples = process.env.DOC_SAMPLES_DIR;
const save = (name: string, pdf: Buffer) => { if (samples) { mkdirSync(samples, { recursive: true }); writeFileSync(join(samples, name), pdf); } };

const item = (i: number) => [`Layer feed, 50 kg bag (batch ${i})`, String(i), "GHS 285.00", i % 3 === 0 ? "GHS 10.00" : "-", `GHS ${(285 * i - (i % 3 === 0 ? 10 : 0)).toFixed(2)}`];
const invoiceColumns = [
  { title: "Item", weight: 40 }, { title: "Qty", weight: 8, align: "right" as const }, { title: "Unit price", weight: 16, align: "right" as const },
  { title: "Discount", weight: 14, align: "right" as const }, { title: "Line total", weight: 18, align: "right" as const }
];
const invoice = (rows: number): LetterheadDoc => ({
  title: "INVOICE", number: "INV-2026-000412", status: { text: "PARTIALLY PAID", tone: "warn" },
  meta: [{ label: "Date", value: "16 Dec 2026" }, { label: "Due date", value: "15 Jan 2027" }, { label: "Order no.", value: "SO-000377" }],
  parties: [{ label: "Bill to", name: "Ada Farms Ltd (C-0021)", lines: ["12 Market Road, Kumasi", "+233 20 111 2222", "accounts@adafarms.com"] }],
  table: { columns: invoiceColumns, rows: Array.from({ length: rows }, (_, i) => item(i + 1)) },
  totals: [{ label: "Subtotal", value: "GHS 4,860.00" }, { label: "Discount", value: "- GHS 30.00" }, { label: "Tax", value: "+ GHS 0.00" }, { label: "Total", value: "GHS 4,830.00", strong: true }, { label: "Paid", value: "GHS 2,000.00" }, { label: "Balance due", value: "GHS 2,830.00", highlight: true }],
  notes: { title: "Payment details", text: "Pay by mobile money or bank transfer and quote the invoice number as the reference." },
  footerNote: "Thank you for your business."
});

describe("renderLetterheadDocument", () => {
  it("makes a one-page invoice, and carries a long one onto more pages with the header repeated", async () => {
    const one = await renderLetterheadDocument(invoice(4));
    save("doc-invoice.pdf", one);
    expect(one.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pageCount(one)).toBe(1);
    const many = await renderLetterheadDocument(invoice(45));
    save("doc-invoice-long.pdf", many);
    expect(pageCount(many)).toBeGreaterThan(1);
  });

  it("makes a delivery note with signature lines and a proforma with a watermark", async () => {
    const note = await renderLetterheadDocument({
      title: "DELIVERY NOTE", number: "DN-000091", status: { text: "DELIVERED", tone: "good" },
      meta: [{ label: "Date", value: "16 Dec 2026" }, { label: "Order no.", value: "SO-000377" }, { label: "Warehouse", value: "Main store" }],
      parties: [{ label: "Deliver to", name: "Ada Farms Ltd (C-0021)", lines: ["12 Market Road, Kumasi"] }, { label: "Recipient", name: "Kwame Mensah" }],
      table: { columns: [{ title: "Item", weight: 80 }, { title: "Qty", weight: 20, align: "right" }], rows: [["Layer feed, 50 kg bag", "20"], ["Crates of eggs (30 eggs)", "100"]] },
      notes: { title: "Notes", text: "Left at the farm gate with the manager." },
      signatures: ["Delivered by", "Received by"],
      footerNote: "Please inspect goods on receipt and sign only once quantities are confirmed correct."
    });
    save("doc-delivery.pdf", note);
    expect(pageCount(note)).toBe(1);
    const proforma = await renderLetterheadDocument({ ...invoice(3), title: "PROFORMA INVOICE", number: "QT-000058", status: { text: "NOT A DEMAND FOR PAYMENT", tone: "neutral" }, totals: [{ label: "Total", value: "GHS 855.00", highlight: true }], watermark: "PROFORMA" });
    save("doc-proforma.pdf", proforma);
    expect(pageCount(proforma)).toBe(1);
  });

  it("makes a payslip from sections and a net pay band", async () => {
    const pdf = await renderLetterheadDocument({
      title: "PAYSLIP", number: "PAY-2026-11-0034", meta: [{ label: "Period", value: "November 2026" }, { label: "Paid on", value: "30 Nov 2026" }, { label: "Method", value: "Bank transfer" }],
      parties: [{ label: "Employee", name: "Ama Serwaa (E-0042)", lines: ["SSNIT: C123456789", "TIN: P0012345678", "GCB Bank · 1234567890"] }],
      sections: [
        { heading: "Earnings", rows: [{ label: "Basic salary", value: "GHS 3,500.00" }, { label: "Overtime", value: "GHS 250.00" }, { label: "Allowances", value: "GHS 300.00" }, { label: "Gross pay", value: "GHS 4,050.00", strong: true }] },
        { heading: "Deductions", rows: [{ label: "Employee SSNIT", value: "GHS 222.75" }, { label: "PAYE tax", value: "GHS 480.10" }, { label: "Other deductions", value: "GHS 50.00" }, { label: "Total deductions", value: "GHS 752.85", strong: true }] },
        { heading: "Employer contributions (for record)", rows: [{ label: "Employer SSNIT", value: "GHS 526.50" }, { label: "Pension tier 2", value: "GHS 202.50" }] }
      ],
      highlight: { label: "Net pay", value: "GHS 3,297.15" },
      footerNote: "This is a computer-generated payslip. No signature required."
    });
    save("doc-payslip.pdf", pdf);
    expect(pageCount(pdf)).toBe(1);
  });
});

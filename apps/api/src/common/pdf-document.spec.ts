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
    expect(pageCount(many)).toBe(3);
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

describe("renderLetterheadDocument: reports and letters", () => {
  const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

  it("makes a report from fields with a photo, a narrative, KPI tiles and tables, and pages a long table with the header repeated", async () => {
    const rows = Array.from({ length: 80 }, (_, i) => [`2026-11-${String((i % 27) + 1).padStart(2, "0")}`, `House ${(i % 6) + 1}`, String(1200 + i), `${(70 + (i % 20)).toFixed(1)}%`, `GHS ${(i * 12.5).toLocaleString("en-GH", { minimumFractionDigits: 2 })}`]);
    const pdf = await renderLetterheadDocument({
      title: "Egg production report", number: "All farms — 1 Nov to 30 Nov 2026", meta: [{ label: "Generated", value: "17 Dec 2026, 09:12" }],
      blocks: [
        { type: "fields", rows: [{ label: "Farm", value: "Jokas Layer Farm" }, { label: "House", value: "All houses" }, { label: "Period", value: "1 Nov 2026 to 30 Nov 2026" }, { label: "Prepared for", value: "Owner dashboard" }], image: photo },
        { type: "text", text: "Production held steady through the month, with a dip in the second week after the feed changeover." },
        { type: "kpis", title: "Summary", items: [{ label: "Eggs collected", value: "184,320" }, { label: "Laying %", value: "82.4%" }, { label: "Cracked", value: "1.9%" }, { label: "Feed per bird", value: "118 g" }, { label: "Mortality", value: "0.4%" }] },
        { type: "table", title: "Daily collection", columns: [{ title: "Date" }, { title: "House" }, { title: "Eggs" }, { title: "Laying %" }, { title: "Value" }], rows },
        { type: "table", title: "Nothing to show", columns: [{ title: "A" }, { title: "B" }], rows: [] }
      ]
    });
    save("doc-report.pdf", pdf);
    // 80 rows plus the blocks above them fill four pages: no blank page is added for the page numbers
    expect(pageCount(pdf)).toBe(4);
  });

  it("makes a letter with headings, bold words and justified paragraphs, and carries a long one onto a second page", async () => {
    const para = "We are pleased to confirm your appointment as **Farm Supervisor** with effect from 1 January 2027, reporting to the Farm Manager. This letter sets out the main terms of your employment.";
    const body = `Dear Ama Serwaa,\n\n${para}\n\n## 1. Duties\nYou will supervise daily operations of the layer houses, including feeding, egg collection and record keeping.\n\n## 2. Remuneration\nYour basic salary will be **GHS 3,500.00** per month, paid on the last working day of the month by bank transfer.\n\n${Array.from({ length: 14 }, () => para).join("\n\n")}\n\nYours sincerely,\n\n**Human Resources**`;
    const pdf = await renderLetterheadDocument({ title: "Appointment letter", meta: [{ label: "Date", value: "17 Dec 2026" }], blocks: [{ type: "letter", text: body }] });
    save("doc-letter.pdf", pdf);
    expect(pageCount(pdf)).toBe(2);
    const short = await renderLetterheadDocument({ title: "Employment certificate", meta: [{ label: "Date", value: "17 Dec 2026" }], blocks: [{ type: "letter", text: "To whom it may concern,\n\nThis is to certify that **Ama Serwaa** has been employed with us since 2023." }] });
    expect(pageCount(short)).toBe(1);
  });
});

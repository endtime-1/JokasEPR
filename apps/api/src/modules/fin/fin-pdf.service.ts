import { Injectable } from "@nestjs/common";
import { DocTone, renderLetterheadDocument } from "../../common/pdf-document";
import { ReceiptBusiness, renderReceiptPdf } from "../../common/pdf-receipt";
import type { Statement } from "./fin-statement.service";

export type PdfBusiness = {
  businessName: string;
  legalName: string | null;
  tin: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  region: string | null;
  country: string;
  phone: string | null;
  email: string | null;
  logoDataUrl: string | null;
  currency: string;
};

export type PdfInvoice = {
  number: string | null;
  displayStatus: string;
  issueDate: string;
  dueDate: string;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  /** Tax part by part (VAT, NHIL...) when the codes used are composite. */
  taxBreakdown?: { name: string; amount: string }[];
  total: string;
  paidAmount: string;
  creditedAmount: string;
  balanceDue: string;
  notes: string | null;
  terms: string | null;
  contact: { name: string; code: string; email: string | null; phone: string | null; tin: string | null; addressLine1: string | null; addressLine2: string | null; city: string | null; region: string | null };
  lines: { description: string; quantity: string; unitPrice: string; discountPercent: string; taxRatePercent: string; lineNet: string; isCharge: boolean }[];
};

export type PdfReceipt = {
  number: string;
  receiptDate: string;
  amount: string;
  methodLabel: string;
  reference: string | null;
  notes: string | null;
  status: "POSTED" | "VOID";
  creditKept: string;
  customer: { name: string; email: string | null; phone: string | null; addressLine1: string | null; addressLine2: string | null; city: string | null; region: string | null };
  allocations: { invoiceNumber: string | null; amount: string }[];
};

const nf = new Intl.NumberFormat("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (s: string | number) => nf.format(Number(s));

/** Decodes a PNG/JPEG data URL for pdfkit (it cannot draw WebP). */
function logoBuffer(dataUrl: string | null): Buffer | null {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl ?? "");
  return m ? Buffer.from(m[2], "base64") : null;
}

const place = (x: { addressLine1: string | null; addressLine2: string | null; city: string | null; region: string | null }) =>
  [x.addressLine1, x.addressLine2, [x.city, x.region].filter(Boolean).join(", ")].filter((l): l is string => !!l);

const STATUS_TONE: Record<string, DocTone> = { PAID: "good", VOID: "bad", OVERDUE: "bad", PARTIAL: "warn", PARTIALLY_PAID: "warn" };

/** Renders finance documents as PDF with the business details and logo from Finance Settings, on the shared document design. */
@Injectable()
export class FinPdfService {
  private business(b: PdfBusiness): ReceiptBusiness {
    return {
      name: b.businessName || "Business",
      legalName: b.legalName,
      tin: b.tin,
      addressLines: [...place(b), b.country].filter((l): l is string => !!l),
      contactLine: [b.phone, b.email].filter(Boolean).join("  ·  ") || null,
      logo: logoBuffer(b.logoDataUrl)
    };
  }

  async invoice(b: PdfBusiness, inv: PdfInvoice): Promise<Buffer> {
    const cur = b.currency || "GHS";
    const c = inv.contact;
    const draft = inv.displayStatus === "DRAFT";
    const tone = STATUS_TONE[inv.displayStatus] ?? "neutral";
    const tax = inv.taxBreakdown && inv.taxBreakdown.length > 1 ? inv.taxBreakdown.map((t) => ({ label: t.name, value: num(t.amount) })) : Number(inv.taxTotal) ? [{ label: "Tax", value: num(inv.taxTotal) }] : [];
    return renderLetterheadDocument({
      business: this.business(b),
      title: draft ? "DRAFT INVOICE" : "INVOICE",
      number: inv.number ?? "Not yet issued",
      status: { text: inv.displayStatus.replace(/_/g, " "), tone },
      meta: [{ label: "Date", value: inv.issueDate }, { label: "Due date", value: inv.dueDate }],
      parties: [{ label: "Bill to", name: c.name, lines: [...place(c), c.phone, c.email, c.tin ? `TIN: ${c.tin}` : null] }],
      table: {
        columns: [
          { title: "Description", weight: 38 },
          { title: "Qty", weight: 8, align: "right" },
          { title: "Price", weight: 13, align: "right" },
          { title: "Disc %", weight: 9, align: "right" },
          { title: "Tax %", weight: 9, align: "right" },
          { title: `Amount (${cur})`, weight: 16, align: "right" }
        ],
        rows: inv.lines.map((l) => [
          l.description + (l.isCharge ? " (charge)" : ""),
          num(l.quantity).replace(/\.00$/, ""),
          num(l.unitPrice),
          Number(l.discountPercent) ? num(l.discountPercent) : "",
          Number(l.taxRatePercent) ? String(Number(l.taxRatePercent)) : "",
          num(l.lineNet)
        ])
      },
      totals: [
        { label: "Subtotal", value: num(inv.subtotal) },
        ...(Number(inv.discountTotal) ? [{ label: "Discount", value: `- ${num(inv.discountTotal)}` }] : []),
        ...tax,
        { label: `Total ${cur}`, value: num(inv.total), strong: true },
        ...(Number(inv.paidAmount) ? [{ label: "Paid", value: `- ${num(inv.paidAmount)}` }] : []),
        ...(Number(inv.creditedAmount) ? [{ label: "Credits", value: `- ${num(inv.creditedAmount)}` }] : []),
        ...(draft ? [] : [{ label: "Balance due", value: `${cur} ${num(inv.balanceDue)}`, highlight: true }])
      ],
      notes: [...(inv.notes ? [{ title: "Notes", text: inv.notes }] : []), ...(inv.terms ? [{ title: "Terms", text: inv.terms }] : [])],
      watermark: inv.displayStatus === "PAID" || inv.displayStatus === "VOID" ? inv.displayStatus : null,
      watermarkTone: inv.displayStatus === "PAID" ? "good" : "bad"
    });
  }

  async statement(b: PdfBusiness, s: Statement): Promise<Buffer> {
    const cur = b.currency || "GHS";
    const typeLabel: Record<string, string> = { INVOICE: "Invoice", RECEIPT: "Payment", CREDIT_NOTE: "Credit", DEPOSIT_APPLIED: "Deposit" };
    return renderLetterheadDocument({
      business: this.business(b),
      title: "STATEMENT",
      number: `Customer ${s.contact.code}`,
      meta: [{ label: "From", value: s.from }, { label: "To", value: s.to }, { label: "Currency", value: cur }],
      parties: [{ label: "Customer", name: s.contact.name, lines: [...s.contact.address, s.contact.phone, s.contact.email] }],
      table: {
        columns: [
          { title: "Date", weight: 12 },
          { title: "Type", weight: 10 },
          { title: "Reference", weight: 14 },
          { title: "Details", weight: 24 },
          { title: "Charges", weight: 13, align: "right" },
          { title: "Payments", weight: 13, align: "right" },
          { title: "Balance", weight: 14, align: "right" }
        ],
        rows: [
          ["", "", "", "Opening balance", "", "", num(s.openingBalance)],
          ...s.rows.map((r) => [r.date, typeLabel[r.type] ?? r.type, r.reference, r.description, r.debit ? num(r.debit) : "", r.credit ? num(r.credit) : "", num(r.balance)])
        ]
      },
      totals: [
        { label: "Total charges", value: num(s.totalDebits) },
        { label: "Payments and credits", value: num(s.totalCredits) },
        { label: "Balance due", value: `${cur} ${num(s.closingBalance)}`, highlight: true },
        ...(Number(s.unappliedDeposits) > 0 ? [{ label: "Deposits held", value: num(s.unappliedDeposits) }] : [])
      ],
      footerNote: Number(s.unappliedDeposits) > 0 ? "Deposits held are customer money received but not yet applied to an invoice." : null
    });
  }

  /** An A5 receipt (half of A4): the amount in figures and words, who paid, how, and what it was applied to. */
  async receipt(b: PdfBusiness, r: PdfReceipt): Promise<Buffer> {
    return renderReceiptPdf({
      business: this.business(b),
      number: r.number,
      date: r.receiptDate,
      status: r.status,
      currency: b.currency || "GHS",
      amount: r.amount,
      receivedFrom: { name: r.customer.name, lines: [...place(r.customer), r.customer.phone, r.customer.email].filter((l): l is string => !!l) },
      method: r.methodLabel,
      reference: r.reference,
      applied: r.allocations.map((a) => ({ label: a.invoiceNumber ?? "Invoice", amount: a.amount })),
      creditKept: r.creditKept,
      notes: r.notes
    });
  }
}

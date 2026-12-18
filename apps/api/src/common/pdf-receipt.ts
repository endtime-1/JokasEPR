import { amountInWords } from "./amount-in-words";
import { applyLetterhead } from "./pdf-letterhead";

/**
 * One receipt design for the whole system: an A5 page (half of A4, two to a sheet), the amount in figures and in words,
 * who it came from, how it was paid, what it was applied to, and a line to sign. Used by the finance receipts (which draw the
 * business details and logo themselves) and by the main-app sales receipts (which sit on the company letterhead, scaled to A5).
 */

export type ReceiptBusiness = {
  name: string;
  legalName?: string | null;
  tin?: string | null;
  addressLines: string[];
  contactLine?: string | null;
  logo?: Buffer | null;
};

export type ReceiptPdfData = {
  /** null = the caller wants the company letterhead artwork instead of a drawn header. */
  business: ReceiptBusiness | null;
  title?: string;
  number: string;
  date: string;
  status: "POSTED" | "VOID";
  currency: string;
  amount: string;
  receivedFrom: { name: string; lines: string[] };
  method: string;
  reference?: string | null;
  /** What the money was applied to, one row each. */
  applied: { label: string; amount: string }[];
  /** Part of the payment kept as credit on the customer's account. */
  creditKept?: string | null;
  notes?: string | null;
  /** Printed under "Received by" when known. */
  receivedBy?: string | null;
};

const INK = "#111827";
const MUTED = "#6b7280";
const LINE = "#e5e7eb";
const SOFT = "#f3f4f6";
const BRAND = "#FF8533";
/** A5 is A4 at this scale, so the A4 letterhead artwork fits without distortion. */
export const A5_SCALE = 0.7071;

const nf = new Intl.NumberFormat("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (s: string | number) => nf.format(Number(s));

export async function renderReceiptPdf(d: ReceiptPdfData, opts: { compress?: boolean } = {}): Promise<Buffer> {
  const { default: PDFDocument } = await import("pdfkit");
  const letterhead = d.business === null;
  const doc = new PDFDocument({ size: "A5", margin: 28, bufferPages: true, compress: opts.compress ?? true, info: { Title: `Receipt ${d.number}` } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  if (letterhead) applyLetterhead(doc, A5_SCALE);

  const left = () => doc.page.margins.left;
  const right = () => doc.page.width - doc.page.margins.right;
  const width = () => right() - left();
  const limit = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => { if (doc.y + h > limit()) doc.addPage(); };
  const cur = d.currency || "GHS";

  // ── header: the business, drawn here unless the letterhead carries it ──
  if (d.business) {
    const b = d.business;
    let textX = left();
    if (b.logo) {
      try { doc.image(b.logo, left(), doc.y, { fit: [64, 40] }); textX = left() + 74; } catch { /* a bad image must never stop the receipt */ }
    }
    const top = doc.page.margins.top;
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(12).text(b.name || "Business", textX, top, { width: right() - textX });
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED);
    for (const l of [...b.addressLines, b.tin ? `TIN: ${b.tin}` : null, b.contactLine]) if (l) doc.text(l, textX, doc.y, { width: right() - textX });
    doc.y = Math.max(doc.y, top + 42) + 6;
    doc.moveTo(left(), doc.y).lineTo(right(), doc.y).lineWidth(1.5).strokeColor(BRAND).stroke();
    doc.y += 10;
  }

  // ── title, number and date ──
  const t0 = doc.y;
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(15).text(d.title ?? "PAYMENT RECEIPT", left(), t0, { width: width() * 0.55 });
  doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text(`No. ${d.number}`, left() + width() * 0.5, t0 + 1, { width: width() * 0.5, align: "right" });
  doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(`Date: ${d.date}`, left() + width() * 0.5, doc.y, { width: width() * 0.5, align: "right" });
  doc.y = Math.max(doc.y, t0 + 22) + 8;

  // ── the amount ──
  ensure(78);
  const y0 = doc.y;
  const words = amountInWords(d.amount, cur);
  doc.roundedRect(left(), y0, width(), 66, 6).fill(SOFT);
  doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5).text("AMOUNT RECEIVED", left() + 12, y0 + 9);
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(20).text(`${cur} ${money(d.amount)}`, left() + 12, y0 + 20, { width: width() - 24 });
  doc.fillColor(MUTED).font("Helvetica-Oblique").fontSize(8).text(words, left() + 12, y0 + 46, { width: width() - 24, height: 16, ellipsis: true });
  doc.y = y0 + 78;

  // ── from, and how it was paid ──
  const row = (label: string, value: string) => {
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(MUTED).text(label, left(), y + 1, { width: 78 });
    doc.font("Helvetica").fontSize(9).fillColor(INK).text(value, left() + 82, y, { width: width() - 82 });
    doc.y = Math.max(doc.y, y + 12) + 2;
  };
  row("RECEIVED FROM", d.receivedFrom.name);
  for (const l of d.receivedFrom.lines.filter(Boolean)) { doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(l, left() + 82, doc.y - 2, { width: width() - 82 }); doc.y += 1; }
  row("PAID BY", d.method);
  if (d.reference) row("REFERENCE", d.reference);
  doc.y += 6;

  // ── what it was applied to ──
  ensure(40);
  const hy = doc.y;
  doc.rect(left(), hy, width(), 16).fill(SOFT);
  doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5);
  doc.text("APPLIED TO", left() + 6, hy + 5, { width: 200 });
  doc.text(`AMOUNT (${cur})`, right() - 106, hy + 5, { width: 100, align: "right" });
  doc.y = hy + 22;
  const lines = [...d.applied];
  if (d.creditKept && Number(d.creditKept) > 0) lines.push({ label: "Kept as credit on the account", amount: d.creditKept });
  if (lines.length === 0) lines.push({ label: "Payment on account", amount: d.amount });
  for (const l of lines) {
    ensure(18);
    const y = doc.y;
    doc.fillColor(INK).font("Helvetica").fontSize(9).text(l.label, left() + 6, y, { width: width() - 120 });
    doc.text(money(l.amount), right() - 106, y, { width: 100, align: "right" });
    doc.y = Math.max(doc.y, y + 12) + 3;
    doc.moveTo(left(), doc.y - 1).lineTo(right(), doc.y - 1).lineWidth(0.4).strokeColor(LINE).stroke();
    doc.y += 2;
  }

  if (d.notes) {
    ensure(34);
    doc.y += 6;
    doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5).text("NOTES", left(), doc.y);
    doc.fillColor(INK).font("Helvetica").fontSize(8.5).text(d.notes, left(), doc.y + 1, { width: width() });
  }

  // ── signature and thanks ──
  ensure(64);
  doc.y += 26;
  const sy = doc.y;
  doc.moveTo(left(), sy).lineTo(left() + 150, sy).lineWidth(0.6).strokeColor(MUTED).stroke();
  doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(d.receivedBy ? `Received by: ${d.receivedBy}` : "Received by (signature)", left(), sy + 3);
  doc.fillColor(MUTED).font("Helvetica-Oblique").fontSize(8.5).text("Thank you for your payment.", left() + width() - 160, sy - 10, { width: 160, align: "right" });
  doc.fillColor(MUTED).font("Helvetica").fontSize(6.5).text("This receipt is computer-generated and valid without a stamp.", left(), sy + 18, { width: width() });

  if (d.status === "VOID") {
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.save().rotate(-25, { origin: [doc.page.width / 2, doc.page.height / 2] }).font("Helvetica-Bold").fontSize(70).fillColor("#dc2626").fillOpacity(0.14);
      doc.text("VOID", 0, doc.page.height / 2 - 40, { width: doc.page.width, align: "center", lineBreak: false });
      doc.restore();
    }
  }
  doc.end();
  return done;
}

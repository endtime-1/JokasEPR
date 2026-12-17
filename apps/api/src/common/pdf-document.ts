import { applyLetterhead } from "./pdf-letterhead";
import type { ReceiptBusiness } from "./pdf-receipt";

/**
 * One design for the main-app documents that sit on the company letterhead (invoice, proforma, delivery note, payslip...).
 * The letterhead artwork carries the company identity; this draws the body: a title with status, a details box, the parties
 * side by side, key-value sections, a shaded table that repeats its header across pages, a totals block, notes, signature lines.
 */

export type DocTone = "good" | "warn" | "bad" | "neutral";

export type LetterheadDoc = {
  /** Set it to draw the business name, address and logo at the top (finance documents). Leave it out to sit on the company letterhead artwork. */
  business?: ReceiptBusiness | null;
  title: string;
  /** Printed under the title in the company orange. */
  number?: string | null;
  status?: { text: string; tone: DocTone } | null;
  /** Label and value rows in the details box on the right (date, due date, order number...). */
  meta?: { label: string; value: string }[];
  /** "Bill to", "Deliver to"...: shown side by side. */
  parties?: { label: string; name: string; lines?: (string | null | undefined)[] }[];
  /** Key-value blocks, two to a row (employee details, earnings, deductions...). */
  sections?: { heading: string; rows: { label: string; value: string; strong?: boolean }[] }[];
  table?: { columns: { title: string; weight: number; align?: "left" | "right" | "center" }[]; rows: string[][] };
  /** Right-aligned rows under the table. `highlight` fills the row with the company orange. */
  totals?: { label: string; value: string; strong?: boolean; highlight?: boolean }[];
  /** A full-width band with one big figure (net pay). */
  highlight?: { label: string; value: string } | null;
  notes?: { title: string; text: string } | { title: string; text: string }[] | null;
  /** Labels for signature lines, drawn in a row. */
  signatures?: string[];
  footerNote?: string | null;
  /** A faint diagonal word across every page ("VOID", "PROFORMA"). */
  watermark?: string | null;
  /** The colour of the watermark: good = green (PAID), bad = red (VOID). Grey when left out. */
  watermarkTone?: DocTone;
};

const INK = "#111827";
const MUTED = "#6b7280";
const LINE = "#e5e7eb";
const SOFT = "#f3f4f6";
const ZEBRA = "#fafafa";
const BRAND = "#FF8533";
const TONES: Record<DocTone, { fg: string; bg: string }> = {
  good: { fg: "#047857", bg: "#d1fae5" },
  warn: { fg: "#b45309", bg: "#fef3c7" },
  bad: { fg: "#b91c1c", bg: "#fee2e2" },
  neutral: { fg: "#374151", bg: "#e5e7eb" }
};

export async function renderLetterheadDocument(d: LetterheadDoc, opts: { compress?: boolean } = {}): Promise<Buffer> {
  const { default: PDFDocument } = await import("pdfkit");
  const doc = new PDFDocument({ size: "A4", margin: 50, bufferPages: true, compress: opts.compress ?? true, info: { Title: `${d.title}${d.number ? ` ${d.number}` : ""}` } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  if (!d.business) applyLetterhead(doc);

  const left = () => doc.page.margins.left;
  const right = () => doc.page.width - doc.page.margins.right;
  const width = () => right() - left();
  // Leave a little room above the letterhead's footer band for the page number.
  const limit = () => doc.page.height - doc.page.margins.bottom - 14;
  const ensure = (h: number) => { if (doc.y + h > limit()) doc.addPage(); };
  const textHeight = (s: string, w: number, font: string, size: number) => { doc.font(font).fontSize(size); return doc.heightOfString(s, { width: w }); };

  // ── the business, drawn here unless the letterhead carries it ──
  if (d.business) {
    const b = d.business;
    const y0 = doc.page.margins.top - 6;
    let textX = left();
    if (b.logo) {
      try { doc.image(b.logo, left(), y0, { fit: [110, 54] }); textX = left() + 124; } catch { /* a bad image must never stop the document */ }
    }
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(15).text(b.name || "Business", textX, y0, { width: right() - textX });
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED);
    for (const l of [...b.addressLines, b.tin ? `TIN: ${b.tin}` : null, b.contactLine]) if (l) doc.text(l, textX, doc.y, { width: right() - textX });
    doc.y = Math.max(doc.y, y0 + 56) + 8;
    doc.moveTo(left(), doc.y).lineTo(right(), doc.y).lineWidth(2).strokeColor(BRAND).stroke();
    doc.y += 16;
  }

  // ── title, status and the details box ──
  const top = doc.y;
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(20).text(d.title, left(), top, { width: width() - 215 });
  let leftBottom = doc.y;
  if (d.number) {
    doc.fillColor(BRAND).font("Helvetica-Bold").fontSize(11).text(d.number, left(), doc.y + 1, { width: width() - 215 });
    leftBottom = doc.y;
  }
  if (d.status) {
    const tone = TONES[d.status.tone];
    doc.font("Helvetica-Bold").fontSize(8);
    const w = doc.widthOfString(d.status.text) + 16;
    const y = leftBottom + 5;
    doc.roundedRect(left(), y, w, 15, 7.5).fill(tone.bg);
    doc.fillColor(tone.fg).text(d.status.text, left() + 8, y + 4, { width: w, lineBreak: false });
    leftBottom = y + 15;
  }
  let metaBottom = top;
  const meta = d.meta ?? [];
  if (meta.length > 0) {
    const bw = 200;
    const bx = right() - bw;
    const bh = meta.length * 15 + 14;
    doc.roundedRect(bx, top, bw, bh, 6).fill(SOFT);
    meta.forEach((m, i) => {
      const y = top + 8 + i * 15;
      doc.fillColor(MUTED).font("Helvetica").fontSize(8).text(m.label, bx + 10, y + 1, { width: 80, lineBreak: false });
      doc.fillColor(INK).font("Helvetica-Bold").fontSize(9).text(m.value, bx + 88, y, { width: bw - 98, align: "right", lineBreak: false });
    });
    metaBottom = top + bh;
  }
  doc.y = Math.max(leftBottom, metaBottom) + 14;
  doc.moveTo(left(), doc.y - 6).lineTo(right(), doc.y - 6).lineWidth(1.5).strokeColor(BRAND).stroke();
  doc.y += 6;

  // ── parties, side by side ──
  const parties = d.parties ?? [];
  if (parties.length > 0) {
    const gap = 18;
    const colW = (width() - gap * (parties.length - 1)) / parties.length;
    const y0 = doc.y;
    let bottom = y0;
    parties.forEach((p, i) => {
      const x = left() + i * (colW + gap);
      doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5).text(p.label.toUpperCase(), x, y0, { width: colW });
      doc.fillColor(INK).font("Helvetica-Bold").fontSize(11).text(p.name, x, doc.y + 2, { width: colW });
      doc.fillColor(MUTED).font("Helvetica").fontSize(8.5);
      for (const l of p.lines ?? []) if (l) doc.text(l, x, doc.y, { width: colW });
      bottom = Math.max(bottom, doc.y);
    });
    doc.y = bottom + 14;
  }

  // ── key-value sections, two to a row ──
  const sections = d.sections ?? [];
  for (let i = 0; i < sections.length; i += 2) {
    const pair = sections.slice(i, i + 2);
    const gap = 18;
    const colW = pair.length === 1 ? width() : (width() - gap) / 2;
    const rowsH = Math.max(...pair.map((s) => 18 + s.rows.length * 16));
    ensure(rowsH + 8);
    const y0 = doc.y;
    pair.forEach((s, k) => {
      const x = left() + k * (colW + gap);
      doc.rect(x, y0, colW, 16).fill(SOFT);
      doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5).text(s.heading.toUpperCase(), x + 6, y0 + 5, { width: colW - 12, lineBreak: false });
      s.rows.forEach((r, j) => {
        const y = y0 + 21 + j * 16;
        doc.fillColor(r.strong ? INK : MUTED).font(r.strong ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).text(r.label, x + 6, y, { width: colW * 0.55, lineBreak: false });
        doc.fillColor(INK).font(r.strong ? "Helvetica-Bold" : "Helvetica").fontSize(9).text(r.value, x + colW * 0.45, y, { width: colW * 0.55 - 6, align: "right", lineBreak: false });
        doc.moveTo(x, y + 13).lineTo(x + colW, y + 13).lineWidth(0.4).strokeColor(LINE).stroke();
      });
    });
    doc.y = y0 + rowsH + 8;
  }

  // ── the table: the header repeats on every page ──
  if (d.table) {
    const cols = d.table.columns;
    const totalWeight = cols.reduce((a, c) => a + c.weight, 0);
    const widths = cols.map((c) => (c.weight / totalWeight) * width());
    const xs = widths.map((_, i) => left() + widths.slice(0, i).reduce((a, b) => a + b, 0));
    const pad = 6;
    const head = () => {
      const y = doc.y;
      doc.rect(left(), y, width(), 18).fill(BRAND);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(8);
      cols.forEach((c, i) => doc.text(c.title.toUpperCase(), xs[i] + pad, y + 5.5, { width: widths[i] - pad * 2, align: c.align ?? "left", lineBreak: false }));
      doc.y = y + 18;
    };
    ensure(60);
    head();
    d.table.rows.forEach((row, ri) => {
      const h = Math.max(20, ...row.map((cell, i) => textHeight(cell, widths[i] - pad * 2, "Helvetica", 9) + 10));
      if (doc.y + h > limit()) { doc.addPage(); head(); }
      const y = doc.y;
      if (ri % 2 === 1) doc.rect(left(), y, width(), h).fill(ZEBRA);
      doc.fillColor(INK).font("Helvetica").fontSize(9);
      row.forEach((cell, i) => doc.text(cell, xs[i] + pad, y + 5, { width: widths[i] - pad * 2, align: cols[i].align ?? "left" }));
      doc.moveTo(left(), y + h).lineTo(right(), y + h).lineWidth(0.4).strokeColor(LINE).stroke();
      doc.y = y + h;
    });
    if (d.table.rows.length === 0) {
      doc.fillColor(MUTED).font("Helvetica-Oblique").fontSize(9).text("No items.", left() + pad, doc.y + 6);
      doc.y += 10;
    }
    doc.y += 10;
  }

  // ── totals ──
  const totals = d.totals ?? [];
  if (totals.length > 0) {
    const tw = 250;
    const tx = right() - tw;
    ensure(totals.length * 20 + 6);
    for (const t of totals) {
      const y = doc.y;
      if (t.highlight) {
        doc.roundedRect(tx, y, tw, 24, 4).fill(BRAND);
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(10.5).text(t.label, tx + 10, y + 7, { width: 120, lineBreak: false });
        doc.text(t.value, tx + 100, y + 6.5, { width: tw - 110, align: "right", lineBreak: false });
        doc.y = y + 30;
      } else {
        doc.fillColor(t.strong ? INK : MUTED).font(t.strong ? "Helvetica-Bold" : "Helvetica").fontSize(9).text(t.label, tx + 10, y + 3, { width: 120, lineBreak: false });
        doc.fillColor(INK).font(t.strong ? "Helvetica-Bold" : "Helvetica").fontSize(9.5).text(t.value, tx + 100, y + 3, { width: tw - 110, align: "right", lineBreak: false });
        doc.moveTo(tx, y + 18).lineTo(right(), y + 18).lineWidth(0.4).strokeColor(LINE).stroke();
        doc.y = y + 20;
      }
    }
    doc.y += 8;
  }

  // ── one big figure ──
  if (d.highlight) {
    ensure(46);
    const y = doc.y;
    doc.roundedRect(left(), y, width(), 38, 6).fill(SOFT);
    doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(9).text(d.highlight.label.toUpperCase(), left() + 14, y + 14, { width: 200, lineBreak: false });
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(18).text(d.highlight.value, left() + width() / 2, y + 9, { width: width() / 2 - 14, align: "right", lineBreak: false });
    doc.y = y + 50;
  }

  // ── notes ──
  for (const n of (Array.isArray(d.notes) ? d.notes : d.notes ? [d.notes] : []).filter((x) => x.text)) {
    const h = textHeight(n.text, width() - 24, "Helvetica", 8.5) + 28;
    ensure(h + 6);
    const y = doc.y;
    doc.roundedRect(left(), y, width(), h, 6).fill(SOFT);
    doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5).text(n.title.toUpperCase(), left() + 12, y + 8, { width: width() - 24 });
    doc.fillColor(INK).font("Helvetica").fontSize(8.5).text(n.text, left() + 12, y + 19, { width: width() - 24 });
    doc.y = y + h + 8;
  }

  // ── signatures ──
  const sigs = d.signatures ?? [];
  if (sigs.length > 0) {
    ensure(70);
    doc.y += 28;
    const gap = 28;
    const w = (width() - gap * (sigs.length - 1)) / sigs.length;
    const y = doc.y;
    sigs.forEach((s, i) => {
      const x = left() + i * (w + gap);
      doc.moveTo(x, y).lineTo(x + w, y).lineWidth(0.6).strokeColor(MUTED).stroke();
      doc.fillColor(MUTED).font("Helvetica").fontSize(8).text(s, x, y + 4, { width: w, lineBreak: false });
    });
    doc.y = y + 22;
  }

  if (d.footerNote) {
    ensure(24);
    doc.fillColor(MUTED).font("Helvetica-Oblique").fontSize(8).text(d.footerNote, left(), doc.y + 4, { width: width(), align: "center" });
  }

  // ── page numbers and watermark, on every page ──
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    if (range.count > 1) doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(`Page ${i + 1} of ${range.count}`, left(), limit() + 4, { width: width(), align: "right", lineBreak: false });
    if (d.watermark) {
      doc.save().rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] }).font("Helvetica-Bold").fontSize(90).fillColor(d.watermarkTone ? TONES[d.watermarkTone].fg : "#9ca3af").fillOpacity(0.12);
      doc.text(d.watermark, 0, doc.page.height / 2 - 50, { width: doc.page.width, align: "center", lineBreak: false });
      doc.restore();
    }
  }
  doc.end();
  return done;
}

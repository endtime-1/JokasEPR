// Pure helpers for the communication hub: fill {{placeholders}} and turn plain text into safe HTML.

export const CHANNELS = ["EMAIL", "SMS", "WHATSAPP"] as const;
export type Channel = (typeof CHANNELS)[number];

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Replace {{name}} with values; unknown names become empty so a customer never sees a raw placeholder. */
export function fillTemplate(text: string, vars: Record<string, string | number | null | undefined>): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_m, key: string) => {
    const v = vars[key];
    return v === null || v === undefined ? "" : String(v);
  });
}

/** Placeholders used in a text, so the screen can warn about ones that are not known. */
export function placeholdersIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g)) out.add(m[1]);
  return [...out];
}

export function textToHtml(text: string, companyName?: string): string {
  const body = escapeHtml(text).replace(/\r?\n/g, "<br>");
  const foot = companyName ? `<hr style="border:none;border-top:1px solid #ddd;margin:20px 0"><p style="color:#777;font-size:12px">${escapeHtml(companyName)}</p>` : "";
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${body}${foot}</div>`;
}

/** Normalise a Ghana-style phone number to international form without "+": 0244123456 -> 233244123456. */
export function normalizePhone(raw: string, defaultCountryCode = "233"): string | null {
  const digits = raw.replace(/[^\d+]/g, "");
  if (!digits) return null;
  let d = digits.startsWith("+") ? digits.slice(1) : digits;
  if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) d = defaultCountryCode + d.slice(1);
  return /^\d{9,15}$/.test(d) ? d : null;
}

export function validEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}

export const SMS_SEGMENT = 160;
export function smsSegments(text: string): number {
  return Math.max(1, Math.ceil(text.length / SMS_SEGMENT));
}

export const DEFAULT_TEMPLATES: Array<{ key: string; name: string; channel: Channel; subject?: string; body: string }> = [
  { key: "payment_reminder", name: "Payment reminder", channel: "EMAIL", subject: "Payment reminder from {{company}}", body: "Dear {{name}},\n\nThis is a friendly reminder that {{amount}} is outstanding on your account with {{company}}.\n\nPlease let us know if you have already paid. Thank you for your business.\n\n{{company}}" },
  { key: "payment_reminder", name: "Payment reminder", channel: "SMS", body: "Dear {{name}}, {{amount}} is outstanding with {{company}}. Kindly settle at your earliest convenience. Thank you." },
  { key: "price_update", name: "Price update", channel: "EMAIL", subject: "Price update from {{company}}", body: "Dear {{name}},\n\nPlease note our prices have been updated. Contact us for the current list.\n\nThank you,\n{{company}}" },
  { key: "price_update", name: "Price update", channel: "SMS", body: "{{company}}: our prices have been updated. Call us for the current list." },
  { key: "thank_you", name: "Thank you", channel: "EMAIL", subject: "Thank you from {{company}}", body: "Dear {{name}},\n\nThank you for your recent purchase. We value your business.\n\n{{company}}" },
  { key: "thank_you", name: "Thank you", channel: "SMS", body: "Dear {{name}}, thank you for buying from {{company}}. We value your business." },
  { key: "general_notice", name: "General notice", channel: "EMAIL", subject: "A notice from {{company}}", body: "Dear {{name}},\n\n\n\n{{company}}" },
  { key: "general_notice", name: "General notice", channel: "WHATSAPP", body: "Hello {{name}}, " }
];

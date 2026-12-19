import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "crypto";

/**
 * Encryption of personal fields (staff national ID, bank account, SSNIT and TIN numbers) before they are stored.
 *
 * AES-256-GCM, so a changed or damaged value is refused rather than decoded into nonsense. The key is FIELD_ENCRYPTION_KEY: its own
 * secret, not the login secret, so changing one never breaks the other. Each value is tied to the KIND of field it was made for, so a
 * stored bank account cannot be moved into the national-ID field and still read back.
 *
 * Plain values still read back as they are. That is deliberate: it makes the conversion of existing records safe to do in steps and to
 * repeat. A server with no key stores new values as they are (development and tests); the live server must have one.
 *
 * THE KEY MUST BE KEPT SAFE AND SEPARATELY BACKED UP: without it, protected values cannot be recovered, from any backup.
 */
export const ENC_PREFIX = "enc:v1:";
export const MIN_KEY_LENGTH = 32;

/** The staff fields that are protected. The same kinds are copied onto pay-run lines, which therefore use the same labels. */
export const STAFF_SENSITIVE_FIELDS = ["nationalId", "bankAccount", "ssnitNumber", "tinNumber"] as const;

function rawKey(): string | undefined {
  const value = process.env.FIELD_ENCRYPTION_KEY;
  return value && value.length > 0 ? value : undefined;
}

function key(): Buffer | null {
  const value = rawKey();
  if (!value) return null;
  if (value.length < MIN_KEY_LENGTH) throw new Error(`FIELD_ENCRYPTION_KEY is too short: use at least ${MIN_KEY_LENGTH} random characters.`);
  return Buffer.from(hkdfSync("sha256", value, "field-crypto-v1", "personal data fields", 32));
}

export function fieldEncryptionConfigured(): boolean {
  return rawKey() !== undefined;
}

export function isEncrypted(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}

const label = (field: string) => `staff.${field}`;

/** Encrypts one value. Nothing, an empty value, or an already-protected one is left as it is; with no key the value is stored as it is. */
export function encryptField(plain: string | null | undefined, field: string): string | null | undefined {
  if (plain === null || plain === undefined || plain === "" || isEncrypted(plain)) return plain;
  const k = key();
  if (!k) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  cipher.setAAD(Buffer.from(label(field)));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${ENC_PREFIX}${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${data.toString("base64url")}`;
}

/** The real value. A value that was never protected is returned as it is. Throws if it is protected and cannot be read. */
export function decryptField(stored: string | null | undefined, field: string): string | null | undefined {
  if (!isEncrypted(stored)) return stored;
  const k = key();
  if (!k) throw new Error("FIELD_ENCRYPTION_KEY is not set on this server, so protected values cannot be read.");
  const [iv, tag, data] = stored.slice(ENC_PREFIX.length).split(".");
  if (!iv || !tag || !data) throw new Error("A protected value is damaged.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(label(field)));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("A protected value could not be read: it was changed, damaged, or made with a different key.");
  }
}

/** Shorter than this, even four characters would give away most of the value, so none are shown. */
const MIN_LENGTH_TO_SHOW_END = 8;

/** "••••1234": the last four characters of a long value, to show that it exists without showing it. A short value shows "••••" only. */
export function maskField(stored: string | null | undefined, field: string): string | null | undefined {
  if (stored === null || stored === undefined || stored === "") return stored;
  let plain: string;
  try {
    plain = decryptField(stored, field) ?? "";
  } catch {
    return "••••"; // cannot be read: show that there is something, and nothing more
  }
  return plain.length >= MIN_LENGTH_TO_SHOW_END ? `••••${plain.slice(-4)}` : "••••";
}

type Row = Record<string, unknown>;
const mapFields = <T extends Row>(row: T, fields: readonly string[], fn: (value: string, field: string) => unknown): T => {
  const copy: Row = { ...row };
  for (const f of fields) if (typeof copy[f] === "string") copy[f] = fn(copy[f] as string, f);
  return copy as T;
};

/** A copy of the row with those fields protected. */
export const encryptFields = <T extends Row>(row: T, fields: readonly string[] = STAFF_SENSITIVE_FIELDS) => mapFields(row, fields, (v, f) => encryptField(v, f));
/** A copy of the row with those fields readable. */
export const decryptFields = <T extends Row>(row: T, fields: readonly string[] = STAFF_SENSITIVE_FIELDS) => mapFields(row, fields, (v, f) => decryptField(v, f));
/** A copy of the row with those fields shown as the last four characters only. */
export const maskFields = <T extends Row>(row: T, fields: readonly string[] = STAFF_SENSITIVE_FIELDS) => mapFields(row, fields, (v, f) => maskField(v, f));

/** A copy of the row where only values that ARE protected are shown masked (a value that was never protected is left as it is). */
export const maskEncryptedFields = <T extends Row>(row: T, fields: readonly string[] = STAFF_SENSITIVE_FIELDS) =>
  mapFields(row, fields, (v, f) => (isEncrypted(v) ? maskField(v, f) : v));

/** A form that shows a hidden value must never send it back as the new value: that would overwrite the real one with dots. */
export function refuseHiddenValues(row: Row, fields: readonly string[] = STAFF_SENSITIVE_FIELDS): void {
  for (const f of fields) {
    const v = row[f];
    if (typeof v === "string" && v.includes("•")) throw new Error(`That ${f} looks like a hidden value (dots). Leave the box empty to keep the current one, or type the real value.`);
  }
}

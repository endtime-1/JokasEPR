import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "crypto";
import { InternalServerErrorException } from "@nestjs/common";

/**
 * Encrypts small secrets (a company's payment provider key) before they are stored. AES-256-GCM, so a changed or
 * damaged value is refused rather than decoded into nonsense. The key comes from FIN_SECRETS_KEY, falling back to the
 * server's link secret / login secret, which every install already has. Changing that secret makes stored keys unreadable:
 * each company would then re-enter its provider key.
 */
function key(): Buffer {
  const base = process.env.FIN_SECRETS_KEY || process.env.FIN_LINK_SECRET || process.env.JWT_ACCESS_SECRET;
  if (!base || base.length < 16) throw new InternalServerErrorException("Stored secrets are not configured on this server.");
  return Buffer.from(hkdfSync("sha256", base, "fin-secrets-v1", "fin provider keys", 32));
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${enc.toString("base64url")}`;
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, data] = stored.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new InternalServerErrorException("A stored secret is damaged.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new InternalServerErrorException("A stored secret could not be read. Enter it again in settings.");
  }
}

import { randomBytes } from "crypto";
import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { encryptSecret } from "./fin-secrets";

/** A company's own online payment (Paystack) account. The key is stored encrypted and never sent back to the browser. */
@Injectable()
export class FinProviderSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService
  ) {}

  async get(companyId: string) {
    const row = await this.prisma.finProviderSetting.findUnique({ where: { companyId } });
    const serverWide = (process.env.PAYSTACK_SECRET_KEY ?? "").length >= 10;
    if (!row) return { connected: false, enabled: false, keyLast4: null, webhookPath: null, usingServerAccount: serverWide };
    return {
      connected: true,
      enabled: row.enabled,
      keyLast4: row.keyLast4,
      // The company pastes this address (with the site's own domain in front) into its Paystack dashboard.
      webhookPath: `/api/v1/fin/webhooks/paystack/${row.webhookToken}`,
      usingServerAccount: false
    };
  }

  async save(companyId: string, userId: string, dto: { secretKey?: string; enabled?: boolean }, meta: RequestMeta) {
    const existing = await this.prisma.finProviderSetting.findUnique({ where: { companyId } });
    const key = dto.secretKey?.trim();
    if (key !== undefined && key !== "") {
      if (!/^sk_(live|test)_[A-Za-z0-9]{10,}$/.test(key)) throw new BadRequestException("That does not look like a Paystack secret key. It starts with sk_live_ or sk_test_.");
    } else if (!existing) {
      throw new BadRequestException("Enter the Paystack secret key.");
    }
    await this.prisma.$transaction(async (tx) => {
      const data = {
        ...(key ? { secretKeyEnc: encryptSecret(key), keyLast4: key.slice(-4) } : {}),
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
        updatedById: userId
      };
      if (existing) {
        await tx.finProviderSetting.update({ where: { id: existing.id }, data });
      } else {
        await tx.finProviderSetting.create({
          data: { companyId, secretKeyEnc: encryptSecret(key!), keyLast4: key!.slice(-4), webhookToken: randomBytes(24).toString("hex"), enabled: dto.enabled ?? true, updatedById: userId }
        });
      }
      await this.audit.write(
        { companyId, userId, area: "settings", action: existing ? "UPDATE" : "CREATE", entityType: "FinProviderSetting", summary: existing ? "Updated the online payment account" : "Connected an online payment account", after: { keyChanged: !!key, enabled: dto.enabled ?? null }, ...meta },
        tx
      );
    });
    return this.get(companyId);
  }

  async remove(companyId: string, userId: string, meta: RequestMeta) {
    const existing = await this.prisma.finProviderSetting.findUnique({ where: { companyId } });
    if (!existing) return this.get(companyId);
    await this.prisma.$transaction(async (tx) => {
      await tx.finProviderSetting.delete({ where: { id: existing.id } });
      await this.audit.write({ companyId, userId, area: "settings", action: "DELETE", entityType: "FinProviderSetting", summary: "Disconnected the online payment account", ...meta }, tx);
    });
    return this.get(companyId);
  }
}

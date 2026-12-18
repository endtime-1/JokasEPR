import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import bcrypt from "bcryptjs";
import QRCode from "qrcode";
import { AuthenticatedUser } from "@jokas/shared";
import { AuditService } from "../audit/audit.service";
import { decryptSecret, encryptSecret } from "../fin/fin-secrets";
import { PrismaService } from "../prisma/prisma.service";
import { generateRecoveryCodes, generateSecret, hashRecoveryCode, otpauthUrl, verifyCode } from "./totp";

const ISSUER = "Akoko ERP";

type Context = { ipAddress?: string; userAgent?: string };

/**
 * Two-step sign-in with an authenticator app. It is opt-in per person: until someone turns it on, their sign-in is unchanged.
 * The secret is stored encrypted; recovery codes are stored only as hashes and each works once.
 */
@Injectable()
export class TwoFactorService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async status(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { totpEnabledAt: true, totpRecovery: true } });
    return { enabled: !!u.totpEnabledAt, enabledAt: u.totpEnabledAt, recoveryCodesLeft: u.totpEnabledAt ? recoveryList(u.totpRecovery).length : 0 };
  }

  /** Starts turning it on: a new secret, shown once as a QR code and as text. Nothing changes at sign-in until the first code is confirmed. */
  async setup(user: AuthenticatedUser) {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { totpEnabledAt: true } });
    if (row.totpEnabledAt) throw new BadRequestException("Two-factor sign-in is already on. Turn it off first to set it up again.");
    const secret = generateSecret();
    await this.prisma.user.update({ where: { id: user.id }, data: { totpPending: encryptSecret(secret) } });
    const url = otpauthUrl(secret, user.email, ISSUER);
    return { secret, otpauthUrl: url, qrDataUrl: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
  }

  /** The first code from the app proves it was set up properly. Then it is on, and the one-time recovery codes are shown (only now). */
  async enable(user: AuthenticatedUser, code: string, context: Context) {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { totpEnabledAt: true, totpPending: true } });
    if (row.totpEnabledAt) throw new BadRequestException("Two-factor sign-in is already on.");
    if (!row.totpPending) throw new BadRequestException("Start the setup first.");
    const secret = decryptSecret(row.totpPending);
    const step = verifyCode(secret, code);
    if (step === null) throw new BadRequestException("That code is not right. Check the app and try the new code it shows.");
    const codes = generateRecoveryCodes();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { totpSecret: row.totpPending, totpPending: null, totpEnabledAt: new Date(), totpLastStep: step, totpRecovery: codes.map(hashRecoveryCode).join(",") }
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "UPDATE", entityType: "User", entityId: user.id, summary: "Turned on two-factor sign-in", ipAddress: context.ipAddress, userAgent: context.userAgent });
    return { recoveryCodes: codes };
  }

  /** Turning it off needs the password and a current code (or a recovery code), so a borrowed session cannot remove it. */
  async disable(user: AuthenticatedUser, password: string, code: string, context: Context) {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!row.totpEnabledAt) throw new BadRequestException("Two-factor sign-in is not on.");
    if (!(await bcrypt.compare(password, row.passwordHash))) throw new UnauthorizedException("The password is not right.");
    if (!(await this.checkCode(row, code))) throw new UnauthorizedException("That code is not right.");
    await this.clear(user.id);
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, action: "UPDATE", entityType: "User", entityId: user.id, summary: "Turned off two-factor sign-in", ipAddress: context.ipAddress, userAgent: context.userAgent });
    return { enabled: false };
  }

  /** For a lost phone: someone who manages users switches it off for that person, who then signs in with the password and can set it up again. */
  async adminReset(actor: AuthenticatedUser, targetUserId: string, context: Context) {
    if (!actor.permissions.includes("identity.manage") && !actor.roles.includes("SUPER_ADMIN")) throw new ForbiddenException("Only someone who manages users can reset two-factor sign-in.");
    const target = await this.prisma.user.findFirst({ where: { id: targetUserId, companyId: actor.companyId, deletedAt: null }, select: { id: true, email: true, totpEnabledAt: true } });
    if (!target) throw new NotFoundException("User not found.");
    if (!target.totpEnabledAt) throw new BadRequestException("Two-factor sign-in is not on for this person.");
    await this.clear(target.id);
    await this.prisma.refreshToken.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.write({ companyId: actor.companyId, actorUserId: actor.id, action: "UPDATE", entityType: "User", entityId: target.id, summary: `Reset two-factor sign-in for ${target.email}`, ipAddress: context.ipAddress, userAgent: context.userAgent });
    return { enabled: false };
  }

  /** At sign-in: a code from the app, or one unused recovery code. Each success is used up so it cannot be replayed. */
  async verifyLogin(userId: string, code: string): Promise<boolean> {
    const row = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!row || !row.totpEnabledAt) return false;
    return this.checkCode(row, code);
  }

  private async checkCode(row: { id: string; totpSecret: string | null; totpLastStep: number | null; totpRecovery: string | null }, code: string): Promise<boolean> {
    const given = (code ?? "").trim();
    if (!row.totpSecret || !given) return false;
    const step = verifyCode(decryptSecret(row.totpSecret), given, Date.now(), row.totpLastStep);
    if (step !== null) {
      // Only the first request to use this step wins, so one code cannot be spent twice at the same moment.
      const claimed = await this.prisma.user.updateMany({ where: { id: row.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step } });
      return claimed.count === 1;
    }
    const hash = hashRecoveryCode(given);
    const list = recoveryList(row.totpRecovery);
    if (!list.includes(hash)) return false;
    const claimed = await this.prisma.user.updateMany({ where: { id: row.id, totpRecovery: row.totpRecovery }, data: { totpRecovery: list.filter((h) => h !== hash).join(",") } });
    return claimed.count === 1;
  }

  private async clear(userId: string) {
    await this.prisma.user.update({ where: { id: userId }, data: { totpSecret: null, totpPending: null, totpEnabledAt: null, totpLastStep: null, totpRecovery: null } });
  }
}

function recoveryList(value: string | null | undefined): string[] {
  return value ? value.split(",").filter(Boolean) : [];
}

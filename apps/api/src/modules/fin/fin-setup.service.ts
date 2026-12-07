import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";

export type SetupStep = {
  key: "profile" | "chart" | "paymentAccounts" | "goLive" | "opening" | "periodLock";
  label: string;
  /** The step must be done before setup can be marked complete. */
  required: boolean;
  done: boolean;
  /** Where in the portal this step is done. */
  href: string;
  hint: string;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Parses a YYYY-MM-DD date that really exists (rejects 2027-02-30). */
export function parseGoLiveDate(value: string): Date {
  if (!DATE_ONLY.test(value)) throw new BadRequestException("Enter the go-live date as YYYY-MM-DD.");
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException("That date does not exist.");
  }
  return d;
}

/** The guided "set up this company's books" checklist. One finance setup per company. */
@Injectable()
export class FinSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FinAuditService
  ) {}

  async status(companyId: string) {
    const settings = await this.prisma.finSettings.upsert({ where: { companyId }, update: {}, create: { companyId } });
    const [accounts, paymentAccounts, openingEntries, lock] = await Promise.all([
      this.prisma.finAccount.count({ where: { companyId } }),
      this.prisma.finPaymentAccount.count({ where: { companyId, isActive: true } }),
      this.prisma.finJournalEntry.count({ where: { companyId, sourceModule: { startsWith: "FIN_OPENING" } } }),
      this.prisma.finPeriodLock.findFirst({ where: { companyId }, orderBy: { createdAt: "desc" } })
    ]);

    const steps: SetupStep[] = [
      {
        key: "profile",
        label: "Business details",
        required: true,
        done: settings.businessName.trim().length > 0,
        href: "/fin/settings",
        hint: "Business name, TIN, address, currency and the start of your financial year."
      },
      {
        key: "chart",
        label: "Chart of accounts",
        required: true,
        done: accounts > 0,
        href: "/fin/accounting/chart-of-accounts",
        hint: "Use the poultry and feed template, then adjust it to suit this company."
      },
      {
        key: "paymentAccounts",
        label: "Cash, bank and mobile money accounts",
        required: true,
        done: paymentAccounts > 0,
        href: "/fin/banking",
        hint: "Add every account money moves through, such as the cash box, each bank account and each MoMo wallet."
      },
      {
        key: "goLive",
        label: "Go-live date",
        required: true,
        done: settings.goLiveDate !== null,
        href: "/fin/setup",
        hint: "The first day this company's books are kept here. Nothing earlier is entered except the opening balances."
      },
      {
        key: "opening",
        label: "Opening balances",
        required: false,
        done: openingEntries > 0,
        href: "/fin/accounting/opening",
        hint: "What the company owned and owed on the day before go-live. Can be done after setup is marked complete."
      },
      {
        key: "periodLock",
        label: "Close old periods",
        required: false,
        done: !!lock?.lockedThrough,
        href: "/fin/accounting/periods",
        hint: "Optional. Lock dates that have been reviewed so nobody can post into them."
      }
    ];

    return {
      companyId,
      complete: settings.setupCompletedAt !== null,
      completedAt: settings.setupCompletedAt,
      goLiveDate: settings.goLiveDate ? settings.goLiveDate.toISOString().slice(0, 10) : null,
      canComplete: steps.filter((s) => s.required).every((s) => s.done),
      steps
    };
  }

  /** Sets the go-live date. Once setup is complete it can only be set if it was never chosen. */
  async setGoLive(companyId: string, userId: string, date: string, meta: RequestMeta) {
    const parsed = parseGoLiveDate(date);
    const current = await this.prisma.finSettings.upsert({ where: { companyId }, update: {}, create: { companyId } });
    if (current.setupCompletedAt && current.goLiveDate) {
      throw new BadRequestException("Setup is already complete, so the go-live date can no longer be changed.");
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.finSettings.update({ where: { id: current.id }, data: { goLiveDate: parsed, updatedById: userId } });
      await this.audit.write(
        {
          companyId,
          userId,
          area: "settings",
          action: "UPDATE",
          entityType: "FinSettings",
          entityId: current.id,
          summary: `Set the go-live date to ${date}`,
          before: { goLiveDate: current.goLiveDate ? current.goLiveDate.toISOString().slice(0, 10) : null },
          after: { goLiveDate: date },
          ...meta
        },
        tx
      );
    });
    return this.status(companyId);
  }

  /** Marks setup complete. Refused while a required step is still open. Safe to repeat. */
  async complete(companyId: string, userId: string, meta: RequestMeta) {
    const before = await this.status(companyId);
    if (before.complete) return before;
    if (!before.canComplete) {
      const open = before.steps.filter((s) => s.required && !s.done).map((s) => s.label);
      throw new BadRequestException(`Finish these steps first: ${open.join(", ")}.`);
    }
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.finSettings.findUniqueOrThrow({ where: { companyId } });
      await tx.finSettings.update({ where: { id: row.id }, data: { setupCompletedAt: new Date(), setupCompletedById: userId } });
      await this.audit.write(
        {
          companyId,
          userId,
          area: "settings",
          action: "UPDATE",
          entityType: "FinSettings",
          entityId: row.id,
          summary: "Marked the finance setup complete",
          ...meta
        },
        tx
      );
    });
    return this.status(companyId);
  }
}

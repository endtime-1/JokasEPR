import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { RequestMeta } from "./fin-audit.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, pesewasToNumber, toPesewas } from "./fin-money";

const SOURCE = "FIN_OTHER_INCOME";

export type OtherIncomeInput = { date: string; amount: string | number; accountId: string; paymentAccountId: string; receivedFrom?: string; description: string; clientKey: string };

/** Money received that is not paying an invoice (rent, manure sales, interest...): Dr the money account, Cr an income account. */
@Injectable()
export class FinOtherIncomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: FinLedgerService
  ) {}

  async create(companyId: string, userId: string, dto: OtherIncomeInput, meta: RequestMeta) {
    const amount = toPesewas(dto.amount, "The amount");
    if (amount <= 0) throw new BadRequestException("Enter an amount above zero.");
    const [account, money] = await Promise.all([
      this.prisma.finAccount.findFirst({ where: { id: dto.accountId, companyId, type: "REVENUE", isActive: true, isPostable: true } }),
      this.prisma.finPaymentAccount.findFirst({ where: { id: dto.paymentAccountId, companyId, isActive: true } })
    ]);
    if (!account) throw new BadRequestException("Choose an income account.");
    if (!money) throw new BadRequestException("Choose the cash, bank or mobile money account it went into.");
    const from = dto.receivedFrom?.trim();
    // The key sent by the screen makes a double click post once.
    const entry = await this.ledger.post({
      companyId,
      userId,
      entryDate: parseDay(dto.date),
      description: `${dto.description.trim()}${from ? ` (from ${from})` : ""}`.slice(0, 240),
      sourceModule: SOURCE,
      sourceId: dto.clientKey,
      lines: [{ accountId: money.ledgerAccountId, debit: pesewasToDecimal(amount) }, { accountId: account.id, credit: pesewasToDecimal(amount) }],
      meta
    });
    return { id: entry.id, reference: entry.reference };
  }

  async list(companyId: string) {
    const rows = await this.prisma.finJournalEntry.findMany({
      where: { companyId, sourceModule: SOURCE },
      include: { lines: { include: { account: { select: { name: true, type: true } } } } },
      orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
      take: 200
    });
    return rows.map((e) => ({
      id: e.id,
      reference: e.reference,
      date: dayString(e.entryDate),
      description: e.description,
      status: e.status,
      amount: pesewasToNumber(decimalToPesewas(e.totalDebit)),
      incomeAccount: e.lines.find((l) => l.account.type === "REVENUE")?.account.name ?? "",
      moneyAccount: e.lines.find((l) => l.account.type === "ASSET")?.account.name ?? ""
    }));
  }
}

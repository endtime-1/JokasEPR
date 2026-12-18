import { ForbiddenException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { decimalToPesewas, pesewasToDecimal } from "./fin-money";

/** What a company does when someone accepts or posts something they entered themselves. */
export type SelfApproval = "FLAG" | "LIMIT" | "NEVER";

/**
 * The company's rule for approving your own work in the books. Pure, so it can be checked on its own.
 *  - People who may approve their own work (the owner, or anyone given the Own Work Approver role) are never held back.
 *  - FLAG: allowed; the owner's review lists it.
 *  - LIMIT: allowed up to the limit; above it, someone else must.
 *  - NEVER: someone else must.
 * Returns the refusal to show, or null when it is allowed.
 */
export function ownWorkRefusal(input: { policy: string; limitPesewas: number; amountPesewas: number; mayApproveOwn: boolean; what: string }): string | null {
  if (input.mayApproveOwn) return null;
  const hint = "Ask a colleague to do it, or ask the owner to give you the Own Work Approver role.";
  if (input.policy === "NEVER") return `You entered ${input.what} yourself, so a different person has to do this. ${hint}`;
  if (input.policy === "LIMIT" && input.amountPesewas > input.limitPesewas) {
    return `You entered ${input.what} yourself. You may do this for your own work only up to ${pesewasToDecimal(input.limitPesewas)}, and this is ${pesewasToDecimal(input.amountPesewas)}, so a different person has to do it. ${hint}`;
  }
  return null;
}

/** Looks up the company's rule and applies it. Throws when the person is not allowed. */
export async function refuseOwnWorkInBooks(prisma: PrismaService, companyId: string, input: { amount: { toString(): string } | string; mayApproveOwn: boolean; what: string }): Promise<void> {
  if (input.mayApproveOwn) return;
  const s = await prisma.finSettings.findUnique({ where: { companyId }, select: { selfApproval: true, selfApprovalLimit: true } });
  const refusal = ownWorkRefusal({
    policy: s?.selfApproval ?? "FLAG",
    limitPesewas: decimalToPesewas((s?.selfApprovalLimit ?? "0") as never),
    amountPesewas: decimalToPesewas(input.amount as never),
    mayApproveOwn: false,
    what: input.what
  });
  if (refusal) throw new ForbiddenException(refusal);
}

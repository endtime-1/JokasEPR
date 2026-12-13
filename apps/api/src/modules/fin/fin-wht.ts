import { FinDb } from "./fin-audit.service";

type WhtRole = "wht_payable" | "wht_receivable" | "pension_payable" | "fx_gain_loss" | "claims_payable";

const SETUP: Record<WhtRole, { type: "LIABILITY" | "ASSET" | "EXPENSE"; codes: string[]; parent: string; name: string; description: string }> = {
  wht_payable: { type: "LIABILITY", codes: ["2190", "2195", "2199"], parent: "2100", name: "Withholding Tax Payable", description: "Tax held back from suppliers, owed to the tax authority" },
  pension_payable: { type: "LIABILITY", codes: ["2155", "2156", "2157"], parent: "2100", name: "Pension Payable", description: "Employee pension contributions taken from pay, owed to the pension trustee" },
  claims_payable: { type: "LIABILITY", codes: ["2175", "2176", "2177"], parent: "2100", name: "Staff Claims Payable", description: "Money owed to staff who paid for business costs out of their own pocket, until it is paid back" },
  fx_gain_loss: { type: "EXPENSE", codes: ["6990", "6991", "6999"], parent: "6000", name: "Foreign Exchange Gain / Loss", description: "Exchange differences on foreign-currency receipts, payments and revaluation. A credit balance is a net gain." },
  wht_receivable: { type: "ASSET", codes: ["1420", "1425", "1429"], parent: "1400", name: "Withholding Tax Receivable", description: "Tax customers held back from us; a credit against our own tax" }
};

/**
 * The ledger account a withholding entry posts to, found by its role. A book that has never used withholding gets
 * the account on first use: an existing "Withholding Tax Receivable" is adopted, otherwise a new one is created
 * under the usual heading. Nothing here posts money.
 */
export async function ensureWhtAccount(db: FinDb, companyId: string, userId: string, role: WhtRole): Promise<string> {
  const have = await db.finAccount.findFirst({ where: { companyId, systemRole: role }, select: { id: true } });
  if (have) return have.id;
  const spec = SETUP[role];
  // An account with the usual name and no role yet (the standard chart already has one) is adopted.
  const adopt = await db.finAccount.findFirst({ where: { companyId, name: spec.name, type: spec.type, systemRole: null }, select: { id: true } });
  if (adopt) {
    await db.finAccount.update({ where: { id: adopt.id }, data: { systemRole: role, isActive: true, updatedById: userId } });
    return adopt.id;
  }
  const parent = await db.finAccount.findFirst({ where: { companyId, code: spec.parent, type: spec.type, isPostable: false }, select: { id: true } });
  for (const code of spec.codes) {
    const taken = await db.finAccount.findFirst({ where: { companyId, code }, select: { id: true } });
    if (taken) continue;
    const created = await db.finAccount.create({
      data: { companyId, code, name: spec.name, type: spec.type, parentId: parent?.id ?? null, isPostable: true, isActive: true, systemRole: role, description: spec.description, createdById: userId }
    });
    return created.id;
  }
  throw new Error(`Could not set up the ${spec.name} account: the codes ${spec.codes.join(", ")} are all in use. Create the account in the chart of accounts and give it the role ${role}.`);
}

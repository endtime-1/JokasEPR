import { PrismaService } from "../prisma/prisma.service";

/** Who recorded something in the main software, and when. */
export type Origin = { userId: string | null; name: string | null; at: Date };
type Row = { id: string; createdById: string | null; createdAt: Date };

/**
 * For each inbox item: the person who typed the original record into the rest of the system, and when. This is read from the
 * record itself each time, so it can never drift from it. A record that was removed there has no origin any more.
 */
const FINDERS: Record<string, (p: PrismaService, companyId: string, ids: string[]) => Promise<Row[]>> = {
  SALES_PAYMENT: (p, c, ids) => p.payment.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  FINANCE_CUSTOMER_PAYMENT: (p, c, ids) => p.customerPayment.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  PROCUREMENT_PAYMENT: (p, c, ids) => p.procurementPayment.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  FINANCE_SUPPLIER_PAYMENT: (p, c, ids) => p.supplierPayment.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  SUPPLIER_INVOICE: (p, c, ids) => p.supplierInvoice.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  OLD_EXPENSE: (p, c, ids) => p.expense.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  EGG_SALE: (p, c, ids) => p.eggSale.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  SOYA_SALE: (p, c, ids) => p.soyaSalesLink.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  MAINTENANCE_COST: (p, c, ids) => p.maintenanceCost.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  POULTRY_COST: (p, c, ids) => p.poultryCostRecord.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  OLD_INCOME: (p, c, ids) => p.revenue.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } }),
  SALES_INVOICE: (p, c, ids) => p.invoice.findMany({ where: { companyId: c, id: { in: ids } }, select: { id: true, createdById: true, createdAt: true } })
};

export async function userNames(prisma: PrismaService, companyId: string, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (unique.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { companyId, id: { in: unique } }, select: { id: true, fullName: true } });
  return new Map(users.map((u) => [u.id, u.fullName]));
}

/** Keyed by `${source}:${sourceId}`. */
export async function readOrigins(prisma: PrismaService, companyId: string, items: { source: string; sourceId: string }[]): Promise<Map<string, Origin>> {
  const bySource = new Map<string, string[]>();
  for (const i of items) bySource.set(i.source, [...(bySource.get(i.source) ?? []), i.sourceId]);
  const rows = new Map<string, Row>();
  await Promise.all(
    [...bySource.entries()].map(async ([source, ids]) => {
      const find = FINDERS[source];
      if (!find) return;
      for (const r of await find(prisma, companyId, ids)) rows.set(`${source}:${r.id}`, r);
    })
  );
  const names = await userNames(prisma, companyId, [...rows.values()].map((r) => r.createdById));
  const out = new Map<string, Origin>();
  for (const [key, r] of rows) out.set(key, { userId: r.createdById, name: r.createdById ? names.get(r.createdById) ?? null : null, at: r.createdAt });
  return out;
}

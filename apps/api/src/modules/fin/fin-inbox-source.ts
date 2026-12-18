import { PrismaService } from "../prisma/prisma.service";

/** One money event recorded somewhere else in the system. */
export type InboxEvent = {
  kind: "CUSTOMER_PAYMENT" | "SUPPLIER_PAYMENT" | "SUPPLIER_BILL" | "EXPENSE" | "SALE";
  source: "SALES_PAYMENT" | "FINANCE_CUSTOMER_PAYMENT" | "PROCUREMENT_PAYMENT" | "FINANCE_SUPPLIER_PAYMENT" | "SUPPLIER_INVOICE" | "OLD_EXPENSE" | "EGG_SALE" | "SOYA_SALE" | "MAINTENANCE_COST" | "POULTRY_COST" | "OLD_INCOME" | "SALES_INVOICE";
  sourceId: string;
  sourceRef: string;
  eventDate: Date;
  partyName: string;
  amount: string;
  method: string | null;
  detail: string | null;
  /** Decides which company's books it goes to. Null goes to the default books. */
  branchId: string | null;
};

/** Read-only look at the other modules: everything confirmed there, dated on or after `since`. */
export async function readInboxEvents(prisma: PrismaService, companyId: string, since: Date): Promise<InboxEvent[]> {
  const base = { companyId, deletedAt: null };
  const [salesPayments, customerPayments, procurementPayments, supplierPayments, supplierInvoices, expenses, eggSales, soyaSales, maintenance, flockCosts, income, saleInvoices] = await Promise.all([
    // A credit note is not money received.
    prisma.payment.findMany({ where: { ...base, status: "POSTED", method: { not: "CREDIT_NOTE" }, paymentDate: { gte: since } }, include: { customer: { select: { name: true } }, invoice: { select: { invoiceNumber: true } } } }),
    prisma.customerPayment.findMany({ where: { ...base, paymentMethod: { not: "CREDIT_NOTE" }, paymentDate: { gte: since } } }),
    prisma.procurementPayment.findMany({ where: { ...base, paymentDate: { gte: since } }, include: { supplier: { select: { name: true } } } }),
    prisma.supplierPayment.findMany({ where: { ...base, paymentDate: { gte: since } } }),
    prisma.supplierInvoice.findMany({ where: { ...base, status: { in: ["APPROVED", "PAID"] }, invoiceDate: { gte: since } }, include: { supplier: { select: { name: true } } } }),
    // Procurement makes an automatic copy of each of its payments as a "PRC-" expense: the payment itself is what counts.
    prisma.expense.findMany({ where: { ...base, status: "APPROVED", expenseDate: { gte: since }, reference: { not: { startsWith: "PRC-" } } }, include: { category: { select: { name: true } } } }),
    prisma.eggSale.findMany({ where: { ...base, saleDate: { gte: since } } }),
    prisma.soyaSalesLink.findMany({ where: { ...base, status: "POSTED", saleDate: { gte: since } }, include: { product: { select: { name: true } } } }),
    // Spare parts, and feed, drugs and vaccines given to flocks, are stock already paid for: taking them again would count the money twice.
    prisma.maintenanceCost.findMany({ where: { ...base, status: "COMPLETED", costType: { notIn: ["SPARE_PART"] }, costDate: { gte: since } } }),
    prisma.poultryCostRecord.findMany({ where: { ...base, status: "APPROVED", costType: { notIn: ["FEED", "MEDICATION", "VACCINATION"] }, costDate: { gte: since } } }),
    prisma.revenue.findMany({ where: { ...base, revenueDate: { gte: since } } }),
    // Feed and other product sales.
    prisma.invoice.findMany({ where: { ...base, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID", "OVERDUE"] }, invoiceDate: { gte: since } }, include: { customer: { select: { name: true } }, salesOrder: { select: { items: { select: { quantity: true, product: { select: { name: true } } } } } } } })
  ]);

  // Records with no branch of their own follow the branch of whoever entered them.
  const invoiceIds = customerPayments.map((p) => p.invoiceId).filter((x): x is string => !!x);
  const invoices = invoiceIds.length ? await prisma.invoice.findMany({ where: { companyId, id: { in: invoiceIds } }, select: { id: true, branchId: true } }) : [];
  const invoiceBranch = new Map(invoices.map((i) => [i.id, i.branchId]));
  const userIds = [...customerPayments, ...procurementPayments, ...supplierPayments, ...supplierInvoices, ...expenses].map((r) => r.createdById).filter((x): x is string => !!x);
  const users = userIds.length ? await prisma.user.findMany({ where: { companyId, id: { in: [...new Set(userIds)] } }, select: { id: true, branchId: true } }) : [];
  const userBranch = new Map(users.map((u) => [u.id, u.branchId]));
  const by = (id: string | null) => (id ? (userBranch.get(id) ?? null) : null);

  const out: InboxEvent[] = [];
  for (const p of salesPayments) {
    out.push({ kind: "CUSTOMER_PAYMENT", source: "SALES_PAYMENT", sourceId: p.id, sourceRef: p.paymentNumber, eventDate: p.paymentDate, partyName: p.customer.name, amount: String(p.amount), method: p.method, detail: p.invoice ? `For sales invoice ${p.invoice.invoiceNumber}` : null, branchId: p.branchId });
  }
  for (const p of customerPayments) {
    out.push({ kind: "CUSTOMER_PAYMENT", source: "FINANCE_CUSTOMER_PAYMENT", sourceId: p.id, sourceRef: p.reference, eventDate: p.paymentDate, partyName: p.customerName, amount: String(p.amount), method: p.paymentMethod, detail: p.description, branchId: (p.invoiceId ? invoiceBranch.get(p.invoiceId) : null) ?? by(p.createdById) });
  }
  for (const p of procurementPayments) {
    out.push({ kind: "SUPPLIER_PAYMENT", source: "PROCUREMENT_PAYMENT", sourceId: p.id, sourceRef: p.reference, eventDate: p.paymentDate, partyName: p.supplier.name, amount: String(p.amount), method: p.paymentMethod, detail: p.description, branchId: by(p.createdById) });
  }
  for (const p of supplierPayments) {
    out.push({ kind: "SUPPLIER_PAYMENT", source: "FINANCE_SUPPLIER_PAYMENT", sourceId: p.id, sourceRef: p.reference, eventDate: p.paymentDate, partyName: p.supplierName, amount: String(p.amount), method: p.paymentMethod, detail: p.description, branchId: by(p.createdById) });
  }
  for (const b of supplierInvoices) {
    out.push({ kind: "SUPPLIER_BILL", source: "SUPPLIER_INVOICE", sourceId: b.id, sourceRef: b.invoiceNumber, eventDate: b.invoiceDate, partyName: b.supplier.name, amount: String(b.totalAmount), method: null, detail: Number(b.taxAmount) > 0 ? `Includes tax of ${String(b.taxAmount)}. ${b.notes ?? ""}` : b.notes, branchId: by(b.createdById) });
  }
  for (const e of expenses) {
    out.push({ kind: "EXPENSE", source: "OLD_EXPENSE", sourceId: e.id, sourceRef: e.reference, eventDate: e.expenseDate, partyName: e.vendorName ?? e.category.name, amount: String(e.amount), method: e.paymentMethod, detail: `${e.category.name}: ${e.description}`, branchId: e.branchId ?? by(e.createdById) });
  }
  // An egg sale with no branch of its own belongs to the branch of the store it was sold from.
  const storeIds = [...new Set(eggSales.filter((s) => !s.branchId).map((s) => s.warehouseId))];
  const stores = storeIds.length ? await prisma.warehouse.findMany({ where: { companyId, id: { in: storeIds } }, select: { id: true, branchId: true } }) : [];
  const storeBranch = new Map(stores.map((w) => [w.id, w.branchId]));
  for (const s of eggSales) {
    out.push({ kind: "SALE", source: "EGG_SALE", sourceId: s.id, sourceRef: s.saleNumber, eventDate: s.saleDate, partyName: s.buyerName?.trim() || "Egg buyer", amount: String(s.totalAmount), method: null, detail: `${String(s.quantityCrates)} crates of eggs at ${Number(s.unitPriceCrate).toFixed(2)}`, branchId: s.branchId ?? storeBranch.get(s.warehouseId) ?? null });
  }
  for (const s of soyaSales) {
    out.push({ kind: "SALE", source: "SOYA_SALE", sourceId: s.id, sourceRef: `SOYA-${s.id.slice(0, 8).toUpperCase()}`, eventDate: s.saleDate, partyName: s.customerName, amount: String(s.totalAmount), method: null, detail: `${Number(s.quantity)} of ${s.product.name} at ${Number(s.unitPrice).toFixed(2)}`, branchId: s.branchId });
  }
  const words = (t: string) => t.replace(/_/g, " ").toLowerCase();
  const check = "Check it was not already paid through a bill, petty cash or payroll.";
  for (const m of maintenance) {
    out.push({ kind: "EXPENSE", source: "MAINTENANCE_COST", sourceId: m.id, sourceRef: `MNT-${m.id.slice(0, 8).toUpperCase()}`, eventDate: m.costDate, partyName: `Maintenance ${words(m.costType)}`, amount: String(m.amount), method: null, detail: `${m.description ?? words(m.costType)}. ${check}`, branchId: m.branchId });
  }
  for (const c of flockCosts) {
    out.push({ kind: "EXPENSE", source: "POULTRY_COST", sourceId: c.id, sourceRef: `FLK-${c.id.slice(0, 8).toUpperCase()}`, eventDate: c.costDate, partyName: `Flock ${words(c.costType)}`, amount: String(c.amount), method: null, detail: `${c.description ?? words(c.costType)}. ${check}`, branchId: c.branchId });
  }
  for (const r of income) {
    // Sales writes its own copy of each payment (and of each return) here: only income typed in by a person is new money.
    if ((r.source === "PRODUCT_SALES" && r.invoiceRef) || r.description.startsWith("Sales return")) continue;
    out.push({ kind: "SALE", source: "OLD_INCOME", sourceId: r.id, sourceRef: r.reference, eventDate: r.revenueDate, partyName: r.customerName?.trim() || "Other income", amount: String(r.amount), method: r.paymentMethod, detail: r.description, branchId: r.branchId });
  }
  for (const s of saleInvoices) {
    if (!s.customer) continue;
    const what = s.salesOrder?.items.map((i) => `${Number(i.quantity)} x ${i.product.name}`).join(", ");
    out.push({ kind: "SALE", source: "SALES_INVOICE", sourceId: s.id, sourceRef: s.invoiceNumber, eventDate: s.invoiceDate, partyName: s.customer.name, amount: String(s.totalAmount), method: null, detail: what || null, branchId: s.branchId });
  }
  return out;
}

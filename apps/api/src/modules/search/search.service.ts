import { Injectable, Logger } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { PrismaService } from "../prisma/prisma.service";

/** One line in the search results: what it is, what to call it, and the page that opens it. */
export type SearchHit = { type: string; title: string; subtitle?: string; href: string };
export type SearchGroup = { type: string; label: string; hits: SearchHit[] };

const PER_GROUP = 5;
export const MIN_QUERY = 2;
export const MAX_QUERY = 80;

/** Trims and limits what was typed. Returns "" when it is too short to search. */
export function cleanQuery(raw: unknown): string {
  const q = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, MAX_QUERY) : "";
  return q.length >= MIN_QUERY ? q : "";
}

// A list page opens pre-filtered with ?q=, so records without a page of their own still land you on the right row.
const filtered = (path: string, q: string) => `${path}?q=${encodeURIComponent(q)}`;

type Scope = { companyId: string; branch: { branchId?: { in: string[] } } };

type Source = {
  type: string;
  label: string;
  /** The permission needed to see this kind of record, the same one its own pages need. */
  permission: string;
  find: (prisma: PrismaService, scope: Scope, q: string) => Promise<SearchHit[]>;
};

const has = (q: string) => ({ contains: q });

const SOURCES: Source[] = [
  {
    type: "customer",
    label: "Customers",
    permission: PERMISSIONS.SALES_READ,
    find: async (p, s, q) =>
      (await p.customer.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, OR: [{ name: has(q) }, { code: has(q) }, { phone: has(q) }] },
        select: { id: true, code: true, name: true, phone: true },
        orderBy: { name: "asc" },
        take: PER_GROUP
      })).map((r) => ({ type: "customer", title: r.name, subtitle: [r.code, r.phone].filter(Boolean).join(" · "), href: `/sales/customers/${r.id}` }))
  },
  {
    type: "sales-order",
    label: "Sales orders",
    permission: PERMISSIONS.SALES_READ,
    find: async (p, s, q) =>
      (await p.salesOrder.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, OR: [{ orderNumber: has(q) }, { customer: { name: has(q) } }] },
        select: { orderNumber: true, status: true, customer: { select: { name: true } } },
        orderBy: { orderDate: "desc" },
        take: PER_GROUP
      })).map((r) => ({ type: "sales-order", title: r.orderNumber, subtitle: [r.customer?.name, r.status].filter(Boolean).join(" · "), href: filtered("/sales/orders", r.orderNumber) }))
  },
  {
    type: "invoice",
    label: "Invoices",
    permission: PERMISSIONS.SALES_READ,
    find: async (p, s, q) =>
      (await p.invoice.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, OR: [{ invoiceNumber: has(q) }, { customer: { name: has(q) } }] },
        select: { invoiceNumber: true, status: true, customer: { select: { name: true } } },
        orderBy: { invoiceDate: "desc" },
        take: PER_GROUP
      })).map((r) => ({ type: "invoice", title: r.invoiceNumber, subtitle: [r.customer?.name, r.status].filter(Boolean).join(" · "), href: filtered("/sales/invoices", r.invoiceNumber) }))
  },
  {
    type: "supplier",
    label: "Suppliers",
    permission: PERMISSIONS.PROCUREMENT_READ,
    find: async (p, s, q) =>
      (await p.supplier.findMany({
        where: { companyId: s.companyId, deletedAt: null, OR: [{ name: has(q) }, { code: has(q) }, { phone: has(q) }] },
        select: { id: true, code: true, name: true, phone: true },
        orderBy: { name: "asc" },
        take: PER_GROUP
      })).map((r) => ({ type: "supplier", title: r.name, subtitle: [r.code, r.phone].filter(Boolean).join(" · "), href: `/procurement/suppliers/${r.id}` }))
  },
  {
    type: "purchase-order",
    label: "Purchase orders",
    permission: PERMISSIONS.PROCUREMENT_READ,
    find: async (p, s, q) =>
      (await p.purchaseOrder.findMany({
        where: { companyId: s.companyId, deletedAt: null, OR: [{ reference: has(q) }, { supplier: { name: has(q) } }] },
        select: { id: true, reference: true, status: true, supplier: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: PER_GROUP
      })).map((r) => ({ type: "purchase-order", title: r.reference, subtitle: [r.supplier?.name, r.status].filter(Boolean).join(" · "), href: `/procurement/purchase-orders/${r.id}` }))
  },
  {
    type: "product",
    label: "Products",
    permission: PERMISSIONS.INVENTORY_READ,
    find: async (p, s, q) =>
      (await p.product.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, OR: [{ name: has(q) }, { sku: has(q) }] },
        select: { name: true, sku: true },
        orderBy: { name: "asc" },
        take: PER_GROUP
      })).map((r) => ({ type: "product", title: r.name, subtitle: r.sku, href: filtered("/inventory/items", r.name) }))
  },
  {
    type: "flock",
    label: "Poultry batches",
    permission: PERMISSIONS.POULTRY_READ,
    find: async (p, s, q) =>
      (await p.flockBatch.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, OR: [{ code: has(q) }, { name: has(q) }] },
        select: { id: true, code: true, name: true, status: true },
        orderBy: { startDate: "desc" },
        take: PER_GROUP
      })).map((r) => ({ type: "flock", title: `${r.code} · ${r.name}`, subtitle: r.status, href: `/poultry/batches/${r.id}` }))
  },
  {
    type: "feed-batch",
    label: "Feed batches",
    permission: PERMISSIONS.FEED_READ,
    find: async (p, s, q) =>
      (await p.feedProductionBatch.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, batchNumber: has(q) },
        select: { id: true, batchNumber: true, status: true },
        orderBy: { createdAt: "desc" },
        take: PER_GROUP
      })).map((r) => ({ type: "feed-batch", title: r.batchNumber, subtitle: r.status, href: `/feed-production/batches/${r.id}` }))
  },
  {
    type: "soya-batch",
    label: "Soya batches",
    permission: PERMISSIONS.SOYA_READ,
    find: async (p, s, q) =>
      (await p.soyaProcessingBatch.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, batchNumber: has(q) },
        select: { id: true, batchNumber: true, status: true },
        orderBy: { createdAt: "desc" },
        take: PER_GROUP
      })).map((r) => ({ type: "soya-batch", title: r.batchNumber, subtitle: r.status, href: `/soya-processing/batches/${r.id}` }))
  },
  {
    type: "employee",
    label: "Employees",
    permission: PERMISSIONS.HR_READ,
    find: async (p, s, q) =>
      (await p.employee.findMany({
        where: { companyId: s.companyId, deletedAt: null, ...s.branch, OR: [{ fullName: has(q) }, { code: has(q) }, { phone: has(q) }] },
        select: { id: true, code: true, fullName: true, status: true },
        orderBy: { fullName: "asc" },
        take: PER_GROUP
      })).map((r) => ({ type: "employee", title: r.fullName, subtitle: [r.code, r.status].filter(Boolean).join(" · "), href: `/hr/employees/${r.id}` }))
  }
];

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Looks for the typed text across the records this person is allowed to see: their company only, their branches only,
   * and only the kinds of record their permissions open. One kind failing never spoils the others.
   */
  async search(user: AuthenticatedUser, raw: unknown): Promise<SearchGroup[]> {
    const q = cleanQuery(raw);
    if (!q) return [];
    const scope: Scope = {
      companyId: user.companyId,
      branch: !user.hasGlobalAccess && user.branchIds.length > 0 ? { branchId: { in: user.branchIds } } : {}
    };
    const allowed = SOURCES.filter((source) => user.hasGlobalAccess || user.permissions.includes(source.permission));
    const groups = await Promise.all(
      allowed.map(async (source): Promise<SearchGroup> => {
        try {
          return { type: source.type, label: source.label, hits: await source.find(this.prisma, scope, q) };
        } catch (error) {
          this.logger.warn(`Search in ${source.type} failed: ${(error as Error).message}`);
          return { type: source.type, label: source.label, hits: [] };
        }
      })
    );
    return groups.filter((group) => group.hits.length > 0);
  }
}

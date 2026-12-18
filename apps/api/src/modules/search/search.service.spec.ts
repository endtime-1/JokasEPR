import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { cleanQuery, SearchService } from "./search.service";

const user = (over: Partial<AuthenticatedUser> = {}): AuthenticatedUser => ({
  id: "u1", companyId: "c1", email: "a@b.c", fullName: "A", roles: [], permissions: [], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [], hasGlobalAccess: false, ...over
});

function makePrisma() {
  const call = (rows: unknown[]) => jest.fn().mockResolvedValue(rows);
  return {
    customer: { findMany: call([{ id: "cu1", code: "C-1", name: "Ama Mensah", phone: "024" }]) },
    salesOrder: { findMany: call([{ orderNumber: "SO-10", status: "FULFILLED", customer: { name: "Ama Mensah" } }]) },
    invoice: { findMany: call([]) },
    supplier: { findMany: call([{ id: "s1", code: "S-1", name: "Soya Co", phone: null }]) },
    purchaseOrder: { findMany: call([]) },
    product: { findMany: call([]) },
    flockBatch: { findMany: call([]) },
    feedProductionBatch: { findMany: call([]) },
    soyaProcessingBatch: { findMany: call([]) },
    employee: { findMany: call([{ id: "e1", code: "E-1", fullName: "Kofi", status: "ACTIVE" }]) }
  };
}

describe("cleanQuery", () => {
  it("ignores anything shorter than two characters, and non-text", () => {
    expect(cleanQuery("a")).toBe("");
    expect(cleanQuery("  a ")).toBe("");
    expect(cleanQuery(undefined)).toBe("");
    expect(cleanQuery(["ab"])).toBe("");
  });
  it("trims, squeezes spaces and limits the length", () => {
    expect(cleanQuery("  ama   mensah ")).toBe("ama mensah");
    expect(cleanQuery("x".repeat(500))).toHaveLength(80);
  });
});

describe("SearchService", () => {
  it("does not touch the database for a short query", async () => {
    const prisma = makePrisma();
    const out = await new SearchService(prisma as never).search(user({ hasGlobalAccess: true }), "a");
    expect(out).toEqual([]);
    expect(prisma.customer.findMany).not.toHaveBeenCalled();
  });

  it("searches only the kinds of record the person's permissions open", async () => {
    const prisma = makePrisma();
    const out = await new SearchService(prisma as never).search(user({ permissions: [PERMISSIONS.SALES_READ] }), "ama");
    expect(out.map((g) => g.type)).toEqual(["customer", "sales-order"]);
    expect(prisma.supplier.findMany).not.toHaveBeenCalled();
    expect(prisma.employee.findMany).not.toHaveBeenCalled();
  });

  it("a person with no permissions finds nothing, and nothing is queried", async () => {
    const prisma = makePrisma();
    expect(await new SearchService(prisma as never).search(user(), "ama")).toEqual([]);
    expect(prisma.customer.findMany).not.toHaveBeenCalled();
  });

  it("always limits to the company, and to the person's branches when they have them", async () => {
    const prisma = makePrisma();
    await new SearchService(prisma as never).search(user({ permissions: [PERMISSIONS.SALES_READ], branchIds: ["b1", "b2"] }), "ama");
    const where = prisma.customer.findMany.mock.calls[0][0].where;
    expect(where.companyId).toBe("c1");
    expect(where.deletedAt).toBeNull();
    expect(where.branchId).toEqual({ in: ["b1", "b2"] });
  });

  it("someone with global access is not limited to branches", async () => {
    const prisma = makePrisma();
    await new SearchService(prisma as never).search(user({ hasGlobalAccess: true, branchIds: ["b1"] }), "ama");
    expect(prisma.customer.findMany.mock.calls[0][0].where.branchId).toBeUndefined();
  });

  it("gives each result a page to open, and lists without a record page open pre-filtered", async () => {
    const prisma = makePrisma();
    const out = await new SearchService(prisma as never).search(user({ hasGlobalAccess: true }), "ama");
    const hrefs = Object.fromEntries(out.map((g) => [g.type, g.hits[0]!.href]));
    expect(hrefs["customer"]).toBe("/sales/customers/cu1");
    expect(hrefs["sales-order"]).toBe("/sales/orders?q=SO-10");
    expect(hrefs["employee"]).toBe("/hr/employees/e1");
  });

  it("leaves out kinds with no match, and one failing kind does not spoil the rest", async () => {
    const prisma = makePrisma();
    prisma.salesOrder.findMany.mockRejectedValue(new Error("boom"));
    const out = await new SearchService(prisma as never).search(user({ hasGlobalAccess: true }), "ama");
    expect(out.map((g) => g.type)).toEqual(["customer", "supplier", "employee"]);
  });
});

/**
 * Finance v2 separate sets of books (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-books
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAuditService } from "./fin-audit.service";
import { FinBookInterceptor } from "./fin-book.interceptor";
import { FinBooksService } from "./fin-books.service";
import { PrismaSalesOrderSource } from "./fin-integration-source";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

describe("which requests are pointed at the chosen books", () => {
  const books = { resolve: jest.fn().mockResolvedValue("book-2") };
  const interceptor = new FinBookInterceptor(books as never);
  const run = async (className: string) => {
    const req = { user: { id: "u", companyId: "real", hasGlobalAccess: true }, headers: { "x-fin-book": "book-2" } };
    const context = { getClass: () => ({ name: className }), getType: () => "http", switchToHttp: () => ({ getRequest: () => req }) };
    await interceptor.intercept(context as never, { handle: () => null } as never);
    return req.user.companyId;
  };
  it("swaps the company for finance screens only, never for the books screen or the rest of the system", async () => {
    expect(await run("FinSalesController")).toBe("book-2");
    expect(await run("FinBooksController")).toBe("real");
    expect(await run("FinanceController")).toBe("real"); // the OLD finance screens keep the real company
    expect(await run("SalesController")).toBe("real");
  });
});

type Row = { id: string; companyId?: string; [k: string]: unknown };
/** Stand-in for a main-system table (the test database holds only the finance tables). */
function fakeTable(rows: Row[]) {
  const match = (r: Row, where: { id?: string | { in: string[] }; companyId?: string }) =>
    (where.id === undefined || (typeof where.id === "string" ? r.id === where.id : where.id.in.includes(r.id))) && (where.companyId === undefined || r.companyId === where.companyId);
  return {
    findUnique: async ({ where }: { where: { id: string } }) => rows.find((r) => match(r, where)) ?? null,
    findMany: async ({ where }: { where: { companyId?: string } }) => rows.filter((r) => match(r, where)),
    count: async ({ where }: { where: { companyId?: string; id?: { in: string[] } } }) => rows.filter((r) => match(r, where)).length
  };
}
const companies: Row[] = [];
const branches: Row[] = [];
const users: Row[] = [];

maybe("finance v2 sets of books (real database)", () => {
  let prisma: PrismaClient;
  let db: PrismaClient;
  let books: FinBooksService;
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const fakes: Record<string, unknown> = { company: fakeTable(companies), branch: fakeTable(branches), user: fakeTable(users) };
    db = new Proxy(prisma, { get: (target, key) => fakes[key as string] ?? (target as never)[key as never] });
    books = new FinBooksService(db as never, new FinAuditService(prisma as never));
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function build() {
    const company = { id: randomUUID(), name: `JOKAS / AKOKO ${randomUUID().slice(0, 8)}` };
    companies.push(company);
    const add = (list: Row[], row: Row) => (list.push(row), row);
    const esaso = add(branches, { id: randomUUID(), companyId: company.id, name: "Esaso" });
    const head = add(branches, { id: randomUUID(), companyId: company.id, name: "Head Office" });
    const accountant = add(users, { id: randomUUID(), companyId: company.id, fullName: "Accountant" });
    const boss = add(users, { id: randomUUID(), companyId: company.id, fullName: "Owner" });
    const owner = { id: boss.id, companyId: company.id, hasGlobalAccess: true };
    const staff = { id: accountant.id, companyId: company.id, hasGlobalAccess: false };
    return { company, esaso, head, owner, staff };
  }

  it("keeps the existing records as the default books, under the company's own id", async () => {
    const c = await build();
    const list = await books.listFor(c.owner);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: c.company.id, isDefault: true, name: c.company.name });
    expect(await books.listFor(c.owner)).toHaveLength(1);
  });

  it("creates a second set of books and assigns branches; a branch belongs to one set only", async () => {
    const c = await build();
    await books.create(c.owner, "Jokas", meta);
    let list = await books.listFor(c.owner);
    const jokas = list.find((b) => b.name === "Jokas")!;
    expect(jokas.id).not.toBe(c.company.id);
    expect((await prisma.finSettings.findUniqueOrThrow({ where: { companyId: jokas.id } })).businessName).toBe("Jokas");

    await books.update(c.owner, c.company.id, { name: "Akoko Solutions", branchIds: [c.head.id, c.esaso.id] }, meta);
    list = await books.update(c.owner, jokas.id, { branchIds: [c.esaso.id] }, meta);
    expect(list.find((b) => b.id === jokas.id)!.branchIds).toEqual([c.esaso.id]);
    expect(list.find((b) => b.id === c.company.id)!.branchIds).toEqual([c.head.id]);
    await expect(books.create(c.owner, "Jokas", meta)).rejects.toThrow(/already books/);
    await expect(books.update(c.owner, jokas.id, { branchIds: [randomUUID()] }, meta)).rejects.toThrow(/branches does not exist/);
  });

  it("only the owner sets books up, and staff open another company's books only when given them", async () => {
    const c = await build();
    await books.create(c.owner, "Jokas", meta);
    const jokas = (await books.listFor(c.owner)).find((b) => b.name === "Jokas")!;
    await expect(books.create(c.staff, "Mine", meta)).rejects.toThrow(/Only the owner/);
    await expect(books.update(c.staff, jokas.id, { name: "Hack" }, meta)).rejects.toThrow(/Only the owner/);

    expect((await books.listFor(c.staff)).map((b) => b.id)).toEqual([c.company.id]);
    await expect(books.resolve(c.staff, jokas.id)).rejects.toThrow(/do not have access/);
    await books.update(c.owner, jokas.id, { userIds: [c.staff.id] }, meta);
    expect(await books.resolve(c.staff, jokas.id)).toBe(jokas.id);
    expect(await books.resolve(c.staff, undefined)).toBe(c.company.id);
    expect(await books.resolve(c.owner, jokas.id)).toBe(jokas.id);
  });

  it("closes the default books to others once the owner names who may open them", async () => {
    const c = await build();
    await books.create(c.owner, "Jokas", meta);
    const jokas = (await books.listFor(c.owner)).find((b) => b.name === "Jokas")!;
    await books.update(c.owner, jokas.id, { userIds: [c.staff.id] }, meta);
    expect(await books.resolve(c.staff, undefined)).toBe(c.company.id); // nobody named yet: open as before
    await books.update(c.owner, c.company.id, { userIds: [c.owner.id] }, meta);
    expect((await books.listFor(c.staff)).map((b) => b.id)).toEqual([jokas.id]);
    expect(await books.resolve(c.staff, undefined)).toBe(jokas.id);
    await expect(books.resolve(c.staff, c.company.id)).rejects.toThrow(/do not have access/);
    expect(await books.resolve(c.owner, undefined)).toBe(c.company.id);
    await books.update(c.owner, jokas.id, { userIds: [] }, meta);
    await expect(books.resolve(c.staff, undefined)).rejects.toThrow(/do not have access/);
  });

  it("never opens the books of an unrelated company", async () => {
    const a = await build();
    const b = await build();
    await books.create(b.owner, "Theirs", meta);
    const theirs = (await books.listFor(b.owner)).find((x) => x.name === "Theirs")!;
    await expect(books.resolve(a.owner, theirs.id)).rejects.toThrow(/do not have access/);
    await expect(books.resolve(a.owner, b.company.id)).rejects.toThrow(/do not have access/);
    await expect(books.update(a.owner, theirs.id, { name: "Taken" }, meta)).rejects.toThrow(/do not exist/);
  });

  it("sends a sales order to the books of its branch", async () => {
    const c = await build();
    await books.create(c.owner, "Jokas", meta);
    const jokas = (await books.listFor(c.owner)).find((b) => b.name === "Jokas")!;
    await books.update(c.owner, jokas.id, { branchIds: [c.esaso.id] }, meta);

    // The adapter is the only place finance reads the main system: check the filter it builds for each set of books.
    const asked: unknown[] = [];
    const spy = new Proxy(prisma, {
      get: (target, key) => (key === "salesOrder" ? { findMany: async (args: { where: unknown }) => (asked.push(args.where), []) } : (target as never)[key as never])
    }); // only sales orders are faked here; books, branch links and the link log are the real tables
    const source = new PrismaSalesOrderSource(spy as never);
    await source.listConfirmed(jokas.id, new Date("2027-01-01"), [], 10);
    await source.listConfirmed(c.company.id, new Date("2027-01-01"), [], 10);
    expect(asked[0]).toMatchObject({ companyId: c.company.id, branchId: { in: [c.esaso.id] } });
    expect(asked[1]).toMatchObject({ companyId: c.company.id, branchId: { notIn: [c.esaso.id] } });
  });
});

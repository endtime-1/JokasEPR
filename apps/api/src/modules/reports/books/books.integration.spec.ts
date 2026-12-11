/**
 * Every report against a real MariaDB holding one record of every kind (an empty, throwaway database):
 *   BOOKS_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand books.integration
 */
import { randomUUID } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { FinAuditService } from "../../fin/fin-audit.service";
import { FinBooksService } from "../../fin/fin-books.service";
import { BooksService } from "./books.service";
import { REPORT_MODULES, ReportModule } from "./modules";
import { delegateName, modelOf, targetOf } from "./register";

const URL = process.env.BOOKS_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

type Field = { name: string; kind: string; type: string; isList?: boolean };

maybe("report books (real database)", () => {
  let prisma: PrismaClient;
  let service: BooksService;
  const ids = new Map<string, string>();
  const idOf = (model: string) => {
    if (!ids.has(model)) ids.set(model, randomUUID());
    return ids.get(model)!;
  };
  const enums = new Map(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));

  // One row of a record type with every field filled in, all pointing at each other.
  async function seed(model: string, extra: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = {};
    for (const field of modelOf(model).fields as unknown as Field[]) {
      if (field.kind === "object") continue;
      const target = targetOf(model, field as never);
      if (field.name === "id") data.id = idOf(model);
      else if (field.name === "companyId" || field.name === "ownerCompanyId") data[field.name] = idOf("Company");
      else if (field.name === "deletedAt") data.deletedAt = null;
      else if (target) data[field.name] = idOf(target);
      else if (field.kind === "enum") data[field.name] = enums.get(field.type)![0];
      else if (field.type === "DateTime") data[field.name] = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
      else if (field.type === "Int" || field.type === "Float" || field.type === "Decimal") data[field.name] = 5;
      else if (field.type === "Boolean") data[field.name] = true;
      else if (field.type === "Json") data[field.name] = { note: "x" };
      else if (field.type === "Bytes") data[field.name] = Buffer.from("x");
      else data[field.name] = field.name.endsWith("Id") && !/^(nationalId|taxId|realmId)$/.test(field.name) ? randomUUID() : "x";
    }
    const delegate = (prisma as unknown as Record<string, { create(args: unknown): Promise<unknown> }>)[delegateName(model)];
    await delegate.create({ data: { ...data, ...extra } });
  }

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: `${URL}?connection_limit=1` } } });
    await prisma.$connect();
    // One connection, so this holds for the seeding: rows can be put in without ordering them.
    await prisma.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS=0");
    const tables = await prisma.$queryRawUnsafe<Array<{ t: string }>>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()");
    for (const { t } of tables) await prisma.$executeRawUnsafe(`DELETE FROM \`${t}\``);

    const extra: Record<string, Record<string, unknown>> = {};
    for (const mod of REPORT_MODULES) for (const spec of mod.registers) {
      if (spec.parent) (extra[spec.model] ??= {})[spec.parent[1]] = idOf(spec.parent[0]);
      if (spec.via) (extra[spec.model] ??= {})[spec.via[1]] = idOf(spec.via[0]);
      if (spec.link && spec.link !== "id") (extra[spec.model] ??= {})[spec.link] = idOf(mod.subject!.model);
    }
    const models = new Set(["Company", "User", "UnitOfMeasure", "ProductCategory", ...REPORT_MODULES.flatMap((m) => m.registers.map((r) => r.model))]);
    for (const model of ["Branch", "Farm", "Warehouse", "ProductionSite"]) models.add(model);
    for (const model of models) {
      try {
        await seed(model, extra[model]);
      } catch (error) {
        throw new Error(`Could not seed ${model}: ${(error as Error).message.slice(-600)}`);
      }
    }
    service = new BooksService(prisma as never, { write: async () => undefined } as never, new FinBooksService(prisma as never, new FinAuditService(prisma as never)));
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  const owner = () => ({ id: idOf("User"), companyId: idOf("Company"), fullName: "Owner", hasGlobalAccess: true, permissions: [], branchIds: [], farmIds: [], productionSiteIds: [] }) as never;
  const limited = (mod: ReportModule) =>
    ({ id: idOf("User"), companyId: idOf("Company"), fullName: "Clerk", hasGlobalAccess: false, permissions: [mod.permission, "finance.read", "hr.read", "hr.manage", "egg-sales.read"], branchIds: [idOf("Branch")], farmIds: [idOf("Farm")], productionSiteIds: [idOf("ProductionSite")] }) as never;

  const registerKeys = (mod: ReportModule) => mod.registers.map((r) => `r-${r.model}`).sort();
  const found = (sheets: Array<{ key: string }>) => sheets.map((s) => s.key).filter((k) => k.startsWith("r-")).sort();

  it.each(REPORT_MODULES.map((m) => [m.key, m] as const))("%s: every record type appears, and it saves to Excel", async (key, mod) => {
    const book = await service.book(owner(), key, {});
    expect(found(book.sheets)).toEqual(registerKeys(mod));
    for (const sheet of book.sheets) expect(sheet.name.length).toBeLessThanOrEqual(31);
    const names = book.sheets.map((s) => s.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    // No stored id ever reaches the page.
    const cells = book.sheets.flatMap((s) => s.tables.flatMap((t) => t.rows.flat()));
    expect(cells.filter((c) => typeof c === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(c))).toEqual([]);
    await expect(service.excel(owner(), key, {})).resolves.toHaveProperty("buffer");
  }, 120_000);

  it.each(REPORT_MODULES.map((m) => [m.key, m] as const))("%s: works for someone limited to one branch, farm and site", async (key, mod) => {
    const book = await service.book(limited(mod), key, {});
    expect(found(book.sheets)).toEqual(registerKeys(mod));
    const chosen = await service.book(owner(), key, { branchId: idOf("Branch") });
    expect(chosen.sheets.length).toBeGreaterThan(0);
  }, 120_000);

  it.each(REPORT_MODULES.filter((m) => m.subject).map((m) => [m.key, m] as const))("%s: one record has its own report", async (key, mod) => {
    const list = await service.records(owner(), key, {});
    expect(list.data.map((r) => r.id)).toContain(idOf(mod.subject!.model));
    const book = await service.book(owner(), key, { recordId: idOf(mod.subject!.model) });
    const reachable = new Set<string>();
    for (const spec of mod.registers) {
      const parent = spec.via ?? spec.parent;
      if (spec.link || (parent && reachable.has(parent[0]))) reachable.add(spec.model);
    }
    // The batch report shows the batch itself at the top instead of on a sheet of its own.
    if (key === "poultry") reachable.delete("FlockBatch");
    expect(found(book.sheets)).toEqual([...reachable].map((m) => `r-${m}`).sort());
    await expect(service.book(limited(mod), key, { recordId: idOf(mod.subject!.model) })).resolves.toBeDefined();
    await expect(service.excel(owner(), key, { recordId: idOf(mod.subject!.model) })).resolves.toHaveProperty("buffer");
  }, 120_000);

  it("lists the companies' books for finance", async () => {
    expect((await service.records(owner(), "finance", {})).data.length).toBeGreaterThan(0);
  });
});

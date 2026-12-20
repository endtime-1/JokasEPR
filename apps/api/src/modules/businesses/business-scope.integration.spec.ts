/**
 * The business filter against a real database (full schema pushed):
 *   BIZ_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3397/biz npx jest --runInBand src/modules/businesses/business-scope.integration
 */
import { randomUUID } from "crypto";
import { businessContext } from "../../common/business-scope";

const URL = process.env.BIZ_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("narrowing reads to the chosen business", () => {
  let prisma: any;
  const companyId = randomUUID();
  const hq = randomUUID();
  const farm = randomUUID();
  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    const { PrismaService } = await import("../prisma/prisma.service");
    prisma = new PrismaService();
    await prisma.onModuleInit();
    await prisma.company.create({ data: { id: companyId, name: "Group" } });
    await prisma.branch.create({ data: { id: hq, companyId, name: "Headquarters", code: "HQ" } });
    await prisma.branch.create({ data: { id: farm, companyId, name: "Farm", code: "FARM" } });
    await prisma.farm.create({ data: { companyId, branchId: hq, name: "Mill farm", code: "F1" } });
    await prisma.farm.create({ data: { companyId, branchId: farm, name: "Layer farm", code: "F2" } });
    await prisma.farm.create({ data: { companyId, branchId: farm, name: "Broiler farm", code: "F3" } });
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  const names = (rows: Array<{ name: string }>) => rows.map((r) => r.name).sort();

  it("shows everything when no business is chosen", async () => {
    expect(await businessContext.run({}, () => prisma.farm.count({ where: { companyId } }))).toBe(3);
  });
  it("shows only the chosen business's records, in lists and in counts", async () => {
    await businessContext.run({ branchIds: [farm] }, async () => {
      expect(names(await prisma.farm.findMany({ where: { companyId } }))).toEqual(["Broiler farm", "Layer farm"]);
      expect(await prisma.farm.count({ where: { companyId } })).toBe(2);
      expect(await prisma.farm.findFirst({ where: { companyId, name: "Mill farm" } })).toBeNull();
    });
    await businessContext.run({ branchIds: [hq] }, async () => {
      expect(names(await prisma.farm.findMany({ where: { companyId } }))).toEqual(["Mill farm"]);
    });
  });
  it("narrows the branch list itself, and shared lists stay whole", async () => {
    await businessContext.run({ branchIds: [farm] }, async () => {
      expect(names(await prisma.branch.findMany({ where: { companyId } }))).toEqual(["Farm"]);
      expect(await prisma.company.count({ where: { id: companyId } })).toBe(1);
    });
  });
  it("a business with no branches shows nothing", async () => {
    await businessContext.run({ branchIds: ["__no-branch__"] }, async () => {
      expect(await prisma.farm.count({ where: { companyId } })).toBe(0);
    });
  });
});

maybe("businesses service on real books", () => {
  let prisma: any;
  let svc: any;
  const companyId = randomUUID();
  const hq = randomUUID();
  const farm = randomUUID();
  const jokasBook = randomUUID();
  const ceo: any = { id: "ceo-1", companyId, hasGlobalAccess: false, branchIds: [hq] };
  const labourer: any = { id: "w-1", companyId, hasGlobalAccess: false, branchIds: [farm] };
  const owner: any = { id: "own", companyId, hasGlobalAccess: true, branchIds: [] };
  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    const { PrismaService } = await import("../prisma/prisma.service");
    const { BusinessesService } = await import("./businesses.service");
    prisma = new PrismaService();
    await prisma.onModuleInit();
    svc = new BusinessesService(prisma, { write: async () => ({}) } as never);
    await prisma.company.create({ data: { id: companyId, name: "Group" } });
    await prisma.branch.create({ data: { id: hq, companyId, name: "Headquarters", code: "HQ" } });
    await prisma.branch.create({ data: { id: farm, companyId, name: "Farm", code: "FARM" } });
    await prisma.finBook.create({ data: { id: companyId, companyId, name: "Akoko Solutions", isDefault: true } });
    await prisma.finBook.create({ data: { id: jokasBook, companyId, name: "Jokas Farms" } });
    await prisma.finBookBranch.create({ data: { companyId, bookId: jokasBook, branchId: farm } });
    await prisma.finBookUser.create({ data: { bookId: companyId, userId: "ceo-1" } });
    await prisma.finBookUser.create({ data: { bookId: jokasBook, userId: "ceo-1" } });
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  it("does nothing until the owner switches it on, and only the owner can", async () => {
    expect(await svc.resolve(labourer, jokasBook)).toBeNull();
    await expect(svc.setEnabled(ceo, true, {})).rejects.toThrow(/Only the owner/);
    const after = await svc.setEnabled(owner, true, {});
    expect(after.enabled).toBe(true);
  });
  it("the shared manager sees both businesses; the labourer only the farm; the owner everything", async () => {
    expect((await svc.listFor(ceo)).businesses.map((b: any) => b.name).sort()).toEqual(["Akoko Solutions", "Jokas Farms"]);
    expect((await svc.listFor(labourer)).businesses.map((b: any) => b.name)).toEqual(["Jokas Farms"]);
    expect((await svc.listFor(owner)).businesses).toHaveLength(2);
  });
  it("resolves the chosen business, and a wrong choice falls back to what the person may enter", async () => {
    expect(await svc.resolve(ceo, jokasBook)).toMatchObject({ name: "Jokas Farms", branchIds: [farm] });
    expect(await svc.resolve(ceo, companyId)).toMatchObject({ name: "Akoko Solutions", branchIds: [hq] });
    // the labourer asks for Akoko but only works at the farm: they still get only the farm
    expect(await svc.resolve(labourer, companyId)).toMatchObject({ name: "Jokas Farms", branchIds: [farm] });
    // a manager with no choice sees the branches of both businesses they belong to
    expect((await svc.resolve(ceo, undefined)).branchIds.sort()).toEqual([farm, hq].sort());
    expect(await svc.resolve(owner, "all")).toBeNull();
    expect(await svc.resolve(owner, undefined)).toBeNull();
  });
  it("the owner chooses which apps a business shows; nobody else can; switching mode keeps the choice", async () => {
    await expect(svc.setApps(ceo, jokasBook, ["/poultry"], {})).rejects.toThrow(/Only the owner/);
    const r = await svc.setApps(owner, jokasBook, ["/poultry", "/hr", "bad path"], {});
    expect(r.businesses.find((b: any) => b.id === jokasBook).apps).toEqual(["/poultry", "/hr"]);
    expect(r.businesses.find((b: any) => b.id === companyId).apps).toBeNull();
    const off = await svc.setEnabled(owner, false, {});
    expect(off.businesses.find((b: any) => b.id === jokasBook).apps).toEqual(["/poultry", "/hr"]);
    expect(await svc.resolve(labourer, jokasBook)).toBeNull();
  });
});

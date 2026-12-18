/**
 * The pen-by-pen recount sheet of a house (real database with the full schema):
 *   SOYA_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/soya npx jest --runInBand src/modules/poultry/poultry-recount-sheet
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PoultryService } from "./poultry.service";

const URL = process.env.SOYA_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("poultry: recount sheet of a house (real database)", () => {
  let prisma: PrismaClient;
  let poultry: PoultryService;
  const ctx = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    poultry = new PoultryService(prisma as never, new AuditService(prisma as never), { get: () => undefined, set: () => undefined } as never, { assert: async () => undefined } as never);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function farm() {
    const company = await prisma.company.create({ data: { name: `Poultry ${randomUUID().slice(0, 6)}` } });
    const companyId = company.id;
    const branch = await prisma.branch.create({ data: { companyId, name: "Main", code: `B${randomUUID().slice(0, 6)}` } });
    const f = await prisma.farm.create({ data: { companyId, branchId: branch.id, name: "Farm", code: `F${randomUUID().slice(0, 6)}` } });
    const house = await prisma.poultryHouse.create({ data: { companyId, branchId: branch.id, farmId: f.id, name: "House 1", code: `H${randomUUID().slice(0, 6)}` } });
    const pen = (n: number) => prisma.pen.create({ data: { companyId, branchId: branch.id, farmId: f.id, poultryHouseId: house.id, penNumber: n, code: `P${n}-${randomUUID().slice(0, 4)}` } });
    const [p1, p2, p3] = [await pen(1), await pen(2), await pen(3)];
    const batch = (name: string, count: number) => prisma.flockBatch.create({ data: { companyId, branchId: branch.id, farmId: f.id, poultryHouseId: house.id, code: `${name}-${randomUUID().slice(0, 5)}`, name, birdType: "LAYERS", openingBirdCount: count, startDate: new Date("2026-01-01") } });
    const simon = await batch("Simon", 1500);
    const kyla = await batch("Kyla", 700);
    const place = (b: { id: string }, p: { id: string }, n: number) => prisma.batchPenAllocation.create({ data: { companyId, branchId: branch.id, flockBatchId: b.id, penId: p.id, poultryHouseId: house.id, farmId: f.id, birdCount: n } });
    await place(simon, p1, 1000);
    await place(simon, p2, 500);
    await place(kyla, p3, 700);
    const user = { id: "u1", companyId, hasGlobalAccess: true, roles: [], permissions: [], branchIds: [], farmIds: [f.id], warehouseIds: [], productionSiteIds: [] } as never;
    return { companyId, branch, f, house, p1, p2, p3, simon, kyla, user };
  }

  it("shows each pen of the house with the batch it holds and the count the system expects", async () => {
    const t = await farm();
    await prisma.mortalityRecord.create({ data: { companyId: t.companyId, branchId: t.branch.id, farmId: t.f.id, poultryHouseId: t.house.id, penId: t.p1.id, flockBatchId: t.simon.id, recordDate: new Date("2026-12-01"), birdCount: 12 } });
    const sheet = (await poultry.recountSheet(t.user, t.house.id)).data;
    expect(sheet.house.id).toBe(t.house.id);
    expect(sheet.rows.map((r) => [r.penId, r.batchName, r.placed, r.expected, r.lastCount])).toEqual([
      [t.p1.id, "Simon", 1000, 988, null],
      [t.p2.id, "Simon", 500, 500, null],
      [t.p3.id, "Kyla", 700, 700, null]
    ]);
  });

  it("a pen's recount is taken pen by pen and shows as that pen's last count, changing only that pen", async () => {
    const t = await farm();
    const save = (penId: string, batchId: string, counted: number) => poultry.createCountAdjustment(t.user, { flockBatchId: batchId, penId, recordDate: "2026-12-14", countedTotal: counted } as never, ctx);
    const r = await save(t.p1.id, t.simon.id, 990);
    expect(r.data).toMatchObject({ expectedTotal: 1000, countedTotal: 990, delta: -10 });
    await save(t.p3.id, t.kyla.id, 705);
    const rows = (await poultry.recountSheet(t.user, t.house.id)).data.rows;
    expect(rows.map((x) => [x.batchName, x.expected, x.lastCount?.counted ?? null, x.lastCount?.delta ?? null])).toEqual([
      ["Simon", 990, 990, -10],
      ["Simon", 500, null, null],
      ["Kyla", 705, 705, 5]
    ]);
  });

  it("leaves out a pen whose batch has closed, and refuses a house that is not found", async () => {
    const t = await farm();
    await prisma.flockBatch.update({ where: { id: t.kyla.id }, data: { status: "CLOSED" } });
    const rows = (await poultry.recountSheet(t.user, t.house.id)).data.rows;
    expect(rows.map((x) => x.batchName)).toEqual(["Simon", "Simon"]);
    await expect(poultry.recountSheet(t.user, randomUUID())).rejects.toThrow(/not found/i);
  });
});

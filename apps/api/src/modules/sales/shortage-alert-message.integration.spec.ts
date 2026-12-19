/**
 * A stock-shortage alert lists every short item, so its message is long. The column must hold it (real MySQL/MariaDB):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/sales/shortage-alert-message
 * On 16 and 17 December the column was 191 characters and every such alert failed with "value too long for the column".
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("stock-shortage alert message fits its column (real database)", () => {
  let prisma: PrismaClient;
  beforeAll(async () => { prisma = new PrismaClient({ datasources: { db: { url: URL } } }); await prisma.$connect(); });
  afterAll(async () => { await prisma.$disconnect(); });

  // the same shape sales.service builds: fixed wording, then a sentence per short item
  const message = (items: number) =>
    `Sales order SO-2026-0361 cannot be fulfilled from current stock. Production team: please schedule production for the following items. ` +
    Array.from({ length: items }, (_, i) => `Layer Mash 50kg (LM-${i}): ordered ${100 + i}, in stock 12, short by ${88 + i}`).join(" | ");

  it("holds a message with one short item, which is already longer than 191 characters", async () => {
    const companyId = randomUUID();
    await prisma.company.create({ data: { id: companyId, name: "Alert Test Co" } });
    expect(message(1).length).toBeGreaterThan(191);
    const row = await prisma.dashboardAlert.create({ data: { companyId, businessUnit: "FEED_MILL", title: "Production Required — Sales Order SO-2026-0361", message: message(1), severity: "WARNING" } });
    expect((await prisma.dashboardAlert.findUniqueOrThrow({ where: { id: row.id } })).message).toBe(message(1));
  });

  it("holds a message listing a dozen short items, and reads it back unchanged", async () => {
    const companyId = randomUUID();
    await prisma.company.create({ data: { id: companyId, name: "Alert Test Co 2" } });
    const long = message(12);
    expect(long.length).toBeGreaterThan(900);
    const row = await prisma.dashboardAlert.create({ data: { companyId, businessUnit: "PROCUREMENT", title: "Procurement Alert — Sales Order SO-2026-0361", message: long, severity: "WARNING" } });
    expect((await prisma.dashboardAlert.findUniqueOrThrow({ where: { id: row.id } })).message).toBe(long);
  });
});

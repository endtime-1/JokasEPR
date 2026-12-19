/**
 * The main audit log is append-only at the database level (real MySQL/MariaDB with the safety triggers applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/audit/audit-immutable
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("main audit log is append-only (real database)", () => {
  let prisma: PrismaClient;
  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function line() {
    const companyId = randomUUID();
    await prisma.company.create({ data: { id: companyId, name: "Audit Test Co" } });
    return prisma.auditLog.create({ data: { companyId, action: "CREATE", entityType: "Payment", entityId: "p1", summary: "Recorded payment PMT-1" } });
  }

  it("still accepts new lines", async () => {
    const row = await line();
    expect(row.summary).toBe("Recorded payment PMT-1");
  });

  it("refuses to edit a line, whoever asks, however they ask", async () => {
    const row = await line();
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { summary: "Nothing to see" } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.updateMany({ where: { id: row.id }, data: { actorUserId: null } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe("UPDATE `AuditLog` SET `summary` = 'edited' WHERE `id` = ?", row.id)).rejects.toThrow(/append-only/);
    expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).summary).toBe("Recorded payment PMT-1");
  });

  it("refuses to delete a line", async () => {
    const row = await line();
    await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.deleteMany({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe("DELETE FROM `AuditLog` WHERE `id` = ?", row.id)).rejects.toThrow(/append-only/);
    expect(await prisma.auditLog.count({ where: { id: row.id } })).toBe(1);
  });

  describe("long text is kept in full (it used to be cut off at 191 characters and the line lost)", () => {
    it("an audit line with a long summary is saved, and read back exactly", async () => {
      const companyId = randomUUID();
      await prisma.company.create({ data: { id: companyId, name: "Long Text Co" } });
      const summary = `Imported 4,812 rows: ${"customer name, phone, balance; ".repeat(60)}`;
      expect(summary.length).toBeGreaterThan(1500);
      const row = await prisma.auditLog.create({ data: { companyId, action: "IMPORT", entityType: "Customer", summary } });
      expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).summary).toBe(summary);
    });

    it("a setting's description holding the names of many roles is saved", async () => {
      const companyId = randomUUID();
      await prisma.company.create({ data: { id: companyId, name: "Long Setting Co" } });
      const description = `Two-step sign-in now required for: ${Array.from({ length: 25 }, (_, i) => `Role number ${i + 1}`).join(", ")} (7 days to set up)`;
      expect(description.length).toBeGreaterThan(191);
      const row = await prisma.systemSetting.create({ data: { companyId, key: "security.settings", value: {}, description } });
      expect((await prisma.systemSetting.findUniqueOrThrow({ where: { id: row.id } })).description).toBe(description);
    });
  });

  describe("the access log (who looked at staff and payroll records)", () => {
    const entry = () => prisma.sensitiveAccessLog.create({ data: { companyId: randomUUID(), userId: "u1", area: "HR", action: "VIEW", entityType: "Employee", summary: "Viewed a staff record" } });

    it("accepts new lines, and refuses to edit or delete them", async () => {
      const row = await entry();
      await expect(prisma.sensitiveAccessLog.update({ where: { id: row.id }, data: { userId: null } })).rejects.toThrow(/append-only/);
      await expect(prisma.$executeRawUnsafe("UPDATE `SensitiveAccessLog` SET `summary` = 'edited' WHERE `id` = ?", row.id)).rejects.toThrow(/append-only/);
      await expect(prisma.sensitiveAccessLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
      await expect(prisma.sensitiveAccessLog.deleteMany({ where: { id: row.id } })).rejects.toThrow(/append-only/);
      expect(await prisma.sensitiveAccessLog.count({ where: { id: row.id, userId: "u1", summary: "Viewed a staff record" } })).toBe(1);
    });
  });
});

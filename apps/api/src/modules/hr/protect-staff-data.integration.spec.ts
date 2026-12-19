/**
 * The conversion of existing staff personal numbers (real MySQL/MariaDB):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/hr/protect-staff-data
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { decryptField, encryptField, isEncrypted } from "../../common/field-crypto";
import { protectStaffData, verify } from "./protect-staff-data";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const KEY = "a-long-random-key-for-tests-0123456789abcdef";

maybe("protecting existing staff data (real database)", () => {
  let prisma: PrismaClient;
  const original = process.env.FIELD_ENCRYPTION_KEY;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
  });
  afterAll(async () => {
    if (original === undefined) delete process.env.FIELD_ENCRYPTION_KEY; else process.env.FIELD_ENCRYPTION_KEY = original;
    await prisma.$disconnect();
  });
  beforeEach(() => { process.env.FIELD_ENCRYPTION_KEY = KEY; });

  async function world() {
    const companyId = randomUUID();
    await prisma.company.create({ data: { id: companyId, name: "Protect Test Co" } });
    const base = { companyId, startDate: new Date("2026-01-05") };
    const a = await prisma.employee.create({ data: { ...base, code: "A", firstName: "Ada", lastName: "One", fullName: "Ada One", nationalId: "GHA-111111111-1", bankAccount: "0123456789012", ssnitNumber: "C111111111111", tinNumber: "P0011111111" } });
    const b = await prisma.employee.create({ data: { ...base, code: "B", firstName: "Bo", lastName: "Two", fullName: "Bo Two", bankAccount: "7777666655554", nationalId: "", tinNumber: null } });
    delete process.env.FIELD_ENCRYPTION_KEY; // the third was protected already (by another run)
    process.env.FIELD_ENCRYPTION_KEY = KEY;
    const c = await prisma.employee.create({ data: { ...base, code: "C", firstName: "Cy", lastName: "Three", fullName: "Cy Three", bankAccount: encryptField("5555444433332", "bankAccount")! } });
    const rate = await prisma.finPayRate.create({ data: { companyId, effectiveFrom: new Date("2026-01-01"), bands: [], employeePct: "5.5", employerPct: "13" } });
    const run = await prisma.finPayRun.create({ data: { companyId, period: "2026-12", periodKey: "2026-12", payDate: new Date("2026-12-25"), rateId: rate.id, status: "APPROVED" } });
    const line = await prisma.finPayLine.create({ data: { runId: run.id, employeeId: a.id, employeeCode: "A", employeeName: "Ada One", bankAccount: "0123456789012", basic: "1000", gross: "1000", ssnitEmployee: "0", ssnitEmployer: "0", paye: "0", net: "1000" } });
    return { a, b, c, line };
  }
  const read = async (id: string) => prisma.employee.findUniqueOrThrow({ where: { id } });

  it("a preview shows what would change and changes nothing", async () => {
    const w = await world();
    const report = await protectStaffData(prisma, { apply: false });
    expect(report.applied).toBe(false);
    expect(report.tables.Employee!.rowsToConvert).toBeGreaterThanOrEqual(2); // Ada and Bo (Cy is already protected)
    expect(report.samples.every((s) => !s.includes("0123456789012"))).toBe(true); // never a full value in the output
    expect((await read(w.a.id)).bankAccount).toBe("0123456789012");
    expect((await prisma.finPayLine.findUniqueOrThrow({ where: { id: w.line.id } })).bankAccount).toBe("0123456789012");
  });

  it("converts every plain value, leaves empty and already-protected ones alone, and every value reads back", async () => {
    const w = await world();
    const before = (await read(w.c.id)).bankAccount;
    const report = await protectStaffData(prisma, { apply: true });
    expect(report.problems).toBe(0);
    const a = await read(w.a.id);
    for (const [f, plain] of [["nationalId", "GHA-111111111-1"], ["bankAccount", "0123456789012"], ["ssnitNumber", "C111111111111"], ["tinNumber", "P0011111111"]] as const) {
      expect(isEncrypted(a[f])).toBe(true);
      expect(decryptField(a[f], f)).toBe(plain);
    }
    const b = await read(w.b.id);
    expect(decryptField(b.bankAccount, "bankAccount")).toBe("7777666655554");
    expect(b.nationalId).toBe(""); // empty stays empty
    expect(b.tinNumber).toBeNull();
    expect((await read(w.c.id)).bankAccount).toBe(before); // already protected: not touched, not protected twice
    const line = await prisma.finPayLine.findUniqueOrThrow({ where: { id: w.line.id } });
    expect(decryptField(line.bankAccount, "bankAccount")).toBe("0123456789012");
    expect(await verify(prisma)).toBe(0);
  });

  it("running it again finds nothing to do", async () => {
    await world();
    await protectStaffData(prisma, { apply: true });
    const again = await protectStaffData(prisma, { apply: true });
    expect(again.tables.Employee).toMatchObject({ rowsToConvert: 0, valuesConverted: 0 });
    expect(again.tables.FinPayLine).toMatchObject({ rowsToConvert: 0, valuesConverted: 0 });
  });

  it("does not overwrite a row that someone edited while the run was reading it; a second run picks up the new value", async () => {
    const w = await world();
    const racing = {
      employee: {
        findMany: prisma.employee.findMany.bind(prisma.employee),
        updateMany: async (args: Parameters<typeof prisma.employee.updateMany>[0]) => {
          // someone saves a new bank number just before the conversion writes
          await prisma.employee.update({ where: { id: w.a.id }, data: { bankAccount: "1111000011110" } });
          return prisma.employee.updateMany(args);
        }
      },
      finPayLine: prisma.finPayLine
    };
    const report = await protectStaffData(racing as never, { apply: true });
    expect(report.tables.Employee!.changedMeanwhile).toBeGreaterThanOrEqual(1);
    expect((await read(w.a.id)).bankAccount).toBe("1111000011110"); // their edit survived, unharmed
    await protectStaffData(prisma, { apply: true });
    expect(decryptField((await read(w.a.id)).bankAccount, "bankAccount")).toBe("1111000011110");
  });

  it("the way back turns protected values into plain text again, exactly as they were, and checks it did", async () => {
    const w = await world();
    await protectStaffData(prisma, { apply: true });
    expect(isEncrypted((await read(w.a.id)).bankAccount)).toBe(true);
    const preview = await protectStaffData(prisma, { apply: false, reverse: true });
    expect(preview.reversed).toBe(true);
    expect(isEncrypted((await read(w.a.id)).bankAccount)).toBe(true); // a preview changes nothing
    const back = await protectStaffData(prisma, { apply: true, reverse: true });
    expect(back.problems).toBe(0);
    const a = await read(w.a.id);
    expect([a.nationalId, a.bankAccount, a.ssnitNumber, a.tinNumber]).toEqual(["GHA-111111111-1", "0123456789012", "C111111111111", "P0011111111"]);
    expect((await read(w.b.id)).nationalId).toBe(""); // empty stays empty
    expect((await prisma.finPayLine.findUniqueOrThrow({ where: { id: w.line.id } })).bankAccount).toBe("0123456789012");
    // and forward again works
    expect((await protectStaffData(prisma, { apply: true })).problems).toBe(0);
  });

  it("will not run without the key", async () => {
    delete process.env.FIELD_ENCRYPTION_KEY;
    await expect(protectStaffData(prisma, { apply: true })).rejects.toThrow(/FIELD_ENCRYPTION_KEY is not set/);
  });
});

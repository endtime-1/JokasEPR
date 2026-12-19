import { BadRequestException, NotFoundException } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { isEncrypted, decryptField } from "../../common/field-crypto";
import { HRService } from "./hr.service";

jest.mock("../../common/next-ref", () => ({ nextRef: jest.fn().mockResolvedValue("REF-1") }));

const KEY = "a-long-random-key-for-tests-0123456789abcdef";
const original = process.env.FIELD_ENCRYPTION_KEY;
beforeAll(() => { process.env.FIELD_ENCRYPTION_KEY = KEY; });
afterAll(() => { if (original === undefined) delete process.env.FIELD_ENCRYPTION_KEY; else process.env.FIELD_ENCRYPTION_KEY = original; });

const prisma = {
  employee: { findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  payrollRecord: { findMany: jest.fn() }
};
const audit = { write: jest.fn().mockResolvedValue(undefined) };
const service = () => new HRService(prisma as never, audit as never, { sendWithAttachment: jest.fn() } as never, { broadcast: jest.fn(), send: jest.fn() } as never);
const boss: AuthenticatedUser = { id: "u1", companyId: "c1", email: "b@x.c", fullName: "Boss", roles: [], permissions: [], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [], hasGlobalAccess: true };
const ctx = { ipAddress: "1.1.1.1", userAgent: "jest" };

const secrets = { nationalId: "GHA-123456789-0", bankAccount: "0123456789012", ssnitNumber: "C123456789012", tinNumber: "P0012345678" };
const stored = (extra: Record<string, unknown> = {}) => {
  const { encryptFields } = jest.requireActual("../../common/field-crypto");
  return { id: "e1", fullName: "Kofi Mensah", bankName: "GCB", ...encryptFields(secrets), ...extra };
};

beforeEach(() => jest.clearAllMocks());

describe("staff personal numbers are protected", () => {
  it("stores a new staff member's ID, bank, SSNIT and TIN numbers encrypted, and the rest as they are", async () => {
    prisma.employee.findUnique.mockResolvedValue(null);
    prisma.employee.create.mockResolvedValue({ id: "e1", code: "E-1", fullName: "Kofi Mensah" });
    await service().createEmployee(boss, { code: "E-1", firstName: "Kofi", lastName: "Mensah", startDate: "2026-01-05", bankName: "GCB", ...secrets } as never, ctx);
    const data = prisma.employee.create.mock.calls[0][0].data;
    for (const f of Object.keys(secrets)) {
      expect(isEncrypted(data[f])).toBe(true);
      expect(decryptField(data[f], f)).toBe((secrets as Record<string, string>)[f]);
    }
    expect(data.bankName).toBe("GCB");
    expect(JSON.stringify(data)).not.toContain(secrets.bankAccount); // the plain number is nowhere in what is stored
  });

  it("an update protects only what was sent, and leaves the rest alone", async () => {
    prisma.employee.findFirst.mockResolvedValue({ id: "e1", firstName: "Kofi", lastName: "Mensah", branchId: null });
    prisma.employee.update.mockResolvedValue({ id: "e1" });
    await service().updateEmployee(boss, "e1", { bankAccount: "9999888877776" } as never, ctx);
    const data = prisma.employee.update.mock.calls[0][0].data;
    expect(isEncrypted(data.bankAccount)).toBe(true);
    expect("nationalId" in data).toBe(false);
  });

  it("refuses a hidden value (dots) sent back as if it were the new number, so the real one is never overwritten", async () => {
    prisma.employee.findFirst.mockResolvedValue({ id: "e1", firstName: "Kofi", lastName: "Mensah", branchId: null });
    await expect(service().updateEmployee(boss, "e1", { bankAccount: "••••9012" } as never, ctx)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.employee.update).not.toHaveBeenCalled();
  });

  it("shows a staff record with the numbers hidden down to the last four characters", async () => {
    prisma.employee.findFirst.mockResolvedValue(stored());
    const { data } = await service().getEmployee(boss, "e1");
    expect(data).toMatchObject({ fullName: "Kofi Mensah", bankName: "GCB", nationalId: "••••89-0", bankAccount: "••••9012", ssnitNumber: "••••9012", tinNumber: "••••5678" });
    expect(JSON.stringify(data)).not.toContain("0123456789012");
  });

  it("shows the numbers in full only through the separate reveal step, and says so when the person is not found", async () => {
    prisma.employee.findFirst.mockResolvedValue(stored());
    const { data } = await service().revealEmployeeSensitive(boss, "e1");
    expect(data).toMatchObject({ fullName: "Kofi Mensah", ...secrets });
    prisma.employee.findFirst.mockResolvedValue(null);
    await expect(service().revealEmployeeSensitive(boss, "nobody")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("the bank payment file has the real account numbers, including for records saved before protection began", async () => {
    prisma.payrollRecord.findMany.mockResolvedValue([
      { employeeName: "Kofi Mensah", netPay: 1500, period: "2026-12", employee: { fullName: "Kofi Mensah", code: "E-1", bankName: "GCB", bankAccount: stored().bankAccount } },
      { employeeName: "Efua Boateng", netPay: 900, period: "2026-12", employee: { fullName: "Efua Boateng", code: "E-2", bankName: "Fidelity", bankAccount: "7777666655554" } } // not yet converted
    ]);
    const res = { setHeader: jest.fn(), send: jest.fn() };
    await service().bankExportCsv(boss, "2026-12", res as never);
    const csv = res.send.mock.calls[0][0] as string;
    expect(csv).toContain('"0123456789012"');
    expect(csv).toContain('"7777666655554"');
    expect(csv).not.toContain("enc:v1:");
  });
});

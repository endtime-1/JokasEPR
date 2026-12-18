import { AuthenticatedUser } from "@jokas/shared";
import { SettingsService } from "./settings.service";

const mockPrisma = {
  systemSetting: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  role: { findMany: jest.fn() },
  user: { findUnique: jest.fn(), findMany: jest.fn() }
};
const mockAudit = { write: jest.fn().mockResolvedValue(undefined) };

function makeService() {
  return new SettingsService(mockPrisma as never, mockAudit as never);
}

function makeUser(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id: "user-1", companyId: "company-1", email: "u@x.com", fullName: "U",
    roles: [], permissions: ["settings.manage"], branchIds: [], farmIds: [], warehouseIds: [], productionSiteIds: [],
    hasGlobalAccess: false,
    ...overrides
  };
}

// (M18) setSetting was a plain find-then-branch (findFirst → create-or-update)
// with no protection against a concurrent save creating the row between the
// check and the create() call.
describe("SettingsService.setSetting — concurrent-create fallback (M18)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("updates the existing row directly when one is already present", async () => {
    mockPrisma.systemSetting.findFirst.mockResolvedValue({ id: "set-1" });
    mockPrisma.systemSetting.update.mockResolvedValue({ id: "set-1" });
    const service = makeService();

    await service.updateTax(makeUser(), { enabled: true, taxName: "VAT", ratePercent: 15 } as never, {});

    expect(mockPrisma.systemSetting.update).toHaveBeenCalledWith({
      where: { id: "set-1" },
      data: { value: { enabled: true, taxName: "VAT", ratePercent: 15 }, updatedById: "user-1" }
    });
    expect(mockPrisma.systemSetting.create).not.toHaveBeenCalled();
  });

  it("creates a new row when none exists yet", async () => {
    mockPrisma.systemSetting.findFirst.mockResolvedValue(null);
    mockPrisma.systemSetting.create.mockResolvedValue({ id: "set-1" });
    const service = makeService();

    await service.updateTax(makeUser(), { enabled: true, taxName: "VAT", ratePercent: 15 } as never, {});

    expect(mockPrisma.systemSetting.create).toHaveBeenCalled();
  });

  it("falls back to update instead of failing the save when a concurrent request created the row first (P2002)", async () => {
    // The exact race this fixes: two saves both see "no existing row" from
    // findFirst, both attempt create() — the loser must recover instead of
    // erroring out or (worse, previously) throwing an unhandled 500.
    mockPrisma.systemSetting.findFirst
      .mockResolvedValueOnce(null) // initial check: not found
      .mockResolvedValueOnce({ id: "set-1" }); // re-check after the P2002: now it exists
    const p2002 = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    mockPrisma.systemSetting.create.mockRejectedValue(p2002);
    mockPrisma.systemSetting.update.mockResolvedValue({ id: "set-1" });
    const service = makeService();

    await expect(service.updateTax(makeUser(), { enabled: true, taxName: "VAT", ratePercent: 15 } as never, {})).resolves.toBeDefined();

    expect(mockPrisma.systemSetting.update).toHaveBeenCalledWith({
      where: { id: "set-1" },
      data: { value: { enabled: true, taxName: "VAT", ratePercent: 15 }, updatedById: "user-1" }
    });
  });

  it("rethrows a create failure that isn't a unique-constraint conflict", async () => {
    mockPrisma.systemSetting.findFirst.mockResolvedValue(null);
    mockPrisma.systemSetting.create.mockRejectedValue(new Error("connection pool exhausted"));
    const service = makeService();

    await expect(
      service.updateTax(makeUser(), { enabled: true, taxName: "VAT", ratePercent: 15 } as never, {})
    ).rejects.toThrow("connection pool exhausted");
  });
});

describe("SettingsService two-step sign-in rule", () => {
  beforeEach(() => jest.clearAllMocks());
  const rolesExist = (...names: string[]) => mockPrisma.role.findMany.mockResolvedValue(names.map((name) => ({ name })));
  const me = (roleNames: string[], totp: boolean) => mockPrisma.user.findUnique.mockResolvedValue({ totpEnabledAt: totp ? new Date() : null, roles: roleNames.map((name) => ({ role: { name } })) });

  it("saves the rule, starting the clock for the first time", async () => {
    rolesExist("Accountant");
    me(["CEO/Owner"], false);
    mockPrisma.systemSetting.findFirst.mockResolvedValue(null);
    mockPrisma.systemSetting.create.mockResolvedValue({ id: "s1" });
    await makeService().updateSecurity(makeUser(), { twoFactorRoles: ["Accountant"], graceDays: 7 }, {});
    const saved = mockPrisma.systemSetting.create.mock.calls[0][0].data.value;
    expect(saved).toMatchObject({ twoFactorRoles: ["Accountant"], graceDays: 7 });
    expect(Date.parse(saved.startedAt)).toBeGreaterThan(Date.now() - 5000);
  });

  it("will not name a role that does not exist", async () => {
    rolesExist("Accountant");
    await expect(makeService().updateSecurity(makeUser(), { twoFactorRoles: ["Accountant", "Wizard"], graceDays: 7 }, {})).rejects.toThrow(/Wizard/);
  });

  it("will not let someone make a rule that covers them before they have set it up themselves", async () => {
    rolesExist("Accountant");
    me(["Accountant"], false);
    await expect(makeService().updateSecurity(makeUser(), { twoFactorRoles: ["Accountant"], graceDays: 7 }, {})).rejects.toThrow(/own account first/);
    expect(mockPrisma.systemSetting.create).not.toHaveBeenCalled();
    // once they have, it is fine
    me(["Accountant"], true);
    mockPrisma.systemSetting.findFirst.mockResolvedValue(null);
    mockPrisma.systemSetting.create.mockResolvedValue({ id: "s2" });
    await expect(makeService().updateSecurity(makeUser(), { twoFactorRoles: ["Accountant"], graceDays: 7 }, {})).resolves.toBeDefined();
  });

  it("switching the rule off needs no checks and clears the clock", async () => {
    mockPrisma.systemSetting.findFirst.mockResolvedValue({ id: "s1", value: { twoFactorRoles: ["Accountant"], graceDays: 7, startedAt: "2026-12-01T00:00:00.000Z" } });
    mockPrisma.systemSetting.update.mockResolvedValue({ id: "s1" });
    await makeService().updateSecurity(makeUser(), { twoFactorRoles: [], graceDays: 7 }, {});
    expect(mockPrisma.systemSetting.update.mock.calls[0][0].data.value).toEqual({ twoFactorRoles: [], graceDays: 7, startedAt: null });
  });

  it("only people who manage settings may read or change it", async () => {
    const outsider = makeUser({ permissions: [] });
    await expect(makeService().security(outsider)).rejects.toThrow(/permission/);
    await expect(makeService().updateSecurity(outsider, { twoFactorRoles: [], graceDays: 7 }, {})).rejects.toThrow(/permission/);
  });

  it("lists who is covered and who has not yet set it up", async () => {
    mockPrisma.systemSetting.findFirst.mockResolvedValue({ value: { twoFactorRoles: ["Accountant"], graceDays: 7, startedAt: new Date().toISOString() } });
    mockPrisma.role.findMany.mockResolvedValue([{ name: "Accountant" }, { name: "Worker" }]);
    mockPrisma.user.findMany.mockResolvedValue([
      { fullName: "Kwesi", totpEnabledAt: null, roles: [{ role: { name: "Accountant" } }] },
      { fullName: "Efua", totpEnabledAt: new Date(), roles: [{ role: { name: "Accountant" } }] }
    ]);
    const r = await makeService().security(makeUser());
    expect(r.data.availableRoles).toEqual(["Accountant", "Worker"]);
    expect(r.data.people.map((p) => [p.name, p.enabled])).toEqual([["Kwesi", false], ["Efua", true]]);
  });
});

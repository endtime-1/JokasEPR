import { UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import bcrypt from "bcryptjs";
import { AuthService } from "./auth.service";
import { TEST_ACCESS_SECRET, TEST_REFRESH_SECRET } from "../../../test/setup/env";
import { TEST_USER_ID, TEST_COMPANY_ID, makeDbUser, makeAuthUser } from "../../../test/factories";

jest.mock("bcryptjs", () => ({
  compare: jest.fn(),
  hash: jest.fn().mockResolvedValue("$2b$12$mocked-hash"),
}));

const mockPrisma = {
  user: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
  },
  refreshToken: {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  loginRateLimit: {
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
  },
  $transaction: jest.fn().mockImplementation(async (cb: (tx: typeof mockPrisma) => Promise<unknown>) => cb(mockPrisma as never)),
};

const mockJwt = {
  signAsync: jest.fn(),
  verifyAsync: jest.fn(),
};

const mockConfig = {
  getOrThrow: (key: string) => {
    const vals: Record<string, string> = {
      JWT_ACCESS_SECRET: TEST_ACCESS_SECRET,
      JWT_REFRESH_SECRET: TEST_REFRESH_SECRET,
    };
    return vals[key];
  },
  get: (key: string, fallback?: string) => {
    const vals: Record<string, string> = {
      JWT_ACCESS_TTL: "15m",
      JWT_REFRESH_TTL_DAYS: "30",
    };
    return vals[key] ?? fallback;
  },
};

const mockAudit = { write: jest.fn().mockResolvedValue(undefined) };

const CTX = { ipAddress: "127.0.0.1", userAgent: "jest-test" };

function makeService() {
  return new AuthService(
    mockPrisma as never,
    mockJwt as never,
    mockConfig as ConfigService,
    mockAudit as never,
    { verifyLogin: jest.fn() } as never
  );
}

describe("AuthService", () => {
  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = makeService();
    mockJwt.signAsync.mockResolvedValue("signed-token");
    mockPrisma.refreshToken.create.mockResolvedValue({ id: "rt-id-1" });
    mockPrisma.refreshToken.update.mockResolvedValue({});
  });

  describe("login()", () => {
    const dbUser = makeDbUser();

    it("asks for a second step instead of tokens when two-step sign-in is on", async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ ...dbUser, totpEnabledAt: new Date() }]);
      mockPrisma.user.update.mockResolvedValue(dbUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      const result = (await service.login(
        { email: "test@jokas.local", password: "Admin@12345!" },
        CTX
      )) as { data: { twoFactorRequired?: boolean; challenge?: string; accessToken?: string } };

      expect(result.data.twoFactorRequired).toBe(true);
      expect(result.data.challenge).toBe("signed-token");
      expect(result.data.accessToken).toBeUndefined();
      expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it("succeeds with valid credentials", async () => {
      mockPrisma.user.findMany.mockResolvedValue([dbUser]);
      mockPrisma.user.update.mockResolvedValue(dbUser);
      mockPrisma.user.findFirst.mockResolvedValue({
        ...dbUser,
        roles: [{ role: { name: "Manager", level: "Manager", permissions: [{ key: "poultry.read" }] } }],
        branchAccesses: [],
        farmAccesses: [],
        warehouseAccesses: [],
        productionSiteAccess: [],
      });
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      const result = (await service.login(
        { email: "test@jokas.local", password: "Admin@12345!" },
        CTX
      )) as { data: { accessToken: string; refreshToken: string } };

      expect(result.data.accessToken).toBe("signed-token");
      expect(result.data.refreshToken).toBe("signed-token");
      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: TEST_USER_ID },
          data: expect.objectContaining({ failedLoginAttempts: 0, lockedUntil: null }),
        })
      );
      expect(mockAudit.write).toHaveBeenCalledWith(
        expect.objectContaining({ action: "LOGIN" })
      );
    });

    it("throws UnauthorizedException when user not found", async () => {
      mockPrisma.user.findMany.mockResolvedValue([]);

      await expect(
        service.login({ email: "unknown@jokas.local", password: "Admin@12345!" }, CTX)
      ).rejects.toThrow(UnauthorizedException);

      // No companyId → logs to console instead of writing to audit
      expect(mockAudit.write).not.toHaveBeenCalled();
    });

    it("throws UnauthorizedException when user is INACTIVE", async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        makeDbUser({ status: "INACTIVE" }),
      ]);

      await expect(
        service.login({ email: "test@jokas.local", password: "Admin@12345!" }, CTX)
      ).rejects.toThrow(UnauthorizedException);
    });

    it("throws UnauthorizedException when user is soft-deleted", async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        makeDbUser({ deletedAt: new Date("2025-01-01") }),
      ]);

      await expect(
        service.login({ email: "test@jokas.local", password: "Admin@12345!" }, CTX)
      ).rejects.toThrow(UnauthorizedException);
    });

    it("throws UnauthorizedException when account is locked", async () => {
      const lockedUntil = new Date(Date.now() + 20 * 60 * 1000); // 20 min from now
      mockPrisma.user.findMany.mockResolvedValue([
        makeDbUser({ lockedUntil, failedLoginAttempts: 5 }),
      ]);

      const error = await service
        .login({ email: "test@jokas.local", password: "Admin@12345!" }, CTX)
        .catch((e: Error) => e);

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).message).toContain("temporarily locked");
      expect(mockAudit.write).toHaveBeenCalledWith(
        expect.objectContaining({ action: "FAILED_LOGIN" })
      );
    });

    it("starts the count again once a lock has expired", async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        makeDbUser({ lockedUntil: new Date(Date.now() - 60_000), failedLoginAttempts: 30 }),
      ]);
      mockPrisma.user.update.mockResolvedValue({ failedLoginAttempts: 1 });
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(service.login({ email: "test@jokas.local", password: "WrongPass!" }, CTX)).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.user.update).toHaveBeenNthCalledWith(1,
        expect.objectContaining({ data: { failedLoginAttempts: 0, lockedUntil: null } })
      );
      // Cleared, then counted once: no new lock.
      expect(mockPrisma.user.update).toHaveBeenCalledTimes(2);
    });

    it("increments failedLoginAttempts atomically instead of a stale read-then-write (M18)", async () => {
      // Previously: newAttempts = user.failedLoginAttempts + 1, computed in
      // app code from a value read before this request even started —
      // concurrent failed attempts could read the same stale count and lose
      // increments, letting a brute-force burst outrun the lockout threshold.
      mockPrisma.user.findMany.mockResolvedValue([
        makeDbUser({ failedLoginAttempts: 2 }),
      ]);
      mockPrisma.user.update.mockResolvedValue({ failedLoginAttempts: 3 });
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.login({ email: "test@jokas.local", password: "WrongPass!" }, CTX)
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { failedLoginAttempts: { increment: 1 } },
        })
      );
      // Below the lockout threshold — only the atomic increment call, no lockedUntil update.
      expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);
    });

    it("locks the account after 30 failed attempts, using the DB's post-increment count", async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        makeDbUser({ failedLoginAttempts: 29 }),
      ]);
      mockPrisma.user.update.mockResolvedValueOnce({ failedLoginAttempts: 30 });
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.login({ email: "test@jokas.local", password: "WrongPass!" }, CTX)
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.user.update).toHaveBeenNthCalledWith(1,
        expect.objectContaining({ data: { failedLoginAttempts: { increment: 1 } } })
      );
      const lockCall = mockPrisma.user.update.mock.calls[1][0];
      expect(lockCall.data.lockedUntil).toBeDefined();
      expect(lockCall.data.lockedUntil.getTime()).toBeGreaterThan(Date.now());
    });

    it("throws when multiple companies found for the email (requires companyId)", async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        makeDbUser({ id: "user-1" }),
        makeDbUser({ id: "user-2" }),
      ]);

      await expect(
        service.login({ email: "test@jokas.local", password: "Admin@12345!" }, CTX)
      ).rejects.toThrow(UnauthorizedException);
    });

    it("uses companyId filter when provided", async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.login(
          { email: "test@jokas.local", password: "Admin@12345!", companyId: TEST_COMPANY_ID },
          CTX
        )
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ email: "test@jokas.local", companyId: TEST_COMPANY_ID }),
        })
      );
    });
  });

  describe("refresh()", () => {
    const refreshPayload = {
      sub: TEST_USER_ID,
      org: TEST_COMPANY_ID,
      jti: "rt-id-1",
      typ: "refresh" as const,
    };

    it("rotates the refresh token on valid input", async () => {
      mockJwt.verifyAsync.mockResolvedValue(refreshPayload);
      mockPrisma.refreshToken.findFirst.mockResolvedValue({
        id: "rt-id-1",
        tokenHash: "$2b$12$stored-hash",
      });
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      mockPrisma.refreshToken.update.mockResolvedValue({});
      mockPrisma.user.findFirst.mockResolvedValue({
        ...makeDbUser(),
        roles: [{ role: { name: "Manager", level: "Manager", permissions: [{ key: "poultry.read" }] } }],
        branchAccesses: [],
        farmAccesses: [],
        warehouseAccesses: [],
        productionSiteAccess: [],
      });

      const result = await service.refresh("valid-refresh-token", CTX);

      expect(result.data.accessToken).toBeDefined();
      expect(mockPrisma.refreshToken.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "rt-id-1" },
          data: expect.objectContaining({ revokedAt: expect.any(Date) }),
        })
      );
      expect(mockAudit.write).toHaveBeenCalledWith(
        expect.objectContaining({ action: "TOKEN_REFRESH" })
      );
    });

    it("throws when refresh token is not in the database", async () => {
      mockJwt.verifyAsync.mockResolvedValue(refreshPayload);
      mockPrisma.refreshToken.findFirst.mockResolvedValue(null);

      await expect(service.refresh("unknown-token", CTX)).rejects.toThrow(UnauthorizedException);
    });

    it("throws when token hash does not match (replay protection)", async () => {
      mockJwt.verifyAsync.mockResolvedValue(refreshPayload);
      mockPrisma.refreshToken.findFirst.mockResolvedValue({ id: "rt-id-1", tokenHash: "$2b$12$stored" });
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(service.refresh("tampered-token", CTX)).rejects.toThrow(UnauthorizedException);
    });

    it("throws when JWT verification fails", async () => {
      mockJwt.verifyAsync.mockRejectedValue(new Error("jwt expired"));

      await expect(service.refresh("expired-token", CTX)).rejects.toThrow(UnauthorizedException);
    });
  });

  describe("logout()", () => {
    it("revokes the refresh token", async () => {
      const refreshPayload = {
        sub: TEST_USER_ID,
        org: TEST_COMPANY_ID,
        jti: "rt-id-1",
        typ: "refresh" as const,
      };
      mockJwt.verifyAsync.mockResolvedValue(refreshPayload);
      mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.logout("valid-refresh-token");

      expect(result.data.success).toBe(true);
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "rt-id-1", userId: TEST_USER_ID, revokedAt: null },
          data: { revokedAt: expect.any(Date) },
        })
      );
      expect(mockAudit.write).toHaveBeenCalledWith(
        expect.objectContaining({ action: "LOGOUT" })
      );
    });

    it("throws when token is invalid", async () => {
      mockJwt.verifyAsync.mockRejectedValue(new Error("invalid token"));

      await expect(service.logout("bad-token")).rejects.toThrow(UnauthorizedException);
    });
  });

  describe("changePassword()", () => {
    const actor = makeAuthUser();

    it("changes the password and revokes all refresh tokens", async () => {
      mockPrisma.user.findFirst.mockResolvedValue(makeDbUser());
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      mockPrisma.user.update.mockResolvedValue({});
      mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });

      const result = await service.changePassword(
        actor,
        { currentPassword: "Admin@12345!", newPassword: "NewSecure@9876!" },
        CTX
      );

      expect(result.data.success).toBe(true);
      expect(bcrypt.hash).toHaveBeenCalledWith("NewSecure@9876!", 12);
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: TEST_USER_ID, revokedAt: null },
          data: { revokedAt: expect.any(Date) },
        })
      );
      expect(mockAudit.write).toHaveBeenCalledWith(
        expect.objectContaining({ action: "UPDATE", summary: expect.stringContaining("password") })
      );
    });

    it("throws when current password is incorrect", async () => {
      mockPrisma.user.findFirst.mockResolvedValue(makeDbUser());
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.changePassword(
          actor,
          { currentPassword: "WrongCurrent!", newPassword: "NewSecure@9876!" },
          CTX
        )
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("throws when user is not found", async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.changePassword(
          actor,
          { currentPassword: "Admin@12345!", newPassword: "NewSecure@9876!" },
          CTX
        )
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe("buildProfile()", () => {
    it("constructs a profile with roles and access scopes", async () => {
      mockPrisma.user.findFirst.mockResolvedValue({
        ...makeDbUser(),
        roles: [
          {
            role: {
              name: "Farm Manager",
              level: "Farm Manager",
              permissions: [{ key: "poultry.read" }, { key: "poultry.manage" }],
            },
          },
        ],
        branchAccesses: [{ branchId: "branch-A" }],
        farmAccesses: [{ farmId: "farm-A" }],
        warehouseAccesses: [{ warehouseId: "wh-A" }],
        productionSiteAccess: [],
      });

      const profile = await service.buildProfile(TEST_USER_ID);

      expect(profile.roles).toEqual(["Farm Manager"]);
      expect(profile.permissions).toContain("poultry.read");
      expect(profile.permissions).toContain("poultry.manage");
      expect(profile.farmIds).toEqual(["farm-A"]);
      expect(profile.warehouseIds).toEqual(["wh-A"]);
      expect(profile.hasGlobalAccess).toBe(false);
    });

    it("sets hasGlobalAccess=true for Super Admin", async () => {
      mockPrisma.user.findFirst.mockResolvedValue({
        ...makeDbUser(),
        roles: [{ role: { name: "Super Admin", level: "SUPER_ADMIN", permissions: [] } }],
        branchAccesses: [],
        farmAccesses: [],
        warehouseAccesses: [],
        productionSiteAccess: [],
      });

      const profile = await service.buildProfile(TEST_USER_ID);

      expect(profile.hasGlobalAccess).toBe(true);
    });

    it("deduplicates permissions from multiple roles", async () => {
      mockPrisma.user.findFirst.mockResolvedValue({
        ...makeDbUser(),
        roles: [
          { role: { name: "Role A", level: "ROLE_A", permissions: [{ key: "poultry.read" }, { key: "sales.read" }] } },
          { role: { name: "Role B", level: "ROLE_B", permissions: [{ key: "poultry.read" }, { key: "finance.read" }] } },
        ],
        branchAccesses: [],
        farmAccesses: [],
        warehouseAccesses: [],
        productionSiteAccess: [],
      });

      const profile = await service.buildProfile(TEST_USER_ID);

      const poultryReadCount = profile.permissions.filter((p) => p === "poultry.read").length;
      expect(poultryReadCount).toBe(1);
      expect(profile.permissions).toContain("sales.read");
      expect(profile.permissions).toContain("finance.read");
    });

    it("throws when user is not active", async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);

      await expect(service.buildProfile("inactive-user-id")).rejects.toThrow(UnauthorizedException);
    });
  });

  describe("buildProfile() and two-step sign-in", () => {
    const accountant = (totpEnabledAt: Date | null) => ({
      ...makeDbUser(), totpEnabledAt,
      roles: [{ role: { name: "Accountant", level: "OFFICER", permissions: [] } }],
      branchAccesses: [], farmAccesses: [], warehouseAccesses: [], productionSiteAccess: []
    });
    const setSetting = (findFirst: jest.Mock) => Object.assign(mockPrisma, { systemSetting: { findFirst } });
    const policy = (value: unknown) => setSetting(jest.fn().mockResolvedValue(value === undefined ? null : { value }));

    it("says a person must set it up, and by when, while their time lasts", async () => {
      policy({ twoFactorRoles: ["Accountant"], graceDays: 7, startedAt: new Date().toISOString() });
      mockPrisma.user.findFirst.mockResolvedValue(accountant(null));
      const p = await service.buildProfile("u-a");
      expect(p.twoFactor).toMatchObject({ required: true, enabled: false, enforced: false });
      expect(p.twoFactor?.deadline).toBeTruthy();
    });

    it("holds them once the time has run out, and never holds someone who has set it up", async () => {
      policy({ twoFactorRoles: ["Accountant"], graceDays: 7, startedAt: new Date(Date.now() - 10 * 86_400_000).toISOString() });
      mockPrisma.user.findFirst.mockResolvedValue(accountant(null));
      expect((await service.buildProfile("u-b")).twoFactor?.enforced).toBe(true);
      mockPrisma.user.findFirst.mockResolvedValue(accountant(new Date()));
      expect((await makeService().buildProfile("u-c")).twoFactor).toMatchObject({ required: true, enabled: true, enforced: false });
    });

    it("with no rule, or a rule that cannot be read, nobody is held up", async () => {
      policy(undefined);
      mockPrisma.user.findFirst.mockResolvedValue(accountant(null));
      expect((await makeService().buildProfile("u-d")).twoFactor).toMatchObject({ required: false, enforced: false });
      setSetting(jest.fn().mockRejectedValue(new Error("db down")));
      mockPrisma.user.findFirst.mockResolvedValue(accountant(null));
      expect((await makeService().buildProfile("u-e")).twoFactor).toMatchObject({ required: false, enforced: false });
    });
  });

  describe("currencyOf()", () => {
    const settings = { findFirst: jest.fn() };
    beforeEach(() => {
      (mockPrisma as unknown as { finSettings: typeof settings }).finSettings = settings;
      settings.findFirst.mockReset();
    });

    it("returns the company's own currency, in capitals", async () => {
      settings.findFirst.mockResolvedValue({ currency: "usd" });
      expect(await service.currencyOf("company-a")).toBe("USD");
    });

    it("is GHS when the company has not set one, or the value is not a three-letter code", async () => {
      settings.findFirst.mockResolvedValueOnce(null);
      expect(await service.currencyOf("company-b")).toBe("GHS");
      settings.findFirst.mockResolvedValueOnce({ currency: "cedis" });
      expect(await service.currencyOf("company-c")).toBe("GHS");
    });

    it("still answers when the lookup fails, so signing in never breaks over it", async () => {
      settings.findFirst.mockRejectedValue(new Error("db down"));
      expect(await service.currencyOf("company-d")).toBe("GHS");
    });

    it("looks it up once, not on every page load", async () => {
      settings.findFirst.mockResolvedValue({ currency: "NGN" });
      await service.currencyOf("company-e");
      await service.currencyOf("company-e");
      expect(settings.findFirst).toHaveBeenCalledTimes(1);
    });
  });
});

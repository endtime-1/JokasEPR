import { ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtAuthGuard } from "./jwt-auth.guard";

// The base class the guard extends: its canActivate is what checks the token. Here it just says yes, so the new check can be seen on its own.
const base = Object.getPrototypeOf(JwtAuthGuard.prototype) as { canActivate: (c: unknown) => Promise<boolean> };

function contextFor(user: unknown, url: string) {
  return { getHandler: () => undefined, getClass: () => undefined, switchToHttp: () => ({ getRequest: () => ({ user, originalUrl: url }) }) } as never;
}

describe("JwtAuthGuard two-step setup requirement", () => {
  let guard: JwtAuthGuard;
  beforeEach(() => {
    jest.spyOn(base, "canActivate").mockResolvedValue(true);
    guard = new JwtAuthGuard({ getAllAndOverride: () => false } as unknown as Reflector);
  });
  afterEach(() => jest.restoreAllMocks());

  it("lets a person through who is not held", async () => {
    await expect(guard.canActivate(contextFor({ twoFactor: { enforced: false } }, "/api/v1/fin/inbox"))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor({}, "/api/v1/fin/inbox"))).resolves.toBe(true);
  });

  it("holds a person whose time ran out: every route but the sign-in ones is refused with a code the screen understands", async () => {
    const held = { twoFactor: { required: true, enabled: false, deadline: "2026-12-01T00:00:00.000Z", enforced: true } };
    const err = await guard.canActivate(contextFor(held, "/api/v1/fin/inbox")).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({ code: "TWO_FACTOR_SETUP_REQUIRED" });
    await expect(guard.canActivate(contextFor(held, "/api/v1/hr/employees"))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("but keeps the setup, profile and sign-out routes open, so they can finish", async () => {
    const held = { twoFactor: { enforced: true } };
    for (const url of ["/api/v1/auth/me", "/api/v1/auth/2fa/setup", "/api/v1/auth/2fa/enable", "/api/v1/auth/logout", "/api/v1/health"]) {
      await expect(guard.canActivate(contextFor(held, url))).resolves.toBe(true);
    }
  });

  it("still refuses when the token itself is bad", async () => {
    jest.spyOn(base, "canActivate").mockResolvedValue(false);
    await expect(guard.canActivate(contextFor({ twoFactor: { enforced: false } }, "/api/v1/auth/me"))).resolves.toBe(false);
  });
});

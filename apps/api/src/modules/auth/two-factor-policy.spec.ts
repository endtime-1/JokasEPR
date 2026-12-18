import { DEFAULT_POLICY, evaluateTwoFactor, isTwoFactorExempt, nextStartedAt, readPolicy } from "./two-factor-policy";

const started = "2026-12-01T00:00:00.000Z";
const policy = { twoFactorRoles: ["Accountant", "HR Officer"], graceDays: 7, startedAt: started };

describe("evaluateTwoFactor", () => {
  it("is not required of a role that is not on the list", () => {
    expect(evaluateTwoFactor(policy, ["Farm Worker"], false, new Date("2027-01-01"))).toEqual({ required: false, enabled: false, deadline: null, enforced: false });
  });

  it("gives someone on the list a grace period, with the date, and does not hold them yet", () => {
    const s = evaluateTwoFactor(policy, ["Accountant"], false, new Date("2026-12-05T00:00:00Z"));
    expect(s).toMatchObject({ required: true, enabled: false, enforced: false, deadline: "2026-12-08T00:00:00.000Z" });
  });

  it("holds them at the setup page once the grace period is over, to the minute", () => {
    expect(evaluateTwoFactor(policy, ["Accountant"], false, new Date("2026-12-07T23:59:59Z")).enforced).toBe(false);
    expect(evaluateTwoFactor(policy, ["Accountant"], false, new Date("2026-12-08T00:00:00Z")).enforced).toBe(true);
  });

  it("never holds someone who has set it up, however late", () => {
    const s = evaluateTwoFactor(policy, ["Accountant"], true, new Date("2027-06-01"));
    expect(s).toEqual({ required: true, enabled: true, deadline: null, enforced: false });
  });

  it("a person with several roles is covered if any one is on the list", () => {
    expect(evaluateTwoFactor(policy, ["Farm Worker", "HR Officer"], false, new Date("2027-01-01")).enforced).toBe(true);
  });

  it("a rule that has not started, or an empty list, holds nobody up", () => {
    expect(evaluateTwoFactor({ ...policy, startedAt: null }, ["Accountant"], false, new Date("2027-01-01")).enforced).toBe(false);
    expect(evaluateTwoFactor(DEFAULT_POLICY, ["Accountant"], false, new Date("2027-01-01")).required).toBe(false);
  });

  it("a grace period of nothing means held from the start", () => {
    expect(evaluateTwoFactor({ ...policy, graceDays: 0 }, ["Accountant"], false, new Date(started)).enforced).toBe(true);
  });
});

describe("readPolicy", () => {
  it("falls back to no rule for anything missing or damaged, so a bad row can never lock people out", () => {
    expect(readPolicy(null)).toEqual(DEFAULT_POLICY);
    expect(readPolicy("nonsense")).toEqual(DEFAULT_POLICY);
    expect(readPolicy({ twoFactorRoles: "Accountant" })).toMatchObject({ twoFactorRoles: [] });
  });
  it("keeps good values and clamps the grace period", () => {
    expect(readPolicy({ twoFactorRoles: ["A", 3, ""], graceDays: 99, startedAt: started })).toEqual({ twoFactorRoles: ["A"], graceDays: 30, startedAt: started });
    expect(readPolicy({ twoFactorRoles: ["A"], graceDays: -4, startedAt: "not a date" })).toEqual({ twoFactorRoles: ["A"], graceDays: 0, startedAt: null });
  });
});

describe("isTwoFactorExempt", () => {
  it("keeps the sign-in routes open so setup can be finished, and nothing else", () => {
    expect(isTwoFactorExempt("/api/v1/auth/me")).toBe(true);
    expect(isTwoFactorExempt("/api/v1/auth/2fa/enable")).toBe(true);
    expect(isTwoFactorExempt("/api/v1/auth/logout")).toBe(true);
    expect(isTwoFactorExempt("/api/v1/health")).toBe(true);
    expect(isTwoFactorExempt("/api/v1/fin/inbox")).toBe(false);
    expect(isTwoFactorExempt("/api/v1/hr/employees")).toBe(false);
    expect(isTwoFactorExempt("/api/v1/auth/me?x=1")).toBe(true);
    expect(isTwoFactorExempt("/api/v1/sales/auth/steal")).toBe(false);
    expect(isTwoFactorExempt("/api/v1/authority")).toBe(false);
  });
});

describe("nextStartedAt", () => {
  const now = new Date("2026-12-20T10:00:00Z");
  it("starts the clock when the first role is added", () => {
    expect(nextStartedAt(DEFAULT_POLICY, ["Accountant"], now)).toBe(now.toISOString());
  });
  it("keeps the clock when nothing about who is covered changed (a different order, or only the grace days)", () => {
    expect(nextStartedAt(policy, ["HR Officer", "Accountant"], now)).toBe(started);
  });
  it("restarts the clock when a role is added or removed, so new people get their full time", () => {
    expect(nextStartedAt(policy, ["Accountant", "HR Officer", "Auditor"], now)).toBe(now.toISOString());
    expect(nextStartedAt(policy, ["Accountant"], now)).toBe(now.toISOString());
  });
  it("clears it when the rule is switched off", () => {
    expect(nextStartedAt(policy, [], now)).toBeNull();
  });
});

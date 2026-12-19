import { isPrivileged, NEW_ACCOUNT_GRACE_DAYS, reviewAccounts, STALE_DAYS, AccountRow } from "./fin-account-hygiene";

const now = new Date("2026-12-19T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const row = (over: Partial<AccountRow> = {}): AccountRow => ({ id: "u", fullName: "Ama Mensah", lastLoginAt: daysAgo(1), createdAt: daysAgo(200), hasTwoFactor: true, roleNames: ["Accountant"], privileged: false, ...over });
const reasonsOf = (r: AccountRow, roles: string[] = ["Accountant", "Farm Manager"], others: AccountRow[] = []) => reviewAccounts([r, ...others], roles, now).find((f) => f.id === r.id)?.reasons ?? [];

describe("reviewAccounts", () => {
  it("leaves a real person who signs in, with nothing odd, alone", () => {
    expect(reviewAccounts([row()], ["Accountant"], now)).toEqual([]);
  });

  it("flags an account not used for a long time, naming how long, and leaves a recently used one alone", () => {
    expect(reasonsOf(row({ lastLoginAt: daysAgo(STALE_DAYS + 5) }))).toEqual([`Has not signed in for ${STALE_DAYS + 5} days`]);
    expect(reasonsOf(row({ lastLoginAt: daysAgo(STALE_DAYS - 1) }))).toEqual([]);
  });

  it("flags an account that never signed in, but gives a brand-new one time", () => {
    expect(reasonsOf(row({ lastLoginAt: null, createdAt: daysAgo(NEW_ACCOUNT_GRACE_DAYS + 1) }))).toEqual(["Has never signed in"]);
    expect(reasonsOf(row({ lastLoginAt: null, createdAt: daysAgo(3) }))).toEqual([]);
  });

  it("flags a name that is a job or a shared login, however it is written", () => {
    for (const name of ["Accountant", "Farm manager", "General Manager", "MD", "Egg Sales", "admin", "Test 2", "Store keeper", "Sales manager"]) {
      expect(reasonsOf(row({ fullName: name }))).toContain("The name is a job or a shared login, not a person");
    }
  });

  it("flags a name that is exactly one of the company's own role names, even an unusual one", () => {
    expect(reasonsOf(row({ fullName: "Night Watch" }), ["Night Watch"])).toContain("The name is a job or a shared login, not a person");
    expect(reasonsOf(row({ fullName: "Ama Mensah" }), ["Night Watch"])).toEqual([]);
  });

  it("does not mistake a real person for a job because a word matches", () => {
    for (const name of ["Kofi Farmer", "Efua Sales-Boateng", "Yaw Manager Owusu"]) expect(reasonsOf(row({ fullName: name }), [])).toEqual([]);
  });

  it("flags accounts that share a name, spelled differently in capitals and spacing", () => {
    const a = row({ id: "a", fullName: "Egg sales" });
    const b = row({ id: "b", fullName: " Egg  Sales " });
    expect(reasonsOf(a, [], [b])).toContain("2 accounts have this same name");
    expect(reasonsOf(b, [], [a])).toContain("2 accounts have this same name");
  });

  it("flags someone who can reach money, staff data or settings with no two-step sign-in, and not someone who has it", () => {
    expect(reasonsOf(row({ privileged: true, hasTwoFactor: false }))).toEqual(["Can reach money, staff data or settings, but has no two-step sign-in"]);
    expect(reasonsOf(row({ privileged: true, hasTwoFactor: true }))).toEqual([]);
    expect(reasonsOf(row({ privileged: false, hasTwoFactor: false }))).toEqual([]);
  });

  it("puts the accounts with the most reasons first", () => {
    const worst = row({ id: "w", fullName: "Accountant", lastLoginAt: null, createdAt: daysAgo(90), privileged: true, hasTwoFactor: false });
    const mild = row({ id: "m", fullName: "Kofi Owusu", lastLoginAt: daysAgo(60) });
    const out = reviewAccounts([mild, worst], ["Accountant"], now);
    expect(out.map((f) => f.id)).toEqual(["w", "m"]);
    expect(out[0]!.reasons).toHaveLength(3);
  });
});

describe("isPrivileged", () => {
  it("is true for the owner level, finance, HR management, user management and settings", () => {
    expect(isPrivileged({ hasGlobalAccess: true, permissionKeys: [] })).toBe(true);
    for (const k of ["fin.dashboard.view", "finance.manage", "hr.manage", "identity.manage", "settings.manage", "executive.read"]) expect(isPrivileged({ hasGlobalAccess: false, permissionKeys: [k] })).toBe(true);
  });
  it("is false for ordinary working access", () => {
    expect(isPrivileged({ hasGlobalAccess: false, permissionKeys: ["poultry.record", "inventory.read", "sales.read", "hr.read"] })).toBe(false);
  });
});

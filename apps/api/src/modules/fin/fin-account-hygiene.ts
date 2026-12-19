/**
 * Which sign-in accounts need a second look, for the owner's review. The aim is one login per person: an account named after a job
 * ("Farm manager") is shared by whoever holds the job, so the audit trail cannot say who did something. Pure functions, so every rule
 * can be checked on its own.
 */
export type AccountRow = {
  id: string;
  fullName: string;
  lastLoginAt: Date | null;
  createdAt: Date;
  hasTwoFactor: boolean;
  roleNames: string[];
  /** The person can reach money, staff personal data, or settings. */
  privileged: boolean;
};
export type AccountFlag = { id: string; name: string; reasons: string[]; at: Date };

/** An account not used for this long is "stale": someone who left, or a login nobody uses. */
export const STALE_DAYS = 45;
/** A new account is given this long before "never signed in" is held against it. */
export const NEW_ACCOUNT_GRACE_DAYS = 14;
const DAY_MS = 86_400_000;

// Names that are a job or a purpose, not a person.
const GENERIC_NAME = /^(admin(istrator)?|test|testing|demo|user|users|staff|guest|manager|officer|supervisor|worker|cashier|accountant|accounts?|finance|sales|store ?keeper|farm|feed|soya|poultry|egg sales?|marketing|procurement|hr|general manager|farm manager|sales manager|md|ceo|owner)( ?\d+)?$/i;

const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Privileged: the owner level, finance, HR management, user management, settings. */
export function isPrivileged(input: { hasGlobalAccess: boolean; permissionKeys: string[] }): boolean {
  if (input.hasGlobalAccess) return true;
  return input.permissionKeys.some((k) => k.startsWith("fin.") || ["finance.manage", "hr.manage", "identity.manage", "settings.manage", "executive.read", "platform.manage"].includes(k));
}

export function reviewAccounts(rows: AccountRow[], companyRoleNames: string[], now: Date = new Date()): AccountFlag[] {
  const roleNames = new Set(companyRoleNames.map(normal));
  const sameName = new Map<string, number>();
  for (const r of rows) sameName.set(normal(r.fullName), (sameName.get(normal(r.fullName)) ?? 0) + 1);

  const flags: AccountFlag[] = [];
  for (const r of rows) {
    const reasons: string[] = [];
    const n = normal(r.fullName);

    if (r.lastLoginAt) {
      const idle = Math.floor((now.getTime() - r.lastLoginAt.getTime()) / DAY_MS);
      if (idle >= STALE_DAYS) reasons.push(`Has not signed in for ${idle} days`);
    } else if ((now.getTime() - r.createdAt.getTime()) / DAY_MS >= NEW_ACCOUNT_GRACE_DAYS) {
      reasons.push("Has never signed in");
    }

    if (roleNames.has(n) || GENERIC_NAME.test(n)) reasons.push("The name is a job or a shared login, not a person");

    const count = sameName.get(n) ?? 1;
    if (count > 1) reasons.push(`${count} accounts have this same name`);

    if (r.privileged && !r.hasTwoFactor) reasons.push("Can reach money, staff data or settings, but has no two-step sign-in");

    if (reasons.length > 0) flags.push({ id: r.id, name: r.fullName, reasons, at: r.lastLoginAt ?? r.createdAt });
  }
  // The accounts with the most to look at first, then by name.
  return flags.sort((a, b) => b.reasons.length - a.reasons.length || a.name.localeCompare(b.name));
}

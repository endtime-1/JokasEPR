/**
 * Which people must use two-step sign-in, and by when. A company names the roles; each person in one of them has a grace period
 * (from the day the rule starts) to set it up with their authenticator app. After that, the system holds them at the setup page
 * until they have. Pure functions, so every case can be checked on its own.
 */
export type TwoFactorPolicy = { twoFactorRoles: string[]; graceDays: number; startedAt: string | null };
export type TwoFactorStatus = {
  /** Their role is on the list. */
  required: boolean;
  /** They have set it up. */
  enabled: boolean;
  /** The last day they can sign in normally without it (ISO), or null when it is not an issue. */
  deadline: string | null;
  /** The grace period is over and they have not set it up: they may only reach the setup page. */
  enforced: boolean;
};

export const DEFAULT_POLICY: TwoFactorPolicy = { twoFactorRoles: [], graceDays: 7, startedAt: null };
export const MAX_GRACE_DAYS = 30;
const DAY_MS = 86_400_000;

/** Reads what is stored, tolerating a missing or damaged value (which then means "no rule"). */
export function readPolicy(value: unknown): TwoFactorPolicy {
  if (!value || typeof value !== "object") return DEFAULT_POLICY;
  const v = value as Record<string, unknown>;
  const roles = Array.isArray(v.twoFactorRoles) ? v.twoFactorRoles.filter((r): r is string => typeof r === "string" && r.length > 0) : [];
  const grace = typeof v.graceDays === "number" && Number.isFinite(v.graceDays) ? Math.min(Math.max(Math.round(v.graceDays), 0), MAX_GRACE_DAYS) : DEFAULT_POLICY.graceDays;
  const started = typeof v.startedAt === "string" && !Number.isNaN(Date.parse(v.startedAt)) ? v.startedAt : null;
  return { twoFactorRoles: roles, graceDays: grace, startedAt: started };
}

export function evaluateTwoFactor(policy: TwoFactorPolicy, roleNames: string[], enabled: boolean, now: Date = new Date()): TwoFactorStatus {
  const required = policy.twoFactorRoles.length > 0 && roleNames.some((r) => policy.twoFactorRoles.includes(r));
  if (!required || enabled) return { required, enabled, deadline: null, enforced: false };
  // A rule with no start date has not really begun: nobody is held up by it.
  if (!policy.startedAt) return { required, enabled, deadline: null, enforced: false };
  const deadline = new Date(Date.parse(policy.startedAt) + policy.graceDays * DAY_MS);
  return { required, enabled, deadline: deadline.toISOString(), enforced: now.getTime() >= deadline.getTime() };
}

/** The setup routes and sign-out must stay open to someone held at the setup page, or they could never finish. */
export function isTwoFactorExempt(path: string): boolean {
  const clean = path.split("?")[0] ?? "";
  // "/<prefix>[/v1]/auth/..." and "/<prefix>[/v1]/health": the real routes, not any path that happens to contain the word.
  return /^\/[^/]+(\/v\d+)?\/(auth|health)(\/|$)/.test(clean);
}

/** When the rule changes who it covers, the grace period starts again: newly covered people get their full time. */
export function nextStartedAt(previous: TwoFactorPolicy, roles: string[], now: Date = new Date()): string | null {
  if (roles.length === 0) return null;
  const same = previous.startedAt && roles.length === previous.twoFactorRoles.length && roles.every((r) => previous.twoFactorRoles.includes(r));
  return same ? previous.startedAt : now.toISOString();
}

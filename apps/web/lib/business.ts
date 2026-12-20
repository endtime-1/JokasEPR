/**
 * Which business this browser tab is working in (when separate businesses are switched on). Kept per tab, like the finance
 * books, so two tabs can sit in two businesses; a new tab starts with the one last chosen by the same person.
 */
const SESSION = "jokas_business"; // cleared at sign-out together with the other jokas_ keys
const LAST = "jokas_business_last"; // "<userId>|<businessId>"
export const ALL_BUSINESSES = "all";

export function currentBusiness(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(SESSION) || null;
  } catch {
    return null;
  }
}

export function rememberBusiness(userId: string, id: string | null): void {
  try {
    if (id) {
      window.sessionStorage.setItem(SESSION, id);
      window.localStorage.setItem(LAST, `${userId}|${id}`);
    } else {
      window.sessionStorage.removeItem(SESSION);
    }
  } catch {
    // Private windows may refuse storage: the person simply chooses again.
  }
}

/** A new tab starts with the business this same person chose last. */
export function adoptLastBusiness(userId: string): string | null {
  try {
    const have = window.sessionStorage.getItem(SESSION);
    if (have) return have;
    const [who, id] = (window.localStorage.getItem(LAST) ?? "").split("|");
    if (who === userId && id) {
      window.sessionStorage.setItem(SESSION, id);
      return id;
    }
  } catch {
    // see above
  }
  return null;
}

/** Calls say which business they are for. Finance has its own books switch, and sign-in and the business list are not narrowed. */
export function businessHeader(path: string): Record<string, string> {
  if (path.startsWith("/fin/") || path.startsWith("/auth/") || path.startsWith("/businesses/")) return {};
  const id = currentBusiness();
  return id ? { "x-business": id } : {};
}

/** Does this page belong to an app the business shows? A business with no list shows everything. */
export function appAllowed(apps: string[] | null | undefined, href: string): boolean {
  if (!apps) return true;
  return apps.some((a) => href === a || href.startsWith(`${a}/`));
}

// How each app looks on the launcher: its colour pair and one line saying what it is for. Colours are decorative (the icon
// is always paired with the app's name), chosen so a white icon reads on every one of them.
export type AppLook = { from: string; to: string; blurb: string };

const L = (from: string, to: string, blurb: string): AppLook => ({ from, to, blurb });

export const APP_LOOK: Record<string, AppLook> = {
  "/dashboard": L("#6366F1", "#3730A3", "Your whole business at a glance"),
  "/ai-assistant": L("#D946EF", "#7E22CE", "Ask a question, get an answer"),
  "/alerts": L("#F43F5E", "#9F1239", "What needs attention now"),
  "/reports/books": L("#14B8A6", "#0F766E", "Books, charts and exports"),
  "/poultry": L("#FB923C", "#B45309", "Flocks, eggs and health"),
  "/market-planning": L("#8B5CF6", "#5B21B6", "Targets and weekly plans"),
  "/feed-production": L("#34D399", "#047857", "Formulas, batches and stock"),
  "/soya-processing": L("#84CC16", "#3F6212", "Intake, oil and cake"),
  "/inventory": L("#38BDF8", "#0369A1", "Stock in every store"),
  "/qr-labels": L("#94A3B8", "#334155", "Print and scan labels"),
  "/maintenance": L("#FBBF24", "#B45309", "Machines and repairs"),
  "/quality": L("#2DD4BF", "#0E7490", "Checks and approvals"),
  "/hr/attendance/scan": L("#60A5FA", "#1D4ED8", "Scan staff cards"),
  "/sales": L("#F472B6", "#BE185D", "Orders, invoices, payments"),
  "/egg-sales": L("#FBBF24", "#C2410C", "Daily egg sales"),
  "/communications": L("#A78BFA", "#6D28D9", "Email and messages"),
  "/storefront": L("#22D3EE", "#0E7490", "Your online shop"),
  "/fin": L("#4ADE80", "#15803D", "Accounts and books"),
  "/procurement": L("#FB7185", "#9F1239", "Buying and suppliers"),
  "/hr": L("#818CF8", "#3730A3", "People and payroll"),
  "/platform": L("#A8A29E", "#44403C", "Farms, sites and stores"),
  "/identity/users": L("#38BDF8", "#1D4ED8", "Staff sign-ins"),
  "/identity/roles": L("#94A3B8", "#1E293B", "Who can do what"),
  "/settings": L("#A1A1AA", "#3F3F46", "Company settings"),
  "/settings/catalog": L("#FDBA74", "#C2410C", "Products and prices"),
  "/audit": L("#64748B", "#0F172A", "Who did what, and when"),
  "/notifications": L("#F59E0B", "#B45309", "Your messages"),
  "/platform/mobile-sync": L("#7DD3FC", "#0369A1", "Phone data sync"),
  "/platform/backup": L("#86EFAC", "#166534", "Safe copies of your data"),
  "/profile": L("#FDA4AF", "#9F1239", "Your account")
};

const FALLBACK = L("#F97316", "#B45309", "");

// Every icon wears the site’s own orange so the launcher matches the rest of the system; the per-app colours above are kept
// in case a future theme wants them back.
const BRAND_FROM = "#F58A3A";
const BRAND_TO = "#B84A05";

export function lookFor(href: string): AppLook {
  const own = APP_LOOK[href] ?? FALLBACK;
  return { ...own, from: BRAND_FROM, to: BRAND_TO };
}

/** "Good morning, Ama" from the hour of the day (0-23). */
export function greeting(hour: number, firstName?: string): string {
  const part = hour < 5 ? "Hello" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : hour < 22 ? "Good evening" : "Hello";
  return firstName ? `${part}, ${firstName}` : part;
}

const RECENT_KEY = "jokas_recent_apps";
export const MAX_RECENT = 5;

/** The last apps opened, newest first, for the "Recently opened" row. Kept in this browser only. */
export function readRecent(userId: string | undefined): string[] {
  if (!userId || typeof window === "undefined") return [];
  try {
    const all = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "{}") as Record<string, string[]>;
    return Array.isArray(all[userId]) ? all[userId].slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function pushRecent(userId: string | undefined, href: string): void {
  if (!userId || typeof window === "undefined") return;
  try {
    const all = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "{}") as Record<string, string[]>;
    all[userId] = [href, ...(all[userId] ?? []).filter((h) => h !== href)].slice(0, MAX_RECENT);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(all));
  } catch {
    // a private window may refuse storage: the row is simply not remembered
  }
}

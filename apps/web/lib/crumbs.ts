// Breadcrumbs and browser-tab titles, worked out from the address and the sidebar's own list of pages.
// Pure functions (no React) so they are easy to check on their own.

export type Crumb = { label: string; href: string };
type NavLite = { href: string; label: string };

export const APP_NAME = "Akoko ERP";

// A path segment that is a record's id (uuid, cuid or number), not a page name.
function looksLikeId(segment: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment) || /^c[a-z0-9]{20,}$/i.test(segment) || /^\d+$/.test(segment) || segment.length > 24;
}

function words(segment: string): string {
  const spaced = decodeURIComponent(segment).replace(/[-_]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Home > Module > Page, from the address. The module name comes from the sidebar so the two always agree. */
export function buildCrumbs(pathname: string, items: NavLite[]): Crumb[] {
  const clean = (pathname.split("?")[0] ?? "").replace(/\/+$/, "");
  const segments = clean.split("/").filter(Boolean);
  if (segments.length === 0) return [];

  let best: NavLite | undefined;
  for (const item of items) {
    if ((clean === item.href || clean.startsWith(`${item.href}/`)) && (!best || item.href.length > best.href.length)) best = item;
  }

  const crumbs: Crumb[] = [];
  let href = "";
  let used = 0;
  if (best) {
    crumbs.push({ label: best.label, href: best.href });
    href = best.href;
    used = best.href.split("/").filter(Boolean).length;
  }
  for (let i = used; i < segments.length; i += 1) {
    const segment = segments[i]!;
    href += `/${segment}`;
    crumbs.push({ label: looksLikeId(segment) ? "Details" : words(segment), href });
  }
  return crumbs;
}

/** "Mortality · Poultry — Akoko ERP": the page first, so it is the part you can read in a narrow browser tab. */
export function pageTitle(crumbs: Crumb[]): string {
  if (crumbs.length === 0) return APP_NAME;
  const labels = [crumbs[0]!, ...crumbs.slice(1)].map((c) => c.label).reverse().slice(0, 3);
  return `${labels.join(" · ")} — ${APP_NAME}`;
}

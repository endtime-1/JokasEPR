"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "./auth-context";
import { BrandLogo } from "./brand-logo";
import { NotificationBell } from "./notification-bell";
import { ThemeToggle } from "./theme-toggle";
import { InstallAppButton } from "./install-app-button";
import { GlobalSearch } from "./global-search";
import { AppsLink, BusinessSwitcher, useBusiness } from "./business-context";
import { currentBusiness } from "../lib/business";
import { AppMenuContext } from "./app-menu-context";
import { AppRail } from "./app-rail";
import { UserMenu } from "./user-menu";
import type { ModuleNavGroup } from "./module-nav";
import {
  AlertTriangle,
  BellRing,
  Bird,
  BookOpen,
  Bot,
  Briefcase,
  Building2,
  Megaphone,
  Calculator,
  ChevronRight,
  ClipboardList,
  Egg,
  Factory,
  FileDown,
  FlaskConical,
  Globe,
  HardDrive,
  LayoutDashboard,
  LogOut,
  MapPinned,
  Menu,
  PackageSearch,
  QrCode,
  ScanLine,
  ReceiptText,
  Search,
  Settings,
  ShieldCheck,
  ShieldOff,
  ShoppingCart,
  Smartphone,
  Sprout,
  Target,
  UserCircle,
  Users,
  Wrench,
  X
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ApiEnvelope, apiFetch, clearAllCache } from "../lib/api";
import { buildCrumbs, pageTitle } from "../lib/crumbs";
import { homeFor } from "../lib/home";
import { useDocumentTitle } from "../lib/use-document-title";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  permission?: string;
};

export const navGroups: { title: string; items: NavItem[] }[] = [
  {
    title: "Command",
    items: [
      { href: "/dashboard", label: "Executive", icon: LayoutDashboard, permission: "executive.read" },
      { href: "/ai-assistant", label: "AI Assistant", icon: Bot, permission: "executive.read" },
      { href: "/alerts", label: "AI Alerts", icon: AlertTriangle, permission: "executive.read" },
      { href: "/reports/books", label: "Reports", icon: FileDown, permission: "executive.read" }
    ]
  },
  {
    title: "Operations",
    items: [
      { href: "/poultry", label: "Poultry", icon: Bird, permission: "poultry.read" },
      { href: "/market-planning", label: "Market Planning", icon: Target, permission: "market-planning.read" },
      { href: "/feed-production", label: "Feed Mill", icon: Factory, permission: "feed.read" },
      { href: "/soya-processing", label: "Soya", icon: Sprout, permission: "soya.read" },
      { href: "/inventory", label: "Inventory", icon: PackageSearch, permission: "inventory.read" },
      { href: "/qr-labels", label: "QR Labels", icon: QrCode, permission: "inventory.read" },
      { href: "/maintenance", label: "Maintenance", icon: Wrench, permission: "maintenance.read" },
      { href: "/quality", label: "Quality", icon: FlaskConical, permission: "quality.read" },
      { href: "/hr/attendance/scan", label: "Attendance Scanner", icon: ScanLine, permission: "hr.attendance.scan" }
    ]
  },
  {
    title: "Commercial",
    items: [
      { href: "/sales", label: "Sales", icon: ReceiptText, permission: "sales.read" },
      { href: "/egg-sales", label: "Egg Sales", icon: Egg, permission: "egg-sales.read" },
      { href: "/communications", label: "Communications", icon: Megaphone, permission: "sales.read" },
      { href: "/storefront", label: "Storefront", icon: Globe, permission: "sales.read" },
      { href: "/fin", label: "Finance", icon: Calculator, permission: "fin.dashboard.view" },
      { href: "/procurement", label: "Procurement", icon: ShoppingCart, permission: "procurement.read" }
    ]
  },
  {
    title: "Admin",
    items: [
      { href: "/hr", label: "HR", icon: Briefcase, permission: "hr.read" },
      { href: "/platform", label: "Sites", icon: MapPinned, permission: "platform.read" },
      { href: "/identity/users", label: "Users", icon: Users, permission: "identity.read" },
      { href: "/identity/roles", label: "Roles", icon: ShieldCheck, permission: "identity.read" },
      { href: "/settings", label: "Settings", icon: Settings, permission: "settings.manage" },
      { href: "/settings/catalog", label: "Catalog", icon: PackageSearch, permission: "settings.manage" },
      { href: "/audit", label: "Audit", icon: ClipboardList, permission: "audit.read" },
      { href: "/notifications", label: "Notifications", icon: BellRing },
      { href: "/platform/mobile-sync", label: "Mobile Sync", icon: Smartphone, permission: "platform.manage" },
      { href: "/platform/backup", label: "Backup", icon: HardDrive, permission: "platform.manage" },
      { href: "/profile", label: "Profile", icon: UserCircle }
    ]
  }
];

function initials(name?: string) {
  return (name ?? "Jokas ERP")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

export function hasAccess(
  permission: string | undefined,
  userPermissions: string[],
  globalAccess?: boolean
): boolean {
  if (!permission) return true;
  if (globalAccess) return true;
  return userPermissions.includes(permission);
}

// (M9) navGroups already declares the permission each page needs — it was only ever
// used to hide/show the sidebar link, so a user without the permission could still
// open the page directly by URL. Reuse the same map to gate the page content itself.
function permissionForPath(pathname: string): string | undefined {
  // Module staff open Reports from their own module; the reports themselves check each module's permission.
  if (pathname === "/reports" || pathname.startsWith("/reports/")) return "platform.read";
  const allItems = navGroups.flatMap((group) => group.items);
  const matches = allItems.filter(
    (item) => pathname === item.href || pathname.startsWith(`${item.href}/`)
  );
  if (matches.length === 0) return undefined;
  // Longest href wins — e.g. "/settings/catalog" over "/settings" for that page.
  matches.sort((a, b) => b.href.length - a.href.length);
  return matches[0].permission;
}

function NavLink({
  item,
  pathname,
  allHrefs,
  unreadAlerts,
  onClick
}: {
  item: NavItem;
  pathname: string;
  allHrefs: string[];
  unreadAlerts: number;
  onClick?: () => void;
}) {
  const Icon = item.icon;
  // Only highlight with prefix-match if no other nav item has a longer, more specific match
  const active =
    pathname === item.href ||
    (pathname.startsWith(`${item.href}/`) &&
      !allHrefs.some(
        (h) => h !== item.href && h.length > item.href.length && pathname.startsWith(h)
      ));
  const linkRef = useRef<HTMLAnchorElement>(null);

  // Scroll the active item into view within the sidebar only — never the main page
  useEffect(() => {
    if (active && linkRef.current) {
      const el = linkRef.current;
      const container = el.closest<HTMLElement>("[data-nav-scroll]");
      if (container) {
        const cRect = container.getBoundingClientRect();
        const eRect = el.getBoundingClientRect();
        container.scrollTop += eRect.top - cRect.top - cRect.height / 2 + eRect.height / 2;
      }
    }
  }, [active]);

  return (
    <Link
      ref={linkRef}
      href={item.href}
      onClick={onClick}
      className={`group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150 ${
        active
          ? "bg-white/10 text-white"
          : "text-white/65 hover:bg-white/8 hover:text-white"
      }`}
    >
      {active && (
        <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-brand" />
      )}
      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-all ${
        active ? "bg-brand text-white" : "bg-white/6 group-hover:bg-white/12"
      }`}>
        <Icon aria-hidden className="h-4 w-4" />
      </span>
      <span className="flex-1 truncate">{item.label}</span>
      {item.href === "/alerts" && unreadAlerts > 0 ? (
        <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white shadow-sm">
          {unreadAlerts > 99 ? "99+" : unreadAlerts}
        </span>
      ) : active ? (
        <ChevronRight aria-hidden className="h-3.5 w-3.5 opacity-60" />
      ) : null}
    </Link>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, ready, signOut } = useAuth();
  const biz = useBusiness();
  // App view (separate businesses on): one app at a time. The sidebar lists only the open app and carries its own menu.
  const appMode = biz.enabled;
  const [menuGroups, setMenuGroups] = useState<ModuleNavGroup[] | null>(null);
  const registerMenu = useCallback((g: ModuleNavGroup[] | null) => setMenuGroups(g), []);
  // A business chosen in this tab means app view was on: wait for the business list before drawing, so the old menu never flashes.
  const [hintOn] = useState(() => currentBusiness() !== null);
  // A page in an app with menus gets a moment to hand its menu over; if it never does, the sidebar is left out.
  const [railWait, setRailWait] = useState(true);
  useEffect(() => {
    setRailWait(true);
    const t = setTimeout(() => setRailWait(false), 800);
    return () => clearTimeout(t);
  }, [pathname]);
  const [unreadAlerts, setUnreadAlerts] = useState(0);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [apiDownBanner, setApiDownBanner] = useState(false);
  const [dataErrorToast, setDataErrorToast] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState(0);
  const dataErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Where you are: the header shows it and the browser tab carries it, so many tabs stay tellable apart.
  const crumbs = buildCrumbs(pathname, navGroups.flatMap((group) => group.items));
  useDocumentTitle(pageTitle(crumbs));

  // Two-step sign-in is required of their role: while there is time, a reminder (below); once time has run out, only the profile page,
  // where it is set up. The server enforces it for every route; this just takes the person to the right place.
  const mustSetUpTwoFactor = !!profile?.twoFactor?.enforced && !profile.twoFactor.enabled;
  useEffect(() => {
    if (ready && mustSetUpTwoFactor && pathname !== "/profile") router.replace("/profile");
  }, [ready, mustSetUpTwoFactor, pathname, router]);
  useEffect(() => {
    const go = () => router.replace("/profile");
    window.addEventListener("auth:two-factor-required", go);
    return () => window.removeEventListener("auth:two-factor-required", go);
  }, [router]);

  useEffect(() => {
    if (!ready || !profile || pathname !== "/dashboard" || mustSetUpTwoFactor) return;
    if (!hasAccess(permissionForPath(pathname), profile.permissions ?? [], profile.hasGlobalAccess)) router.replace(homeFor(profile));
  }, [ready, profile, pathname, router, mustSetUpTwoFactor]);

  useEffect(() => {
    setMobileOpen(false);
    // Dismiss any lingering data-error toast when the user navigates to a new page.
    setDataErrorToast(false);
    if (dataErrorTimer.current) { clearTimeout(dataErrorTimer.current); dataErrorTimer.current = null; }
  }, [pathname]);

  // Redirect to login when any apiFetch signals the session has fully expired
  useEffect(() => {
    function onSessionExpired() {
      // M-BUG: this path (session expiry) previously left every jokas_*
      // sessionStorage entry and the in-memory cache intact — only the
      // explicit sign-out button cleared them. On a shared device, the next
      // person to log in in the same tab would briefly see the expired
      // user's cached data until fresh fetches overwrote it.
      clearAllCache();
      for (const key of [...Object.keys(sessionStorage)]) {
        if (key.startsWith("jokas_")) sessionStorage.removeItem(key);
      }
      router.push("/login");
    }
    window.addEventListener("auth:session-expired", onSessionExpired);
    return () => window.removeEventListener("auth:session-expired", onSessionExpired);
  }, [router]);

  // Keep-alive ping every 3 minutes so Hostinger/Passenger doesn't hibernate the
  // Node.js process between user interactions. Without this, any ~10-min gap in
  // traffic causes a 20-30s cold start which shows the "server starting" banner.
  //
  // Browsers throttle (Chrome/Edge) or fully suspend (some Firefox/Safari cases)
  // setInterval timers in backgrounded tabs to save battery/CPU — so this 3-minute
  // timer can silently stop firing on schedule while the tab sits unfocused, letting
  // the server hibernate anyway despite this effect being "on". The visibilitychange
  // listener below fires one ping immediately the moment the tab regains focus,
  // independent of whatever the throttled interval did while hidden — catching the
  // gap this specific bug report described ("only after leaving the tab idle").
  useEffect(() => {
    const ping = () => {
      fetch("/api/v1/health", { credentials: "include", cache: "no-store" }).catch(() => undefined);
    };
    const id = setInterval(ping, 3 * 60 * 1000); // every 3 minutes
    function onVisible() {
      if (document.visibilityState === "visible") ping();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // When the API is still unreachable after all apiFetch retries (startup or crash),
  // show a banner then poll every 5s until the server responds, then reload.
  // This avoids the old fixed-timer approach that would reload too early during a slow
  // Hostinger cold-start and leave the user stuck in a reload loop.
  useEffect(() => {
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let fallback: ReturnType<typeof setTimeout> | null = null;

    function clearPolling() {
      if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
      if (fallback) { clearTimeout(fallback); fallback = null; }
    }

    function onApiUnavailable() {
      // Guard: if a poll is already running (multiple apiFetch calls can each fire this
      // event after exhausting retries), don't create a second polling loop.
      if (pollInterval) return;
      setApiDownBanner(true);
      // Hard fallback reload after 90s for true crashes (NestJS never comes back).
      fallback = setTimeout(() => window.location.reload(), 90000);
      // Poll every 5s. On recovery, hide the banner and fire api:recovered so
      // pages can re-fetch their data in place — without a full page reload.
      // A full reload wipes the in-memory _getCache, forcing every page to show
      // a blank skeleton while data re-fetches, which is the "disappearing content"
      // bug. Pages that already had data keep it visible; pages that had nothing
      // (because they mounted during the outage) re-fetch via their api:recovered
      // listeners. The 90s hard fallback below handles true NestJS crashes.
      pollInterval = setInterval(async () => {
        try {
          const ctrl = new AbortController();
          const tid = setTimeout(() => ctrl.abort(), 4000);
          // Poll /health (not /auth/me): the health endpoint returns 200 as soon as
          // NestJS is up regardless of auth token state, preventing a false "recovered"
          // signal on 401 (expired token during a long outage) from kicking users to login.
          const res = await fetch("/api/v1/health", { signal: ctrl.signal });
          clearTimeout(tid);
          if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
            clearPolling();
            // Wait 3s after the server responds before re-fetching. NestJS comes
            // up before its DB connection pool is fully warm — without this gap,
            // page fetches hit 500s immediately after recovery, showing a second
            // "data failed to load" error right after the "starting up" banner clears.
            await new Promise<void>(r => setTimeout(r, 3000));
            setApiDownBanner(false);
            setRecoveryKey((k) => k + 1);
            window.dispatchEvent(new CustomEvent("api:recovered"));
          }
        } catch { /* still down — wait for next poll */ }
      }, 5000);
    }

    window.addEventListener("api:unavailable", onApiUnavailable);
    return () => {
      window.removeEventListener("api:unavailable", onApiUnavailable);
      clearPolling();
    };
  }, []);

  // Show a non-intrusive toast when a GET request fails with a non-transient error.
  // We do NOT auto-remount pages here — remounting blanks visible data and makes things
  // look worse. Page-level Retry buttons handle targeted re-fetching; the toast's
  // Refresh button does a full reload as the nuclear option.
  useEffect(() => {
    function onDataError() {
      if (dataErrorTimer.current) clearTimeout(dataErrorTimer.current);
      setDataErrorToast(true);
      // Auto-dismiss after 30 s so the toast doesn't linger forever.
      dataErrorTimer.current = setTimeout(() => setDataErrorToast(false), 30000);
    }
    window.addEventListener("api:data-error", onDataError);
    return () => {
      window.removeEventListener("api:data-error", onDataError);
      if (dataErrorTimer.current) clearTimeout(dataErrorTimer.current);
    };
  }, []);

  useEffect(() => {
    apiFetch<ApiEnvelope<{ count: number }>>("/alerts/unread-count", { quiet: true })
      .then((res) => setUnreadAlerts(res.data?.count ?? 0))
      .catch(() => undefined);
  }, []);

  function openSearch() {
    setSearchOpen(true);
  }

  function closeSearch() {
    setSearchOpen(false);
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        if (searchOpen) { closeSearch(); } else { openSearch(); }
      }
      if (e.key === "Escape" && searchOpen) closeSearch();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [searchOpen]);

  async function handleSignOut() {
    await signOut();
  }

  const apiDownBannerEl = apiDownBanner ? (
    <div className="fixed inset-x-0 top-0 z-[9999] flex items-center justify-between gap-3 bg-amber-500 px-5 py-2.5 text-sm font-medium text-white shadow-lg">
      <span>Server is starting up — will reload automatically once ready…</span>
      <button
        className="shrink-0 rounded border border-white/40 px-3 py-1 text-xs font-semibold hover:bg-white/20"
        onClick={() => window.location.reload()}
      >
        Refresh now
      </button>
    </div>
  ) : null;

  const dataErrorToastEl = dataErrorToast && !apiDownBanner ? (
    <div className="fixed bottom-4 right-4 z-[9998] flex items-center gap-3 rounded-xl bg-red-600 px-4 py-3 text-sm font-medium text-white shadow-xl">
      <span>Some data failed to load. Use the Retry button on the page, or click Refresh.</span>
      <button
        className="shrink-0 rounded border border-white/40 px-3 py-1 text-xs font-semibold hover:bg-white/20"
        onClick={() => window.location.reload()}
      >
        Refresh
      </button>
      <button
        aria-label="Dismiss"
        className="ml-1 text-white/70 hover:text-white"
        onClick={() => { setDataErrorToast(false); if (dataErrorTimer.current) clearTimeout(dataErrorTimer.current); }}
      >
        ✕
      </button>
    </div>
  ) : null;

  if (!ready || (hintOn && !biz.ready)) {
    return (
      <>
        {apiDownBannerEl}
        {dataErrorToastEl}
        <div className="min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-[300px_1fr]">
        <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:overflow-hidden"
          style={{ background: "rgb(var(--c-sidebar))" }}>
          <div className="relative flex h-full flex-col px-5 py-6">
            <div className="mb-5 h-11 w-44 animate-pulse rounded-xl bg-white/10" />
            <div className="mb-4 h-20 animate-pulse rounded-2xl bg-white/8" />
            <div className="mb-4 h-px bg-white/8" />
            <div className="space-y-1.5">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                <div key={i} className="h-11 animate-pulse rounded-xl bg-white/6" />
              ))}
            </div>
          </div>
        </aside>
        <div className="min-w-0">
          <header className="sticky top-0 z-20 border-b border-line bg-surface/80 backdrop-blur-md">
            <div className="flex items-center justify-between gap-4 px-5 py-3.5 lg:px-8">
              <div className="h-5 w-48 animate-pulse rounded-md bg-ink/8" />
              <div className="h-9 w-9 animate-pulse rounded-xl bg-ink/8" />
            </div>
          </header>
          <main className="px-5 py-7 lg:px-8">
            <div className="space-y-4">
              <div className="h-7 w-52 animate-pulse rounded-lg bg-ink/8" />
              <div className="h-4 w-80 animate-pulse rounded-md bg-ink/6" />
              <div className="mt-2 h-10 w-36 animate-pulse rounded-lg bg-ink/8" />
              <div className="h-64 animate-pulse rounded-xl border border-line bg-white" />
            </div>
          </main>
        </div>
      </div>
      </>
    );
  }

  const userPermissions = profile?.permissions ?? [];
  const globalAccess = profile?.hasGlobalAccess;

  // Only enforce once the profile has actually loaded — during an API outage
  // (profile still null after ready) we fall back to letting pages through,
  // matching the existing lenient behavior of the nav filtering below.
  const pageAuthorized = !profile || hasAccess(permissionForPath(pathname), userPermissions, globalAccess);

  const visibleGroups = navGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => hasAccess(item.permission, userPermissions, globalAccess) && biz.appAllowed(item.href))
    }))
    .filter((group) => group.items.length > 0);

  const allNavHrefs = visibleGroups.flatMap((g) => g.items.map((i) => i.href));

  // Apps whose pages draw a section menu: their sidebar space is kept from the first paint so the page does not jump.
  const RAIL_APPS = ["/poultry", "/inventory", "/feed-production", "/soya-processing", "/market-planning", "/maintenance", "/sales", "/procurement", "/quality", "/hr"];
  const inRailApp = RAIL_APPS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const openApp = allItemsFor(pathname);
  const showSidebar = !appMode || (!!openApp && (!!menuGroups?.length || (inRailApp && railWait)));

  function allItemsFor(path: string) {
    let best: NavItem | undefined;
    for (const item of navGroups.flatMap((g) => g.items)) {
      if ((path === item.href || path.startsWith(`${item.href}/`)) && (!best || item.href.length > best.href.length)) best = item;
    }
    return best;
  }

  const renderNav = (onNavigate?: () => void) => (
    <nav aria-label="Main navigation" className="space-y-0.5">
      {visibleGroups.map((group, gi) => (
        <div key={group.title} className={gi > 0 ? "mt-1 pt-4" : ""}>
          <p className="mb-1 px-4 text-[11px] font-bold uppercase tracking-[0.12em] text-white/30">
            {group.title}
          </p>
          <div className="space-y-0.5">
            {group.items.map((item) => (
              <NavLink
                key={item.href}
                item={item}
                pathname={pathname}
                allHrefs={allNavHrefs}
                unreadAlerts={unreadAlerts}
                onClick={onNavigate}
              />
            ))}
          </div>
        </div>
      ))}
    </nav>
  );

  const renderUserCard = () => (
    <div className="rounded-2xl border border-white/10 bg-white/6 p-3.5 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <div className="relative">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand to-brandDark text-[13px] font-bold text-white shadow-lg shadow-brand/30">
            {initials(profile?.fullName)}
          </div>
          <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-sidebar bg-emerald-400" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">{profile?.fullName ?? "Loading…"}</p>
          <p className="truncate text-xs text-white/45">{profile?.email ?? ""}</p>
        </div>
      </div>
      {profile && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {(profile.roles ?? []).slice(0, 2).map((role) => (
            <span key={role} className="rounded-md border border-brand/25 bg-brand/12 px-2 py-0.5 text-[10px] font-semibold text-brand/90">
              {role}
            </span>
          ))}
        </div>
      )}
    </div>
  );

  const sidebarContent = (onNavigate?: () => void) => (
    <>
      {/* Brand */}
      <div className="mb-5 flex items-center gap-3 px-1">
        <Link href="/" onClick={onNavigate} className="flex min-w-0 items-center gap-3">
          <div className="relative shrink-0">
            <BrandLogo className="h-11 w-11 rounded-xl shadow-lg shadow-brand/20" />
            <span className="absolute -bottom-1 -right-1 h-4 w-4 rounded-full border-2 border-sidebar bg-emerald-400 shadow-sm" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-widest text-brand/80">Jokas ERP</p>
            <p className="truncate text-base font-bold text-white">Operations Console</p>
          </div>
        </Link>
      </div>

      {/* User card */}
      <div className="mb-4">
        {renderUserCard()}
      </div>

      {/* Divider */}
      <div className="mb-4 h-px bg-white/8" />

      {/* Nav */}
      <div data-nav-scroll="" className="relative flex-1 overflow-y-auto">
        {appMode && openApp ? <AppRail title={openApp.label} icon={openApp.icon} groups={menuGroups ?? (inRailApp && railWait ? null : [])} pathname={pathname} onNavigate={onNavigate} /> : renderNav(onNavigate)}
        <div className="pointer-events-none sticky bottom-0 h-8 bg-gradient-to-t from-sidebar to-transparent" />
      </div>

      {/* Sign out */}
      <div className="mt-4 border-t border-white/8 pt-4">
        <button
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-white/50 transition hover:bg-red-500/12 hover:text-red-400"
          onClick={handleSignOut}
        >
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-white/6">
            <LogOut aria-hidden className="h-3.5 w-3.5" />
          </span>
          Sign out
        </button>
      </div>
    </>
  );

  return (
    <>
      {apiDownBannerEl}
      {dataErrorToastEl}
      {profile?.twoFactor?.required && !profile.twoFactor.enabled && (
        <div role="status" className={`px-4 py-2 text-center text-sm font-semibold ${profile.twoFactor.enforced ? "bg-red-600 text-white" : "bg-amber-100 text-amber-900"}`}>
          {profile.twoFactor.enforced
            ? "Your role must use two-step sign-in. Set it up below to carry on."
            : `Your role must use two-step sign-in. Please set it up${profile.twoFactor.deadline ? ` by ${new Date(profile.twoFactor.deadline).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}. `}
          {!profile.twoFactor.enforced && <Link href="/profile" className="underline">Set it up now</Link>}
        </div>
      )}
      <a
        href="#main-content"
        className="sr-only z-[200] rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      <AppMenuContext.Provider value={{ railed: appMode, groups: menuGroups, register: registerMenu }}>
      <div className={`min-h-screen bg-canvas text-ink ${showSidebar ? "lg:grid lg:grid-cols-[300px_1fr]" : ""}`}>
      {/* ── Desktop sidebar ─────────────────────────────────────────────── */}
      {showSidebar && <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:overflow-hidden"
        style={{ background: "rgb(var(--c-sidebar))" }}>
        <div className="relative flex h-full flex-col px-5 py-6">
          {sidebarContent()}
        </div>
      </aside>}

      {/* ── Mobile sidebar overlay ──────────────────────────────────────── */}
      {showSidebar && mobileOpen && (
        <>
          <div
            className="fixed inset-0 z-40 animate-fade-in bg-black/50 backdrop-blur-sm lg:hidden"
            onClick={() => setMobileOpen(false)}
            aria-hidden
          />
          <aside
            className="fixed inset-y-0 left-0 z-50 flex w-[300px] animate-slide-in flex-col overflow-hidden lg:hidden"
            style={{ background: "rgb(var(--c-sidebar))" }}
          >
            <div className="relative flex h-full flex-col px-5 py-6">
              <button
                className="absolute right-4 top-5 grid h-8 w-8 place-items-center rounded-lg text-white/40 transition hover:bg-white/10 hover:text-white"
                onClick={() => setMobileOpen(false)}
                aria-label="Close menu"
              >
                <X className="h-4 w-4" />
              </button>
              {sidebarContent(() => setMobileOpen(false))}
            </div>
          </aside>
        </>
      )}

      {/* ── Main content area ────────────────────────────────────────────── */}
      {/* The finance look (cleaner greys, thin borders, quiet tables) now covers every module, so the system reads as one product. The dark sidebar stays outside it. */}
      <div data-surface="fin" className="min-w-0 bg-canvas text-ink">
        {/* Header */}
        <header className="sticky top-0 z-20 border-b border-line bg-surface/80 backdrop-blur-md">
          <div className="flex items-center justify-between gap-4 px-5 py-3.5 lg:px-8">
            <div className="flex items-center gap-3">
              {/* Hamburger — mobile only */}
              {showSidebar && <button
                className="grid h-9 w-9 place-items-center rounded-xl border border-line bg-white text-ink/60 shadow-sm transition hover:bg-field hover:text-ink lg:hidden"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation menu"
                aria-expanded={mobileOpen}
              >
                <Menu aria-hidden className="h-4 w-4" />
              </button>}

              {/* Breadcrumb — desktop */}
              <div className="hidden items-center gap-2.5 lg:flex">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand/10">
                  <Building2 aria-hidden className="h-3.5 w-3.5 text-brand" />
                </div>
                <nav aria-label="You are here" className="min-w-0 text-sm">
                  <ol className="flex min-w-0 items-center">
                    <li className="shrink-0">
                      <Link href="/" className="font-semibold text-ink hover:text-brand">{biz.active?.name ?? "Akoko"}</Link>
                    </li>
                    {crumbs.map((crumb, index) => (
                      <li key={crumb.href} className="flex min-w-0 items-center">
                        <ChevronRight aria-hidden className="mx-1.5 h-3.5 w-3.5 shrink-0 text-ink/30" />
                        {index === crumbs.length - 1 ? (
                          <span aria-current="page" className="truncate font-medium text-ink/70">{crumb.label}</span>
                        ) : (
                          <Link href={crumb.href} className="truncate text-ink/55 hover:text-brand">{crumb.label}</Link>
                        )}
                      </li>
                    ))}
                  </ol>
                </nav>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {/* Search button */}
              <button
                onClick={openSearch}
                className="hidden min-h-9 w-[240px] items-center gap-2.5 rounded-xl border border-line bg-field/60 px-3.5 text-sm text-ink/35 transition hover:border-brand/25 hover:bg-white hover:text-ink/55 xl:flex"
                aria-label="Search"
              >
                <Search aria-hidden className="h-3.5 w-3.5 shrink-0" />
                <span className="flex-1 text-left">Search modules…</span>
                <kbd className="rounded-md border border-line bg-white px-1.5 py-0.5 text-[10px] font-bold text-ink/25">⌃K</kbd>
              </button>
              <button
                onClick={openSearch}
                className="grid h-9 w-9 place-items-center rounded-xl border border-line bg-white text-ink/60 shadow-sm transition hover:bg-field xl:hidden"
                aria-label="Search"
              >
                <Search aria-hidden className="h-4 w-4" />
              </button>

              <BusinessSwitcher />
              <AppsLink />
              <InstallAppButton />
              <ThemeToggle />
              <NotificationBell />
              {appMode && <UserMenu />}
            </div>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="px-5 py-7 outline-none lg:px-8">
          {pageAuthorized ? (
            <Fragment key={recoveryKey}>{children}</Fragment>
          ) : pathname === "/dashboard" ? (
            <div className="grid min-h-[60vh] place-items-center text-sm text-ink/50" role="status" aria-live="polite">Opening your page…</div>
          ) : (
            <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 rounded-2xl border border-line bg-white p-10 text-center">
              <div className="grid h-14 w-14 place-items-center rounded-2xl bg-red-50 text-red-500">
                <ShieldOff aria-hidden className="h-7 w-7" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-lg font-bold text-ink">You don&apos;t have access to this page</h1>
                <p className="max-w-sm text-sm text-ink/55">
                  Your account doesn&apos;t have the permission required to view this section.
                  If you believe this is a mistake, contact an administrator.
                </p>
              </div>
              <Link
                href="/"
                className="mt-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand/25 transition hover:bg-brand/90"
              >
                Go to your start page
              </Link>
            </div>
          )}
        </main>
      </div>

      {/* ── Global search (Ctrl+K): pages and records ───────────────────── */}
      {searchOpen && (
        <GlobalSearch
          pages={visibleGroups.map((g) => ({ title: g.title, items: g.items.map((i) => ({ href: i.href, label: i.label, icon: i.icon })) }))}
          onClose={closeSearch}
        />
      )}
    </div>
    </AppMenuContext.Provider>
    </>
  );
}

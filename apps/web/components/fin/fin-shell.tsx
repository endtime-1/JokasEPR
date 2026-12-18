"use client";

import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FinBookSwitcher } from "./fin-book-switcher";
import { useDocumentTitle } from "../../lib/use-document-title";
import { MainAppLink } from "../main-app-link";
import { BackToTop, MobileBar, NewMenu, QuickJump, SectionTabs, activeChild, sectionOf } from "./fin-nav";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  BookOpen,
  CalendarDays,
  Boxes,
  Calculator,
  Inbox,
  ChartBar,
  ChevronDown,
  ChevronRight,
  Landmark,
  LayoutDashboard,
  LogOut,
  Receipt,
  Settings,
  ShoppingCart,
  Users,
  X
} from "lucide-react";
import { useAuth } from "../auth-context";
import { BrandLogo } from "../brand-logo";
import { NotificationBell } from "../notification-bell";
import { ThemeToggle } from "../theme-toggle";
import { hasFinPermission } from "./fin-api";

type Child = { href: string; label: string; permission?: string };
type NavItem = {
  href: string;
  label: string;
  icon: React.ElementType;
  permission: string;
  /** Other paths that belong to this place, so its tabs show there. */
  match?: string[];
  /** Shown as tabs across the top of the page. */
  children?: Child[];
  /** Found with Go to page, but not shown as tabs. */
  more?: Child[];
};

// The places of the finance portal, named for the job being done. Each is hidden unless the person may use it; a page inside can
// also have its own permission. Every page of the portal is in here once (as a tab or under "more").
const NAV: NavItem[] = [
  { href: "/fin", label: "Home", icon: LayoutDashboard, permission: "fin.dashboard.view" },
  { href: "/fin/inbox", label: "Approvals", icon: Inbox, permission: "fin.accounting.view" },
  { href: "/fin/calendar", label: "Financial calendar", icon: CalendarDays, permission: "fin.dashboard.view" },
  {
    href: "/fin/sales",
    label: "Sales",
    icon: Receipt,
    permission: "fin.sales.view",
    children: [
      { href: "/fin/sales/invoices", label: "Invoices" },
      { href: "/fin/sales/follow-up", label: "Collections" },
      { href: "/fin/sales/customer-analysis", label: "Customer analysis" },
      { href: "/fin/sales/quotes", label: "Quotations" },
      { href: "/fin/sales/receipts", label: "Customer receipts" },
      { href: "/fin/sales/credit-notes", label: "Credit notes" },
      { href: "/fin/sales/deposits", label: "Customer deposits" },
      { href: "/fin/sales/recurring", label: "Recurring invoices" },
      { href: "/fin/sales/statements", label: "Customer statements" },
      { href: "/fin/sales/incoming", label: "Orders from other modules" }
    ]
  },
  {
    href: "/fin/purchases",
    label: "Purchases",
    icon: ShoppingCart,
    permission: "fin.purchases.view",
    children: [
      { href: "/fin/purchases", label: "Supplier bills" },
      { href: "/fin/purchases/orders", label: "Purchase orders" },
      { href: "/fin/purchases/expenses", label: "Expenses" },
      { href: "/fin/purchases/claims", label: "Expense claims" },
      { href: "/fin/purchases/recurring", label: "Recurring bills" },
      { href: "/fin/purchases/payment-run", label: "Supplier payment run" },
      { href: "/fin/purchases/payments", label: "Supplier payments" },
      { href: "/fin/purchases/debit-notes", label: "Debit notes" },
      { href: "/fin/purchases/payables", label: "Aged payables" },
      { href: "/fin/purchases/supplier-analysis", label: "Supplier analysis" },
      { href: "/fin/purchases/documents", label: "Documents" }
    ]
  },
  {
    href: "/fin/banking",
    label: "Banking",
    icon: Landmark,
    permission: "fin.banking.view",
    children: [
      { href: "/fin/banking", label: "Bank & cash accounts" },
      { href: "/fin/banking/reconcile", label: "Bank reconciliation" },
      { href: "/fin/banking/transfers", label: "Inter-account transfers" },
      { href: "/fin/banking/petty-cash", label: "Petty cash" },
      { href: "/fin/banking/other-income", label: "Other income" },
      { href: "/fin/banking/payments", label: "Other payments" },
      { href: "/fin/banking/online", label: "Online payments" }
    ]
  },
  {
    href: "/fin/items",
    label: "Inventory",
    icon: Boxes,
    permission: "fin.items.view",
    children: [
      { href: "/fin/items", label: "Inventory items" },
      { href: "/fin/items/valuation", label: "Inventory valuation" }
    ]
  },
  {
    href: "/fin/contacts",
    label: "Payroll & contacts",
    icon: Users,
    permission: "fin.contacts.view",
    match: ["/fin/payroll"],
    children: [
      { href: "/fin/contacts", label: "Customers & suppliers" },
      { href: "/fin/payroll", label: "Payroll", permission: "fin.payroll.view" }
    ]
  },
  {
    href: "/fin/accounting",
    label: "Accounting",
    icon: Calculator,
    permission: "fin.accounting.view",
    children: [
      { href: "/fin/accounting/chart-of-accounts", label: "Chart of accounts" },
      { href: "/fin/accounting/journals", label: "Journal entries" },
      { href: "/fin/accounting/trial-balance", label: "Trial balance" },
      { href: "/fin/accounting/assets", label: "Fixed assets" },
      { href: "/fin/accounting/loans", label: "Loans" },
      { href: "/fin/accounting/deferrals", label: "Prepayments & accruals" },
      { href: "/fin/accounting/revaluation", label: "Currency revaluation" },
      { href: "/fin/accounting/periods", label: "Accounting periods" },
      { href: "/fin/accounting/year-end", label: "Year-end close" },
      { href: "/fin/accounting/opening", label: "Opening balances" },
      { href: "/fin/accounting/import", label: "Import from file" },
      { href: "/fin/accounting/import-history", label: "Import past transactions" }
    ]
  },
  {
    href: "/fin/reports",
    label: "Financial reports",
    icon: ChartBar,
    permission: "fin.reports.view",
    match: ["/fin/live"],
    children: [
      { href: "/fin/reports", label: "All reports" },
      { href: "/fin/reports/profit-loss", label: "Profit and loss" },
      { href: "/fin/reports/balance-sheet", label: "Balance sheet" },
      { href: "/fin/reports/cash-flow", label: "Cash flow statement" },
      { href: "/fin/reports/aged-receivables", label: "Aged receivables" },
      { href: "/fin/reports/tax", label: "VAT and levies" },
      { href: "/fin/reports/general-ledger", label: "General ledger" }
    ],
    more: [
      { href: "/fin/reports/budgets", label: "Budgets" },
      { href: "/fin/reports/combined", label: "Combined (group)" },
      { href: "/fin/reports/product-profit", label: "Product profit" },
      { href: "/fin/reports/flock-costs", label: "Flock costs" },
      { href: "/fin/reports/withholding", label: "Withholding tax" },
      { href: "/fin/reports/cost-centres", label: "Profit by cost centre" },
      { href: "/fin/live", label: "Receivables & payables (live)" }
    ]
  },
  {
    href: "/fin/settings",
    label: "Settings",
    icon: Settings,
    permission: "fin.settings.view",
    children: [
      { href: "/fin/settings", label: "Business & numbering" },
      { href: "/fin/settings/companies", label: "Companies" },
      { href: "/fin/settings/tax", label: "Tax" },
      { href: "/fin/settings/currencies", label: "Currencies & rates" },
      { href: "/fin/settings/cost-centres", label: "Cost centres" },
      { href: "/fin/settings/integrations", label: "Integrations" },
      { href: "/fin/settings/audit-log", label: "Audit log" },
      { href: "/fin/settings/controls", label: "Controls review", permission: "audit.read" }
    ]
  }
];

/** What the "New" button offers, each shown only to people allowed to do it. */
const NEW_ITEMS = [
  { href: "/fin/sales/invoices/new", label: "Invoice", permission: "fin.sales.create" },
  { href: "/fin/sales/quotes/new", label: "Quote", permission: "fin.sales.create" },
  { href: "/fin/purchases/bills/new", label: "Bill from a supplier", permission: "fin.purchases.create" },
  { href: "/fin/purchases/expenses", label: "Expense", permission: "fin.purchases.create" },
  { href: "/fin/purchases/claims", label: "Expense claim", permission: "fin.purchases.create" },
  { href: "/fin/purchases/payment-run", label: "Supplier payment run", permission: "fin.purchases.post" },
  { href: "/fin/accounting/journals/new", label: "Journal entry", permission: "fin.accounting.post" }
];

type Who = Parameters<typeof hasFinPermission>[0];

/** The places this person may open, with only the pages they may open inside. A place they cannot open as a whole still shows if a page inside is theirs. */
function visibleNav(profile: Who): NavItem[] {
  const out: NavItem[] = [];
  for (const g of NAV) {
    const can = (c: Child) => hasFinPermission(profile, c.permission ?? g.permission);
    const children = g.children?.filter(can);
    const more = g.more?.filter(can);
    if (hasFinPermission(profile, g.permission)) out.push({ ...g, children, more });
    else if (children?.length) out.push({ ...g, href: children[0].href, children, more });
  }
  return out;
}

// ─── page header context ─────────────────────────────────────────────

type Header = { title?: string; subtitle?: string };
const HeaderContext = createContext<(h: Header) => void>(() => {});

/** Pages call this to set the title shown in the top bar. */
export function useFinHeader(title?: string, subtitle?: string) {
  const setHeader = useContext(HeaderContext);
  useEffect(() => {
    setHeader({ title, subtitle });
    return () => setHeader({});
  }, [setHeader, title, subtitle]);
}

// ─── sidebar ───────────────────────────────────────────────────────────────

function Sidebar({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { profile, signOut } = useAuth();
  // null means "follow the page I am on"; a place can also be opened or closed by hand.
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const activeLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    setOpenGroup(null);
    const link = activeLink.current;
    const menu = link?.closest("nav");
    if (link && menu) {
      const gap = link.getBoundingClientRect().top - menu.getBoundingClientRect().top;
      if (gap < 0 || gap > menu.clientHeight - link.offsetHeight) menu.scrollTop += gap - menu.clientHeight / 3;
    }
  }, [pathname]);

  const section = sectionOf(items, pathname);
  const here = activeChild(section, pathname);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-5 flex items-center gap-3 px-2">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-brand">
          <BookOpen className="h-[18px] w-[18px] text-white" aria-hidden />
        </div>
        <div>
          <p className="text-[15px] font-bold leading-tight tracking-tight text-ink">Finance</p>
          <p className="text-[11px] text-muted">Books &amp; accounts</p>
        </div>
      </div>

      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin]" aria-label="Finance">
        {items.map((item) => {
          const active = section?.href === item.href;
          const Icon = item.icon;
          const hasPages = !!item.children?.length;
          const expanded = hasPages && (openGroup === null ? active : openGroup === item.href);
          return (
            <div key={item.href}>
              <div className="flex items-center">
                <Link
                  ref={active && !hasPages ? activeLink : undefined}
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active && !hasPages ? "page" : undefined}
                  className={`flex flex-1 items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm transition ${
                    active ? "bg-brandTint font-semibold text-ink" : "font-medium text-ink/75 hover:bg-field hover:text-ink"
                  }`}
                >
                  <Icon className={`h-[18px] w-[18px] shrink-0 ${active ? "text-brandDark" : "text-muted"}`} aria-hidden />
                  {item.label}
                </Link>
                {hasPages && (
                  <button
                    type="button"
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${item.label}`}
                    aria-expanded={expanded}
                    onClick={() => setOpenGroup(expanded ? "" : item.href)}
                    className="ml-1 rounded-md p-1.5 text-muted hover:bg-field hover:text-ink"
                  >
                    {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
              {hasPages && expanded && (
                <div className="mb-1 ml-[21px] space-y-0.5 border-l border-line pl-2">
                  {item.children!.map((c) => {
                    const on = active && here?.href === c.href;
                    return (
                      <Link
                        key={c.href}
                        ref={on ? activeLink : undefined}
                        href={c.href}
                        onClick={onNavigate}
                        aria-current={on ? "page" : undefined}
                        className={`block rounded-lg px-3 py-1.5 text-[13px] transition ${on ? "bg-field font-semibold text-brandDark" : "font-medium text-muted hover:bg-field hover:text-ink"}`}
                      >
                        {c.label}
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        {items.length === 0 && <p className="px-3 py-2 text-xs text-muted">You do not have access to any finance area yet.</p>}
      </nav>

      <div className="mt-3 h-px bg-line" />
      <div className="mt-3 space-y-0.5">
        <MainAppLink onClick={onNavigate} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-muted transition hover:bg-field hover:text-ink">
          <ArrowLeft className="h-4 w-4 shrink-0" />
          Back to Main App
        </MainAppLink>
        {profile && (
          <div className="flex items-center gap-2.5 rounded-lg px-2 py-2">
            <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink text-[11px] font-bold text-surface">
              {profile.fullName.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-ink">{profile.fullName}</p>
              <p className="truncate text-[11px] text-muted">{profile.email}</p>
            </div>
            <button onClick={signOut} title="Sign out" aria-label="Sign out" className="shrink-0 rounded-md p-1.5 text-muted transition hover:bg-red-50 hover:text-red-600">
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── shell ───────────────────────────────────────────────────────────────

/** Puts the page name in the browser tab. A component of its own, so its hook is never skipped by the shell's early return. */
function FinTitle({ items, pathname }: { items: NavItem[]; pathname: string }) {
  const section = sectionOf(items, pathname);
  const tab = activeChild(section, pathname);
  useDocumentTitle(tab && section && tab.label !== section.label ? `${tab.label} · ${section.label} · Finance` : section ? `${section.label} · Finance` : "Finance");
  return null;
}

export function FinShell({ children }: { children: React.ReactNode }) {
  const { ready, profile } = useAuth();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [header, setHeader] = useState<Header>({});
  const pathname = usePathname();
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  // Every new page starts at the top.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
    setScrolled(false);
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (ready && !profile) router.replace("/login");
  }, [ready, profile, router]);

  if (!ready || !profile) {
    return (
      <div data-surface="fin" className="flex h-screen overflow-hidden bg-canvas text-ink">
        <aside className="hidden h-full w-60 shrink-0 border-r border-line bg-sidebar lg:block xl:w-64" />
        <main className="flex-1 px-5 py-6 lg:px-8">
          <div className="h-6 w-48 animate-pulse rounded-md bg-ink/10" />
        </main>
      </div>
    );
  }

  const items = visibleNav(profile);
  const section = sectionOf(items, pathname);
  const newItems = NEW_ITEMS.filter((n) => hasFinPermission(profile, n.permission));

  return (
    <div data-surface="fin" className="flex h-screen h-[100dvh] overflow-hidden bg-canvas text-ink">
      <FinTitle items={items} pathname={pathname} />
      <aside className="hidden h-full w-60 shrink-0 flex-col overflow-hidden border-r border-line bg-sidebar lg:flex xl:w-64 print:hidden">
        <div className="flex h-full min-h-0 flex-col px-3 py-5">
          <Sidebar items={items} />
        </div>
      </aside>

      {mobileOpen && (
        <>
          <div className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm lg:hidden" onClick={() => setMobileOpen(false)} aria-hidden />
          <aside className="fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-line bg-sidebar shadow-2xl lg:hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <span className="text-sm font-bold text-ink">Finance</span>
              <button onClick={() => setMobileOpen(false)} className="rounded-md p-2 text-muted hover:bg-field hover:text-ink" aria-label="Close menu">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 px-3 py-4">
              <div className="mb-3"><FinBookSwitcher /></div>
              <Sidebar items={items} onNavigate={() => setMobileOpen(false)} />
            </div>
          </aside>
        </>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div ref={scroller} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 400)} className="min-h-0 flex-1 overflow-y-auto overscroll-contain print:overflow-visible">
        <div className="sticky top-0 z-20 border-b border-line bg-surface/95 backdrop-blur-md print:hidden">
        <header className="flex items-center gap-3 px-4 py-3 lg:px-8">
          <button className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-line text-muted hover:bg-field lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open finance menu">
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <MainAppLink className="flex items-center gap-2 lg:hidden">
            <BrandLogo className="h-7 w-7 rounded-lg" />
          </MainAppLink>
          {header.title && <p className="min-w-0 truncate text-base font-bold tracking-tight text-ink lg:hidden">{header.title}</p>}
          <div className="flex-1" />
          <div className="hidden lg:block"><FinBookSwitcher compact /></div>
          <QuickJump items={items} />
          <NewMenu items={newItems} />
          <ThemeToggle />
          <NotificationBell />
        </header>
        <SectionTabs items={items} />
        </div>
        <main className="mx-auto w-full max-w-[1500px] px-4 pb-24 pt-5 lg:px-8 lg:pb-10">
          {header.title && (
            <div className="mb-5 hidden lg:block print:block">
              {section && section.href !== "/fin" && section.label !== header.title && <p className="mb-1 text-[13px] text-muted">{section.label}</p>}
              <h1 className="text-2xl font-bold tracking-tight text-ink">{header.title}</h1>
              {header.subtitle && <p className="mt-1 text-sm text-muted">{header.subtitle}</p>}
            </div>
          )}
          <HeaderContext.Provider value={setHeader}>{children}</HeaderContext.Provider>
        </main>
        </div>
        <BackToTop show={scrolled} onClick={() => scroller.current?.scrollTo({ top: 0, behavior: "smooth" })} />
        <MobileBar onMenu={() => setMobileOpen(true)} newItems={newItems} />
      </div>
    </div>
  );
}

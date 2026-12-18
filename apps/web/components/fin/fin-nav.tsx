"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { ArrowUp, ChevronDown, LayoutDashboard, Menu, Plus, Search, ShoppingCart, Receipt } from "lucide-react";

export type NavLink = { href: string; label: string };
export type NavSection = {
  href: string;
  label: string;
  /** Other paths that belong to this section (so its tabs show on them). */
  match?: string[];
  /** The pages shown as tabs across the top. */
  children?: NavLink[];
  /** More pages of the section: found with Go to page, but not shown as tabs. */
  more?: NavLink[];
};

const under = (pathname: string, base: string) => (base === "/fin" ? pathname === "/fin" : pathname === base || pathname.startsWith(`${base}/`));

/** The section a path belongs to. The longest matching path wins, so "/fin/accounting/import" can belong to a section other than "/fin/accounting". */
export function sectionOf<T extends NavSection>(items: T[], pathname: string): T | undefined {
  let best: T | undefined;
  let length = -1;
  for (const item of items) {
    for (const base of [item.href, ...(item.match ?? [])]) {
      if (under(pathname, base) && base.length > length) {
        best = item;
        length = base.length;
      }
    }
  }
  return best;
}

/** The tab for the page you are on: the deepest match wins, so "/fin/purchases" is not lit while on "/fin/purchases/expenses". */
export function activeChild(section: NavSection | undefined, pathname: string): NavLink | undefined {
  if (!section?.children) return undefined;
  return [...section.children].sort((a, b) => b.href.length - a.href.length).find((c) => under(pathname, c.href));
}

/** The pages of the current section as tabs, so moving between them never needs the side menu. */
export function SectionTabs({ items }: { items: NavSection[] }) {
  const pathname = usePathname();
  const section = sectionOf(items, pathname);
  const current = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    // Only the tab row moves: scrollIntoView would shift the whole screen too.
    const tab = current.current;
    const row = tab?.parentElement;
    if (tab && row) row.scrollLeft += tab.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - tab.offsetWidth) / 2;
  }, [pathname]);
  if (!section?.children?.length) return null;
  const active = activeChild(section, pathname);
  return (
    <nav aria-label={`${section.label} pages`} className="flex gap-1 overflow-x-auto overscroll-x-contain border-t border-line/60 px-3 [scrollbar-width:none] lg:px-6">
      {section.children.map((c) => {
        const on = active?.href === c.href;
        return (
          <Link
            key={c.href}
            ref={on ? current : undefined}
            href={c.href}
            aria-current={on ? "page" : undefined}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13px] font-semibold transition ${on ? "border-brandDark text-brandDark" : "border-transparent text-muted hover:text-ink"}`}
          >
            {c.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Type a few letters, press Enter, and you are there. Opens with Ctrl+K or the search field. */
export function QuickJump({ items }: { items: NavSection[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const pages = useMemo(
    () => items.flatMap((i) => [...(i.children ?? []), ...(i.more ?? [])].map((c) => ({ href: c.href, label: c.label, group: i.label })).concat(i.children?.length ? [] : [{ href: i.href, label: i.label, group: "" }])),
    [items]
  );
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = pages.filter((p) => words.every((w) => `${p.group} ${p.label}`.toLowerCase().includes(w)));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (open) {
      setQ("");
      setIndex(0);
    }
  }, [open]);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-10 w-10 items-center justify-center gap-2.5 rounded-[10px] border border-[rgb(var(--c-control-line))] bg-field text-sm text-muted transition hover:bg-surface md:w-64 md:justify-start md:px-3 lg:w-80"
        aria-label="Go to a page"
      >
        <Search className="h-4 w-4 shrink-0" aria-hidden />
        <span className="hidden flex-1 text-left md:inline">Search or jump to…</span>
        <kbd className="hidden rounded border border-line bg-surface px-1.5 text-[11px] md:inline">Ctrl K</kbd>
      </button>
      {open && createPortal(
        <div data-surface="fin" className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 p-4 pt-[10vh] backdrop-blur-sm" onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Go to a page" className="flex max-h-[70dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              value={q}
              onChange={(e) => { setQ(e.target.value); setIndex(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, found.length - 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
                if (e.key === "Enter" && found[index]) go(found[index].href);
              }}
              placeholder="Type a page name, e.g. petty, balance, payroll"
              className="w-full border-b border-line bg-transparent px-4 py-3 text-sm text-ink outline-none"
              aria-label="Page name"
            />
            <ul className="overflow-y-auto p-2">
              {found.map((p, i) => (
                <li key={`${p.group}-${p.href}`}>
                  <button type="button" onMouseEnter={() => setIndex(i)} onClick={() => go(p.href)} className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm ${i === index ? "bg-brandTint text-ink" : "text-ink/80"}`}>
                    <span className="font-medium">{p.label}</span>
                    <span className="text-xs text-muted">{p.group}</span>
                  </button>
                </li>
              ))}
              {found.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">No page matches that.</li>}
            </ul>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export type NewItem = { href: string; label: string };

/** The "New" button: start the common jobs from anywhere, without finding their menu first. */
export function NewMenu({ items }: { items: NewItem[] }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} className="app-button-primary !px-3.5">
        <Plus className="h-4 w-4" aria-hidden />
        <span className="hidden sm:inline">New</span>
        <ChevronDown className="hidden h-3.5 w-3.5 opacity-80 sm:block" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-60 rounded-xl border border-line bg-surface p-1.5 shadow-soft">
          {items.map((i) => (
            <Link key={i.href} href={i.href} role="menuitem" className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-semibold text-ink hover:bg-brandTint">
              <Plus className="h-3.5 w-3.5 text-brandDark" aria-hidden />
              {i.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** Thumb-reach navigation on phones: the places you use most, a big New button in the middle, and the full menu. */
export function MobileBar({ onMenu, newItems }: { onMenu: () => void; newItems: NewItem[] }) {
  const pathname = usePathname();
  const [sheet, setSheet] = useState(false);
  useEffect(() => setSheet(false), [pathname]);
  const tab = (href: string, label: string, Icon: React.ElementType, match: string[]) => {
    const on = match.some((m) => under(pathname, m));
    return (
      <Link key={href} href={href} aria-current={on ? "page" : undefined} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11.5px] font-semibold ${on ? "text-brandDark" : "text-muted"}`}>
        <Icon className="h-[22px] w-[22px]" aria-hidden />
        {label}
      </Link>
    );
  };
  return (
    <>
      {sheet && (
        <>
          <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setSheet(false)} aria-hidden />
          <div role="menu" className="fixed inset-x-3 bottom-20 z-40 rounded-2xl border border-line bg-surface p-2 shadow-soft lg:hidden">
            {newItems.map((i) => (
              <Link key={i.href} href={i.href} role="menuitem" className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-ink hover:bg-brandTint">
                <Plus className="h-4 w-4 text-brandDark" aria-hidden />
                {i.label}
              </Link>
            ))}
          </div>
        </>
      )}
      <nav aria-label="Quick links" className="grid shrink-0 grid-cols-5 items-end border-t border-line bg-surface px-1 pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden">
        {tab("/fin", "Home", LayoutDashboard, ["/fin"])}
        {tab("/fin/sales/invoices", "Sales", Receipt, ["/fin/sales", "/fin/contacts"])}
        {newItems.length > 0 ? (
          <button type="button" onClick={() => setSheet((v) => !v)} aria-label="New" aria-expanded={sheet} className="mx-auto mb-1.5 grid h-12 w-12 place-items-center rounded-full bg-brandDark text-white shadow-soft">
            <Plus className="h-6 w-6" aria-hidden />
          </button>
        ) : <span />}
        {tab("/fin/purchases", "Purchases", ShoppingCart, ["/fin/purchases"])}
        <button type="button" onClick={onMenu} className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11.5px] font-semibold text-muted">
          <Menu className="h-[22px] w-[22px]" aria-hidden />
          More
        </button>
      </nav>
    </>
  );
}

export function BackToTop({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null;
  return (
    <button type="button" onClick={onClick} aria-label="Back to top" className="fixed bottom-20 right-4 z-30 grid h-11 w-11 place-items-center rounded-full border border-line bg-surface text-ink shadow-soft transition hover:bg-field print:hidden">
      <ArrowUp className="h-5 w-5" aria-hidden />
    </button>
  );
}

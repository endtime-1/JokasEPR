"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { ArrowUp, ChartBar, Inbox, LayoutDashboard, Menu, Search, Wallet } from "lucide-react";

export type NavSection = { href: string; label: string; children?: { href: string; label: string }[] };

/** The section a path belongs to ("/fin" only matches itself). */
export function sectionOf<T extends NavSection>(items: T[], pathname: string): T | undefined {
  return items.find((i) => (i.href === "/fin" ? pathname === "/fin" : pathname === i.href || pathname.startsWith(`${i.href}/`)));
}

/** The pages of the current section as a swipeable row, so moving between them never needs the side menu. */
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
  // The deepest match wins, so "/fin/purchases" is not lit while on "/fin/purchases/expenses".
  const active = [...section.children].sort((a, b) => b.href.length - a.href.length).find((c) => pathname === c.href || pathname.startsWith(`${c.href}/`));
  return (
    <nav aria-label={`${section.label} pages`} className="flex gap-1 overflow-x-auto overscroll-x-contain border-t border-line/60 px-3 py-2 [scrollbar-width:none] lg:px-6">
      {section.children.map((c) => {
        const on = active?.href === c.href;
        return (
          <Link key={c.href} ref={on ? current : undefined} href={c.href} aria-current={on ? "page" : undefined} className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-medium transition ${on ? "bg-brand text-white shadow-sm" : "text-muted hover:bg-field hover:text-ink"}`}>
            {c.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Type a few letters, press Enter, and you are there. Opens with Ctrl+K or the search button. */
export function QuickJump({ items }: { items: NavSection[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const pages = useMemo(() => items.flatMap((i) => (i.children?.length ? i.children.map((c) => ({ href: c.href, label: c.label, group: i.label })) : [{ href: i.href, label: i.label, group: "" }])), [items]);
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
      <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-2 text-sm text-muted hover:bg-field" aria-label="Go to a page">
        <Search className="h-4 w-4" aria-hidden />
        <span className="hidden md:inline">Go to page</span>
        <kbd className="hidden rounded border border-line px-1 text-[10px] md:inline">Ctrl K</kbd>
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 p-4 pt-[10vh] backdrop-blur-sm" onClick={() => setOpen(false)}>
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
                <li key={p.href}>
                  <button type="button" onMouseEnter={() => setIndex(i)} onClick={() => go(p.href)} className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm ${i === index ? "bg-field text-ink" : "text-muted"}`}>
                    <span className="font-medium">{p.label}</span>
                    <span className="text-xs">{p.group}</span>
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

const MOBILE = [
  { href: "/fin", label: "Home", icon: LayoutDashboard },
  { href: "/fin/inbox", label: "Inbox", icon: Inbox },
  { href: "/fin/live", label: "Debtors", icon: Wallet },
  { href: "/fin/reports", label: "Reports", icon: ChartBar }
];

/** Thumb-reach navigation on phones. */
export function MobileBar({ onMenu }: { onMenu: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Quick links" className="grid shrink-0 grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden">
      {MOBILE.map(({ href, label, icon: Icon }) => {
        const on = href === "/fin" ? pathname === "/fin" : pathname.startsWith(href);
        return (
          <Link key={href} href={href} aria-current={on ? "page" : undefined} className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${on ? "font-semibold text-brand" : "text-muted"}`}>
            <Icon className="h-5 w-5" aria-hidden />
            {label}
          </Link>
        );
      })}
      <button type="button" onClick={onMenu} className="flex flex-col items-center gap-0.5 py-2 text-[11px] text-muted">
        <Menu className="h-5 w-5" aria-hidden />
        Menu
      </button>
    </nav>
  );
}

export function BackToTop({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null;
  return (
    <button type="button" onClick={onClick} aria-label="Back to top" className="fixed bottom-20 right-4 z-30 grid h-11 w-11 place-items-center rounded-full border border-line bg-surface text-ink shadow-lg hover:bg-field lg:bottom-6 lg:right-6 print:hidden">
      <ArrowUp className="h-5 w-5" aria-hidden />
    </button>
  );
}

"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bird, Briefcase, Building2, ChevronRight, Factory, FileText, PackageSearch, ReceiptText, Search, ShoppingCart, Sprout, Users, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ApiEnvelope, apiFetch } from "../lib/api";
import { useLatestRequest } from "../lib/use-latest-request";

// Ctrl+K: jump to a page, or to a record (a customer, an order, an invoice, a batch, an employee…).
// Pages are matched here, instantly. Records come from the server (/search), which applies the person's own permissions.

export type SearchPageGroup = { title: string; items: { href: string; label: string; icon: LucideIcon }[] };
type RecordHit = { type: string; title: string; subtitle?: string; href: string };
type RecordGroup = { type: string; label: string; hits: RecordHit[] };
type Entry = { key: string; section: string; href: string; title: string; subtitle?: string; icon: LucideIcon };

const RECORD_ICONS: Record<string, LucideIcon> = {
  customer: Users,
  "sales-order": ReceiptText,
  invoice: FileText,
  supplier: Building2,
  "purchase-order": ShoppingCart,
  product: PackageSearch,
  flock: Bird,
  "feed-batch": Factory,
  "soya-batch": Sprout,
  employee: Briefcase
};

const MIN_CHARS = 2;
const DELAY_MS = 250;
const PAGE_LIMIT = 6;

export function GlobalSearch({ pages, onClose }: { pages: SearchPageGroup[]; onClose: () => void }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const latest = useLatestRequest();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState(0);
  const [records, setRecords] = useState<RecordGroup[]>([]);
  const [searching, setSearching] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  // Focus the box when it opens, and give the focus back to whatever opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      if (opener && document.contains(opener)) opener.focus();
    };
  }, []);

  const typed = query.trim();
  const searchable = typed.length >= MIN_CHARS;

  // Look for records a moment after typing stops. An older, slower answer never replaces a newer one.
  useEffect(() => {
    if (!searchable) {
      latest.start("");
      setRecords([]);
      setSearching(false);
      setUnavailable(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(() => {
      latest.start(typed);
      apiFetch<ApiEnvelope<RecordGroup[]>>(`/search?q=${encodeURIComponent(typed)}`, { quiet: true })
        .then((res) => {
          if (!latest.isCurrent(typed)) return;
          setRecords(res.data ?? []);
          setUnavailable(false);
        })
        .catch(() => {
          if (!latest.isCurrent(typed)) return;
          setRecords([]);
          setUnavailable(true);
        })
        .finally(() => {
          if (latest.isCurrent(typed)) setSearching(false);
        });
    }, DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed, searchable]);

  const entries = useMemo<Entry[]>(() => {
    const q = typed.toLowerCase();
    const pageEntries: Entry[] = pages
      .flatMap((group) => group.items.map((item) => ({ key: `page:${item.href}`, section: q ? "Pages" : group.title, href: item.href, title: item.label, subtitle: q ? group.title : undefined, icon: item.icon, group: group.title })))
      .filter((entry) => !q || entry.title.toLowerCase().includes(q) || entry.group.toLowerCase().includes(q))
      .slice(0, q ? PAGE_LIMIT : undefined)
      .map(({ group: _group, ...entry }) => entry);
    const recordEntries: Entry[] = records.flatMap((group) =>
      group.hits.map((hit, i) => ({ key: `${group.type}:${i}:${hit.href}`, section: group.label, href: hit.href, title: hit.title, subtitle: hit.subtitle, icon: RECORD_ICONS[group.type] ?? FileText }))
    );
    return [...pageEntries, ...recordEntries];
  }, [pages, records, typed]);

  const active = Math.min(Math.max(focus, 0), Math.max(entries.length - 1, 0));
  const optionId = (index: number) => `${listId}-opt-${index}`;

  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
  }, [active, entries.length]);

  function open(entry: Entry | undefined) {
    if (!entry) return;
    onClose();
    router.push(entry.href);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setFocus(Math.min(active + 1, entries.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setFocus(Math.max(active - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      open(entries[active]);
    } else if (e.key === "Escape") {
      onClose();
    } else if (e.key === "Tab") {
      e.preventDefault(); // the box is a single control: arrows move through the results
    }
  }

  // Group the flat list by section, keeping its order and each entry's position for the keyboard.
  const sections: { name: string; items: { entry: Entry; index: number }[] }[] = [];
  entries.forEach((entry, index) => {
    const last = sections[sections.length - 1];
    if (last && last.name === entry.section) last.items.push({ entry, index });
    else sections.push({ name: entry.section, items: [{ entry, index }] });
  });

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center px-4 pt-[10vh]" role="dialog" aria-modal="true" aria-label="Search">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div className="relative z-10 w-full max-w-[560px] animate-slide-up overflow-hidden rounded-2xl border border-line bg-surface shadow-modal">
        <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
          <div className="grid h-7 w-7 place-items-center rounded-lg bg-brand/10">
            <Search aria-hidden className="h-3.5 w-3.5 text-brand" />
          </div>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={entries.length > 0 ? optionId(active) : undefined}
            aria-label="Search pages and records"
            placeholder="Search pages, customers, orders, invoices, batches…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setFocus(0);
            }}
            onKeyDown={onKeyDown}
            className="flex-1 bg-transparent text-sm text-ink placeholder:text-ink/35 focus:outline-none"
            autoComplete="off"
          />
          {searching && <span className="text-[11px] text-ink/40">Searching…</span>}
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setFocus(0);
                inputRef.current?.focus();
              }}
              className="rounded-lg p-1 text-ink/40 hover:bg-field hover:text-ink"
              aria-label="Clear"
              tabIndex={-1}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="rounded-md border border-line bg-field px-1.5 py-0.5 text-[10px] font-bold text-ink/30">ESC</kbd>
        </div>

        <div id={listId} role="listbox" aria-label="Results" className="max-h-[420px] overflow-y-auto">
          {entries.length === 0 && !searching ? (
            <div className="py-14 text-center">
              <p className="text-sm font-medium text-ink/50">No results for &ldquo;{typed}&rdquo;</p>
              <p className="mt-1 text-xs text-ink/35">{searchable ? "Try a name, a number or a code." : "Type at least two letters."}</p>
            </div>
          ) : (
            sections.map((section) => (
              <div key={section.name} role="group" aria-label={section.name}>
                <p className="px-4 pb-1 pt-3 text-[10px] font-bold uppercase tracking-[0.1em] text-ink/40">{section.name}</p>
                {section.items.map(({ entry, index }) => {
                  const Icon = entry.icon;
                  const isActive = index === active;
                  return (
                    <div
                      key={entry.key}
                      id={optionId(index)}
                      role="option"
                      aria-selected={isActive}
                      onClick={() => open(entry)}
                      onMouseMove={() => index !== active && setFocus(index)}
                      className={`flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm transition-colors ${isActive ? "bg-brand text-white" : "text-ink hover:bg-field"}`}
                    >
                      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${isActive ? "bg-white/20" : "bg-field"}`}>
                        <Icon aria-hidden className={`h-3.5 w-3.5 ${isActive ? "text-white" : "text-brand"}`} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{entry.title}</span>
                        {entry.subtitle && <span className={`block truncate text-xs ${isActive ? "text-white/75" : "text-ink/50"}`}>{entry.subtitle}</span>}
                      </span>
                      <ChevronRight aria-hidden className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-white/60" : "text-ink/20"}`} />
                    </div>
                  );
                })}
              </div>
            ))
          )}
          {unavailable && <p className="px-4 py-3 text-xs text-ink/45">Record search is not available right now. Pages still work.</p>}
          {!typed && <p className="px-4 pb-3 pt-2 text-xs text-ink/40">Type two or more letters to also find customers, orders, invoices, suppliers, batches and employees.</p>}
        </div>

        <div className="flex items-center gap-4 border-t border-line bg-field/60 px-4 py-2.5">
          {[["↑↓", "navigate"], ["↵", "open"], ["ESC", "close"]].map(([key, label]) => (
            <span key={key} className="flex items-center gap-1.5 text-[10px] text-ink/40">
              <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-bold">{key}</kbd>
              {label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

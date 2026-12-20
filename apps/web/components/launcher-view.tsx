"use client";

import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import Link from "next/link";
import { Building2, Search, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { lookFor } from "../lib/app-meta";

export type LauncherApp = { href: string; label: string; icon: LucideIcon; badge?: number };
export type LauncherGroup = { title: string; items: LauncherApp[] };

type Props = {
  greetingText: string;
  dateText: string;
  businessName?: string;
  legalName?: string | null;
  groups: LauncherGroup[];
  recent: string[];
  canSwitch: boolean;
  /** Called when an app is opened by click (to remember it). */
  onOpen: (href: string) => void;
  /** Called when Enter opens the first search match. */
  onGo: (href: string) => void;
};

function iconStyle(href: string): CSSProperties {
  const look = lookFor(href);
  return { ["--ic-from" as string]: look.from, ["--ic-to" as string]: look.to };
}

/** One app: a 3D icon that lifts and tilts toward the pointer, its name and what it is for. */
function Tile({ app, index, onOpen, size = 76 }: { app: LauncherApp; index: number; onOpen: (href: string) => void; size?: number }) {
  const icon = useRef<HTMLSpanElement>(null);
  const look = lookFor(app.href);
  const tilt = (e: MouseEvent<HTMLAnchorElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - box.left) / box.width - 0.5;
    const py = (e.clientY - box.top) / box.height - 0.5;
    icon.current?.style.setProperty("--rx", `${(-py * 16).toFixed(1)}deg`);
    icon.current?.style.setProperty("--ry", `${(px * 16).toFixed(1)}deg`);
  };
  const flat = () => { icon.current?.style.setProperty("--rx", "0deg"); icon.current?.style.setProperty("--ry", "0deg"); };
  return (
    <Link
      href={app.href}
      onClick={() => onOpen(app.href)}
      onMouseMove={tilt}
      onMouseLeave={flat}
      className="app-tile launcher-rise group flex min-h-[188px] flex-col items-center rounded-2xl border border-line/60 bg-surface/75 px-3 pb-4 pt-5 text-center outline-none transition hover:border-brand/40 hover:bg-surface hover:shadow-card focus-visible:border-brand focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-brand"
      style={{ animationDelay: `${Math.min(index, 24) * 22}ms` }}
    >
      <span ref={icon} className="app-icon3d" style={{ ...iconStyle(app.href), ["--ic-size" as string]: `${size}px` }}>
        <app.icon aria-hidden strokeWidth={1.9} />
        {!!app.badge && (
          <span className="absolute -right-1.5 -top-1.5 grid min-h-6 min-w-6 place-items-center rounded-full border-2 border-canvas bg-red-500 px-1 text-[11px] font-bold text-white shadow">
            {app.badge > 99 ? "99+" : app.badge}
          </span>
        )}
      </span>
      <span className="mt-4 text-[15px] font-bold leading-tight text-ink">{app.label}</span>
      <span className="mt-1 line-clamp-2 max-w-[10.5rem] text-xs leading-snug text-muted">{look.blurb}</span>
    </Link>
  );
}

function RecentChip({ app, onOpen }: { app: LauncherApp; onOpen: (href: string) => void }) {
  return (
    <Link href={app.href} onClick={() => onOpen(app.href)} className="app-tile flex items-center gap-2.5 rounded-xl border border-line bg-surface py-1.5 pl-1.5 pr-3.5 shadow-soft outline-none transition hover:-translate-y-0.5 hover:shadow-card focus-visible:ring-2 focus-visible:ring-brand">
      <span className="app-icon3d" style={{ ...iconStyle(app.href), ["--ic-size" as string]: "34px" }}><app.icon aria-hidden strokeWidth={1.9} /></span>
      <span className="text-sm font-semibold text-ink">{app.label}</span>
    </Link>
  );
}

/** The app launcher: greeting, search, recently opened, and every app as a 3D icon, grouped. */
// one soft colour per group, blended into the panel behind it (r g b)
const TINTS = ["99 102 241", "234 120 30", "20 184 166", "217 70 140"];

export function LauncherView({ greetingText, dateText, businessName, legalName, groups, recent, canSwitch, onOpen, onGo }: Props) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const all = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const shown = useMemo(
    () => groups
      .map((g) => ({ ...g, items: q ? g.items.filter((i) => `${i.label} ${lookFor(i.href).blurb}`.toLowerCase().includes(q)) : g.items }))
      .filter((g) => g.items.length > 0),
    [groups, q]
  );
  const firstMatch = shown[0]?.items[0];
  const recentApps = recent.map((h) => all.find((a) => a.href === h)).filter((a): a is LauncherApp => !!a);

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && firstMatch) { onOpen(firstMatch.href); onGo(firstMatch.href); }
    if (e.key === "Escape") setQuery("");
  };

  let index = 0;
  return (
    <div className="launcher-page relative isolate mx-auto max-w-[1240px]">
      <section className="launcher-hero relative overflow-hidden rounded-[28px] border border-line p-6 shadow-panel sm:p-9">
        <span aria-hidden className="pointer-events-none absolute -right-10 -top-12 h-52 w-52 rounded-full bg-brand/20 blur-3xl" />
        <span aria-hidden className="pointer-events-none absolute -bottom-16 left-1/3 h-48 w-48 rounded-full bg-indigo-500/15 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{dateText}</p>
            <h1 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">{greetingText}</h1>
            <p className="mt-2 text-sm text-muted">What would you like to work on?</p>
          </div>
          {businessName && (
            <div className="flex items-center gap-3 rounded-2xl border border-line bg-surface/80 px-4 py-3 shadow-soft backdrop-blur">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-brand to-brandDark text-white shadow"><Building2 aria-hidden className="h-5 w-5" /></span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold text-ink">{businessName}</span>
                <span className="block truncate text-xs text-muted">{legalName && legalName !== businessName ? legalName : "Working in this business"}</span>
              </span>
              {canSwitch && <Link href="/choose-business" className="ml-2 rounded-lg border border-line px-2.5 py-1 text-xs font-semibold text-ink hover:bg-field">Switch</Link>}
            </div>
          )}
        </div>
        <div className="relative mt-7">
          <label htmlFor="app-search" className="sr-only">Search apps</label>
          <Search aria-hidden className="pointer-events-none absolute left-5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
          <input
            id="app-search"
            autoFocus
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder="Search apps…"
            className="h-14 w-full rounded-2xl border border-line bg-surface pl-14 pr-12 text-base text-ink shadow-soft outline-none transition placeholder:text-muted/70 focus:border-brand focus:ring-4 focus:ring-brand/15"
          />
          {query && firstMatch && <span aria-hidden className="pointer-events-none absolute right-14 top-1/2 hidden -translate-y-1/2 rounded-md border border-line bg-field px-2 py-1 text-[11px] font-semibold text-muted sm:block">Enter to open {firstMatch.label}</span>}
          {query && (
            <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-4 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-muted hover:bg-field hover:text-ink"><X aria-hidden className="h-4 w-4" /></button>
          )}
        </div>
        {!q && recentApps.length > 0 && (
          <div className="relative mt-5 flex flex-wrap items-center gap-2.5" aria-label="Recently opened">
            <span className="mr-1 text-xs font-bold uppercase tracking-[0.14em] text-muted">Jump back in</span>
            {recentApps.map((a) => <RecentChip key={a.href} app={a} onOpen={onOpen} />)}
          </div>
        )}
      </section>

      {shown.length === 0 && (
        <p role="status" className="mt-12 text-center text-sm text-muted">No app matches &ldquo;{query}&rdquo;.</p>
      )}

      {shown.map((g, gi) => (
        <section key={g.title} className="launcher-panel mt-6 rounded-[28px] border border-line p-4 shadow-soft sm:p-6" style={{ ["--g" as string]: TINTS[gi % TINTS.length] }} aria-label={g.title}>
          <div className="mb-4 flex items-center gap-3">
            <h2 className="font-display text-lg font-bold tracking-tight text-ink">{g.title}</h2>
            <span className="launcher-count rounded-full px-2.5 py-0.5 text-xs font-bold">{g.items.length}</span>
          </div>
          <div className={`grid grid-cols-2 gap-3 sm:grid-cols-3 ${g.items.length === 8 ? "md:grid-cols-4 xl:grid-cols-8" : g.items.length === 6 ? "md:grid-cols-3 xl:grid-cols-6" : g.items.length === 4 ? "md:grid-cols-4" : "md:grid-cols-4 xl:grid-cols-6"}`}>
            {g.items.map((a) => <Tile key={a.href} app={a} index={index++} onOpen={onOpen} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

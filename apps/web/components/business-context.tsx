"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Building2, Check, ChevronDown, LayoutGrid } from "lucide-react";
import { useAuth } from "./auth-context";
import { ApiEnvelope, apiFetch, clearAllCache } from "../lib/api";
import { ALL_BUSINESSES, adoptLastBusiness, appAllowed, currentBusiness, rememberBusiness } from "../lib/business";

export type Business = {
  id: string;
  name: string;
  legalName: string | null;
  currency: string;
  isDefault: boolean;
  apps: string[] | null;
  branches: { id: string; name: string }[];
};
type Mine = { enabled: boolean; canSeeAll: boolean; businesses: Business[] };

type Ctx = {
  ready: boolean;
  /** Separate businesses are switched on and there are businesses to work in. */
  enabled: boolean;
  canSeeAll: boolean;
  businesses: Business[];
  /** The business chosen in this tab, "all" for the owner's combined view, or null. */
  activeId: string | null;
  active: Business | null;
  /** More than one place to go: the person must choose before they work. */
  needsChoice: boolean;
  /** Worth showing a switcher. */
  canSwitch: boolean;
  choose: (id: string) => void;
  reload: () => Promise<void>;
  appAllowed: (href: string) => boolean;
};

const BusinessContext = createContext<Ctx>({
  ready: false, enabled: false, canSeeAll: false, businesses: [], activeId: null, active: null, needsChoice: false, canSwitch: false,
  choose: () => undefined, reload: async () => undefined, appAllowed: () => true
});

export function useBusiness() {
  return useContext(BusinessContext);
}

export function BusinessProvider({ children }: { children: ReactNode }) {
  const { profile, ready: authReady } = useAuth();
  const userId = profile?.id ?? null;
  const [mine, setMine] = useState<Mine | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (!userId) return;
    const mark = ++seq.current;
    try {
      const r = await apiFetch<ApiEnvelope<Mine>>("/businesses/mine", { quiet: true });
      if (mark !== seq.current) return;
      const m = r.data;
      const on = m.enabled && m.businesses.length > 0;
      let chosen = on ? adoptLastBusiness(userId) ?? currentBusiness() : null;
      const valid = (id: string | null) => !!id && ((id === ALL_BUSINESSES && m.canSeeAll) || m.businesses.some((b) => b.id === id));
      if (!valid(chosen)) chosen = null;
      // Only one place to work: nothing to ask.
      if (on && !chosen && m.businesses.length === 1 && !m.canSeeAll) chosen = m.businesses[0].id;
      if (!on) chosen = null;
      rememberBusiness(userId, chosen);
      setMine(m);
      setActiveId(chosen);
    } catch {
      if (mark === seq.current) { setMine(null); setActiveId(null); }
    } finally {
      if (mark === seq.current) setReady(true);
    }
  }, [userId]);

  useEffect(() => {
    if (!authReady) return;
    if (!userId) { setMine(null); setActiveId(null); setReady(true); return; }
    setReady(false);
    void load();
  }, [authReady, userId, load]);

  const choose = useCallback((id: string) => {
    if (!userId) return;
    rememberBusiness(userId, id);
    clearAllCache();
    // A full load, so nothing from the other business is left on screen.
    window.location.assign("/apps");
  }, [userId]);

  const value = useMemo<Ctx>(() => {
    const enabled = !!mine && mine.enabled && mine.businesses.length > 0;
    const businesses = mine?.businesses ?? [];
    const canSeeAll = !!mine?.canSeeAll;
    const places = businesses.length + (canSeeAll ? 1 : 0);
    const active = activeId && activeId !== ALL_BUSINESSES ? businesses.find((b) => b.id === activeId) ?? null : null;
    return {
      ready, enabled, canSeeAll, businesses, activeId, active,
      needsChoice: enabled && places > 1 && !activeId,
      canSwitch: enabled && places > 1,
      choose, reload: load,
      appAllowed: (href) => !enabled || !active || appAllowed(active.apps, href)
    };
  }, [mine, activeId, ready, choose, load]);

  return <BusinessContext.Provider value={value}>{children}</BusinessContext.Provider>;
}

/** The business name in the header, with a menu to change it (only when there is somewhere else to go). */
export function BusinessSwitcher() {
  const biz = useBusiness();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (!biz.enabled) return null;
  const label = biz.active?.name ?? (biz.activeId === ALL_BUSINESSES ? "All businesses" : "Choose business");
  if (!biz.canSwitch) {
    return <span className="hidden items-center gap-1.5 rounded-xl border border-line bg-white px-3 py-1.5 text-sm font-semibold text-ink/70 sm:inline-flex"><Building2 aria-hidden className="h-4 w-4 text-brand" />{label}</span>;
  }
  return (
    <div ref={box} className="relative hidden sm:block">
      <button onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-white px-3 py-1.5 text-sm font-semibold text-ink shadow-sm hover:bg-field">
        <Building2 aria-hidden className="h-4 w-4 text-brand" />{label}<ChevronDown aria-hidden className="h-3.5 w-3.5 text-ink/50" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-line bg-white p-1.5 shadow-lg">
          {biz.businesses.map((b) => (
            <button key={b.id} role="menuitem" onClick={() => biz.choose(b.id)} className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-field">
              <span className="font-semibold">{b.name}</span>{biz.activeId === b.id && <Check aria-hidden className="h-4 w-4 text-brand" />}
            </button>
          ))}
          {biz.canSeeAll && (
            <button role="menuitem" onClick={() => biz.choose(ALL_BUSINESSES)} className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-field">
              <span className="font-semibold">All businesses</span>{biz.activeId === ALL_BUSINESSES && <Check aria-hidden className="h-4 w-4 text-brand" />}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A way back to the app launcher. */
export function AppsLink() {
  const biz = useBusiness();
  if (!biz.enabled) return null;
  return (
    <Link href="/apps" title="All apps" aria-label="All apps" className="grid h-9 w-9 place-items-center rounded-xl border border-line bg-white text-ink/60 shadow-sm transition hover:bg-field hover:text-ink">
      <LayoutGrid aria-hidden className="h-4 w-4" />
    </Link>
  );
}

"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { itemActive, type ModuleNavGroup } from "./module-nav";

/** The sidebar of one app: a way back to all apps, the app's name, and its own sections and pages. */
export function AppRail({ title, icon: Icon, groups, pathname, onNavigate }: { title: string; icon?: LucideIcon; groups: ModuleNavGroup[] | null; pathname: string; onNavigate?: () => void }) {
  return (
    <nav aria-label={`${title} menu`} className="space-y-4">
      <Link href="/apps" onClick={onNavigate} className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-white/60 transition hover:bg-white/8 hover:text-white">
        <ArrowLeft aria-hidden className="h-4 w-4" />All apps
      </Link>
      <div className="flex items-center gap-3 px-3">
        {Icon && <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand/15 text-brand"><Icon aria-hidden className="h-4.5 w-4.5" /></span>}
        <p className="text-base font-bold text-white">{title}</p>
      </div>
      {groups === null && <div aria-hidden className="space-y-1.5 px-1">{[1, 2, 3, 4].map((i) => <div key={i} className="h-9 animate-pulse rounded-xl bg-white/6" />)}</div>}
      {groups?.map((g) => (
        <div key={g.label}>
          <p className="mb-1 flex items-center gap-2 px-3 text-[11px] font-bold uppercase tracking-[0.12em] text-white/35"><g.icon aria-hidden className="h-3.5 w-3.5" />{g.label}</p>
          <div className="space-y-0.5">
            {g.items.map((i) => {
              const on = itemActive(pathname, i);
              return (
                <Link key={i.href + i.label} href={i.href} onClick={onNavigate} aria-current={on ? "page" : undefined}
                  className={`block rounded-xl px-3 py-2 text-sm transition ${on ? "bg-brand/15 font-semibold text-white" : "text-white/65 hover:bg-white/8 hover:text-white"}`}>
                  {i.label}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

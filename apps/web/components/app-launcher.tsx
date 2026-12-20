"use client";

import Link from "next/link";
import { useAuth } from "./auth-context";
import { useBusiness } from "./business-context";
import { hasAccess, navGroups } from "./app-shell";
import { PageHeader } from "./ui";

/** Every app the person may open in the business they chose, as tiles. */
export function AppLauncher() {
  const { profile } = useAuth();
  const biz = useBusiness();
  const perms = profile?.permissions ?? [];
  const groups = navGroups
    .map((g) => ({ ...g, items: g.items.filter((i) => hasAccess(i.permission, perms, profile?.hasGlobalAccess) && biz.appAllowed(i.href)) }))
    .filter((g) => g.items.length > 0);
  const where = biz.active?.name ?? (biz.activeId === "all" ? "All businesses" : "");
  return (
    <div>
      <PageHeader kicker={where || "Apps"} title={where ? `${where} apps` : "Apps"} description="Open the app you want to work in." actions={biz.canSwitch ? <Link href="/choose-business" className="rounded-xl border border-line bg-white px-3 py-2 text-sm font-semibold hover:bg-field">Switch business</Link> : undefined} />
      {groups.length === 0 && <p className="text-sm text-ink/60">No apps are shown for this business yet. Ask the owner.</p>}
      {groups.map((g) => (
        <section key={g.title} className="mb-7">
          <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-ink/45">{g.title}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {g.items.map((i) => (
              <Link key={i.href} href={i.href} className="flex items-center gap-3 rounded-2xl border border-line bg-white p-4 shadow-panel transition hover:border-brand hover:shadow-md">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand"><i.icon aria-hidden className="h-5 w-5" /></span>
                <span className="font-semibold text-ink">{i.label}</span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

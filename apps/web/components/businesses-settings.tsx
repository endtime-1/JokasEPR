"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Building2 } from "lucide-react";
import { useAuth } from "./auth-context";
import { Business, useBusiness } from "./business-context";
import { navGroups } from "./app-shell";
import { useConfirm, useToast } from "./ui";
import { ApiEnvelope, apiFetch } from "../lib/api";

type Mine = { enabled: boolean; canSeeAll: boolean; businesses: Business[] };
const allApps = navGroups.flatMap((g) => g.items.map((i) => ({ href: i.href, label: i.label })));

/** Owner only: switch separate businesses on, and choose which apps each business shows. */
export function BusinessesSettingsCard() {
  const { profile } = useAuth();
  const biz = useBusiness();
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<Mine | null>(null);
  const [picks, setPicks] = useState<Record<string, string[] | null>>({});
  const [busy, setBusy] = useState(false);

  async function load() {
    const r = await apiFetch<ApiEnvelope<Mine>>("/businesses/mine", { quiet: true });
    setData(r.data);
    setPicks(Object.fromEntries(r.data.businesses.map((b) => [b.id, b.apps])));
  }
  useEffect(() => { if (profile?.hasGlobalAccess) void load().catch(() => undefined); }, [profile?.hasGlobalAccess]);
  if (!profile?.hasGlobalAccess || !data) return null;

  async function toggle() {
    if (!data) return;
    const turnOn = !data.enabled;
    const ok = await confirm({
      title: turnOn ? "Switch on separate businesses?" : "Switch off separate businesses?",
      message: turnOn
        ? "After sign-in, people who work in more than one business choose which one. Everyone sees only the records of their own business. Nothing is moved or deleted, and you can switch this off again."
        : "Everyone goes back to seeing the records they are allowed to see across the whole company. Nothing is moved or deleted.",
      confirmLabel: turnOn ? "Switch on" : "Switch off"
    });
    if (!ok) return;
    setBusy(true);
    try {
      await apiFetch("/businesses/mode", { method: "PUT", body: JSON.stringify({ enabled: turnOn }) });
      toast.success(turnOn ? "Separate businesses are on." : "Separate businesses are off.");
      await load();
      await biz.reload();
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }
  async function saveApps(b: Business) {
    setBusy(true);
    try {
      await apiFetch("/businesses/apps", { method: "PUT", body: JSON.stringify({ businessId: b.id, apps: picks[b.id] ?? null }) });
      toast.success(`Saved the apps for ${b.name}.`);
      await load();
      await biz.reload();
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }
  function flip(b: Business, href: string) {
    const current = picks[b.id] ?? allApps.map((a) => a.href);
    setPicks({ ...picks, [b.id]: current.includes(href) ? current.filter((h) => h !== href) : [...current, href] });
  }

  return (
    <div className="rounded-2xl border border-line bg-white p-5 shadow-panel">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand"><Building2 aria-hidden className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold text-ink">Separate businesses</h2>
          <p className="mt-1 text-sm text-ink/60">
            Run each business on its own: its own apps, records and books. Which branches and which people belong to each business is set under{" "}
            <Link href="/fin/settings/companies" className="font-semibold text-brand hover:underline">Finance &gt; Settings &gt; Companies</Link>. A person named on two businesses works in both.
          </p>
          <p className="mt-3 text-sm">Status: <b>{data.enabled ? "On" : "Off"}</b>{data.businesses.length < 2 && !data.enabled ? ` (set up at least two businesses first; there are ${data.businesses.length})` : ""}</p>
          <button disabled={busy || (!data.enabled && data.businesses.length < 2)} onClick={() => void toggle()} className="app-button-primary mt-3 w-max disabled:opacity-50">{data.enabled ? "Switch off" : "Switch on"}</button>
        </div>
      </div>
      {data.businesses.length > 0 && (
        <div className="mt-5 grid gap-4">
          {data.businesses.map((b) => {
            const list = picks[b.id] ?? null;
            return (
              <div key={b.id} className="rounded-xl border border-line p-4">
                <p className="font-bold text-ink">{b.name}{b.isDefault && <span className="ml-2 text-xs font-normal text-ink/50">main books</span>}</p>
                <p className="mt-0.5 text-xs text-ink/55">{b.branches.length ? b.branches.map((x) => x.name).join(" · ") : "No branches assigned"}</p>
                <p className="mt-3 text-sm font-semibold">Apps this business shows</p>
                <div className="mt-2 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {allApps.map((a) => (
                    <label key={a.href} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={list ? list.includes(a.href) : true} onChange={() => flip(b, a.href)} />{a.label}
                    </label>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <button disabled={busy} onClick={() => void saveApps(b)} className="app-button-primary disabled:opacity-50">Save apps</button>
                  <button disabled={busy} onClick={() => setPicks({ ...picks, [b.id]: null })} className="rounded-xl border border-line px-3 py-2 text-sm font-semibold hover:bg-field">Show all apps</button>
                </div>
                <p className="mt-2 text-xs text-ink/50">Each person still only sees the apps their role allows.</p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

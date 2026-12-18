"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { ApiEnvelope, apiFetch } from "../lib/api";
import { Badge, Spinner } from "./ui";

type Policy = { twoFactorRoles: string[]; graceDays: number; startedAt: string | null };
type Person = { name: string; roles: string[]; enabled: boolean; deadline: string | null; enforced: boolean };
type Data = { policy: Policy; availableRoles: string[]; people: Person[] };

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * The company's two-step sign-in rule: which roles must use an authenticator app, and how long people have to set it up.
 * After that time, a person who has not is held at their profile page until they do. It shows who is covered and where each stands.
 */
export function SecuritySettingsCard() {
  const [data, setData] = useState<Data | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [grace, setGrace] = useState("7");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  async function load() {
    try {
      const r = await apiFetch<ApiEnvelope<Data>>("/settings/system/security");
      setData(r.data);
      setChosen(new Set(r.data.policy.twoFactorRoles));
      setGrace(String(r.data.policy.graceDays));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the security settings.");
    }
  }
  useEffect(() => { void load(); }, []);

  const graceValid = /^\d{1,2}$/.test(grace) && Number(grace) <= 30;

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      await apiFetch("/settings/system/security", { method: "PUT", body: JSON.stringify({ twoFactorRoles: [...chosen], graceDays: Number(grace) }) });
      setSaved(true);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="app-card p-5" aria-label="Two-step sign-in">
      <div className="mb-4 flex items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-brand" aria-hidden />
        <h2 className="text-base font-semibold">Two-step sign-in</h2>
      </div>
      <p className="text-sm text-ink/70">
        People in the roles you tick must sign in with a code from an authenticator app as well as their password. Choose the roles that handle money or personal data.
        Each person gets the days below to set it up on their profile page; after that they are held at that page until they have.
      </p>

      {!data && !error && <div className="flex justify-center py-6"><Spinner /></div>}
      {error && <p className="mt-3 text-sm font-semibold text-red-600" role="alert">{error}</p>}

      {data && (
        <>
          <fieldset className="mt-4">
            <legend className="mb-2 text-sm font-semibold text-ink">Roles that must use it</legend>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.availableRoles.map((r) => (
                <label key={r} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={chosen.has(r)} onChange={(e) => { setSaved(false); setChosen((prev) => { const next = new Set(prev); if (e.target.checked) next.add(r); else next.delete(r); return next; }); }} />
                  {r}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="mt-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-ink">Days to set it up</span>
            <input className="app-control w-20" inputMode="numeric" value={grace} aria-invalid={!graceValid} onChange={(e) => { setSaved(false); setGrace(e.target.value.replace(/[^\d]/g, "").slice(0, 2)); }} />
            <span className="text-ink/60">0 to 30. A longer time is kinder if people are not near their phones.</span>
          </label>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button className="app-button-primary" disabled={saving || !graceValid} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
            {saved && <span className="text-sm font-semibold text-emerald-700" role="status">Saved. It reaches everyone within a few minutes.</span>}
          </div>

          {data.people.length > 0 && (
            <div className="mt-5">
              <h3 className="mb-2 text-sm font-semibold text-ink">Who this covers now</h3>
              <ul className="divide-y divide-line rounded-lg border border-line">
                {data.people.map((p) => (
                  <li key={p.name + p.roles.join()} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span><span className="font-semibold text-ink">{p.name}</span> <span className="text-ink/60">· {p.roles.join(", ")}</span></span>
                    {p.enabled ? <Badge variant="success">Set up</Badge> : p.enforced ? <Badge variant="danger">Held at the setup page</Badge> : <Badge variant="warning">{p.deadline ? `Not yet, by ${day(p.deadline)}` : "Not yet"}</Badge>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <ul className="mt-5 list-disc space-y-1 pl-5 text-[13px] text-ink/60">
            <li>If your own role is covered, set up two-step on your own account first (Profile page): the rule will not save until you have. That keeps you from locking yourself out.</li>
            <li>If someone loses their phone, a person who manages users can switch it off for them (Users page), and they set it up again. Each person also has one-time recovery codes.</li>
            <li>Changing which roles are covered starts the time again for the newly covered people.</li>
          </ul>
        </>
      )}
    </section>
  );
}

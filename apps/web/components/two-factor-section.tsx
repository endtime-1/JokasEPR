"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { ApiEnvelope, apiFetch } from "../lib/api";

type Status = { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number };
type Setup = { secret: string; otpauthUrl: string; qrDataUrl: string };

const input = "rounded-md border border-line bg-field px-3 py-2 text-sm outline-none focus:border-brand focus:ring-1 focus:ring-brand";

/** Opt-in two-step sign-in with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…). */
export function TwoFactorSection() {
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setStatus((await apiFetch<ApiEnvelope<Status>>("/auth/2fa/status")).data);
    } catch {
      setStatus(null);
    }
  }
  useEffect(() => { void load(); }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong"); } finally { setBusy(false); }
  }

  const start = () => run(async () => {
    setSetup((await apiFetch<ApiEnvelope<Setup>>("/auth/2fa/setup", { method: "POST" })).data);
    setCode("");
  });

  const confirm = () => run(async () => {
    const r = await apiFetch<ApiEnvelope<{ recoveryCodes: string[] }>>("/auth/2fa/enable", { method: "POST", body: JSON.stringify({ code: code.trim() }) });
    setRecovery(r.data.recoveryCodes);
    setSetup(null);
    setCode("");
    await load();
  });

  const turnOff = () => run(async () => {
    await apiFetch("/auth/2fa/disable", { method: "POST", body: JSON.stringify({ password, code: code.trim() }) });
    setPassword("");
    setCode("");
    setRecovery(null);
    await load();
  });

  return (
    <section className="rounded-md border border-line bg-white p-5 shadow-panel xl:col-span-2">
      <div className="mb-4 flex items-center gap-2">
        <ShieldCheck aria-hidden className="h-5 w-5 text-brand" />
        <h3 className="text-base font-semibold">Two-step sign-in</h3>
        {status && (
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${status.enabled ? "bg-green-100 text-green-800" : "bg-field text-ink/60"}`}>
            {status.enabled ? "On" : "Off"}
          </span>
        )}
      </div>

      {recovery && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm">
          <p className="font-semibold">Save these recovery codes now. They are shown only once.</p>
          <p className="mt-1 text-ink/70">Each code works one time if you lose your phone. Keep them somewhere safe, not on the same phone.</p>
          <ul className="mt-3 grid grid-cols-2 gap-1 font-mono text-sm sm:max-w-sm">
            {recovery.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <button type="button" className="mt-3 text-xs font-semibold text-brand underline" onClick={() => setRecovery(null)}>I have saved them</button>
        </div>
      )}

      {status === null && <p className="text-sm text-ink/60">Loading…</p>}

      {status && !status.enabled && !setup && (
        <div className="grid gap-3 sm:max-w-md">
          <p className="text-sm text-ink/70">Add a second step: after your password, sign-in asks for a 6-digit code from an authenticator app on your phone.</p>
          <button type="button" disabled={busy} onClick={start} className="app-button-primary w-fit disabled:opacity-60">Set up two-step sign-in</button>
        </div>
      )}

      {setup && (
        <div className="grid gap-3 sm:max-w-md">
          <p className="text-sm text-ink/70">1. In your authenticator app choose “add account” and scan this picture.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qrDataUrl} alt="Scan with your authenticator app" className="h-[220px] w-[220px] rounded-md border border-line" />
          <p className="text-xs text-ink/60">Cannot scan? Type this key in the app instead: <span className="font-mono text-ink">{setup.secret}</span></p>
          <p className="text-sm text-ink/70">2. Type the 6-digit code the app now shows.</p>
          <input className={input} inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} />
          <div className="flex gap-3">
            <button type="button" disabled={busy || code.trim().length < 6} onClick={confirm} className="app-button-primary disabled:opacity-60">Turn on</button>
            <button type="button" className="text-sm underline" onClick={() => setSetup(null)}>Cancel</button>
          </div>
        </div>
      )}

      {status?.enabled && (
        <div className="grid gap-3 sm:max-w-md">
          <p className="text-sm text-ink/70">
            Two-step sign-in is on{status.enabledAt ? ` since ${new Date(status.enabledAt).toLocaleDateString()}` : ""}. Recovery codes left: {status.recoveryCodesLeft}.
          </p>
          <p className="text-xs text-ink/55">To turn it off, enter your password and a current code (or a recovery code).</p>
          <input className={input} type="password" autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <input className={input} autoComplete="one-time-code" placeholder="Code" value={code} onChange={(e) => setCode(e.target.value)} />
          <button type="button" disabled={busy || !password || code.trim().length < 6} onClick={turnOff} className="w-fit rounded-md border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-60">Turn off</button>
        </div>
      )}

      {error && <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 sm:max-w-md">{error}</p>}
    </section>
  );
}

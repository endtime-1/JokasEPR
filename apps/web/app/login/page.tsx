"use client";

import { FormEvent, useState } from "react";
import { CircleAlert, ArrowRight, Building2, ShieldCheck } from "lucide-react";
import { BrandLogo } from "../../components/brand-logo";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState("");
  const [code, setCode] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const response = challenge
        ? await fetch("/api/auth/login/2fa", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ challenge, code: code.trim() })
          })
        : await fetch("/api/auth/login", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, password })
          });
      // Hard navigate so AuthProvider remounts fresh with the new session cookie,
      // triggering a clean loadProfile() call instead of stale null profile.
      if (response.ok) {
        const body = await response.json().catch(() => null);
        if (body?.data?.twoFactorRequired && typeof body.data.challenge === "string") {
          setChallenge(body.data.challenge);
          setCode("");
          return;
        }
        window.location.href = "/"; // the front door sends each person to their own main page
        return;
      }
      if (!response.ok) {
        let message = "Server error — please try again in a moment.";
        try {
          const body = await response.json();
          if (response.status === 429) {
            message = "Too many sign-in attempts. Please wait 15 minutes and try again.";
          } else if (response.status === 401) {
            const locked = typeof body.message === "string" && body.message.toLowerCase().includes("locked");
            message = locked
              ? "Your account is locked after too many failed attempts. Contact your administrator."
              : challenge
                ? "That code did not work, or it has expired. Check the code and try again, or sign in again."
                : "Invalid email or password. Please try again.";
          } else if (response.status === 400) {
            message = body.message ?? message;
          }
        } catch {
          // ignore parse errors
        }
        setError(message);
        return;
      }
    } catch {
      setError("Unable to reach the server. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-field text-ink lg:grid lg:grid-cols-[minmax(360px,0.9fr)_minmax(420px,1.1fr)]">
      {/* ── Brand panel ──────────────────────────────────────────────────── */}
      <section className="relative hidden overflow-hidden bg-brand px-10 py-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div>
          <div className="flex items-center gap-3">
            <BrandLogo className="h-14 w-14 rounded-xl bg-white shadow-soft" />
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-white/75">AKOKO SOLUTIONS ERP</p>
              <h1 className="font-display tabular-nums text-2xl font-bold tracking-tight">Agribusiness Command Center</h1>
            </div>
          </div>

          <div className="mt-16 max-w-xl">
            <p className="text-4xl font-bold leading-tight tracking-tight">
              Poultry, feed mill, soya, inventory, sales, and finance — one secure workspace.
            </p>
            <div className="mt-10 grid gap-3">
              {[
                [
                  "Multi-site scope",
                  "Company, branch, farm, warehouse, and production-site access controls"
                ],
                [
                  "Permission-first access",
                  "Role and permission checks enforced across every sensitive operation"
                ],
                [
                  "Operational intelligence",
                  "Executive dashboards, AI alerts, exports, and immutable audit trails"
                ]
              ].map(([title, copy]) => (
                <div
                  key={title}
                  className="rounded-xl border border-white/15 bg-white/10 p-4 backdrop-blur"
                >
                  <p className="font-semibold">{title}</p>
                  <p className="mt-1 text-sm text-white/75">{copy}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 text-sm">
          {[
            ["12+", "Modules"],
            ["RBAC", "Protected"],
            ["Audit", "Tracked"]
          ].map(([val, label]) => (
            <div key={label} className="rounded-xl border border-white/15 bg-white/10 p-4">
              <p className="font-display tabular-nums text-2xl font-bold">{val}</p>
              <p className="text-white/70">{label}</p>
            </div>
          ))}
        </div>

      </section>

      {/* ── Login form ───────────────────────────────────────────────────── */}
      <section className="grid min-h-screen place-items-center px-5 py-10">
        <form
          onSubmit={submit}
          className="w-full max-w-[460px] rounded-2xl border border-line bg-white p-8 shadow-panel"
          noValidate
        >
          <div className="mb-8">
            <div className="mb-5 flex items-center justify-between gap-3">
              <BrandLogo className="h-14 w-14 rounded-xl shadow-soft" />
              <span className="inline-flex items-center gap-2 rounded-full border border-line bg-field px-3 py-1 text-xs font-semibold text-ink/65">
                <ShieldCheck aria-hidden className="h-3.5 w-3.5 text-brand" />
                Secure access
              </span>
            </div>
            <p className="app-kicker">AKOKO SOLUTIONS</p>
            <h2 className="mt-2 font-display tabular-nums text-3xl font-bold tracking-tight">
              Sign in to your workspace
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-ink/60">
              Use your admin-created account to access farm, production, inventory, sales,
              finance, and management records.
            </p>
          </div>

          {challenge ? (
            <div className="mb-5 grid gap-1.5">
              <label htmlFor="code" className="text-sm font-semibold">
                Verification code
              </label>
              <input
                id="code"
                className="app-control min-h-12 tracking-widest"
                value={code}
                inputMode="text"
                autoComplete="one-time-code"
                autoFocus
                required
                placeholder="6-digit code"
                onChange={(e) => setCode(e.target.value)}
              />
              <p className="text-xs text-ink/55">
                Open your authenticator app and type the 6-digit code. Lost your phone? Use one of your recovery codes instead.
              </p>
              <button
                type="button"
                className="justify-self-start text-xs font-semibold text-brand underline"
                onClick={() => { setChallenge(""); setCode(""); setError(""); setPassword(""); }}
              >
                Back to sign in
              </button>
            </div>
          ) : (
          <>
          <div className="mb-4 grid gap-1.5">
            <label htmlFor="email" className="text-sm font-semibold">
              Email address
            </label>
            <input
              id="email"
              className="app-control min-h-12"
              value={email}
              type="email"
              autoComplete="email"
              required
              aria-required="true"
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="mb-5 grid gap-1.5">
            <label htmlFor="password" className="text-sm font-semibold">
              Password
            </label>
            <input
              id="password"
              className="app-control min-h-12"
              value={password}
              type="password"
              autoComplete="current-password"
              required
              aria-required="true"
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          </>
          )}

          {error && (
            <div
              role="alert"
              aria-live="assertive"
              className="mb-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            className="app-button-primary min-h-12 w-full"
            disabled={loading}
            aria-busy={loading}
          >
            {loading ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                Signing in...
              </>
            ) : (
              <>
                {challenge ? "Verify" : "Sign in"}
                <ArrowRight aria-hidden className="h-4 w-4" />
              </>
            )}
          </button>

          <div className="mt-6 flex items-center justify-between border-t border-line pt-5 text-xs text-ink/50">
            <span className="inline-flex items-center gap-1.5">
              <Building2 aria-hidden className="h-3.5 w-3.5 text-brand" />
              Multi-branch ERP
            </span>
            <span>JWT · HttpOnly cookies</span>
          </div>
        </form>
      </section>
    </main>
  );
}

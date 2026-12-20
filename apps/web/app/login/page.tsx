"use client";

import { FormEvent, KeyboardEvent, useState } from "react";
import { ArrowRight, Bird, Calculator, CircleAlert, Eye, EyeOff, Factory, KeyRound, Lock, Mail, PackageSearch, ReceiptText, ShieldCheck, Sprout } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { BrandLogo } from "../../components/brand-logo";
import { lookFor } from "../../lib/app-meta";

// The 3D icons on the brand side are the same ones people meet on the app launcher after signing in.
const SHOWCASE: Array<{ href: string; icon: LucideIcon; delay: string }> = [
  { href: "/poultry", icon: Bird, delay: "0s" },
  { href: "/feed-production", icon: Factory, delay: "0.8s" },
  { href: "/soya-processing", icon: Sprout, delay: "1.6s" },
  { href: "/inventory", icon: PackageSearch, delay: "2.4s" },
  { href: "/sales", icon: ReceiptText, delay: "3.2s" },
  { href: "/fin", icon: Calculator, delay: "4s" }
];
const iconVars = (href: string): CSSProperties => ({ ["--ic-from" as string]: lookFor(href).from, ["--ic-to" as string]: lookFor(href).to, ["--ic-size" as string]: "86px" });

const POINTS = [
  "Poultry, feed mill, soya, stores, sales and finance in one place",
  "Every person sees only what their job needs",
  "Every change is recorded, so you always know who did what"
];

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState("");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [capsOn, setCapsOn] = useState(false);

  const watchCaps = (e: KeyboardEvent<HTMLInputElement>) => setCapsOn(e.getModifierState("CapsLock"));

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
    <main className="min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-[minmax(420px,1.05fr)_minmax(440px,0.95fr)]">
      {/* ── Brand side ───────────────────────────────────────────────────── */}
      <section className="login-brand relative hidden overflow-hidden px-12 py-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div aria-hidden className="login-grid pointer-events-none absolute inset-0" />
        <div className="relative flex items-center gap-3">
          <BrandLogo className="h-12 w-12 rounded-xl bg-white shadow-soft" />
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/60">Akoko Solutions</p>
            <p className="font-display text-lg font-bold tracking-tight">Operations Console</p>
          </div>
        </div>

        <div className="relative my-10 grid place-items-center" aria-hidden>
          <div className="grid grid-cols-3 gap-x-9 gap-y-8" style={{ transform: "perspective(1000px) rotateX(12deg) rotateY(-14deg) rotateZ(3deg)" }}>
            {SHOWCASE.map((s, i) => (
              <span key={s.href} className="login-float" style={{ animationDelay: s.delay, marginTop: i % 3 === 1 ? "28px" : i % 3 === 2 ? "8px" : 0 }}>
                <span className="app-icon3d" style={iconVars(s.href)}><s.icon strokeWidth={1.9} /></span>
              </span>
            ))}
          </div>
        </div>

        <div className="relative max-w-xl">
          <h1 className="font-display text-4xl font-extrabold leading-[1.1] tracking-tight">Run the whole business from one place.</h1>
          <ul className="mt-7 grid gap-3.5">
            {POINTS.map((p) => (
              <li key={p} className="flex items-start gap-3 text-[15px] text-white/80">
                <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white/15"><ShieldCheck aria-hidden className="h-3 w-3 text-brand" /></span>
                {p}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ── Sign-in side ─────────────────────────────────────────────────── */}
      <section className="flex min-h-screen flex-col">
        {/* a compact brand band replaces the brand side on phones and tablets */}
        <div className="login-brand relative overflow-hidden px-6 py-6 text-white lg:hidden">
          <div aria-hidden className="login-grid pointer-events-none absolute inset-0" />
          <div className="relative flex items-center gap-3">
            <BrandLogo className="h-11 w-11 rounded-xl bg-white shadow-soft" />
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-white/60">Akoko Solutions</p>
              <p className="font-display text-base font-bold tracking-tight">Operations Console</p>
            </div>
          </div>
        </div>

        <div className="grid flex-1 place-items-center px-5 py-10 sm:px-8">
          <form onSubmit={submit} className="w-full max-w-[430px]" noValidate>
            <div className="mb-8">
              <span className="mb-5 grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-brand to-brandDark text-white shadow-lg shadow-brand/30">
                {challenge ? <ShieldCheck aria-hidden className="h-6 w-6" /> : <KeyRound aria-hidden className="h-6 w-6" />}
              </span>
              <h2 className="font-display text-3xl font-extrabold tracking-tight">{challenge ? "Check your code" : "Welcome back"}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                {challenge
                  ? "Open your authenticator app and type the 6-digit code. Lost your phone? Use one of your recovery codes instead."
                  : "Sign in with the account your administrator created for you."}
              </p>
            </div>

            {challenge ? (
              <div className="mb-5 grid gap-1.5">
                <label htmlFor="code" className="text-sm font-semibold">Verification code</label>
                <input
                  id="code"
                  className="app-control min-h-14 text-center text-xl font-semibold tracking-[0.3em]"
                  value={code}
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoFocus
                  required
                  placeholder="000000"
                  onChange={(e) => setCode(e.target.value)}
                />
                <button
                  type="button"
                  className="mt-1 justify-self-start text-sm font-semibold text-brand hover:underline"
                  onClick={() => { setChallenge(""); setCode(""); setError(""); setPassword(""); }}
                >
                  ← Back to sign in
                </button>
              </div>
            ) : (
              <>
                <div className="mb-4 grid gap-1.5">
                  <label htmlFor="email" className="text-sm font-semibold">Email address</label>
                  <div className="relative">
                    <Mail aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-muted" />
                    <input
                      id="email"
                      className="app-control min-h-12 w-full pl-11"
                      value={email}
                      type="email"
                      autoComplete="email"
                      required
                      aria-required="true"
                      placeholder="you@company.com"
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                </div>

                <div className="mb-5 grid gap-1.5">
                  <label htmlFor="password" className="text-sm font-semibold">Password</label>
                  <div className="relative">
                    <Lock aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-muted" />
                    <input
                      id="password"
                      className="app-control min-h-12 w-full pl-11 pr-12"
                      value={password}
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      required
                      aria-required="true"
                      placeholder="Your password"
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyUp={watchCaps}
                      onKeyDown={watchCaps}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-muted transition hover:bg-field hover:text-ink"
                    >
                      {showPassword ? <EyeOff aria-hidden className="h-[18px] w-[18px]" /> : <Eye aria-hidden className="h-[18px] w-[18px]" />}
                    </button>
                  </div>
                  {capsOn && <p role="status" className="text-xs font-semibold text-caution">Caps Lock is on.</p>}
                </div>
              </>
            )}

            {error && (
              <div role="alert" aria-live="assertive" className="mb-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              className="app-button-primary min-h-[52px] w-full rounded-xl text-base shadow-lg shadow-brand/25"
              disabled={loading}
              aria-busy={loading}
            >
              {loading ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  Signing in…
                </>
              ) : (
                <>
                  {challenge ? "Verify and continue" : "Sign in"}
                  <ArrowRight aria-hidden className="h-4 w-4" />
                </>
              )}
            </button>

            <p className="mt-8 flex items-center justify-center gap-2 text-xs text-muted">
              <ShieldCheck aria-hidden className="h-3.5 w-3.5 text-brand" />
              Protected sign-in. Your activity is recorded for security.
            </p>
          </form>
        </div>
      </section>
    </main>
  );
}

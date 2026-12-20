"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Building2, Layers } from "lucide-react";
import { useAuth } from "../../components/auth-context";
import { useBusiness } from "../../components/business-context";
import { ALL_BUSINESSES } from "../../lib/business";

// Shown right after sign-in to people who can work in more than one business.
export default function ChooseBusinessPage() {
  const { profile, ready } = useAuth();
  const biz = useBusiness();
  const router = useRouter();

  useEffect(() => {
    if (!ready) return;
    if (!profile) router.replace("/login");
    else if (biz.ready && !biz.canSwitch) router.replace("/");
  }, [ready, profile, biz.ready, biz.canSwitch, router]);

  if (!ready || !biz.ready || !biz.canSwitch) {
    return <div className="grid min-h-screen place-items-center bg-canvas text-sm text-ink/50" role="status" aria-live="polite">Opening…</div>;
  }
  return (
    <main className="grid min-h-screen place-items-center bg-canvas px-5 py-10">
      <div className="w-full max-w-3xl">
        <p className="app-kicker">Welcome{profile?.fullName ? `, ${profile.fullName.split(" ")[0]}` : ""}</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">Which business are you working in?</h1>
        <p className="mt-1.5 text-sm text-ink/60">You can switch at any time from the top of the page.</p>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {biz.businesses.map((b) => (
            <button key={b.id} onClick={() => biz.choose(b.id)} className="rounded-2xl border border-line bg-white p-5 text-left shadow-panel transition hover:border-brand hover:shadow-md">
              <div className="flex items-center gap-3">
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-brand/10 text-brand"><Building2 aria-hidden className="h-5 w-5" /></span>
                <span>
                  <span className="block text-lg font-bold text-ink">{b.name}</span>
                  {b.legalName && b.legalName !== b.name && <span className="block text-xs text-ink/55">{b.legalName}</span>}
                </span>
              </div>
              {b.branches.length > 0 && <p className="mt-3 text-xs text-ink/55">{b.branches.map((x) => x.name).join(" · ")}</p>}
            </button>
          ))}
          {biz.canSeeAll && (
            <button onClick={() => biz.choose(ALL_BUSINESSES)} className="rounded-2xl border border-dashed border-line bg-white/60 p-5 text-left transition hover:border-brand">
              <div className="flex items-center gap-3">
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-ink/5 text-ink/60"><Layers aria-hidden className="h-5 w-5" /></span>
                <span><span className="block text-lg font-bold text-ink">All businesses</span><span className="block text-xs text-ink/55">Both together, for the owner</span></span>
              </div>
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

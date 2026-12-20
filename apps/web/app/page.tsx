"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../components/auth-context";
import { useBusiness } from "../components/business-context";
import { homeFor } from "../lib/home";

// The front door. It does not assume everyone has the executive dashboard: it sends each person to their own main area.
// When separate businesses are on and the person can work in more than one: first choose the business, then the apps.
export default function HomePage() {
  const { profile, ready } = useAuth();
  const biz = useBusiness();
  const router = useRouter();

  useEffect(() => {
    if (!ready) return;
    if (!profile) { router.replace("/login"); return; }
    if (!biz.ready) return;
    router.replace(biz.needsChoice ? "/choose-business" : biz.canSwitch ? "/apps" : homeFor(profile));
  }, [ready, profile, biz.ready, biz.needsChoice, biz.canSwitch, router]);

  return (
    <div className="grid min-h-screen place-items-center bg-canvas text-sm text-ink/50" role="status" aria-live="polite">
      Opening your page…
    </div>
  );
}

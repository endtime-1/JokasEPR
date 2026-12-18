"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../components/auth-context";
import { homeFor } from "../lib/home";

// The front door. It does not assume everyone has the executive dashboard: it sends each person to their own main area.
export default function HomePage() {
  const { profile, ready } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!ready) return;
    router.replace(profile ? homeFor(profile) : "/login");
  }, [ready, profile, router]);

  return (
    <div className="grid min-h-screen place-items-center bg-canvas text-sm text-ink/50" role="status" aria-live="polite">
      Opening your page…
    </div>
  );
}

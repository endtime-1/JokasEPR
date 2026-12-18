"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../../../../components/auth-context";
import { ModuleExecutivePage } from "../../../../components/module-executive";

/** The finance dashboard is now the finance portal's own home. People without access to it still see the old summary. */
export default function Page() {
  const router = useRouter();
  const { profile } = useAuth();
  const useNew = !!profile && (profile.hasGlobalAccess || profile.permissions.includes("fin.dashboard.view"));
  useEffect(() => {
    if (useNew) router.replace("/fin");
  }, [useNew, router]);
  if (!profile || useNew) return null;
  return <ModuleExecutivePage module="finance" />;
}

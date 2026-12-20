"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "./auth-context";
import { useBusiness } from "./business-context";
import { hasAccess, navGroups } from "./app-shell";
import { LauncherView } from "./launcher-view";
import { ApiEnvelope, apiFetch } from "../lib/api";
import { greeting, pushRecent, readRecent } from "../lib/app-meta";

/** Every app the person may open in the business they chose, as an app launcher. */
export function AppLauncher() {
  const { profile } = useAuth();
  const biz = useBusiness();
  const router = useRouter();
  const [recent, setRecent] = useState<string[]>([]);
  const [unread, setUnread] = useState(0);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => { setNow(new Date()); }, []);
  useEffect(() => { setRecent(readRecent(profile?.id)); }, [profile?.id]);
  useEffect(() => {
    apiFetch<ApiEnvelope<{ count: number }>>("/notifications/unread-count", { quiet: true }).then((r) => setUnread(r.data.count ?? 0)).catch(() => undefined);
  }, []);

  const perms = profile?.permissions ?? [];
  const groups = useMemo(
    () => navGroups
      .map((g) => ({
        title: g.title,
        items: g.items
          .filter((i) => hasAccess(i.permission, perms, profile?.hasGlobalAccess) && biz.appAllowed(i.href))
          .map((i) => ({ href: i.href, label: i.label, icon: i.icon, badge: i.href === "/notifications" ? unread : undefined }))
      }))
      .filter((g) => g.items.length > 0),
    [profile?.permissions, profile?.hasGlobalAccess, biz.appAllowed, unread]
  );
  const first = profile?.fullName?.split(" ")[0];
  const where = biz.active?.name ?? (biz.activeId === "all" ? "All businesses" : undefined);
  return (
    <LauncherView
      greetingText={greeting(now?.getHours() ?? 12, first)}
      dateText={now ? now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }) : " "}
      businessName={where}
      legalName={biz.active?.legalName}
      groups={groups}
      recent={recent}
      canSwitch={biz.canSwitch}
      onOpen={(href) => pushRecent(profile?.id, href)}
      onGo={(href) => router.push(href)}
    />
  );
}

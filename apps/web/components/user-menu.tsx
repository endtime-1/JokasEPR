"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { LogOut, UserRound } from "lucide-react";
import { useAuth } from "./auth-context";

function initials(name?: string) {
  return (name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
}

/** Who is signed in, with a way to the profile and to sign out (the sidebar no longer carries them in app view). */
export function UserMenu() {
  const { profile, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (!profile) return null;
  return (
    <div ref={box} className="relative">
      <button onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} aria-label="Your account" className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-brand to-brandDark text-[12px] font-bold text-white shadow-sm">
        {initials(profile.fullName)}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-line bg-white p-2 shadow-lg">
          <div className="px-3 py-2">
            <p className="truncate text-sm font-semibold text-ink">{profile.fullName}</p>
            <p className="truncate text-xs text-ink/55">{profile.email}</p>
            {(profile.roles ?? []).length > 0 && <p className="mt-1 text-[11px] font-semibold text-brand">{(profile.roles ?? []).slice(0, 2).join(" · ")}</p>}
          </div>
          <Link role="menuitem" href="/profile" onClick={() => setOpen(false)} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-field"><UserRound aria-hidden className="h-4 w-4" />Profile</Link>
          <button role="menuitem" onClick={() => void signOut()} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50"><LogOut aria-hidden className="h-4 w-4" />Sign out</button>
        </div>
      )}
    </div>
  );
}

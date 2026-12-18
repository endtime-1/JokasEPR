"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { isStaleBuildError, recoverFromStaleBuild } from "../../components/chunk-error-handler";

// A page that crashes shows this inside the shell. The menu still works, and nothing the person typed elsewhere is lost.
export default function ShellError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [staleGaveUp, setStaleGaveUp] = useState(false);
  const stale = isStaleBuildError(error?.name ?? "", error?.message ?? "");

  useEffect(() => {
    if (stale && recoverFromStaleBuild() === "givingup") setStaleGaveUp(true);
  }, [stale]);

  return (
    <div className="mx-auto flex min-h-[55vh] max-w-lg flex-col items-center justify-center gap-4 text-center" role="alert">
      <div className="grid h-14 w-14 place-items-center rounded-2xl bg-red-50 text-red-500">
        <TriangleAlert aria-hidden className="h-7 w-7" />
      </div>
      {stale ? (
        <>
          <h1 className="text-lg font-bold text-ink">The app was just updated</h1>
          <p className="text-sm leading-relaxed text-ink/60">
            {staleGaveUp
              ? "Your browser is holding an old copy. Press Ctrl + Shift + R (Cmd + Shift + R on a Mac) to load the new one."
              : "Loading the new version…"}
          </p>
        </>
      ) : (
        <>
          <h1 className="text-lg font-bold text-ink">This page could not be shown</h1>
          <p className="text-sm leading-relaxed text-ink/60">
            Something went wrong while opening it. Your data is safe. Try again, and if it keeps happening, tell the person who looks after the system
            {error?.digest ? <> and give them this code: <b className="font-mono text-ink">{error.digest}</b></> : null}.
          </p>
        </>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <button className="app-button-primary" onClick={() => (stale ? window.location.reload() : reset())}>
          {stale ? "Reload" : "Try again"}
        </button>
        <Link href="/dashboard" className="app-button-secondary">Go to the dashboard</Link>
      </div>
    </div>
  );
}

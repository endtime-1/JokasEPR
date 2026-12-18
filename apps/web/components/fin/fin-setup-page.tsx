"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Circle, CircleCheck } from "lucide-react";
import { ErrorNote, FinGuard } from "./fin-common";
import { errMsg, finGet, finSend, useFinPermission } from "./fin-api";
import { useFinHeader } from "./fin-shell";

export type SetupStep = { key: string; label: string; required: boolean; done: boolean; href: string; hint: string };
export type SetupStatus = { complete: boolean; completedAt: string | null; goLiveDate: string | null; canComplete: boolean; steps: SetupStep[] };

/** The guided checklist for putting a company's books into use. */
export function FinSetupPage() {
  useFinHeader("Set up this company", "Get the books ready before anyone posts to them");
  const canChange = useFinPermission("fin.settings.settings");
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    finGet<SetupStatus>("/setup/status")
      .then((r) => {
        setStatus(r.data);
        setDate((d) => d || r.data.goLiveDate || "");
      })
      .catch((e) => setError(errMsg(e)));
  }, []);
  useEffect(load, [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const locked = status?.complete && status.goLiveDate;

  return (
    <FinGuard permission="fin.settings.view">
      <div className="mx-auto max-w-3xl space-y-6">
        {error && <ErrorNote message={error} />}
        <div className="app-card p-6">
          {status?.complete ? (
            <p className="text-sm font-semibold text-emerald-600">Setup is complete. This company&apos;s books are in use.</p>
          ) : (
            <p className="text-sm text-ink/70">Work down the list. Steps marked required must be done before you can finish. Each company has its own separate set of books and its own setup.</p>
          )}
          <ul className="mt-4 divide-y divide-line">
            {(status?.steps ?? []).map((s) => (
              <li key={s.key} className="flex items-start gap-3 py-3">
                {s.done ? <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" aria-hidden /> : <Circle className="mt-0.5 h-5 w-5 shrink-0 text-ink/25" aria-hidden />}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
                    {s.href === "/fin/setup" ? <span>{s.label}</span> : <Link href={s.href} className="hover:text-brand">{s.label}</Link>}
                    <span className="text-xs font-normal text-ink/50">{s.required ? "Required" : "Optional"}</span>
                  </div>
                  <p className="text-xs text-ink/60">{s.hint}</p>
                  {s.key === "goLive" && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input type="date" className="app-control w-44" value={date} onChange={(e) => setDate(e.target.value)} disabled={!canChange || !!locked} aria-label="Go-live date" />
                      {canChange && !locked && (
                        <button type="button" className="app-button-secondary" disabled={busy || !date} onClick={() => run(() => finSend("PUT", "/setup/go-live", { date }))}>
                          Save date
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {s.href !== "/fin/setup" && !s.done && (
                  <Link href={s.href} className="app-button-secondary shrink-0">Open</Link>
                )}
              </li>
            ))}
          </ul>
        </div>
        {status && !status.complete && canChange && (
          <div className="app-card flex flex-wrap items-center justify-between gap-3 p-6">
            <p className="text-sm text-ink/70">{status.canComplete ? "Everything required is done. Mark setup complete when you are ready." : "Finish the required steps to continue."}</p>
            <button type="button" className="app-button-primary" disabled={busy || !status.canComplete} onClick={() => run(() => finSend("POST", "/setup/complete"))}>
              Mark setup complete
            </button>
          </div>
        )}
      </div>
    </FinGuard>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Spinner, Modal } from "../ui";
import { errMsg, finGet } from "./fin-api";

type Entry = { at: string; who: string; where: "Main app" | "Finance"; action: string; summary: string };
type Trail = { ref: string; status: string; sourceGone: boolean; entries: Entry[] };

/** "1 Feb 2026, 09:30" in the browser's own time zone. */
export function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Items waiting this many days or more are marked, so nothing sits unnoticed. */
export const WAITING_WARN_DAYS = 3;

/**
 * Everything that happened to one record, oldest first: who typed it into the rest of the system and what they changed, then
 * what Finance did with it. This is the evidence trail: it is read from the logs and cannot be edited here.
 */
export function TrailModal({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const [trail, setTrail] = useState<Trail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    finGet<Trail>(`/inbox/${id}/trail`).then((r) => setTrail(r.data)).catch((e) => setError(errMsg(e, "Could not load the history.")));
  }, [id]);

  return (
    <Modal open onClose={onClose} title={`History: ${title}`} size="lg">
      {error && <p className="text-sm font-semibold text-red-600" role="alert">{error}</p>}
      {!trail && !error && <div className="flex justify-center py-10"><Spinner /></div>}
      {trail && (
        <>
          {trail.sourceGone && <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">This record was cancelled or removed where it was first recorded.</p>}
          <ol className="relative grid gap-4 border-l-2 border-line pl-5">
            {trail.entries.map((e, i) => (
              <li key={i} className="relative">
                <span className={`absolute -left-[1.62rem] top-1.5 h-3 w-3 rounded-full border-2 border-surface ${e.where === "Finance" ? "bg-brand" : "bg-sky-500"}`} aria-hidden />
                <p className="text-xs text-muted">
                  {when(e.at)} · <span className={`font-semibold ${e.where === "Finance" ? "text-brand" : "text-sky-700"}`}>{e.where}</span>
                </p>
                <p className="text-sm font-semibold text-ink">{e.who}</p>
                <p className="text-sm text-ink/75">{e.summary}</p>
              </li>
            ))}
          </ol>
          <p className="mt-5 text-xs text-muted">Read from the system's logs. Nobody can edit or remove these lines.</p>
        </>
      )}
    </Modal>
  );
}

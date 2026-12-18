"use client";

import { useEffect, useState } from "react";
import { chooseFinBook, currentFinBook } from "../../lib/fin-book";
import { finGet } from "./fin-api";

export type FinBook = { id: string; name: string; isDefault: boolean; branchIds: string[]; userIds: string[] };

/** The company whose books are open. Changing it reloads the finance portal so nothing from the other company stays on screen. */
export function FinBookSwitcher({ compact }: { compact?: boolean } = {}) {
  const [books, setBooks] = useState<FinBook[]>([]);
  const [current, setCurrent] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    finGet<FinBook[]>("/books")
      .then((r) => {
        const stored = currentFinBook();
        const found = r.data.find((b) => b.id === stored);
        if (stored && !found) {
          // The remembered books are not available to this person: fall back to the default ones.
          chooseFinBook(null);
          window.location.assign("/fin");
          return;
        }
        setBooks(r.data);
        setLoaded(true);
        setCurrent(found?.id ?? r.data.find((b) => b.isDefault)?.id ?? r.data[0]?.id ?? "");
      })
      .catch(() => undefined);
  }, []);

  // Nothing open to this person: say so, and say who can fix it, instead of leaving every page to fail on its own.
  if (books.length === 0) {
    return loaded ? <p role="alert" className="max-w-[260px] text-xs font-semibold leading-snug text-amber-700">No books are open to you yet. Ask the owner to tick your name under Settings &gt; Companies.</p> : null;
  }
  if (books.length === 1) {
    return compact
      ? <span className="flex h-10 max-w-[220px] items-center truncate rounded-[10px] border border-[rgb(var(--c-control-line))] bg-surface px-3 text-sm font-semibold text-ink">{books[0].name}</span>
      : <p className="truncate px-1 text-xs font-semibold text-muted">{books[0].name}</p>;
  }
  return (
    <label className={compact ? "block" : "block px-1"}>
      {!compact && <span className="mb-1 block text-[10px] font-semibold uppercase tracking-widest text-muted">Company</span>}
      <select
        aria-label="Company"
        className={`rounded-[10px] border border-[rgb(var(--c-control-line))] bg-surface px-3 text-sm font-semibold text-ink ${compact ? "h-10 max-w-[220px]" : "h-10 w-full"}`}
        value={current}
        onChange={(e) => {
          const next = books.find((b) => b.id === e.target.value);
          chooseFinBook(next && !next.isDefault ? next.id : null);
          window.location.assign("/fin");
        }}
      >
        {books.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
}

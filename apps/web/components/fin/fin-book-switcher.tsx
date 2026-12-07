"use client";

import { useEffect, useState } from "react";
import { chooseFinBook, currentFinBook } from "../../lib/fin-book";
import { finGet } from "./fin-api";

export type FinBook = { id: string; name: string; isDefault: boolean; branchIds: string[]; userIds: string[] };

/** The company whose books are open. Changing it reloads the finance portal so nothing from the other company stays on screen. */
export function FinBookSwitcher() {
  const [books, setBooks] = useState<FinBook[]>([]);
  const [current, setCurrent] = useState("");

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
        setCurrent(found?.id ?? r.data.find((b) => b.isDefault)?.id ?? r.data[0]?.id ?? "");
      })
      .catch(() => undefined);
  }, []);

  if (books.length === 0) return null;
  if (books.length === 1) return <p className="mb-3 truncate px-1 text-xs font-semibold text-white/70">{books[0].name}</p>;
  return (
    <label className="mb-4 block px-1">
      <span className="mb-1 block text-[10px] uppercase tracking-widest text-white/40">Company</span>
      <select
        className="w-full rounded-lg border border-white/15 bg-white/10 px-2 py-2 text-sm font-semibold text-white [&>option]:text-black"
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

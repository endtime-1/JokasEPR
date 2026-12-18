"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../auth-context";
import { Spinner } from "../ui";
import { errMsg, finGet, finSend } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import type { FinBook } from "./fin-book-switcher";

type Options = { branches: { id: string; name: string }[]; users: { id: string; fullName: string; email: string }[] };

/** Owner only: the companies that keep separate books, the branches whose activity goes to each, and who may open them. */
export function FinCompaniesPage() {
  useFinHeader("Companies", "Each company keeps its own separate books");
  const { profile } = useAuth();
  const owner = !!profile?.hasGlobalAccess;
  const [books, setBooks] = useState<FinBook[] | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    finGet<FinBook[]>("/books").then((r) => setBooks(r.data)).catch((e) => setError(errMsg(e)));
    if (owner) finGet<Options>("/books/options").then((r) => setOptions(r.data)).catch((e) => setError(errMsg(e)));
  }, [owner]);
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

  const branchOwner = (branchId: string) => books?.find((b) => b.branchIds.includes(branchId));

  return (
    <FinGuard permission="fin.settings.view">
      <div className="mx-auto max-w-3xl space-y-4">
        <ErrorNote message={error} />
        {!owner && <div className="app-card p-5 text-sm text-ink/70">Only the owner can set up companies and decide who may open them.</div>}
        {!books && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {owner && books?.map((b) => (
          <section key={b.id} className="app-card space-y-4 p-5">
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const value = String(new FormData(e.currentTarget).get("name") ?? "").trim();
                void run(() => finSend("PUT", `/books/${b.id}`, { name: value }));
              }}
            >
              <label className="grid min-w-0 flex-1 gap-1 text-xs text-ink/55">
                Company name{b.isDefault ? " (holds the records made before companies were separated)" : ""}
                <input name="name" className="app-control" defaultValue={b.name} minLength={2} required />
              </label>
              <button className="app-button-secondary" disabled={busy}>Rename</button>
            </form>
            <fieldset>
              <legend className="text-sm font-bold text-ink">Branches whose activity goes to these books</legend>
              <div className="mt-2 flex flex-wrap gap-4">
                {options?.branches.map((br) => {
                  const mine = b.branchIds.includes(br.id);
                  const other = branchOwner(br.id);
                  return (
                    <label key={br.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={mine} disabled={busy} onChange={() => run(() => finSend("PUT", `/books/${b.id}`, { branchIds: mine ? b.branchIds.filter((x) => x !== br.id) : [...b.branchIds, br.id] }))} />
                      {br.name}
                      {other && !mine && <span className="text-xs text-ink/45">(now with {other.name})</span>}
                    </label>
                  );
                })}
              </div>
              {b.isDefault && <p className="mt-2 text-xs text-ink/50">Any branch not ticked anywhere also goes to these books.</p>}
            </fieldset>
            {(
              <fieldset>
                <legend className="text-sm font-bold text-ink">Staff who may open these books</legend>
                <p className="text-xs text-ink/50">Owners can always open every company. Staff also need their finance permissions.{b.isDefault ? " While nobody is ticked here, every finance user can open these books." : ""}</p>
                <div className="mt-2 grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">
                  {options?.users.map((u) => {
                    const has = b.userIds.includes(u.id);
                    return (
                      <label key={u.id} className="flex items-center gap-2 text-sm" title={u.email}>
                        <input type="checkbox" checked={has} disabled={busy} onChange={() => run(() => finSend("PUT", `/books/${b.id}`, { userIds: has ? b.userIds.filter((x) => x !== u.id) : [...b.userIds, u.id] }))} />
                        {u.fullName}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}
          </section>
        ))}
        {owner && books && (
          <form
            className="app-card flex flex-wrap items-end gap-2 p-5"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await finSend("POST", "/books", { name: name.trim() });
                setName("");
                window.location.reload();
              });
            }}
          >
            <label className="grid min-w-0 flex-1 gap-1 text-xs text-ink/55">
              Add another company
              <input className="app-control" value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Jokas" minLength={2} required />
            </label>
            <button className="app-button-primary" disabled={busy || name.trim().length < 2}>Add company</button>
          </form>
        )}
      </div>
    </FinGuard>
  );
}

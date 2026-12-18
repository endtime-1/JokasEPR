"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { FileImage, FileText, Search } from "lucide-react";
import { apiFetchResponse } from "../../lib/api";
import { Spinner } from "../ui";
import { amount, errMsg, finGet } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type Row = { id: string; fileName: string; mimeType: string; size: number; addedAt: string; addedBy: string | null; type: string; title: string; party: string | null; amount: string | null; href: string | null };
type Data = { page: number; pages: number; total: number; totalBytes: number; counts: Record<string, number>; rows: Row[] };

const KINDS: { key: string; label: string }[] = [
  { key: "", label: "All" },
  { key: "BILL", label: "Bills" },
  { key: "EXPENSE", label: "Expenses" },
  { key: "DEBIT_NOTE", label: "Debit notes" },
  { key: "CLAIM", label: "Staff claims" }
];

const size = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });

/** Every scan and photo kept with a bill, expense, debit note or staff claim, in one list you can search. */
export function FinDocumentsPage() {
  useFinHeader("Documents", "Every scan and photo attached to bills, expenses, debit notes and staff claims");
  const [type, setType] = useState("");
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Typing waits a moment before it searches, and a new search starts from the first page.
  useEffect(() => {
    const t = setTimeout(() => { setSearch(text.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [text]);

  useEffect(() => {
    setLoading(true); setError("");
    const q = new URLSearchParams({ page: String(page) });
    if (type) q.set("type", type);
    if (search) q.set("search", search);
    finGet<Data>(`/purchases/attachments?${q.toString()}`)
      .then((r) => setData(r.data))
      .catch((e) => setError(errMsg(e, "Could not load the documents.")))
      .finally(() => setLoading(false));
  }, [type, search, page]);

  async function open(r: Row) {
    setError("");
    try {
      const res = await apiFetchResponse(`/fin/purchases/attachments/file/${r.id}`);
      const url = URL.createObjectURL(await res.blob());
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(errMsg(e, "Could not open the file."));
    }
  }

  const everything = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;

  return (
    <FinGuard permission="fin.purchases.view">
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative min-w-64 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <input className="app-control w-full pl-9" placeholder="Search a file name, supplier, payee, claimant or document number" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search documents" />
          </label>
          {loading && <Spinner />}
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Kind of document">
          {KINDS.map((k) => {
            const n = k.key ? data?.counts[k.key] ?? 0 : everything;
            return (
              <button key={k.key || "all"} role="tab" aria-selected={type === k.key} onClick={() => { setType(k.key); setPage(1); }} className={type === k.key ? "app-button-primary" : "app-button-secondary"}>
                {k.label}{data ? <span className="ml-1.5 text-xs opacity-70">{n}</span> : null}
              </button>
            );
          })}
        </div>

        {error && <ErrorNote message={error} />}

        <section className="app-card overflow-x-auto p-5">
          {data && <p className="mb-3 text-sm text-muted">{data.total} file{data.total === 1 ? "" : "s"} · {size(data.totalBytes)}{search || type ? " match" : ""}</p>}
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b border-line text-xs uppercase text-muted"><th className="py-2 pr-3">File</th><th className="pr-3">Attached to</th><th className="pr-3 text-right">Amount</th><th className="pr-3">Added</th><th className="text-right">Size</th></tr></thead>
            <tbody>
              {data && data.rows.length === 0 && <tr><td colSpan={5} className="py-6 text-muted">{search || type ? "No file matches. Try a different word or kind." : "Nothing is attached yet. Attach a scan or photo from a bill, an expense or a staff claim."}</td></tr>}
              {(data?.rows ?? []).map((r) => (
                <tr key={r.id} className="border-b border-line/60 align-top">
                  <td className="py-2.5 pr-3">
                    <button type="button" onClick={() => void open(r)} className="flex items-center gap-2 text-left font-semibold text-ink hover:text-brandDark">
                      {r.mimeType.startsWith("image/") ? <FileImage className="h-4 w-4 shrink-0 text-muted" aria-hidden /> : <FileText className="h-4 w-4 shrink-0 text-muted" aria-hidden />}
                      <span className="break-all">{r.fileName}</span>
                    </button>
                  </td>
                  <td className="pr-3">
                    {r.href ? <Link href={r.href} className="font-semibold text-brand underline">{r.title}</Link> : <span className="text-muted">{r.title}</span>}
                    {r.party && <span className="block text-xs text-muted">{r.party}</span>}
                  </td>
                  <td className="pr-3 text-right tabular-nums">{r.amount ? amount(Number(r.amount)) : ""}</td>
                  <td className="whitespace-nowrap pr-3 text-muted">{day(r.addedAt)}{r.addedBy && <span className="block text-xs">{r.addedBy}</span>}</td>
                  <td className="whitespace-nowrap text-right tabular-nums text-muted">{size(r.size)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.pages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              <button className="app-button-secondary" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <span className="text-muted">Page {data.page} of {data.pages}</span>
              <button className="app-button-secondary" disabled={page >= data.pages || loading} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          )}
        </section>
      </div>
    </FinGuard>
  );
}

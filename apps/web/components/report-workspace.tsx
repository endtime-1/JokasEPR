"use client";

// A person's own working copy of a report: edit it like a spreadsheet, save it,
// and download it. Nothing done here changes any record.
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, Save, Trash2, Upload } from "lucide-react";
import { ApiEnvelope, apiFetch, apiFetchResponse } from "../lib/api";
import { Book, WorkbookData, bookToWorkbook, cellCount, pack, unpack, workbookToExport } from "../lib/workbook";
import type { EditorHandle } from "./workbook-editor";
import { useConfirm } from "./ui";

const Loading = () => <p className="p-4 text-sm font-semibold text-ink/50">Opening the spreadsheet…</p>;
// next/dynamic does not pass a ref through, so it travels as an ordinary prop.
const Editor = dynamic(
  () => import("./workbook-editor").then((m) => {
    const Inner = m.default;
    return function Wrapped({ handle, ...props }: { handle: React.Ref<EditorHandle>; initial: WorkbookData; openSheet?: number; onReady?: () => void }) {
      return <Inner ref={handle} {...props} />;
    };
  }),
  { ssr: false, loading: Loading },
);

type Saved = { id: string; name: string; module: string; updatedAt: string };
type Opened = { initial: WorkbookData; module: string; openSheet: number; notice: string };

// Above this the browser becomes slow, so only the sheet being looked at is opened.
const MAX_CELLS = 80_000;

function List() {
  const confirm = useConfirm();
  const [rows, setRows] = useState<Saved[] | null>(null);
  const [error, setError] = useState("");

  const [uploading, setUploading] = useState(false);

  async function upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setError("");
    if (file.size > 5 * 1024 * 1024) { setError("The file is larger than 5 MB. Split it into smaller files."); return; }
    setUploading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await apiFetch<ApiEnvelope<Saved>>("/report-workspaces/upload", { method: "POST", body });
      window.location.assign(`/reports/workspace?id=${res.data.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not upload the file.");
      setUploading(false);
    }
  }

  useEffect(() => {
    apiFetch<ApiEnvelope<Saved[]>>("/report-workspaces")
      .then((res) => setRows(res.data))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load your workspaces."));
  }, []);

  async function remove(row: Saved) {
    if (!(await confirm({ message: `Delete the workspace "${row.name}"?`, confirmLabel: "Delete", variant: "danger" }))) return;
    try {
      await apiFetch(`/report-workspaces/${row.id}`, { method: "DELETE" });
      setRows((all) => all?.filter((r) => r.id !== row.id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete it.");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-extrabold text-ink">My workspaces</h1>
        <div className="flex items-center gap-3">
          <Link href="/reports/books" className="text-xs font-semibold text-brand hover:underline">Open a report</Link>
          <label className={`flex cursor-pointer items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-white focus-within:ring-2 focus-within:ring-brand/40 ${uploading ? "opacity-50" : ""}`}>
            <Upload aria-hidden className="h-3.5 w-3.5" />{uploading ? "Uploading…" : "Upload Excel"}
            <input type="file" accept=".xlsx,.csv" className="sr-only" disabled={uploading} onChange={(e) => upload(e.target)} />
          </label>
        </div>
      </div>
      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{error}</p>}
      {!rows && !error && <p className="text-sm text-ink/50">Loading…</p>}
      {rows?.length === 0 && <p className="app-card p-6 text-sm text-ink/60">Nothing saved yet. Upload an Excel or CSV file, or open a report and press “Open in workspace”.</p>}
      {Boolean(rows?.length) && (
        <ul className="app-card divide-y divide-line">
          {rows!.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <a href={`/reports/workspace?id=${row.id}`} className="min-w-0">
                <span className="block truncate text-sm font-bold text-ink hover:text-brand">{row.name}</span>
                <span className="text-xs text-ink/45">Saved {new Date(row.updatedAt).toLocaleString("en-GH")}</span>
              </a>
              <button type="button" aria-label={`Delete ${row.name}`} onClick={() => remove(row)} className="rounded-lg p-2 text-ink/40 hover:bg-red-50 hover:text-red-700"><Trash2 aria-hidden className="h-4 w-4" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type SheetProps = Opened & { id: string; initialName: string };

export function WorkspaceSheet({ initial, module, openSheet, notice, id: openedId, initialName }: SheetProps) {
  const editor = useRef<EditorHandle>(null);
  const [id, setId] = useState(openedId);
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState<"" | "save" | "download">("");
  const [message, setMessage] = useState(notice);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  // What was last saved, to warn before leaving with changes.
  const saved = useRef("");
  const savedName = useRef(initialName);

  const snapshot = () => JSON.stringify(editor.current!.read());
  const onReady = useCallback(() => { saved.current = JSON.stringify(editor.current?.read() ?? null); setReady(true); }, []);
  const changed = () => ready && (!id || name !== savedName.current || snapshot() !== saved.current);
  const changedRef = useRef(changed);
  changedRef.current = changed;

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (changedRef.current()) { event.preventDefault(); event.returnValue = ""; } };
    // Moving to another page inside the app does not unload it, so every link is checked too.
    // On the window and before React, so a refused click never reaches the router.
    const leave = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!link || link.getAttribute("target") === "_blank" || !changedRef.current()) return;
      if (window.confirm("You have changes that are not saved. Leave anyway?")) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("click", leave, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("click", leave, true);
    };
  }, []);

  async function save() {
    setBusy("save");
    setError("");
    try {
      const now = snapshot();
      const body = { name: name.trim() || initialName, data: await pack(JSON.parse(now)) };
      if (id) await apiFetch(`/report-workspaces/${id}`, { method: "PUT", body: JSON.stringify(body) });
      else {
        const res = await apiFetch<ApiEnvelope<Saved>>("/report-workspaces", { method: "POST", body: JSON.stringify({ ...body, module }) });
        setId(res.data.id);
        window.history.replaceState(null, "", `/reports/workspace?id=${res.data.id}`);
      }
      saved.current = now;
      savedName.current = name;
      setMessage(`Saved at ${new Date().toLocaleTimeString("en-GH")}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy("");
    }
  }

  async function download() {
    setBusy("download");
    setError("");
    try {
      const data = await pack(workbookToExport(editor.current!.read(), (s, r, c) => editor.current!.formulaAt(s, r, c)));
      const response = await apiFetchResponse("/report-workspaces/export.xlsx", { method: "POST", body: JSON.stringify({ name: name.trim() || initialName, data }), headers: { "content-type": "application/json" } });
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${(name.trim() || initialName).replace(/[^A-Za-z0-9._ -]/g, "_")}.xlsx`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not download the Excel file.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="flex h-[calc(100vh-9rem)] min-h-[28rem] flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/reports/books" className="flex items-center gap-1 text-xs font-semibold text-ink/60 hover:text-brand"><ArrowLeft aria-hidden className="h-3.5 w-3.5" />Reports</Link>
        <input aria-label="Workspace name" maxLength={160} value={name} onChange={(e) => setName(e.target.value)} className="app-control min-w-[12rem] flex-1 text-sm font-bold text-ink" />
        <a href="/reports/workspace" className="text-xs font-semibold text-ink/60 hover:text-brand">My workspaces</a>
        <button type="button" onClick={download} disabled={!ready || Boolean(busy)} className="flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink/70 disabled:opacity-50">
          <Download aria-hidden className="h-3.5 w-3.5" />{busy === "download" ? "Preparing…" : "Download Excel"}
        </button>
        <button type="button" onClick={save} disabled={!ready || Boolean(busy)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">
          <Save aria-hidden className="h-3.5 w-3.5" />{busy === "save" ? "Saving…" : "Save"}
        </button>
      </div>
      <p className="text-xs text-ink/50">A working copy: changes here do not change any record. {message}</p>
      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{error}</p>}
      <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-line bg-white">
        <Editor handle={editor} initial={initial} openSheet={openSheet} onReady={onReady} />
      </div>
    </div>
  );
}

export function ReportWorkspacePage() {
  const [view, setView] = useState<"loading" | "list" | "sheet">("loading");
  const [sheet, setSheet] = useState<SheetProps | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    const moduleKey = params.get("module");
    if (!id && !moduleKey) { setView("list"); return; }

    const open = async (): Promise<SheetProps> => {
      if (id) {
        const res = await apiFetch<ApiEnvelope<{ id: string; name: string; module: string; data: string }>>(`/report-workspaces/${id}`);
        return { id, initialName: res.data.name, module: res.data.module, initial: await unpack<WorkbookData>(res.data.data), openSheet: 0, notice: "" };
      }
      const wanted = params.get("sheet");
      params.delete("module");
      params.delete("sheet");
      const res = await apiFetch<ApiEnvelope<Book>>(`/report-books/${moduleKey}?${params}`);
      const book = res.data;
      const at = Math.max(0, book.sheets.findIndex((s) => s.key === wanted));
      const tooBig = cellCount(book.sheets) > MAX_CELLS;
      const sheets = tooBig ? [book.sheets[at]] : book.sheets;
      if (cellCount(sheets) > MAX_CELLS) throw new Error("This sheet is too large for the workspace. Choose fewer days, or use Download Excel on the report.");
      return {
        id: "", module: moduleKey!, initialName: `${book.title} ${book.period.from} to ${book.period.to}`,
        initial: bookToWorkbook(book, sheets), openSheet: tooBig ? 0 : at,
        notice: tooBig ? "The whole report is too large, so only the sheet you were on was opened." : "Not saved yet.",
      };
    };

    open()
      .then((opened) => { if (!cancelled) { setSheet(opened); setView("sheet"); } })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Could not open it."); });
    return () => { cancelled = true; };
  }, []);

  if (error) return <div className="space-y-3"><p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{error}</p><Link href="/reports/books" className="text-sm font-semibold text-brand hover:underline">Back to Reports</Link></div>;
  if (view === "list") return <List />;
  if (view === "sheet" && sheet) return <WorkspaceSheet {...sheet} />;
  return <Loading />;
}

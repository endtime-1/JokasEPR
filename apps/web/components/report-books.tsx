"use client";

// Reports that behave like a spreadsheet: pick a module and dates, then move
// between the sheets at the bottom. The Excel download holds the same figures.
import { useEffect, useMemo, useState } from "react";
import { Download, RefreshCw, Search, Table2 } from "lucide-react";
import { ApiEnvelope, apiFetch, downloadReport } from "../lib/api";

type Column = { label: string; format: "text" | "int" | "num" | "money" | "pct"; total?: boolean };
type Cell = string | number | null;
type Table = { title?: string; note?: string; columns: Column[]; rows: Cell[][] };
type Finding = { level: "OK" | "WATCH" | "INFO"; title: string; detail: string };
type Sheet = { key: string; name: string; title: string; findings?: Finding[]; tables: Table[] };
type Book = { module: string; title: string; period: { from: string; to: string }; scope: string; generatedAt: string; sheets: Sheet[] };
type Item = { id: string; name: string; code?: string; branchId?: string; farmId?: string };
type Options = { branches?: Item[]; farms?: Item[]; productionSites?: Item[] };
type Module = { key: string; title: string; filters: Array<"branch" | "farm" | "site">; subject: string | null };
type Sort = { column: number; down: boolean };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));
const PRESETS: Array<[string, () => [string, string]]> = [
  ["Today", () => [daysAgo(0), daysAgo(0)]],
  ["7 days", () => [daysAgo(6), daysAgo(0)]],
  ["30 days", () => [daysAgo(29), daysAgo(0)]],
  ["This month", () => [`${daysAgo(0).slice(0, 8)}01`, daysAgo(0)]],
  ["This year", () => [`${daysAgo(0).slice(0, 4)}-01-01`, daysAgo(0)]],
];

const letter = (n: number): string => (n >= 26 ? letter(Math.floor(n / 26) - 1) : "") + String.fromCharCode(65 + (n % 26));
const show = (value: Cell, format: Column["format"]) => {
  if (value === null || value === "") return "";
  if (typeof value !== "number") return value;
  const places = format === "money" ? 2 : format === "int" ? 0 : undefined;
  const text = new Intl.NumberFormat("en-GH", { minimumFractionDigits: places, maximumFractionDigits: places ?? 2 }).format(value);
  return format === "pct" ? `${text}%` : text;
};
const SHOWN = 500;

// The download repeats this search and sort on the server, so keep the two the same.
function Grid({ table, search, sort, onSort }: { table: Table; search: string; sort?: Sort; onSort: (next: Sort) => void }) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const wanted = search.trim().toLowerCase();
    const found = wanted ? table.rows.filter((r) => r.some((v) => String(v ?? "").toLowerCase().includes(wanted))) : table.rows;
    if (!sort) return found;
    return [...found].sort((a, b) => {
      const x = a[sort.column], y = b[sort.column];
      const order = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""));
      return sort.down ? -order : order;
    });
  }, [table, search, sort]);
  const totals = table.columns.map((c, i) => (c.total ? Math.round(rows.reduce((s, r) => s + (typeof r[i] === "number" ? (r[i] as number) : 0), 0) * 100) / 100 : null));
  const right = (c: Column) => (c.format === "text" ? "text-left" : "text-right tabular-nums");
  const edge = "border border-line px-2 py-1";

  return (
    <div className="space-y-1">
      {table.title && <h3 className="text-sm font-bold text-ink">{table.title}</h3>}
      {table.note && <p className="text-xs italic text-ink/50">{table.note}</p>}
      <div className="max-h-[60vh] overflow-auto rounded-lg border border-line">
        <table className="w-full border-collapse text-xs">
          <thead className="sticky top-0 z-10">
            <tr className="bg-field text-[10px] font-bold text-ink/40">
              <th className={`${edge} w-10`} />
              {table.columns.map((c, i) => <th key={i} className={`${edge} text-center`}>{letter(i)}</th>)}
            </tr>
            <tr className="bg-field">
              <th className={`${edge} text-[10px] text-ink/40`} />
              {table.columns.map((c, i) => (
                <th key={i} className={`${edge} whitespace-nowrap font-bold text-ink ${right(c)}`}>
                  <button type="button" className="font-bold hover:text-brand" onClick={() => onSort({ column: i, down: sort?.column === i ? !sort.down : false })}>
                    {c.label || " "}{sort?.column === i ? (sort.down ? " ↓" : " ↑") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="bg-white">
            {(all ? rows : rows.slice(0, SHOWN)).map((row, r) => (
              <tr key={r} className="hover:bg-emerald-50">
                <td className={`${edge} bg-field text-center text-[10px] text-ink/40`}>{r + 1}</td>
                {row.map((value, i) => <td key={i} className={`${edge} ${right(table.columns[i])}`}>{show(value, table.columns[i].format)}</td>)}
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={table.columns.length + 1} className={`${edge} py-4 text-center text-ink/50`}>{search ? "No row matches your search." : "Nothing recorded in these dates."}</td></tr>}
          </tbody>
          {rows.length > 0 && totals.some((t) => t !== null) && (
            <tfoot className="sticky bottom-0">
              <tr className="bg-emerald-50 font-extrabold text-ink">
                <td className={`${edge} text-center`}>Σ</td>
                {totals.map((t, i) => <td key={i} className={`${edge} ${right(table.columns[i])}`}>{t === null ? (i === 0 ? "Total" : "") : show(t, table.columns[i].format)}</td>)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {rows.length > SHOWN && !all && <button type="button" className="text-xs font-bold text-brand hover:underline" onClick={() => setAll(true)}>Show all {rows.length} rows</button>}
    </div>
  );
}

const TONE = { OK: "bg-emerald-100 text-emerald-800", WATCH: "bg-amber-100 text-amber-900", INFO: "bg-field text-ink/60" };

export function ReportBooksPage() {
  const [modules, setModules] = useState<Module[]>([]);
  const [options, setOptions] = useState<Options>({});
  const [module, setModule] = useState("");
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(daysAgo(0));
  const [pick, setPick] = useState({ branchId: "", farmId: "", productionSiteId: "" });
  // One batch, customer, person… to report on; for finance, whose books.
  const [recordId, setRecordId] = useState("");
  const [records, setRecords] = useState<Array<{ id: string; label: string }>>([]);
  const [sorts, setSorts] = useState<Record<number, Sort>>({});
  const [book, setBook] = useState<Book | null>(null);
  const [tab, setTab] = useState("summary");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<"" | "sheet" | "all">("");
  const [again, setAgain] = useState(0);

  useEffect(() => {
    apiFetch<ApiEnvelope<Module[]>>("/report-books")
      .then((res) => {
        setModules(res.data);
        const asked = new URLSearchParams(window.location.search).get("module");
        setModule(res.data.find((m) => m.key === asked)?.key ?? res.data[0]?.key ?? "");
        if (!res.data.length) setLoading(false);
      })
      .catch((e) => { setError(e instanceof Error ? e.message : "Could not load the reports."); setLoading(false); });
    apiFetch<ApiEnvelope<Options>>("/dashboard/options").then((res) => setOptions(res.data)).catch(() => setOptions({}));
  }, []);

  const current = modules.find((m) => m.key === module);
  const finance = module === "finance";
  const uses = (filter: Module["filters"][number]) => Boolean(current?.filters.includes(filter));

  // The branch, farm and site that this module understands.
  const place = useMemo(() => {
    const q = new URLSearchParams();
    const filters = modules.find((m) => m.key === module)?.filters ?? [];
    if (filters.includes("branch") && pick.branchId) q.set("branchId", pick.branchId);
    if (filters.includes("farm") && pick.farmId) q.set("farmId", pick.farmId);
    if (filters.includes("site") && pick.productionSiteId) q.set("productionSiteId", pick.productionSiteId);
    return q.toString();
  }, [modules, module, pick]);

  const query = useMemo(() => {
    const q = new URLSearchParams(place);
    q.set("from", from);
    q.set("to", to);
    if (recordId) q.set(module === "finance" ? "bookId" : "recordId", recordId);
    return q.toString();
  }, [place, from, to, recordId, module]);

  useEffect(() => {
    setRecords([]);
    if (!current || (!current.subject && current.key !== "finance")) return;
    let cancelled = false;
    apiFetch<ApiEnvelope<Array<{ id: string; label: string }>>>(`/report-books/${current.key}/records?${place}`)
      .then((res) => { if (!cancelled) setRecords(res.data); })
      .catch(() => { if (!cancelled) setRecords([]); });
    return () => { cancelled = true; };
  }, [current, place, again]);

  // A new report or another sheet starts unsorted.
  useEffect(() => setSorts({}), [module, query, tab]);

  useEffect(() => {
    if (!module) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    apiFetch<ApiEnvelope<Book>>(`/report-books/${module}?${query}`)
      .then((res) => { if (!cancelled) setBook(res.data); })
      .catch((e) => { if (!cancelled) { setBook(null); setError(e instanceof Error ? e.message : "Could not build the report."); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [module, query, again]);

  const sheet = book?.sheets.find((s) => s.key === tab) ?? book?.sheets[0];
  const inBranch = (items: Item[] = []) => (pick.branchId ? items.filter((i) => i.branchId === pick.branchId) : items);

  const select = (label: string, key: keyof typeof pick, items: Item[], clear: Partial<typeof pick> = {}) => (
    <label className="grid gap-1 text-[10px] font-bold uppercase tracking-wider text-ink/45">{label}
      <select className="app-control text-sm font-medium normal-case text-ink" value={pick[key]} onChange={(e) => setPick((p) => ({ ...p, ...clear, [key]: e.target.value }))}>
        <option value="">All</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.code ? `${i.code} – ${i.name}` : i.name}</option>)}
      </select>
    </label>
  );

  /** "sheet" is only what is on screen: this sheet, searched and sorted. "all" is every sheet in full. */
  async function save(what: "sheet" | "all") {
    if (!book || !sheet) return;
    setSaving(what);
    setError("");
    const q = new URLSearchParams(query);
    if (what === "sheet") {
      q.set("sheet", sheet.key);
      if (search.trim()) q.set("search", search.trim());
      const sort = Object.entries(sorts).map(([table, s]) => `${table}:${s.column}:${s.down ? "down" : "up"}`).join(",");
      if (sort) q.set("sort", sort);
    }
    const part = what === "sheet" ? sheet.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") : "report";
    try {
      await downloadReport(`/report-books/${module}/export.xlsx?${q}`, `${module}-${part}-${book.period.from}-to-${book.period.to}.xlsx`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not download the Excel file.");
    } finally {
      setSaving("");
    }
  }

  // The dates do not narrow one record's report: it covers its whole life.
  const wholeLife = Boolean(recordId) && !finance;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-extrabold text-ink">Reports</h1>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/reports/workspace" className="text-xs font-semibold text-ink/50 hover:text-brand">My workspaces</a>
          {book && sheet && !loading && (
            <a href={`/reports/workspace?module=${module}&${query}&sheet=${encodeURIComponent(sheet.key)}`} className="flex items-center gap-1.5 rounded-lg border border-brand/40 bg-brand/5 px-3 py-1.5 text-xs font-bold text-brand">
              <Table2 aria-hidden className="h-3.5 w-3.5" />Open in workspace
            </a>
          )}
          <button type="button" onClick={() => setAgain((n) => n + 1)} className="flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink/70">
            <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />Refresh
          </button>
          <button type="button" onClick={() => save("all")} disabled={!book || loading || Boolean(saving)} className="rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink/70 disabled:opacity-50">
            {saving === "all" ? "Preparing…" : "Download all sheets"}
          </button>
          <button type="button" onClick={() => save("sheet")} disabled={!book || loading || Boolean(saving)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">
            <Download aria-hidden className="h-3.5 w-3.5" />{saving === "sheet" ? "Preparing…" : search.trim() ? "Download filtered rows" : "Download this sheet"}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {modules.map((m) => (
          <button key={m.key} type="button" onClick={() => { setModule(m.key); setRecordId(""); setTab("summary"); setSearch(""); }}
            className={`rounded-full px-4 py-1.5 text-sm font-bold ${module === m.key ? "bg-brand text-white" : "bg-field text-ink/60 hover:bg-line"}`}>
            {m.title}
          </button>
        ))}
      </div>

      <div className="app-card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          {uses("branch") && select("Branch", "branchId", options.branches ?? [], { farmId: "", productionSiteId: "" })}
          {uses("farm") && select("Farm", "farmId", inBranch(options.farms))}
          {uses("site") && select("Production site", "productionSiteId", inBranch(options.productionSites))}
          {(current?.subject || (finance && records.length > 1)) && (
            <label className="grid gap-1 text-[10px] font-bold uppercase tracking-wider text-ink/45">{finance ? "Company books" : current?.subject}
              <select className="app-control max-w-[16rem] text-sm font-medium normal-case text-ink" value={recordId} onChange={(e) => { setRecordId(e.target.value); setTab("summary"); setSearch(""); }}>
                <option value="">{finance ? "Main books" : "All"}</option>
                {records.filter((r) => !finance || r.id !== records[0]?.id).map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </label>
          )}
          <label className="grid gap-1 text-[10px] font-bold uppercase tracking-wider text-ink/45">From
            <input type="date" className="app-control text-sm text-ink disabled:opacity-40" disabled={wholeLife} value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          </label>
          <label className="grid gap-1 text-[10px] font-bold uppercase tracking-wider text-ink/45">To
            <input type="date" className="app-control text-sm text-ink disabled:opacity-40" disabled={wholeLife} value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
          </label>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map(([label, range]) => (
            <button key={label} type="button" disabled={wholeLife} onClick={() => { const [a, b] = range(); setFrom(a); setTo(b); }} className="rounded-full bg-field px-3 py-1 text-xs font-semibold text-ink/60 hover:bg-line disabled:opacity-40">{label}</button>
          ))}
        </div>
        {wholeLife && <p className="text-xs text-ink/50">This report covers the whole life of the {current?.subject?.toLowerCase()} you chose, so the dates do not apply.</p>}
      </div>

      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{error}</p>}
      {loading && <p className="text-sm font-semibold text-ink/50">Building the report…</p>}

      {!loading && book && sheet && (
        <div className="app-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div>
              <h2 className="text-base font-extrabold text-ink">{sheet.title}</h2>
              <p className="text-xs text-ink/50">{book.period.from} to {book.period.to} · {book.scope}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
            {book.sheets.length > 6 && (
              <select aria-label="Go to sheet" className="app-control text-xs font-semibold text-ink" value={sheet.key} onChange={(e) => { setTab(e.target.value); setSearch(""); }}>
                {book.sheets.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
              </select>
            )}
            <label className="flex items-center gap-2 rounded-lg border border-line bg-white px-2 py-1">
              <Search aria-hidden className="h-3.5 w-3.5 text-ink/40" />
              <input aria-label="Search this sheet" placeholder="Search this sheet" maxLength={100} className="w-44 bg-transparent text-xs outline-none" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            </div>
          </div>

          <div className="space-y-5 p-4">
            {sheet.findings && (
              <div className="space-y-1.5">
                <h3 className="text-sm font-bold text-ink">What to look at</h3>
                {sheet.findings.map((f, i) => (
                  <div key={i} className="flex gap-3 rounded-lg border border-line bg-white px-3 py-2">
                    <span className={`h-fit shrink-0 rounded px-2 py-0.5 text-[10px] font-extrabold ${TONE[f.level]}`}>{f.level}</span>
                    <p className="text-sm text-ink/70"><strong className="text-ink">{f.title}.</strong> {f.detail}</p>
                  </div>
                ))}
              </div>
            )}
            {sheet.tables.map((table, i) => <Grid key={`${book.generatedAt}-${sheet.key}-${i}`} table={table} search={search} sort={sorts[i]} onSort={(next) => setSorts((all) => ({ ...all, [i]: next }))} />)}
          </div>

          <div role="tablist" className="flex overflow-x-auto border-t border-line bg-field">
            {book.sheets.map((s) => (
              <button key={s.key} role="tab" aria-selected={s.key === sheet.key} type="button" onClick={() => { setTab(s.key); setSearch(""); }}
                className={`whitespace-nowrap border-r border-line px-4 py-2 text-xs font-bold ${s.key === sheet.key ? "bg-white text-brand" : "text-ink/55 hover:bg-white/60"}`}>
                {s.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

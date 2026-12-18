"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CircleAlert, CircleCheck, Download, Printer } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { Badge, Spinner } from "../ui";
import { amount, amountOrBlank, errMsg, finGet, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

const yearStart = () => `${today().slice(0, 4)}-01-01`;

/** Loads a report whenever its query changes, and keeps the last good result on screen while the next one loads. */
function useReport<T>(path: string, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setLoading(true);
    finGet<T>(path)
      .then((r) => {
        if (alive) {
          setData(r.data);
          setError("");
        }
      })
      .catch((e) => alive && setError(errMsg(e, "Could not load the report.")))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [path, enabled]);
  return { data, error, loading };
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="grid gap-1 text-xs text-ink/55">
      {label}
      <input type="date" className="app-control" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Toolbar({ children, onCsv }: { children: React.ReactNode; onCsv?: () => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3 print:hidden">
      {children}
      <div className="flex-1" />
      {onCsv && (
        <button className="app-button-secondary" onClick={onCsv}>
          <Download className="h-4 w-4" aria-hidden /> Export CSV
        </button>
      )}
      <button className="app-button-secondary" onClick={() => window.print()}>
        <Printer className="h-4 w-4" aria-hidden /> Print
      </button>
    </div>
  );
}

function Sheet({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="app-card overflow-x-auto">
      <div className="border-b border-line px-5 py-4">
        <p className="text-base font-bold text-ink">{title}</p>
        <p className="text-xs text-ink/55">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

const th = "px-4 py-3 text-xs uppercase tracking-wide text-ink/50";
const num = "px-4 py-2 text-right tabular-nums";

function Heading({ label, cols }: { label: string; cols: number }) {
  return (
    <tr className="bg-field/40">
      <td colSpan={cols} className="px-4 py-1.5 text-xs font-bold uppercase tracking-wide text-ink/55">
        {label}
      </td>
    </tr>
  );
}

function TotalRow({ label, values, strong }: { label: string; values: (number | null)[]; strong?: boolean }) {
  return (
    <tr className={`border-t border-line ${strong ? "border-t-2 bg-field/50 font-bold" : "font-semibold"}`}>
      <td className="px-4 py-2.5" colSpan={2}>
        {label}
      </td>
      {values.map((v, i) => (
        <td key={i} className={num}>
          {v === null ? "" : amount(v)}
        </td>
      ))}
    </tr>
  );
}

// ─── Hub ──────────────────────────────────────────────────────────────────────────────

const REPORTS = [
  { href: "/fin/reports/profit-loss", title: "Profit and loss", text: "Revenue, costs and what was left over, for any period." },
  { href: "/fin/reports/balance-sheet", title: "Balance sheet", text: "What the company owns, owes and is worth on a date." },
  { href: "/fin/reports/cash-flow", title: "Cash flow", text: "Where cash came from and where it went." },
  { href: "/fin/reports/aged-receivables", title: "Aged receivables", text: "Who owes you, and how late it is." },
  { href: "/fin/purchases/payables", title: "Aged payables", text: "Whom you owe, and how late it is." },
  { href: "/fin/reports/budgets", title: "Budgets", text: "What you planned against what actually happened." },
  { href: "/fin/reports/combined", title: "Combined report", text: "All your companies side by side and added up." },
  { href: "/fin/reports/product-profit", title: "Product profitability", text: "What each product sold for against what it cost to make." },
  { href: "/fin/reports/flock-costs", title: "Flock costs", text: "What each flock has cost, per bird and per crate." },
  { href: "/fin/reports/tax", title: "VAT and levies", text: "Tax charged, tax claimed back and what is payable." },
  { href: "/fin/reports/cost-centres", title: "Profit by cost centre", text: "Income, costs and profit for each farm, flock or department." },
  { href: "/fin/reports/withholding", title: "Withholding tax", text: "Tax customers held back from you and tax you held back from suppliers." },
  { href: "/fin/accounting/trial-balance", title: "Trial balance", text: "Every account's balance, to check the books agree." },
  { href: "/fin/reports/general-ledger", title: "General ledger", text: "Every line posted in a period, to export or hand to an auditor." }
];

/** The reports, grouped by the question they answer. Every report in REPORTS appears in exactly one group. */
const REPORT_GROUPS: { title: string; hrefs: string[] }[] = [
  { title: "Financial statements", hrefs: ["/fin/reports/profit-loss", "/fin/reports/balance-sheet", "/fin/reports/cash-flow", "/fin/accounting/trial-balance", "/fin/reports/general-ledger"] },
  { title: "Money owed", hrefs: ["/fin/reports/aged-receivables", "/fin/purchases/payables"] },
  { title: "Tax", hrefs: ["/fin/reports/tax", "/fin/reports/withholding"] },
  { title: "Your business", hrefs: ["/fin/reports/budgets", "/fin/reports/combined", "/fin/reports/product-profit", "/fin/reports/flock-costs", "/fin/reports/cost-centres"] }
];

export function FinReportsHubPage() {
  useFinHeader("Reports", "Statements built straight from the ledger");
  const listed = new Set(REPORT_GROUPS.flatMap((g) => g.hrefs));
  const rest = REPORTS.filter((r) => !listed.has(r.href));
  const groups = [...REPORT_GROUPS.map((g) => ({ title: g.title, reports: g.hrefs.map((h) => REPORTS.find((r) => r.href === h)).filter((r): r is (typeof REPORTS)[number] => !!r) })), ...(rest.length ? [{ title: "More", reports: rest }] : [])];
  return (
    <FinGuard permission="fin.reports.view">
      <div className="mx-auto max-w-5xl space-y-7">
        {groups.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h2 className="mb-3 text-sm font-bold text-ink">{g.title}</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {g.reports.map((r) => (
                <Link key={r.href} href={r.href} className="app-card block p-5 transition hover:border-brandDark/40 hover:bg-brandTint/40">
                  <p className="text-[15px] font-bold text-ink">{r.title}</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted">{r.text}</p>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </FinGuard>
  );
}

// ─── Profit and loss ───────────────────────────────────────────────────────────────────

type PL = {
  from: string;
  to: string;
  compare: { from: string; to: string } | null;
  sections: { code: string; label: string; type: string; total: number; compareTotal: number | null; rows: { accountId: string; code: string; name: string; amount: number; compare: number | null }[] }[];
  totals: { revenue: number; costOfSales: number; grossProfit: number; operatingExpenses: number; netProfit: number };
  compareTotals: { revenue: number; costOfSales: number; grossProfit: number; operatingExpenses: number; netProfit: number } | null;
};

export function FinProfitLossPage() {
  useFinHeader("Profit and loss", "What the business earned and spent in a period");
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(today());
  const [cmp, setCmp] = useState(false);
  const [cFrom, setCFrom] = useState("");
  const [cTo, setCTo] = useState("");
  const q = new URLSearchParams({ from, to });
  if (cmp && cFrom && cTo) {
    q.set("compareFrom", cFrom);
    q.set("compareTo", cTo);
  }
  const { data, error, loading } = useReport<PL>(`/reports/profit-loss?${q.toString()}`, !!from && !!to);
  const hasCmp = !!data?.compare;
  const cols = hasCmp ? 4 : 3;

  function csv() {
    if (!data) return;
    const rows = data.sections.flatMap((s) => s.rows.map((r) => ({ section: s.label, code: r.code, account: r.name, amount: r.amount, compare: r.compare ?? "" })));
    downloadRowsAsCsv(`profit-and-loss-${data.from}-to-${data.to}.csv`, [{ key: "section", label: "Section" }, { key: "code", label: "Code" }, { key: "account", label: "Account" }, { key: "amount", label: "Amount" }, ...(hasCmp ? [{ key: "compare", label: "Comparison" }] : [])], rows);
  }

  const revenue = data?.sections.filter((s) => s.type === "REVENUE") ?? [];
  const cost = data?.sections.filter((s) => s.type === "EXPENSE" && s.code.startsWith("5")) ?? [];
  const opex = data?.sections.filter((s) => s.type === "EXPENSE" && !s.code.startsWith("5")) ?? [];

  const block = (secs: PL["sections"]) =>
    secs.map((s) => (
      <FragmentRows key={s.code} cols={cols} label={s.label}>
        {s.rows.map((r) => (
          <tr key={r.accountId} className="border-t border-line/60">
            <td className="px-4 py-2 font-mono text-xs text-ink/55">{r.code}</td>
            <td className="px-4 py-2">
              <Link className="hover:text-brand hover:underline" href={`/fin/accounting/ledger/${r.accountId}?from=${data!.from}&to=${data!.to}`}>
                {r.name}
              </Link>
            </td>
            <td className={num}>{amountOrBlank(r.amount)}</td>
            {hasCmp && <td className={`${num} text-ink/60`}>{amountOrBlank(r.compare)}</td>}
          </tr>
        ))}
        <TotalRow label={`Total ${s.label.toLowerCase()}`} values={hasCmp ? [s.total, s.compareTotal] : [s.total]} />
      </FragmentRows>
    ));

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <Toolbar onCsv={data ? csv : undefined}>
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
          <label className="flex items-center gap-2 pb-2 text-sm text-ink/70">
            <input type="checkbox" checked={cmp} onChange={(e) => setCmp(e.target.checked)} /> Compare with another period
          </label>
          {cmp && (
            <>
              <DateField label="Compare from" value={cFrom} onChange={setCFrom} />
              <DateField label="Compare to" value={cTo} onChange={setCTo} />
            </>
          )}
        </Toolbar>
        <ErrorNote message={error} />
        {loading && !data && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && (
          <Sheet title="Profit and loss" subtitle={`${data.from} to ${data.to}${data.compare ? `, compared with ${data.compare.from} to ${data.compare.to}` : ""}`}>
            <table className="w-full min-w-[520px] text-sm">
              <thead className="border-b border-line text-left">
                <tr>
                  <th className={th}>Code</th>
                  <th className={th}>Account</th>
                  <th className={`${th} text-right`}>This period</th>
                  {hasCmp && <th className={`${th} text-right`}>Comparison</th>}
                </tr>
              </thead>
              <tbody>
                {block(revenue)}
                {cost.length > 0 && (
                  <>
                    {block(cost)}
                    <TotalRow label="Gross profit" values={hasCmp ? [data.totals.grossProfit, data.compareTotals?.grossProfit ?? null] : [data.totals.grossProfit]} strong />
                  </>
                )}
                {block(opex)}
                <TotalRow label="Net profit" values={hasCmp ? [data.totals.netProfit, data.compareTotals?.netProfit ?? null] : [data.totals.netProfit]} strong />
                {data.sections.length === 0 && (
                  <tr>
                    <td colSpan={cols} className="px-4 py-10 text-center text-ink/50">Nothing has been posted in this period.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </Sheet>
        )}
      </div>
    </FinGuard>
  );
}

function FragmentRows({ label, cols, children }: { label: string; cols: number; children: React.ReactNode }) {
  return (
    <>
      <Heading label={label} cols={cols} />
      {children}
    </>
  );
}

// ─── Balance sheet ────────────────────────────────────────────────────────────────────

type BSSection = { code: string; label: string; total: number; rows: { accountId: string | null; code: string; name: string; amount: number }[] };
type BS = {
  asOf: string;
  yearStart: string;
  assets: { sections: BSSection[]; total: number };
  liabilities: { sections: BSSection[]; total: number };
  equity: { sections: BSSection[]; priorYearsProfit: number; currentYearProfit: number; total: number };
  liabilitiesAndEquity: number;
  balanced: boolean;
  difference: number;
};

export function FinBalanceSheetPage() {
  useFinHeader("Balance sheet", "What the company owns, owes and is worth on a date");
  const [asOf, setAsOf] = useState(today());
  const { data, error, loading } = useReport<BS>(`/reports/balance-sheet?asOf=${asOf}`, !!asOf);

  function csv() {
    if (!data) return;
    const rows: Record<string, unknown>[] = [];
    for (const [group, g] of [["Assets", data.assets], ["Liabilities", data.liabilities], ["Equity", data.equity]] as const) {
      for (const s of g.sections) for (const r of s.rows) rows.push({ group, section: s.label, code: r.code, account: r.name, amount: r.amount });
    }
    rows.push({ group: "Equity", section: "Profit", code: "", account: "Profit of earlier years, not yet closed", amount: data.equity.priorYearsProfit });
    rows.push({ group: "Equity", section: "Profit", code: "", account: "Profit for the current year", amount: data.equity.currentYearProfit });
    downloadRowsAsCsv(`balance-sheet-${data.asOf}.csv`, [{ key: "group", label: "Group" }, { key: "section", label: "Section" }, { key: "code", label: "Code" }, { key: "account", label: "Account" }, { key: "amount", label: "Amount" }], rows);
  }

  const group = (sections: BSSection[]) =>
    sections.map((s) => (
      <FragmentRows key={s.code} cols={3} label={s.label}>
        {s.rows.map((r) => (
          <tr key={r.code} className="border-t border-line/60">
            <td className="px-4 py-2 font-mono text-xs text-ink/55">{r.code}</td>
            <td className="px-4 py-2">
              {r.accountId ? (
                <Link className="hover:text-brand hover:underline" href={`/fin/accounting/ledger/${r.accountId}?to=${data!.asOf}`}>
                  {r.name}
                </Link>
              ) : (
                r.name
              )}
            </td>
            <td className={num}>{amount(r.amount)}</td>
          </tr>
        ))}
      </FragmentRows>
    ));

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <Toolbar onCsv={data ? csv : undefined}>
          <DateField label="As at" value={asOf} onChange={setAsOf} />
        </Toolbar>
        <ErrorNote message={error} />
        {loading && !data && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && (
          <Sheet title="Balance sheet" subtitle={`As at ${data.asOf}`}>
            <div className="flex items-center justify-between border-b border-line px-5 py-2">
              <span className="text-xs text-ink/55">Financial year started {data.yearStart}</span>
              {data.balanced ? (
                <Badge variant="success"><CircleCheck className="mr-1 inline h-3.5 w-3.5" aria-hidden />Balanced</Badge>
              ) : (
                <Badge variant="danger"><CircleAlert className="mr-1 inline h-3.5 w-3.5" aria-hidden />Out by {amount(data.difference)}</Badge>
              )}
            </div>
            <table className="w-full min-w-[480px] text-sm">
              <tbody>
                <Heading label="Assets" cols={3} />
                {group(data.assets.sections)}
                <TotalRow label="Total assets" values={[data.assets.total]} strong />
                <Heading label="Liabilities" cols={3} />
                {group(data.liabilities.sections)}
                <TotalRow label="Total liabilities" values={[data.liabilities.total]} />
                <Heading label="Equity" cols={3} />
                {group(data.equity.sections)}
                {data.equity.priorYearsProfit !== 0 && (
                  <tr className="border-t border-line/60">
                    <td className="px-4 py-2" />
                    <td className="px-4 py-2">Profit of earlier years (not yet closed into retained earnings)</td>
                    <td className={num}>{amount(data.equity.priorYearsProfit)}</td>
                  </tr>
                )}
                <tr className="border-t border-line/60">
                  <td className="px-4 py-2" />
                  <td className="px-4 py-2">Profit for the current year</td>
                  <td className={num}>{amount(data.equity.currentYearProfit)}</td>
                </tr>
                <TotalRow label="Total equity" values={[data.equity.total]} />
                <TotalRow label="Total liabilities and equity" values={[data.liabilitiesAndEquity]} strong />
              </tbody>
            </table>
          </Sheet>
        )}
      </div>
    </FinGuard>
  );
}

// ─── Cash flow ────────────────────────────────────────────────────────────────────────

type CFSection = { total: number; rows: { account: string; code: string; amount: number }[] };
type CF = { from: string; to: string; openingCash: number; operating: CFSection; investing: CFSection; financing: CFSection; netChange: number; closingCash: number; reconciles: boolean; difference: number };

export function FinCashFlowPage() {
  useFinHeader("Cash flow statement", "Where cash came from and where it went");
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(today());
  const { data, error, loading } = useReport<CF>(`/reports/cash-flow?from=${from}&to=${to}`, !!from && !!to);

  function csv() {
    if (!data) return;
    const rows = (["operating", "investing", "financing"] as const).flatMap((k) => data[k].rows.map((r) => ({ section: k, code: r.code, account: r.account, amount: r.amount })));
    downloadRowsAsCsv(`cash-flow-${data.from}-to-${data.to}.csv`, [{ key: "section", label: "Section" }, { key: "code", label: "Code" }, { key: "account", label: "Account" }, { key: "amount", label: "Amount" }], rows);
  }

  const part = (label: string, s: CFSection) => (
    <FragmentRows label={label} cols={3}>
      {s.rows.map((r) => (
        <tr key={r.code} className="border-t border-line/60">
          <td className="px-4 py-2 font-mono text-xs text-ink/55">{r.code}</td>
          <td className="px-4 py-2">{r.account}</td>
          <td className={num}>{amount(r.amount)}</td>
        </tr>
      ))}
      <TotalRow label={`Net cash from ${label.toLowerCase()}`} values={[s.total]} />
    </FragmentRows>
  );

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <Toolbar onCsv={data ? csv : undefined}>
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
        </Toolbar>
        <ErrorNote message={error} />
        {loading && !data && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && (
          <Sheet title="Cash flow" subtitle={`${data.from} to ${data.to}. Cash means the cash box, banks and mobile money.`}>
            <div className="flex items-center justify-end border-b border-line px-5 py-2">
              {data.reconciles ? (
                <Badge variant="success"><CircleCheck className="mr-1 inline h-3.5 w-3.5" aria-hidden />Agrees with the cash accounts</Badge>
              ) : (
                <Badge variant="danger"><CircleAlert className="mr-1 inline h-3.5 w-3.5" aria-hidden />Does not agree by {amount(data.difference)}</Badge>
              )}
            </div>
            <table className="w-full min-w-[480px] text-sm">
              <tbody>
                <TotalRow label="Cash at the start" values={[data.openingCash]} strong />
                {part("Operating", data.operating)}
                {part("Investing", data.investing)}
                {part("Financing", data.financing)}
                <TotalRow label="Net change in cash" values={[data.netChange]} />
                <TotalRow label="Cash at the end" values={[data.closingCash]} strong />
              </tbody>
            </table>
            <p className="px-5 py-3 text-xs text-ink/50">Each line is the other side of money that moved. Moving cash between your own accounts is left out because it changes nothing overall.</p>
          </Sheet>
        )}
      </div>
    </FinGuard>
  );
}

// ─── Aged receivables ──────────────────────────────────────────────────────────────────

type Aged = { asAt: string; rows: ({ contact: { id: string; code: string; name: string } } & Record<"current" | "d1_30" | "d31_60" | "d61_90" | "d90_plus" | "total", number>)[]; totals: Record<"current" | "d1_30" | "d31_60" | "d61_90" | "d90_plus" | "total", number> };
const AGED_COLS = [
  ["current", "Not yet due"],
  ["d1_30", "1 to 30 days"],
  ["d31_60", "31 to 60"],
  ["d61_90", "61 to 90"],
  ["d90_plus", "Over 90"],
  ["total", "Total"]
] as const;

export function FinAgedReceivablesPage() {
  useFinHeader("Aged receivables", "Who owes you, and how late it is");
  const { data, error, loading } = useReport<Aged>("/reports/aged-receivables");

  function csv() {
    if (!data) return;
    downloadRowsAsCsv(`aged-receivables-${data.asAt}.csv`, [{ key: "customer", label: "Customer" }, ...AGED_COLS.map(([k, l]) => ({ key: k, label: l }))], data.rows.map((r) => ({ customer: r.contact.name, ...r })));
  }

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <Toolbar onCsv={data ? csv : undefined}>{null}</Toolbar>
        <ErrorNote message={error} />
        {loading && !data && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && (
          <Sheet title="Aged receivables" subtitle={`As at ${data.asAt}. Counted from each invoice's due date.`}>
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-line text-left">
                <tr>
                  <th className={th}>Customer</th>
                  {AGED_COLS.map(([k, l]) => (
                    <th key={k} className={`${th} text-right`}>{l}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.contact.id} className="border-t border-line/60">
                    <td className="px-4 py-2">{r.contact.name}</td>
                    {AGED_COLS.map(([k]) => (
                      <td key={k} className={`${num} ${k === "total" ? "font-semibold" : ""}`}>{amountOrBlank(r[k])}</td>
                    ))}
                  </tr>
                ))}
                {data.rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-ink/50">No customer owes you anything.</td>
                  </tr>
                )}
              </tbody>
              {data.rows.length > 0 && (
                <tfoot className="border-t-2 border-line bg-field/50 font-bold">
                  <tr>
                    <td className="px-4 py-3">Total</td>
                    {AGED_COLS.map(([k]) => (
                      <td key={k} className={num}>{amount(data.totals[k])}</td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </Sheet>
        )}
      </div>
    </FinGuard>
  );
}

// ─── Tax ──────────────────────────────────────────────────────────────────────────────

type TaxReport = {
  from: string;
  to: string;
  configured: boolean;
  active: boolean;
  accounts: { code: string; name: string; isActive: boolean }[];
  openingBalance: number;
  closingBalance: number;
  buckets: Record<"sales" | "creditNotes" | "purchases" | "expenses" | "debitNotes" | "opening" | "other", number>;
  outputTax: number;
  inputTax: number;
  netPayable: number;
  otherMovements: number;
};

type TaxParts = { configured: boolean; output: { parts: { name: string; amount: number }[]; total: number }; input: { parts: { name: string; amount: number }[]; total: number }; ledgerOutputTax: number; ledgerInputTax: number; outputNotSplit: number; inputNotSplit: number };

function TaxByPart({ from, to }: { from: string; to: string }) {
  const { data } = useReport<TaxParts>(`/reports/tax-parts?from=${from}&to=${to}`, !!from && !!to);
  if (!data || !data.configured || (data.output.parts.length === 0 && data.input.parts.length === 0)) return null;
  const line = (label: string, v: number, strong?: boolean) => (
    <tr className={`border-t border-line/60 ${strong ? "bg-field/50 font-bold" : ""}`}><td className="px-4 py-2">{label}</td><td className={num}>{amount(v)}</td></tr>
  );
  return (
    <Sheet title="By part" subtitle="The same tax split into VAT and each levy, from the invoices and bills in the period.">
      <table className="w-full text-sm">
        <tbody>
          <Heading label="Charged to customers" cols={2} />
          {data.output.parts.map((p) => line(p.name, p.amount))}
          {data.outputNotSplit !== 0 && line("Credit notes and other adjustments (not split by part)", data.outputNotSplit)}
          {line("Output tax (matches the figure above)", data.ledgerOutputTax, true)}
          <Heading label="Claimed back on purchases" cols={2} />
          {data.input.parts.map((p) => line(p.name, p.amount))}
          {data.inputNotSplit !== 0 && line("Expenses, debit notes and other (not split by part)", data.inputNotSplit)}
          {line("Input tax (matches the figure above)", data.ledgerInputTax, true)}
        </tbody>
      </table>
    </Sheet>
  );
}

export function FinTaxReportPage() {
  useFinHeader("VAT and levies", "Tax charged, tax claimed back and what is payable");
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const { data, error, loading } = useReport<TaxReport>(`/reports/tax?from=${from}&to=${to}`, !!from && !!to);
  const canRates = useFinPermission("fin.settings.view");

  function csv() {
    if (!data) return;
    const rows = [
      { line: "Tax charged on sales", amount: data.buckets.sales },
      { line: "Tax refunded on credit notes", amount: data.buckets.creditNotes },
      { line: "Output tax", amount: data.outputTax },
      { line: "Tax on purchases", amount: -data.buckets.purchases },
      { line: "Tax on expenses", amount: -data.buckets.expenses },
      { line: "Tax returned on debit notes", amount: -data.buckets.debitNotes },
      { line: "Input tax claimed", amount: data.inputTax },
      { line: "Payable for the period", amount: data.netPayable },
      { line: "Other movements (payments to the tax authority, manual journals)", amount: data.otherMovements },
      { line: "Owed at the start", amount: data.openingBalance },
      { line: "Owed at the end", amount: data.closingBalance }
    ];
    downloadRowsAsCsv(`tax-${data.from}-to-${data.to}.csv`, [{ key: "line", label: "Line" }, { key: "amount", label: "Amount" }], rows);
  }

  const row = (label: string, v: number, strong?: boolean) => (
    <tr className={`border-t border-line/60 ${strong ? "bg-field/50 font-bold" : ""}`}>
      <td className="px-4 py-2">{label}</td>
      <td className={num}>{amount(v)}</td>
    </tr>
  );

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <Toolbar onCsv={data?.configured ? csv : undefined}>
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
        </Toolbar>
        <ErrorNote message={error} />
        {loading && !data && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && !data.configured && (
          <div className="app-card p-6 text-sm text-ink/70">
            No account is set up to hold tax, so there is nothing to report. Add one in the chart of accounts with the role &quot;VAT / levies payable&quot;.
          </div>
        )}
        {data?.configured && !data.active && (
          <div className="app-card border-l-4 border-amber-400 p-4 text-sm text-ink/80">
            The tax account is switched off, so no tax is being recorded.{" "}
            {canRates && <Link className="font-semibold underline" href="/fin/accounting/chart-of-accounts">Switch it on in the chart of accounts</Link>}
          </div>
        )}
        {data?.configured && (
          <Sheet title="VAT and levies" subtitle={`${data.from} to ${data.to}. Read from the tax account in the ledger (${data.accounts.map((a) => `${a.code} ${a.name}`).join(", ")}).`}>
            <table className="w-full text-sm">
              <tbody>
                <Heading label="Output tax (charged to customers)" cols={2} />
                {row("Charged on sales invoices", data.buckets.sales)}
                {row("Refunded on credit notes", data.buckets.creditNotes)}
                {row("Output tax", data.outputTax, true)}
                <Heading label="Input tax (claimed back from purchases)" cols={2} />
                {row("On supplier bills", -data.buckets.purchases)}
                {row("On expenses", -data.buckets.expenses)}
                {row("Returned on debit notes", -data.buckets.debitNotes)}
                {row("Input tax", data.inputTax, true)}
                {row("Payable for the period (output less input)", data.netPayable, true)}
                <Heading label="The tax account" cols={2} />
                {row("Owed at the start", data.openingBalance)}
                {row("Payments to the tax authority and other journals", data.otherMovements)}
                {row("Owed at the end", data.closingBalance, true)}
              </tbody>
            </table>
            <p className="px-5 py-3 text-xs text-ink/50">This is a working summary for your accountant. Rates and filing rules are set by the tax authority; check them before you file.</p>
          </Sheet>
        )}
        {data?.configured && <TaxByPart from={from} to={to} />}
      </div>
    </FinGuard>
  );
}

// ─── Withholding tax ──────────────────────────────────────────────────────────────────

type WhtRow = { id: string; number: string; date: string; party: string; tin: string | null; settled: number; withheld: number };
type WhtReport = { from: string; to: string; heldByCustomers: { total: number; rows: WhtRow[] }; heldFromSuppliers: { total: number; rows: WhtRow[] } };

export function FinWithholdingReportPage() {
  useFinHeader("Withholding tax", "Tax held back by customers and tax you held back from suppliers");
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const { data, error, loading } = useReport<WhtReport>(`/reports/withholding?from=${from}&to=${to}`, !!from && !!to);

  function csv() {
    if (!data) return;
    const rows = [
      ...data.heldByCustomers.rows.map((r) => ({ direction: "Held back by customer (claim)", ...r })),
      ...data.heldFromSuppliers.rows.map((r) => ({ direction: "Held back from supplier (owed)", ...r }))
    ];
    downloadRowsAsCsv(`withholding-${data.from}-to-${data.to}.csv`, [{ key: "direction", label: "Direction" }, { key: "date", label: "Date" }, { key: "number", label: "Document" }, { key: "party", label: "Name" }, { key: "tin", label: "TIN" }, { key: "settled", label: "Amount settled" }, { key: "withheld", label: "Tax withheld" }], rows);
  }

  const table = (title: string, note: string, block: { total: number; rows: WhtRow[] }) => (
    <Sheet title={title} subtitle={note}>
      {block.rows.length === 0 ? <p className="px-5 py-6 text-sm text-ink/55">None in this period.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-ink/50"><tr><th className="px-4 py-2">Date</th><th className="px-4 py-2">Document</th><th className="px-4 py-2">Name</th><th className="px-4 py-2">TIN</th><th className="px-4 py-2 text-right">Settled</th><th className="px-4 py-2 text-right">Tax withheld</th></tr></thead>
            <tbody>
              {block.rows.map((r) => <tr key={r.id} className="border-t border-line/60"><td className="px-4 py-2">{r.date}</td><td className="px-4 py-2">{r.number}</td><td className="px-4 py-2">{r.party}</td><td className="px-4 py-2">{r.tin ?? ""}</td><td className={num}>{amount(r.settled)}</td><td className={num}>{amount(r.withheld)}</td></tr>)}
              <tr className="border-t border-line bg-field/50 font-bold"><td className="px-4 py-2" colSpan={5}>Total</td><td className={num}>{amount(block.total)}</td></tr>
            </tbody>
          </table>
        </div>
      )}
    </Sheet>
  );

  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <Toolbar onCsv={data ? csv : undefined}>
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
        </Toolbar>
        <ErrorNote message={error} />
        {loading && !data && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && (
          <>
            {table("Held back by customers", "Tax your customers kept from what they paid you. It is a credit you can claim from the tax authority; keep their withholding certificates.", data.heldByCustomers)}
            {table("Held back from suppliers", "Tax you kept from what you paid suppliers. You owe it to the tax authority.", data.heldFromSuppliers)}
          </>
        )}
      </div>
    </FinGuard>
  );
}

// ─── General ledger ─────────────────────────────────────────────────────────────────────

type GL = { from: string; to: string; truncated: boolean; rows: { date: string; reference: string; type: string; status: string; accountCode: string; accountName: string; description: string; debit: number; credit: number }[] };

export function FinGeneralLedgerPage() {
  useFinHeader("General ledger", "Every line posted in a period");
  const canExport = useFinPermission("fin.reports.export");
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(today());
  const { data, error, loading } = useReport<GL>(`/reports/general-ledger?from=${from}&to=${to}`, !!from && !!to && canExport);
  const totals = useMemo(() => (data ? data.rows.reduce((t, r) => ({ debit: t.debit + Math.round(r.debit * 100), credit: t.credit + Math.round(r.credit * 100) }), { debit: 0, credit: 0 }) : null), [data]);

  function csv() {
    if (!data) return;
    downloadRowsAsCsv(`general-ledger-${data.from}-to-${data.to}.csv`, [{ key: "date", label: "Date" }, { key: "reference", label: "Reference" }, { key: "type", label: "Type" }, { key: "status", label: "Status" }, { key: "accountCode", label: "Account code" }, { key: "accountName", label: "Account" }, { key: "description", label: "Description" }, { key: "debit", label: "Debit" }, { key: "credit", label: "Credit" }], data.rows);
  }

  return (
    <FinGuard permission="fin.reports.export">
      <div className="space-y-4">
        <Toolbar onCsv={data ? csv : undefined}>
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
        </Toolbar>
        <ErrorNote message={error} />
        {data?.truncated && <ErrorNote message="This period has more than 20,000 lines, so only the first 20,000 are shown. Choose a shorter period." />}
        {loading && !data && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && totals && (
          <Sheet title="General ledger" subtitle={`${data.from} to ${data.to}: ${data.rows.length} lines`}>
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-line text-left">
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Reference</th>
                  <th className={th}>Account</th>
                  <th className={th}>Description</th>
                  <th className={`${th} text-right`}>Debit</th>
                  <th className={`${th} text-right`}>Credit</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r, i) => (
                  <tr key={i} className="border-t border-line/60">
                    <td className="px-4 py-2 whitespace-nowrap">{r.date}</td>
                    <td className="px-4 py-2 font-mono text-xs">{r.reference}</td>
                    <td className="px-4 py-2">{r.accountCode} {r.accountName}</td>
                    <td className="px-4 py-2 text-ink/70">{r.description}</td>
                    <td className={num}>{amountOrBlank(r.debit)}</td>
                    <td className={num}>{amountOrBlank(r.credit)}</td>
                  </tr>
                ))}
                {data.rows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-ink/50">Nothing has been posted in this period.</td>
                  </tr>
                )}
              </tbody>
              <tfoot className="border-t-2 border-line bg-field/50 font-bold">
                <tr>
                  <td className="px-4 py-3" colSpan={4}>Total</td>
                  <td className={num}>{amount(totals.debit / 100)}</td>
                  <td className={num}>{amount(totals.credit / 100)}</td>
                </tr>
              </tfoot>
            </table>
          </Sheet>
        )}
      </div>
    </FinGuard>
  );
}

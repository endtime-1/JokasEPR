"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Download, Printer, Trash2 } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { Badge, Modal, Spinner, useConfirm } from "../ui";
import { amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { CostCentreCell, useCostCentres } from "./fin-cost-centre-ui";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type Totals = Record<"basic" | "allowances" | "overtime" | "deductions" | "bonus" | "nonTaxable" | "pension" | "gross" | "ssnitEmployee" | "ssnitEmployer" | "employerOther" | "paye" | "net", number>;
type Line = Totals & { id: string; employeeCode: string; employeeName: string; bankName: string | null; bankAccount: string | null; costCentreId?: string | null };
type Run = { id: string; period: string; payDate: string; status: "DRAFT" | "APPROVED" | "PAID" | "VOID"; employees: number; totals: Totals; payeSent: boolean; ssnitSent: boolean; lines?: Line[]; skippedNoSalary?: string[] };
type Band = { width: number | null; rate: number };
type Contribution = { name: string; pct: number; base: "BASIC" | "GROSS" };
type Extra = { bonusRatePercent?: number; bonusCapPctOfAnnualBasic?: number; bonusCapScope?: "YEAR" | "PAYMENT"; employerContributions?: Contribution[]; pensionDeductibleMaxPctOfBasic?: number; overtime?: { qualifyingAnnualBasicMax: number; withinPct: number; withinCapPctOfMonthlyBasic: number; abovePct: number } };
type Rate = { id: string; effectiveFrom: string; bands: Band[]; employeePct: number; employerPct: number; base: "BASIC" | "GROSS"; extra?: Extra };
type PayAccount = { id: string; name: string; isActive?: boolean };

const th = "px-3 py-3 text-xs uppercase tracking-wide text-ink/50";
const num = "px-3 py-2 text-right tabular-nums";
const tone = { DRAFT: "neutral", APPROVED: "default", PAID: "success", VOID: "danger" } as const;
const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

// ─── list ─────────────────────────────────────────────────────────────────────

export function FinPayrollPage() {
  useFinHeader("Payroll", "Monthly pay, PAYE and SSNIT for this company");
  const canCreate = useFinPermission("fin.payroll.create");
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [period, setPeriod] = useState(today().slice(0, 7));
  const [payDate, setPayDate] = useState(today());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    finGet<Run[]>("/payroll/runs").then((r) => setRuns(r.data)).catch((e) => setError(errMsg(e)));
  }, []);

  async function start(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await finSend<Run>("POST", "/payroll/runs", { period, payDate });
      const skipped = r.data.skippedNoSalary ?? [];
      if (skipped.length) window.alert(`These employees have no basic salary in HR and were left out:\n${skipped.join("\n")}`);
      window.location.assign(`/fin/payroll/${r.data.id}`);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <FinGuard permission="fin.payroll.view">
      <div className="space-y-4">
        {runs && runs.length > 0 && (() => {
          const last = runs[0];
          return (
            <div className="grid gap-3 sm:grid-cols-3">
              {([[`${monthName(last.period)}: net pay`, last.totals.net], ["Gross pay", last.totals.gross], ["PAYE and SSNIT to send", last.totals.paye + last.totals.ssnitEmployee + last.totals.ssnitEmployer]] as const).map(([label, v]) => (
                <div key={label} className="app-card p-5"><div className="text-sm font-medium text-muted">{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums text-ink">{amount(v)}</div></div>
              ))}
            </div>
          );
        })()}
        <div className="flex justify-end"><Link href="/fin/payroll/rates" className="app-button-secondary">Tax and SSNIT rates</Link></div>
        <ErrorNote message={error} />
        {canCreate && (
          <form onSubmit={start} className="app-card flex flex-wrap items-end gap-3 p-4">
            <label className="grid gap-1 text-xs text-ink/55">Month<input type="month" className="app-control" value={period} onChange={(e) => setPeriod(e.target.value)} required /></label>
            <label className="grid gap-1 text-xs text-ink/55">Pay date<input type="date" className="app-control" value={payDate} onChange={(e) => setPayDate(e.target.value)} required /></label>
            <button className="app-button-primary" disabled={busy}>{busy ? <Spinner size="sm" /> : null} Start pay run</button>
          </form>
        )}
        {!runs && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {runs && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="border-b border-line text-left">
                <tr><th className={th}>Month</th><th className={th}>Status</th><th className={`${th} text-right`}>People</th><th className={`${th} text-right`}>Gross</th><th className={`${th} text-right`}>Net pay</th></tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className="border-t border-line/60">
                    <td className="px-3 py-2"><Link className="font-semibold hover:text-brand hover:underline" href={`/fin/payroll/${r.id}`}>{monthName(r.period)}</Link></td>
                    <td className="px-3 py-2"><Badge variant={tone[r.status]}>{r.status.toLowerCase()}</Badge></td>
                    <td className={num}>{r.employees}</td>
                    <td className={num}>{amount(r.totals.gross)}</td>
                    <td className={num}>{amount(r.totals.net)}</td>
                  </tr>
                ))}
                {runs.length === 0 && <tr><td colSpan={5} className="px-3 py-10 text-center text-ink/50">No pay run yet. Enter the rates first, then start a month.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </FinGuard>
  );
}

// ─── one run ─────────────────────────────────────────────────────────────────────

type Action = { kind: "pay" | "PAYE" | "SSNIT" | "void" };

export function FinPayRunPage({ runId }: { runId: string }) {
  const confirm = useConfirm();
  const canEdit = useFinPermission("fin.payroll.create");
  const canApprove = useFinPermission("fin.payroll.approve");
  const canPost = useFinPermission("fin.payroll.post");
  const canVoid = useFinPermission("fin.payroll.void");
  const [run, setRun] = useState<Run | null>(null);
  const [accounts, setAccounts] = useState<PayAccount[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [account, setAccount] = useState("");
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState("");
  const [slip, setSlip] = useState<Line | null>(null);
  const centres = useCostCentres();
  useFinHeader(run ? `Payroll: ${monthName(run.period)}` : "Pay run", run ? `Pay date ${run.payDate}` : "");

  const load = useCallback(() => {
    finGet<Run>(`/payroll/runs/${runId}`).then((r) => setRun(r.data)).catch((e) => setError(errMsg(e)));
  }, [runId]);
  useEffect(load, [load]);
  useEffect(() => {
    finGet<PayAccount[]>("/banking/accounts").then((r) => setAccounts(r.data.filter((a) => a.isActive !== false))).catch(() => undefined);
  }, []);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      setAction(null);
      load();
    } catch (e) {
      setError(errMsg(e));
      setAction(null);
      load();
    } finally {
      setBusy(false);
    }
  }

  function bankFile() {
    if (!run?.lines) return;
    downloadRowsAsCsv(
      `salaries-${run.period}.csv`,
      [{ key: "employeeCode", label: "Staff number" }, { key: "employeeName", label: "Name" }, { key: "bankName", label: "Bank" }, { key: "bankAccount", label: "Account number" }, { key: "net", label: "Amount" }],
      run.lines
    );
  }

  const draft = run?.status === "DRAFT";
  const live = run?.status === "APPROVED" || run?.status === "PAID";
  const editable = (l: Line, key: "basic" | "allowances" | "overtime" | "deductions" | "bonus" | "nonTaxable" | "pension") =>
    draft && canEdit ? (
      <input
        key={`${l.id}-${key}-${l[key]}`}
        className="app-control w-24 text-right"
        defaultValue={l[key].toFixed(2)}
        inputMode="decimal"
        aria-label={`${key} for ${l.employeeName}`}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v !== "" && Number(v) !== l[key]) void act(() => finSend("PATCH", `/payroll/runs/${runId}/lines/${l.id}`, { [key]: v }));
        }}
      />
    ) : (
      amount(l[key])
    );

  return (
    <FinGuard permission="fin.payroll.view">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Link href="/fin/payroll" className="flex items-center gap-1 text-sm text-ink/60 hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden /> All pay runs</Link>
          {run && <Badge variant={tone[run.status]}>{run.status.toLowerCase()}</Badge>}
          <div className="flex-1" />
          {live && <button className="app-button-secondary" onClick={bankFile}><Download className="h-4 w-4" aria-hidden /> Bank file</button>}
          {draft && canEdit && <button className="app-button-secondary" disabled={busy} onClick={async () => (await confirm({ message: "Delete this draft pay run?", confirmLabel: "Delete", variant: "danger" })) && act(async () => { await finSend("DELETE", `/payroll/runs/${runId}`); window.location.assign("/fin/payroll"); })}>Delete draft</button>}
          {draft && canApprove && <button className="app-button-primary" disabled={busy} onClick={async () => (await confirm({ title: "Approve payroll", message: "Approve and post this payroll to the books?", confirmLabel: "Approve and post" })) && act(() => finSend("POST", `/payroll/runs/${runId}/approve`))}>Approve</button>}
          {run?.status === "APPROVED" && canPost && <button className="app-button-primary" onClick={() => setAction({ kind: "pay" })}>Record salaries paid</button>}
          {live && canPost && !run?.payeSent && !!run?.totals.paye && <button className="app-button-secondary" onClick={() => setAction({ kind: "PAYE" })}>Record PAYE sent</button>}
          {live && canPost && !run?.ssnitSent && <button className="app-button-secondary" onClick={() => setAction({ kind: "SSNIT" })}>Record SSNIT sent</button>}
          {live && canVoid && <button className="app-button-secondary" onClick={() => setAction({ kind: "void" })}>Void</button>}
        </div>
        <ErrorNote message={error} />
        {!run && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {run?.lines && (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 print:hidden">
              {([["People paid", run.employees], ["Gross pay", run.totals.gross], ["PAYE and SSNIT", run.totals.paye + run.totals.ssnitEmployee + run.totals.ssnitEmployer], ["Net pay", run.totals.net]] as const).map(([label, v], i) => (
                <div key={label} className="app-card p-5"><div className="text-sm font-medium text-muted">{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums text-ink">{i === 0 ? v : amount(v)}</div></div>
              ))}
            </div>
            {draft && <p className="text-sm text-ink/60 print:hidden">Change a figure and click outside the box to recalculate. Nothing is in the books until someone other than the preparer approves it.</p>}
            <div className="app-card overflow-x-auto">
              <table className="w-full min-w-[1280px] text-sm">
                <thead className="border-b border-line text-left">
                  <tr>
                    <th className={th}>Employee</th>
                    {centres.length > 0 && <th className={th}>Cost centre</th>}
                    {["Basic", "Allowances", "Not taxed", "Overtime", "Bonus", "Gross", "SSNIT", "PAYE", "Pension", "Deductions", "Net pay"].map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}
                    <th className={`${th} print:hidden`} />
                  </tr>
                </thead>
                <tbody>
                  {run.lines.map((l) => (
                    <tr key={l.id} className="border-t border-line/60">
                      <td className="px-3 py-2">{l.employeeName}<span className="block font-mono text-xs text-ink/45">{l.employeeCode}</span></td>
                      {centres.length > 0 && (
                        <td className="px-3 py-2">
                          {draft && canEdit
                            ? <CostCentreCell value={l.costCentreId ?? ""} centres={centres} onChange={(id) => void act(() => finSend("PATCH", `/payroll/runs/${runId}/lines/${l.id}`, { costCentreId: id || null }))} />
                            : <span className="text-ink/70">{centres.find((c) => c.id === l.costCentreId)?.code ?? "-"}</span>}
                        </td>
                      )}
                      <td className={num}>{editable(l, "basic")}</td>
                      <td className={num}>{editable(l, "allowances")}</td>
                      <td className={num}>{editable(l, "nonTaxable")}</td>
                      <td className={num}>{editable(l, "overtime")}</td>
                      <td className={num}>{editable(l, "bonus")}</td>
                      <td className={num}>{amount(l.gross)}</td>
                      <td className={num}>{amount(l.ssnitEmployee)}</td>
                      <td className={num}>{amount(l.paye)}</td>
                      <td className={num}>{editable(l, "pension")}</td>
                      <td className={num}>{editable(l, "deductions")}</td>
                      <td className={`${num} font-semibold`}>{amount(l.net)}</td>
                      <td className="px-3 py-2 text-right print:hidden">
                        <button className="text-xs underline" onClick={() => setSlip(l)}>Payslip</button>
                        {draft && canEdit && <button className="ml-2 align-middle text-ink/40 hover:text-red-600" aria-label={`Leave out ${l.employeeName}`} onClick={async () => (await confirm({ message: `Leave ${l.employeeName} out of this month?`, confirmLabel: "Leave out", variant: "danger" })) && act(() => finSend("DELETE", `/payroll/runs/${runId}/lines/${l.id}`))}><Trash2 className="h-3.5 w-3.5" /></button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t-2 border-line bg-field/50 font-bold">
                  <tr>
                    <td className="px-3 py-3">Total</td>
                    {centres.length > 0 && <td />}
                    {(["basic", "allowances", "nonTaxable", "overtime", "bonus", "gross", "ssnitEmployee", "paye", "pension", "deductions", "net"] as const).map((k) => <td key={k} className={num}>{amount(run.totals[k])}</td>)}
                    <td className="print:hidden" />
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="text-sm text-ink/60">Employer SSNIT on top of gross pay: {amount(run.totals.ssnitEmployer)}.{run.totals.employerOther > 0 ? ` Other employer contributions (pension and similar): ${amount(run.totals.employerOther)}.` : ""} Total SSNIT to send: {amount(run.totals.ssnitEmployee + run.totals.ssnitEmployer)}{run.ssnitSent ? " (sent)" : ""}. PAYE to send: {amount(run.totals.paye)}{run.payeSent ? " (sent)" : ""}.</p>
          </>
        )}
      </div>

      <Modal open={!!action} onClose={() => setAction(null)} title={action?.kind === "void" ? "Void this payroll?" : action?.kind === "pay" ? "Salaries paid" : `${action?.kind ?? ""} sent`}>
        {action && (
          <form
            className="space-y-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void act(() =>
                action.kind === "void"
                  ? finSend("POST", `/payroll/runs/${runId}/void`, { reason: reason.trim() })
                  : action.kind === "pay"
                    ? finSend("POST", `/payroll/runs/${runId}/pay`, { paymentAccountId: account, date })
                    : finSend("POST", `/payroll/runs/${runId}/remit`, { kind: action.kind, paymentAccountId: account, date })
              );
            }}
          >
            {action.kind === "void" ? (
              <>
                <p>Every entry this pay run made is reversed, and the month can be run again.</p>
                <label className="grid gap-1">Reason<input className="app-control" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} required /></label>
              </>
            ) : (
              <>
                <label className="grid gap-1">Paid from
                  <select className="app-control" value={account} onChange={(e) => setAccount(e.target.value)} required>
                    <option value="">Choose an account</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
                <label className="grid gap-1">Date<input type="date" className="app-control" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
              </>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="app-button-secondary" onClick={() => setAction(null)}>Cancel</button>
              <button className="app-button-primary" disabled={busy}>Save</button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={!!slip} onClose={() => setSlip(null)} title={slip ? `Payslip: ${slip.employeeName}` : ""}>
        {slip && run && (
          <div className="space-y-3 text-sm">
            <p className="text-ink/60">{monthName(run.period)}, paid {run.payDate}. Staff number {slip.employeeCode}.{draft ? " DRAFT: not yet approved." : ""}</p>
            <table className="w-full">
              <tbody>
                {([["Basic salary", slip.basic], ["Allowances", slip.allowances], ["Allowances not taxed", slip.nonTaxable], ["Overtime", slip.overtime], ["Bonus", slip.bonus], ["Gross pay", slip.gross], ["Less SSNIT", slip.ssnitEmployee], ["Less PAYE", slip.paye], ["Less pension contribution", slip.pension], ["Less other deductions", slip.deductions], ["Net pay", slip.net], ["Employer SSNIT (not taken from pay)", slip.ssnitEmployer], ...(slip.employerOther > 0 ? ([["Employer pension and other (not taken from pay)", slip.employerOther]] as const) : [])] as const).map(([label, v]) => (
                  <tr key={label} className="border-t border-line/60"><td className="py-1.5">{label}</td><td className="py-1.5 text-right tabular-nums">{amount(v)}</td></tr>
                ))}
              </tbody>
            </table>
            <button className="app-button-secondary" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</button>
          </div>
        )}
      </Modal>
    </FinGuard>
  );
}

// ─── rates ────────────────────────────────────────────────────────────────────

// Starting figures copied from the HR module, which dates them 2024. They are NOT confirmed current.
const HR_FIGURES = { bands: [[4380, 0], [1320, 5], [1560, 10], [36000, 17.5], [196740, 25], [null, 30]] as [number | null, number][], employeePct: 5.5, employerPct: 13 };

export function FinPayRatesPage() {
  useFinHeader("Tax and SSNIT rates", "Dated rates used to calculate payroll");
  const canEdit = useFinPermission("fin.payroll.approve");
  const [rates, setRates] = useState<Rate[]>([]);
  const [from, setFrom] = useState("2027-01-01");
  const [bands, setBands] = useState(HR_FIGURES.bands.map(([w, r]) => ({ width: w === null ? "" : String(w), rate: String(r) })));
  const [employeePct, setEmployeePct] = useState(String(HR_FIGURES.employeePct));
  const [employerPct, setEmployerPct] = useState(String(HR_FIGURES.employerPct));
  const [base, setBase] = useState<"BASIC" | "GROSS">("BASIC");
  const [x, setX] = useState({ bonusRate: "", bonusCap: "", pensionCap: "", otLimit: "", otWithin: "", otCap: "", otAbove: "" });
  const [bonusScope, setBonusScope] = useState<"YEAR" | "PAYMENT">("YEAR");
  const [contribs, setContribs] = useState<{ name: string; pct: string; base: "BASIC" | "GROSS" }[]>([]);
  const [preset, setPreset] = useState<"GHANA" | "BLANK" | "LATEST">("GHANA");
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    finGet<Rate[]>("/payroll/rates").then((r) => { setRates(r.data); if (r.data[0]) fill(r.data[0]); }).catch((e) => setError(errMsg(e)));
    // eslint-disable-next-line
  }, []);

  /** Start the form from a saved set of rates (the newest), so a change is one edit, not a re-type. */
  function fill(r: Rate) {
    setPreset("LATEST");
    setBands(r.bands.map((b) => ({ width: b.width === null ? "" : String(b.width), rate: String(b.rate) })));
    setEmployeePct(String(r.employeePct));
    setEmployerPct(String(r.employerPct));
    setBase(r.base);
    const e = r.extra ?? {};
    setX({ bonusRate: e.bonusRatePercent === undefined ? "" : String(e.bonusRatePercent), bonusCap: e.bonusCapPctOfAnnualBasic === undefined ? "" : String(e.bonusCapPctOfAnnualBasic), pensionCap: e.pensionDeductibleMaxPctOfBasic === undefined ? "" : String(e.pensionDeductibleMaxPctOfBasic), otLimit: e.overtime ? String(e.overtime.qualifyingAnnualBasicMax) : "", otWithin: e.overtime ? String(e.overtime.withinPct) : "", otCap: e.overtime ? String(e.overtime.withinCapPctOfMonthlyBasic) : "", otAbove: e.overtime ? String(e.overtime.abovePct) : "" });
    setBonusScope(e.bonusCapScope ?? "YEAR");
    setContribs((e.employerContributions ?? []).map((c) => ({ name: c.name, pct: String(c.pct), base: c.base })));
    setFrom(today());
  }
  function choosePreset(p: "GHANA" | "BLANK" | "LATEST") {
    if (p === "LATEST") { if (rates[0]) fill(rates[0]); return; }
    setPreset(p);
    setBands(p === "GHANA" ? HR_FIGURES.bands.map(([w, r]) => ({ width: w === null ? "" : String(w), rate: String(r) })) : [{ width: "", rate: "0" }]);
    setEmployeePct(p === "GHANA" ? String(HR_FIGURES.employeePct) : "0");
    setEmployerPct(p === "GHANA" ? String(HR_FIGURES.employerPct) : "0");
    setBase("BASIC");
    setX({ bonusRate: "", bonusCap: "", pensionCap: "", otLimit: "", otWithin: "", otCap: "", otAbove: "" });
    setBonusScope("YEAR");
    setContribs([]);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await finSend<Rate[]>("POST", "/payroll/rates", {
        effectiveFrom: from,
        bands: bands.map((b, i) => ({ width: i === bands.length - 1 ? null : Number(b.width), rate: Number(b.rate) })),
        employeePct: Number(employeePct),
        employerPct: Number(employerPct),
        base,
        extra: extraPayload()
      });
      setRates(r.data);
      setChecked(false);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const numOrUndef = (v: string) => (v.trim() === "" ? undefined : Number(v));
  function extraPayload() {
    const e: Extra = {};
    if (numOrUndef(x.bonusRate) !== undefined) e.bonusRatePercent = numOrUndef(x.bonusRate);
    if (numOrUndef(x.bonusCap) !== undefined) e.bonusCapPctOfAnnualBasic = numOrUndef(x.bonusCap);
    if (numOrUndef(x.pensionCap) !== undefined) e.pensionDeductibleMaxPctOfBasic = numOrUndef(x.pensionCap);
    if (e.bonusCapPctOfAnnualBasic !== undefined) e.bonusCapScope = bonusScope;
    const cs = contribs.filter((c) => c.name.trim() || c.pct.trim());
    if (cs.length) e.employerContributions = cs.map((c) => ({ name: c.name.trim(), pct: Number(c.pct), base: c.base }));
    if (numOrUndef(x.otLimit) !== undefined) e.overtime = { qualifyingAnnualBasicMax: numOrUndef(x.otLimit)!, withinPct: numOrUndef(x.otWithin) ?? 0, withinCapPctOfMonthlyBasic: numOrUndef(x.otCap) ?? 0, abovePct: numOrUndef(x.otAbove) ?? 0 };
    return Object.keys(e).length ? e : undefined;
  }
  const setField = (k: keyof typeof x, v: string) => setX((all) => ({ ...all, [k]: v }));
  const edit = (i: number, key: "width" | "rate", v: string) => setBands((all) => all.map((b, n) => (n === i ? { ...b, [key]: v } : b)));

  return (
    <FinGuard permission="fin.payroll.view">
      <div className="mx-auto max-w-2xl space-y-4">
        <Link href="/fin/payroll" className="flex items-center gap-1 text-sm text-ink/60 hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden /> Payroll</Link>
        <ErrorNote message={error} />
        {rates.map((r) => (
          <div key={r.id} className="app-card p-4 text-sm">
            <p className="font-bold">From {r.effectiveFrom}</p>
            <p className="text-ink/70">SSNIT {r.employeePct}% employee, {r.employerPct}% employer, on {r.base === "BASIC" ? "basic salary" : "gross pay"}.</p>
            {r.extra && <p className="text-ink/70">{[r.extra.bonusRatePercent !== undefined ? `Bonus taxed at ${r.extra.bonusRatePercent}%${r.extra.bonusCapPctOfAnnualBasic !== undefined ? ` up to ${r.extra.bonusCapPctOfAnnualBasic}% of yearly basic` : ""}` : "", r.extra.overtime ? `Overtime for yearly basic up to ${amount(r.extra.overtime.qualifyingAnnualBasicMax)}: ${r.extra.overtime.withinPct}% up to ${r.extra.overtime.withinCapPctOfMonthlyBasic}% of monthly basic, then ${r.extra.overtime.abovePct}%` : "", r.extra.bonusCapPctOfAnnualBasic !== undefined ? `Bonus limit counted ${r.extra.bonusCapScope === "PAYMENT" ? "for each payment" : "across the year"}` : "", r.extra.employerContributions?.length ? `Employer pays ${r.extra.employerContributions.map((c) => `${c.name} ${c.pct}% of ${c.base === "BASIC" ? "basic" : "gross"}`).join(", ")}` : "", r.extra.pensionDeductibleMaxPctOfBasic !== undefined ? `Pension lowers taxable pay up to ${r.extra.pensionDeductibleMaxPctOfBasic}% of basic` : ""].filter(Boolean).join("; ")}.</p>}
            <p className="text-ink/70">Yearly tax bands: {r.bands.map((b) => `${b.width === null ? "above" : amount(b.width)} at ${b.rate}%`).join("; ")}.</p>
          </div>
        ))}
        {canEdit && (
          <form onSubmit={save} className="app-card space-y-4 p-5 text-sm">
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900">Every figure on this page is yours to set, and a new set of rates starts on the date you choose; saved rates are never changed. Tax rules differ by country and change over time, so have them checked against the current rules before saving.</p>
            <label className="grid gap-1">Start the form from
              <select className="app-control w-72" value={preset} onChange={(e) => choosePreset(e.target.value as "GHANA" | "BLANK" | "LATEST")}>
                {rates[0] && <option value="LATEST">My latest saved rates (from {rates[0].effectiveFrom})</option>}
                <option value="GHANA">Ghana, 2024 figures (check them)</option>
                <option value="BLANK">A blank form: I will enter my own</option>
              </select>
            </label>
            <label className="grid gap-1">These rates start on<input type="date" className="app-control w-48" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
            <fieldset className="space-y-2">
              <legend className="font-bold">Yearly PAYE bands</legend>
              {bands.map((b, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input className="app-control w-40" inputMode="decimal" aria-label={`Band ${i + 1} width`} value={i === bands.length - 1 ? "" : b.width} placeholder={i === bands.length - 1 ? "Everything above" : "Cedis"} disabled={i === bands.length - 1} onChange={(e) => edit(i, "width", e.target.value)} required={i < bands.length - 1} />
                  <span>at</span>
                  <input className="app-control w-24" inputMode="decimal" aria-label={`Band ${i + 1} rate`} value={b.rate} onChange={(e) => edit(i, "rate", e.target.value)} required />
                  <span>%</span>
                  {bands.length > 1 && i < bands.length - 1 && <button type="button" aria-label={`Remove band ${i + 1}`} onClick={() => setBands((all) => all.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4 text-ink/40" /></button>}
                </div>
              ))}
              <button type="button" className="text-xs underline" onClick={() => setBands((all) => [...all.slice(0, -1), { width: "", rate: "" }, all[all.length - 1]])}>Add a band</button>
            </fieldset>
            <div className="flex flex-wrap gap-3">
              <label className="grid gap-1">Employee SSNIT %<input className="app-control w-28" value={employeePct} onChange={(e) => setEmployeePct(e.target.value)} required /></label>
              <label className="grid gap-1">Employer SSNIT %<input className="app-control w-28" value={employerPct} onChange={(e) => setEmployerPct(e.target.value)} required /></label>
              <label className="grid gap-1">SSNIT is charged on
                <select className="app-control" value={base} onChange={(e) => setBase(e.target.value as "BASIC" | "GROSS")}>
                  <option value="BASIC">Basic salary</option>
                  <option value="GROSS">Gross pay</option>
                </select>
              </label>
            </div>
            <fieldset className="space-y-3 rounded-lg border border-line p-3">
              <legend className="px-1 font-bold">Optional rules (leave blank if they do not apply)</legend>
              <p className="text-xs text-ink/60">Nothing is assumed: a rule only applies when you enter it. Ask your accountant for the current figures.</p>
              <div className="flex flex-wrap gap-3">
                <label className="grid gap-1">Bonus tax rate %<input className="app-control w-28" inputMode="decimal" value={x.bonusRate} onChange={(e) => setField("bonusRate", e.target.value)} /></label>
                <label className="grid gap-1">Bonus limit, % of yearly basic<input className="app-control w-28" inputMode="decimal" value={x.bonusCap} onChange={(e) => setField("bonusCap", e.target.value)} /></label>
                <label className="grid gap-1">Bonus limit counts
                  <select className="app-control" value={bonusScope} onChange={(e) => setBonusScope(e.target.value as "YEAR" | "PAYMENT")}>
                    <option value="YEAR">Across the whole year</option>
                    <option value="PAYMENT">Each payment on its own</option>
                  </select>
                </label>
                <label className="grid gap-1">Pension relief limit, % of basic<input className="app-control w-28" inputMode="decimal" value={x.pensionCap} onChange={(e) => setField("pensionCap", e.target.value)} /></label>
              </div>
              <div className="space-y-2 rounded-lg border border-line p-3">
                <p className="font-semibold">Contributions the employer pays on top of pay</p>
                <p className="text-xs text-ink/60">For example a tier-3 pension, a provident fund or health cover. They are a cost to the business, not taken from the employee, and are held as owed to the scheme until paid.</p>
                {contribs.map((c, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    <input className="app-control w-52" aria-label={`Contribution ${i + 1} name`} placeholder="Name" maxLength={60} value={c.name} onChange={(e) => setContribs((all) => all.map((z, n) => (n === i ? { ...z, name: e.target.value } : z)))} />
                    <input className="app-control w-20" aria-label={`Contribution ${i + 1} rate`} inputMode="decimal" placeholder="%" value={c.pct} onChange={(e) => setContribs((all) => all.map((z, n) => (n === i ? { ...z, pct: e.target.value } : z)))} />
                    <span>% of</span>
                    <select className="app-control" aria-label={`Contribution ${i + 1} base`} value={c.base} onChange={(e) => setContribs((all) => all.map((z, n) => (n === i ? { ...z, base: e.target.value as "BASIC" | "GROSS" } : z)))}>
                      <option value="BASIC">basic pay</option>
                      <option value="GROSS">gross pay</option>
                    </select>
                    <button type="button" aria-label={`Remove contribution ${i + 1}`} onClick={() => setContribs((all) => all.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4 text-ink/40" /></button>
                  </div>
                ))}
                {contribs.length < 8 && <button type="button" className="text-xs underline" onClick={() => setContribs((all) => [...all, { name: "", pct: "", base: "BASIC" }])}>Add a contribution</button>}
              </div>
              <div className="flex flex-wrap gap-3">
                <label className="grid gap-1">Overtime rule: yearly basic up to (cedis)<input className="app-control w-36" inputMode="decimal" value={x.otLimit} onChange={(e) => setField("otLimit", e.target.value)} /></label>
                <label className="grid gap-1">Rate %<input className="app-control w-20" inputMode="decimal" value={x.otWithin} onChange={(e) => setField("otWithin", e.target.value)} /></label>
                <label className="grid gap-1">up to % of monthly basic<input className="app-control w-24" inputMode="decimal" value={x.otCap} onChange={(e) => setField("otCap", e.target.value)} /></label>
                <label className="grid gap-1">Rate above that %<input className="app-control w-24" inputMode="decimal" value={x.otAbove} onChange={(e) => setField("otAbove", e.target.value)} /></label>
              </div>
            </fieldset>
            <label className="flex items-center gap-2"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> The accountant has checked these figures</label>
            <button className="app-button-primary" disabled={busy || !checked}>Save rates</button>
          </form>
        )}
      </div>
    </FinGuard>
  );
}

// Thin wrapper so the app/ route file stays one line.
export function PayRunRoute() {
  const params = useParams<{ id: string }>();
  return <FinPayRunPage runId={params.id} />;
}

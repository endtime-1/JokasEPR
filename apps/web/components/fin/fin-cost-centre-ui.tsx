"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { FormField } from "../form-field";
import { Badge, Spinner } from "../ui";
import { amount, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

const control = "app-control w-full";

export type CostCentre = { id: string; code: string; name: string; isActive: boolean };

/** The company's cost centres (empty when it has none, in which case the pickers stay hidden). */
export function useCostCentres() {
  const [rows, setRows] = useState<CostCentre[]>([]);
  useEffect(() => {
    let live = true;
    finGet<CostCentre[]>("/cost-centres").then((r) => live && setRows(r.data)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return rows;
}

/** An optional "Cost centre" field. Hidden when the company has not set any up. Keeps a switched-off centre visible if the document already uses it. */
export function CostCentreField({ value, onChange, disabled, label = "Cost centre" }: { value: string; onChange: (id: string) => void; disabled?: boolean; label?: string }) {
  const centres = useCostCentres();
  if (centres.length === 0) return null;
  return (
    <FormField label={label} hint="Optional: lets you see profit for each farm, flock or department">
      <select className={control} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">None</option>
        {centres.filter((c) => c.isActive || c.id === value).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
      </select>
    </FormField>
  );
}

/** A compact picker for table cells (journal lines). */
export function CostCentreCell({ value, onChange, centres }: { value: string; onChange: (id: string) => void; centres: CostCentre[] }) {
  return (
    <select className="app-control w-full" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Cost centre">
      <option value="">None</option>
      {centres.filter((c) => c.isActive || c.id === value).map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
    </select>
  );
}

export function FinCostCentresPage() {
  useFinHeader("Cost centres", "Tag income and costs by farm, flock or department");
  return (
    <FinGuard permission="fin.settings.view">
      <Settings />
    </FinGuard>
  );
}

function Settings() {
  const canEdit = useFinPermission("fin.settings.settings");
  const [rows, setRows] = useState<CostCentre[] | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setRows((await finGet<CostCentre[]>("/cost-centres")).data);
    } catch (e) {
      setError(errMsg(e, "Could not load cost centres."));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await finSend("POST", "/cost-centres", { code: code.trim(), name: name.trim() });
      setCode("");
      setName("");
    });
  };

  if (!rows) return <div className="app-card p-8 text-center"><Spinner /></div>;
  return (
    <div className="space-y-5">
      <ErrorNote message={error} />
      <div className="app-card p-5">
        <p className="mb-3 text-sm text-ink/60">A cost centre is a label you put on income and costs, for example one per farm or flock, and one for the feed mill. Pick it on invoices, bills, expenses and journal lines, then see profit for each in Reports. Using it is always optional; anything left untagged shows as “Unassigned”.</p>
        {rows.length === 0 ? <p className="text-sm text-ink/55">No cost centres yet.</p> : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50"><tr><th className="py-2">Code</th><th>Name</th><th>Status</th><th /></tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 font-mono font-semibold">{r.code}</td>
                  <td>{r.name}</td>
                  <td><Badge variant={r.isActive ? "success" : "neutral"}>{r.isActive ? "In use" : "Switched off"}</Badge></td>
                  <td className="text-right">{canEdit && <button className="text-xs font-semibold text-brand hover:underline" disabled={busy} onClick={() => void run(() => finSend("PATCH", `/cost-centres/${r.id}`, { isActive: !r.isActive }))}>{r.isActive ? "Switch off" : "Switch on"}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {canEdit && (
        <form onSubmit={add} className="app-card grid gap-3 p-5 sm:grid-cols-4">
          <FormField label="Code" required><input className={control} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={20} placeholder="FARM1" required /></FormField>
          <div className="sm:col-span-2"><FormField label="Name" required><input className={control} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Esaso farm" required /></FormField></div>
          <div className="flex items-end"><button className="app-button-primary" disabled={busy || !code.trim() || name.trim().length < 2}>Add</button></div>
        </form>
      )}
    </div>
  );
}

type Report = { from: string; to: string; rows: { id: string | null; code: string; name: string; income: number; expenses: number; profit: number }[]; total: { income: number; expenses: number; profit: number } };

export function FinCostCentreReportPage() {
  useFinHeader("Profit by cost centre", "Income, costs and profit for each farm, flock or department");
  const [from, setFrom] = useState(`${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today());
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    finGet<Report>(`/reports/cost-centres?from=${from}&to=${to}`).then((r) => live && setData(r.data)).catch((e) => live && setError(errMsg(e, "Could not load the report.")));
    return () => {
      live = false;
    };
  }, [from, to]);
  return (
    <FinGuard permission="fin.reports.view">
      <div className="space-y-4">
        <div className="app-card flex flex-wrap items-end gap-3 p-4">
          <FormField label="From"><input type="date" className="app-control" value={from} onChange={(e) => setFrom(e.target.value)} /></FormField>
          <FormField label="To"><input type="date" className="app-control" value={to} onChange={(e) => setTo(e.target.value)} /></FormField>
        </div>
        <ErrorNote message={error} />
        {!data ? <div className="flex justify-center py-12"><Spinner /></div> : (
          <div className="app-card overflow-x-auto p-5">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50"><tr><th className="py-2">Cost centre</th><th className="text-right">Income</th><th className="text-right">Costs</th><th className="text-right">Profit</th></tr></thead>
              <tbody className="divide-y divide-line">
                {data.rows.map((r) => (
                  <tr key={r.id ?? "none"}>
                    <td className="py-2">{r.code ? <span className="mr-2 font-mono text-xs text-ink/50">{r.code}</span> : null}{r.name}</td>
                    <td className="text-right tabular-nums">{amount(r.income)}</td>
                    <td className="text-right tabular-nums">{amount(r.expenses)}</td>
                    <td className={`text-right font-semibold tabular-nums ${r.profit < 0 ? "text-red-600" : ""}`}>{amount(r.profit)}</td>
                  </tr>
                ))}
                <tr className="bg-field/50 font-bold"><td className="py-2">Total (same as the profit and loss)</td><td className="text-right tabular-nums">{amount(data.total.income)}</td><td className="text-right tabular-nums">{amount(data.total.expenses)}</td><td className="text-right tabular-nums">{amount(data.total.profit)}</td></tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </FinGuard>
  );
}

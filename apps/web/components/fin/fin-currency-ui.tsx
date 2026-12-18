"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { FormField } from "../form-field";
import { Badge, EmptyState, Spinner } from "../ui";
import { errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import { currencyCode } from "../../lib/money";

const control = "app-control w-full";

export type CurrencyRow = { id: string; code: string; name: string; symbol: string | null; isActive: boolean; latestRate: string | null; latestRateDate: string | null };
export type CurrencyList = { base: string; currencies: CurrencyRow[] };
type RateRow = { id: string; currency: string; rateDate: string; rate: string; source: string; note: string | null };

/** The base currency and the active foreign currencies the company trades in. */
export function useCurrencies() {
  const [data, setData] = useState<CurrencyList>({ base: currencyCode(), currencies: [] });
  useEffect(() => {
    let live = true;
    finGet<CurrencyList>("/currencies").then((r) => live && setData(r.data)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return { base: data.base, foreign: data.currencies.filter((c) => c.isActive) };
}

/** Currency + exchange-rate pair for a document form. Suggests the saved rate for the document date; the rate stays editable. */
export function CurrencyRateFields({ currency, rate, date, disabled, onChange }: { currency: string; rate: string; date: string; disabled?: boolean; onChange: (currency: string, rate: string) => void }) {
  const { base, foreign } = useCurrencies();
  const [hint, setHint] = useState("");
  const isForeign = !!currency && currency !== base;

  useEffect(() => {
    if (!isForeign || disabled || !date) {
      setHint("");
      return;
    }
    let live = true;
    finGet<{ rate: string | null; rateDate: string | null }>(`/currencies/rate?currency=${currency}&date=${date}`)
      .then((r) => {
        if (!live) return;
        if (r.data.rate) {
          setHint(`Saved rate on ${r.data.rateDate}: ${Number(r.data.rate)}`);
          if (!rate) onChange(currency, String(Number(r.data.rate)));
        } else setHint("No saved rate for this date. Type the rate or add one in Settings › Currencies.");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line
  }, [currency, date, isForeign, disabled]);

  if (foreign.length === 0 && !isForeign) return null;
  const options = [base, ...foreign.map((c) => c.code)];
  if (isForeign && !options.includes(currency)) options.push(currency);
  return (
    <>
      <FormField label="Currency">
        <select className={control} value={currency || base} disabled={disabled} onChange={(e) => onChange(e.target.value, "")}>
          {options.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </FormField>
      {isForeign && (
        <FormField label={`Rate (1 ${currency} = ? ${base})`} hint={hint || undefined}>
          <input className={control} inputMode="decimal" value={rate} disabled={disabled} onChange={(e) => onChange(currency, e.target.value)} placeholder="0.0000" required />
        </FormField>
      )}
    </>
  );
}

/** Worth in the base currency, shown under a foreign amount. */
export function BaseValueNote({ currency, base, rate, baseTotal }: { currency?: string; base: string; rate?: string; baseTotal?: string }) {
  if (!currency || currency === base) return null;
  return <p className="text-xs text-ink/55">Booked at {Number(rate)} {base} per {currency}{baseTotal ? ` = ${base} ${Number(baseTotal).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ""}</p>;
}

export function FinCurrenciesPage() {
  useFinHeader("Currencies & rates", "Foreign currencies you invoice or buy in, and their exchange rates");
  return (
    <FinGuard permission="fin.settings.view">
      <Body />
    </FinGuard>
  );
}

function Body() {
  const canEdit = useFinPermission("fin.settings.settings");
  const [list, setList] = useState<CurrencyList | null>(null);
  const [rates, setRates] = useState<RateRow[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [rCur, setRCur] = useState("");
  const [rDate, setRDate] = useState(today());
  const [rVal, setRVal] = useState("");
  const [bulk, setBulk] = useState("");

  const load = useCallback(async () => {
    try {
      const [c, r] = await Promise.all([finGet<CurrencyList>("/currencies"), finGet<RateRow[]>("/currencies/rates")]);
      setList(c.data);
      setRates(r.data);
    } catch (e) {
      setError(errMsg(e, "Could not load currencies."));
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

  const addCurrency = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await finSend("POST", "/currencies", { code: code.trim().toUpperCase(), name: name.trim(), ...(symbol.trim() ? { symbol: symbol.trim() } : {}) });
      setCode("");
      setName("");
      setSymbol("");
    });
  };
  const addRate = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await finSend("POST", "/currencies/rates", { currency: rCur, rateDate: rDate, rate: rVal.trim() });
      setRVal("");
    });
  };
  const addBulk = (e: FormEvent) => {
    e.preventDefault();
    // One rate per line: CODE, date (YYYY-MM-DD), rate. Commas, tabs or spaces between.
    const rows = bulk
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => l.split(/[,\t ]+/))
      .map(([currency, rateDate, rate]) => ({ currency, rateDate, rate }));
    if (rows.length === 0) return;
    void run(async () => {
      await finSend("POST", "/currencies/rates/bulk", { rows });
      setBulk("");
    });
  };

  if (!list) return <div className="app-card p-8 text-center"><Spinner /></div>;
  const foreign = list.currencies;
  return (
    <div className="space-y-5">
      <ErrorNote message={error} />
      <div className="app-card p-5">
        <h3 className="text-sm font-bold">Your books are kept in {list.base}</h3>
        <p className="mt-1 text-sm text-ink/60">Add a foreign currency, then give it exchange rates (how many {list.base} one unit is worth). Invoices and bills in that currency are converted at the rate for their date. Rates already saved are never changed: to correct one, add a new rate for the same day.</p>
        {foreign.length === 0 ? (
          <EmptyState icon={Plus} title="No foreign currencies yet" description="Add one below, for example USD." />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-sm">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50"><tr><th className="py-2">Code</th><th>Name</th><th className="text-right">Latest rate</th><th>As at</th><th>Status</th><th /></tr></thead>
              <tbody className="divide-y divide-line">
                {foreign.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 font-mono font-semibold">{c.code}</td>
                    <td>{c.name}{c.symbol ? ` (${c.symbol})` : ""}</td>
                    <td className="text-right tabular-nums">{c.latestRate ? Number(c.latestRate) : "-"}</td>
                    <td>{c.latestRateDate ?? ""}</td>
                    <td><Badge variant={c.isActive ? "success" : "neutral"}>{c.isActive ? "In use" : "Switched off"}</Badge></td>
                    <td className="text-right">{canEdit && <button className="text-xs font-semibold text-brand hover:underline" disabled={busy} onClick={() => void run(() => finSend("PATCH", `/currencies/${c.id}`, { isActive: !c.isActive }))}>{c.isActive ? "Switch off" : "Switch on"}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {canEdit && (
        <div className="grid gap-5 lg:grid-cols-2">
          <form onSubmit={addCurrency} className="app-card grid gap-3 p-5">
            <h3 className="text-sm font-bold">Add a currency</h3>
            <div className="grid grid-cols-3 gap-3">
              <FormField label="Code" required><input className={control} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 3))} maxLength={3} placeholder="USD" required /></FormField>
              <div className="col-span-2"><FormField label="Name" required><input className={control} value={name} onChange={(e) => setName(e.target.value)} placeholder="US Dollar" required /></FormField></div>
            </div>
            <FormField label="Symbol (optional)"><input className={control} value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={8} placeholder="$" /></FormField>
            <div><button className="app-button-primary" disabled={busy || code.length !== 3 || name.trim().length < 2}>Add currency</button></div>
          </form>

          <form onSubmit={addRate} className="app-card grid gap-3 p-5">
            <h3 className="text-sm font-bold">Add an exchange rate</h3>
            <div className="grid grid-cols-3 gap-3">
              <FormField label="Currency" required>
                <select className={control} value={rCur} onChange={(e) => setRCur(e.target.value)} required>
                  <option value="">Choose…</option>
                  {foreign.map((c) => <option key={c.id} value={c.code}>{c.code}</option>)}
                </select>
              </FormField>
              <FormField label="Date" required><input type="date" className={control} value={rDate} onChange={(e) => setRDate(e.target.value)} required /></FormField>
              <FormField label={`${list.base} per 1 unit`} required><input className={control} inputMode="decimal" value={rVal} onChange={(e) => setRVal(e.target.value)} placeholder="15.50" required /></FormField>
            </div>
            <div><button className="app-button-primary" disabled={busy || !rCur || !rVal.trim()}>Save rate</button></div>
          </form>

          <form onSubmit={addBulk} className="app-card grid gap-3 p-5 lg:col-span-2">
            <h3 className="text-sm font-bold">Paste many rates</h3>
            <p className="text-xs text-ink/55">One per line: currency, date (YYYY-MM-DD), rate. For example <span className="font-mono">USD 2026-12-01 15.62</span></p>
            <textarea className={`${control} min-h-24 py-2 font-mono text-xs`} value={bulk} onChange={(e) => setBulk(e.target.value)} />
            <div><button className="app-button-secondary" disabled={busy || !bulk.trim()}>Save rates</button></div>
          </form>
        </div>
      )}

      <div className="app-card p-5">
        <h3 className="text-sm font-bold">Rate history</h3>
        {rates.length === 0 ? <p className="mt-2 text-sm text-ink/55">No rates saved yet.</p> : (
          <div className="mt-3 max-h-96 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-surface text-xs uppercase tracking-wide text-ink/50"><tr><th className="py-2">Date</th><th>Currency</th><th className="text-right">Rate</th><th>Source</th></tr></thead>
              <tbody className="divide-y divide-line">
                {rates.map((r) => <tr key={r.id}><td className="py-1.5">{r.rateDate}</td><td>{r.currency}</td><td className="text-right tabular-nums">{Number(r.rate)}</td><td className="text-ink/55">{r.source}</td></tr>)}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

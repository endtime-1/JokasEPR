"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowDownLeft, ArrowLeft, ArrowRightLeft, ArrowUpRight, Download, PenLine, Printer } from "lucide-react";
import { downloadRowsAsCsv } from "../../lib/api";
import { Modal, Spinner } from "../ui";
import { AccountType, FinAccount, TYPE_LABEL, amount, amountOrBlank, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";

type LedgerRow = { entryId: string; reference: string; date: string; description: string; entryStatus: string; debit: number; credit: number; balance: number };
type LedgerData = { account: { id: string; code: string; name: string; type: AccountType }; openingBalance: number; closingBalance: number; rows: LedgerRow[] };
type PayAccount = { id: string; name: string; type: "CASH" | "BANK" | "MOBILE_MONEY"; isActive: boolean; ledgerAccount: { id: string } };
type Action = "spend" | "receive" | "transfer" | "expense" | "income";

const TITLES: Record<Action, string> = { spend: "Spend money from this account", receive: "Money received into this account", transfer: "Move money", expense: "Record an expense", income: "Record income" };
const newKey = () => `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** One account as a working page: its balance, everything that went through it, and the entries you can make from here. */
export function FinAccountPage({ accountId, initialFrom, initialTo }: { accountId: string; initialFrom?: string; initialTo?: string }) {
  const canExpense = useFinPermission("fin.purchases.create");
  const canBank = useFinPermission("fin.banking.post");
  const canJournal = useFinPermission("fin.accounting.create");
  const canSetUp = useFinPermission("fin.banking.create");
  const [from, setFrom] = useState(initialFrom ?? "");
  const [to, setTo] = useState(initialTo ?? "");
  const [data, setData] = useState<LedgerData | null>(null);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [pay, setPay] = useState<PayAccount[]>([]);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  useFinHeader(data ? data.account.name : "Account", data ? `${data.account.code} · ${TYPE_LABEL[data.account.type]}` : "");

  const load = useCallback(() => {
    const q = new URLSearchParams();
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    finGet<LedgerData>(`/accounting/reports/account-ledger/${accountId}?${q.toString()}`)
      .then((r) => { setData(r.data); setError(""); })
      .catch((e) => setError(errMsg(e, "Could not load the account.")));
  }, [accountId, from, to]);
  const loadPay = useCallback(() => {
    finGet<PayAccount[]>("/banking/accounts").then((r) => setPay(r.data.filter((a) => a.isActive))).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useEffect(loadPay, [loadPay]);
  useEffect(() => {
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setAccounts(r.data)).catch(() => undefined);
  }, []);

  const info = accounts.find((a) => a.id === accountId);
  const money = pay.find((p) => p.ledgerAccount.id === accountId);
  const looksLikeCash = !money && info?.systemRole && ["cash", "petty_cash", "bank", "mobile_money"].includes(info.systemRole);
  const type = data?.account.type;
  // Assets and expenses grow on the debit side; liabilities, equity and income on the credit side.
  const sign = type === "ASSET" || type === "EXPENSE" ? 1 : -1;

  function setUpAsMoney() {
    if (!info) return;
    const kind = info.systemRole === "bank" ? "BANK" : info.systemRole === "mobile_money" ? "MOBILE_MONEY" : "CASH";
    finSend("POST", "/banking/accounts", { name: info.name, type: kind, ledgerAccountId: info.id })
      .then(() => { setNote("Ready. You can now spend from this account, receive into it and transfer."); loadPay(); })
      .catch((e) => setError(errMsg(e)));
  }

  const button = (key: Action, label: string, icon: React.ReactNode, primary = false) => (
    <button type="button" className={primary ? "app-button-primary" : "app-button-secondary"} onClick={() => { setNote(""); setAction(key); }}>
      {icon} {label}
    </button>
  );

  return (
    <FinGuard permission="fin.accounting.view">
      <div className="space-y-4">
        <Link href="/fin/accounting/chart-of-accounts" className="inline-flex items-center gap-1 text-sm text-ink/60 hover:underline print:hidden">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Chart of accounts
        </Link>

        {data && (
          <div className="app-card flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <p className="text-xs uppercase tracking-wide text-ink/50">{money ? "Money in this account" : "Balance"}{to ? ` at ${to}` : ""}</p>
              <p className="text-3xl font-bold tabular-nums text-ink">{amount(data.closingBalance * sign)}</p>
            </div>
            <div className="flex flex-wrap gap-2 print:hidden">
              {money && canExpense && button("spend", "Spend", <ArrowUpRight className="h-4 w-4" aria-hidden />, true)}
              {money && canBank && button("receive", "Receive", <ArrowDownLeft className="h-4 w-4" aria-hidden />)}
              {money && canBank && button("transfer", "Transfer", <ArrowRightLeft className="h-4 w-4" aria-hidden />)}
              {type === "EXPENSE" && canExpense && button("expense", "Record expense", <ArrowUpRight className="h-4 w-4" aria-hidden />, true)}
              {type === "REVENUE" && canBank && button("income", "Record income", <ArrowDownLeft className="h-4 w-4" aria-hidden />, true)}
              {looksLikeCash && canSetUp && <button type="button" className="app-button-primary" onClick={setUpAsMoney}>Start using this account</button>}
              {canJournal && <Link href="/fin/accounting/journals/new" className="app-button-secondary"><PenLine className="h-4 w-4" aria-hidden /> Journal entry</Link>}
            </div>
          </div>
        )}
        {looksLikeCash && <p className="text-sm text-ink/60">This is a money account that has not been set up yet. Press &quot;Start using this account&quot; once, and the Spend, Receive and Transfer buttons appear.</p>}
        {note && <p className="rounded-lg border border-line bg-field px-4 py-3 text-sm text-ink/70">{note}</p>}
        <ErrorNote message={error} />

        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <label className="grid gap-1 text-xs text-ink/55">From<input type="date" className="app-control" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="grid gap-1 text-xs text-ink/55">To<input type="date" className="app-control" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <div className="flex-1" />
          {data && <button className="app-button-secondary" onClick={() => downloadRowsAsCsv(`${data.account.code}-${today()}.csv`, [{ key: "date", label: "Date" }, { key: "reference", label: "Reference" }, { key: "description", label: "Description" }, { key: "debit", label: "Debit" }, { key: "credit", label: "Credit" }, { key: "balance", label: "Balance" }], data.rows)}><Download className="h-4 w-4" aria-hidden /> CSV</button>}
          <button className="app-button-secondary" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</button>
        </div>

        {!data && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {data && (
          <div className="app-card overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-ink/50">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Details</th>
                  <th className="px-3 py-3 text-right">{money ? "Money in" : "Debit"}</th>
                  <th className="px-3 py-3 text-right">{money ? "Money out" : "Credit"}</th>
                  <th className="px-3 py-3 text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {from && <tr className="bg-field/40"><td className="px-4 py-2" colSpan={4}>Opening balance</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{amount(data.openingBalance * sign)}</td></tr>}
                {data.rows.map((r, i) => (
                  <tr key={`${r.entryId}-${i}`}>
                    <td className="whitespace-nowrap px-4 py-2">{r.date}</td>
                    <td className="px-4 py-2">
                      {r.description}{r.entryStatus === "REVERSED" && <span className="ml-2 text-xs text-ink/45">(reversed)</span>}
                      <Link className="block font-mono text-xs text-brand hover:underline" href={`/fin/accounting/journals/${r.entryId}`}>{r.reference}</Link>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{amountOrBlank(r.debit)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{amountOrBlank(r.credit)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{amount(r.balance * sign)}</td>
                  </tr>
                ))}
                {data.rows.length === 0 && <tr><td colSpan={5} className="px-4 py-10 text-center text-ink/50">Nothing has gone through this account yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {action && data && <EntryModal action={action} accountId={accountId} money={money} pay={pay} accounts={accounts} onClose={() => setAction(null)} onDone={(message) => { setAction(null); setNote(message); load(); }} />}
    </FinGuard>
  );
}

function EntryModal({ action, accountId, money, pay, accounts, onClose, onDone }: { action: Action; accountId: string; money?: PayAccount; pay: PayAccount[]; accounts: FinAccount[]; onClose: () => void; onDone: (message: string) => void }) {
  const [other, setOther] = useState("");
  const [value, setValue] = useState("");
  const [date, setDate] = useState(today());
  const [text, setText] = useState("");
  const [who, setWho] = useState("");
  const [direction, setDirection] = useState<"out" | "in">("out");
  const [key] = useState(newKey);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const usable = (t: AccountType) => accounts.filter((a) => a.type === t && a.isPostable && a.isActive);
  const otherLabel = { spend: "What was it for?", receive: "Kind of income", transfer: direction === "out" ? "Move to" : "Take from", expense: "Paid from", income: "Money went into" }[action];
  const options =
    action === "spend" ? usable("EXPENSE").map((a) => ({ id: a.id, name: a.name }))
    : action === "receive" ? usable("REVENUE").map((a) => ({ id: a.id, name: a.name }))
    : pay.filter((p) => p.id !== money?.id).map((p) => ({ id: p.id, name: p.name }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (action === "transfer") {
        await finSend("POST", "/banking/transfers", { transferDate: date, fromPaymentAccountId: direction === "out" ? money!.id : other, toPaymentAccountId: direction === "out" ? other : money!.id, amount: value });
        onDone("Money moved.");
      } else if (action === "spend" || action === "expense") {
        const paying = action === "spend" ? money! : pay.find((p) => p.id === other)!;
        const r = await finSend<{ status: string }>("POST", "/purchases/expenses", {
          expenseDate: date,
          accountId: action === "spend" ? other : accountId,
          description: text.trim(),
          payeeName: who.trim() || undefined,
          amount: value,
          paidFromAccountId: paying.ledgerAccount.id,
          method: paying.type === "BANK" ? "BANK_TRANSFER" : paying.type
        });
        onDone(r.data.status === "PENDING" ? "Saved. It is above the approval limit, so someone else must approve it under Purchases, Expenses." : "Expense recorded.");
      } else {
        await finSend("POST", "/other-income", { date, amount: value, accountId: action === "income" ? accountId : other, paymentAccountId: action === "income" ? other : money!.id, description: text.trim(), receivedFrom: who.trim() || undefined, clientKey: key });
        onDone("Income recorded.");
      }
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={TITLES[action]}>
      <form onSubmit={save} className="space-y-3 text-sm">
        <ErrorNote message={error} />
        {action === "transfer" && (
          <label className="grid gap-1">Direction
            <select className="app-control" value={direction} onChange={(e) => setDirection(e.target.value as "out" | "in")}>
              <option value="out">Out of this account</option>
              <option value="in">Into this account</option>
            </select>
          </label>
        )}
        <label className="grid gap-1">{otherLabel}
          <select className="app-control" value={other} onChange={(e) => setOther(e.target.value)} required>
            <option value="">Choose</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        {action !== "transfer" && (
          <>
            <label className="grid gap-1">Description<input className="app-control" value={text} onChange={(e) => setText(e.target.value)} minLength={2} required /></label>
            <label className="grid gap-1">{action === "spend" || action === "expense" ? "Paid to (optional)" : "Received from (optional)"}<input className="app-control" value={who} onChange={(e) => setWho(e.target.value)} /></label>
          </>
        )}
        <div className="flex flex-wrap gap-3">
          <label className="grid flex-1 gap-1">Amount<input className="app-control" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} required /></label>
          <label className="grid flex-1 gap-1">Date<input type="date" className="app-control" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
        </div>
        <p className="text-xs text-ink/55">Saved entries go into the books. They can be reversed later, never deleted.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="app-button-secondary" onClick={onClose}>Cancel</button>
          <button className="app-button-primary" disabled={busy}>{busy ? <Spinner size="sm" /> : null} Save</button>
        </div>
      </form>
    </Modal>
  );
}

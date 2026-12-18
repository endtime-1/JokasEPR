"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { FormField } from "../form-field";
import { Badge, ConfirmModal, Modal, Spinner } from "../ui";
import { errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { control, money } from "./fin-sales-parts";
import { VoidModal } from "./fin-sales-invoice-pages";
import { useFinHeader } from "./fin-shell";
import { CostCentreField } from "./fin-cost-centre-ui";
import { PurchasesTabs, SupplierSelect, usePurchaseLookups } from "./fin-purchases-pages";
import { AttachmentsPanel } from "./fin-purchases-extras";
import { currencyCode } from "../../lib/money";

type ExpenseStatus = "PENDING" | "POSTED" | "REJECTED" | "VOID";
const STATUS_LABEL: Record<ExpenseStatus, string> = { PENDING: "Waiting for approval", POSTED: "Posted", REJECTED: "Rejected", VOID: "Void" };
const STATUS_VARIANT: Record<ExpenseStatus, "neutral" | "info" | "warning" | "success" | "danger"> = { PENDING: "warning", POSTED: "success", REJECTED: "danger", VOID: "neutral" };
const METHODS = [["CASH", "Cash"], ["MOBILE_MONEY", "Mobile money"], ["BANK_TRANSFER", "Bank transfer"], ["CHEQUE", "Cheque"], ["CARD", "Card"]] as const;

type Expense = {
  id: string;
  number: string;
  payeeName: string;
  expenseDate: string;
  description: string;
  amount: string;
  taxAmount: string;
  total: string;
  method: string;
  reference: string | null;
  notes: string | null;
  status: ExpenseStatus;
  rejectedReason: string | null;
  voidReason: string | null;
  createdById: string | null;
  approvedById: string | null;
};

// ─── expenses ────────────────────────────────────────────────────────────────

export function FinExpensesPage() {
  useFinHeader("Purchases", "Things paid for straight away, with approval above a limit");
  const canCreate = useFinPermission("fin.purchases.create");
  const canApprove = useFinPermission("fin.purchases.approve");
  const canVoid = useFinPermission("fin.purchases.void");
  const [rows, setRows] = useState<Expense[]>([]);
  const [totals, setTotals] = useState<Record<string, string | number>>({});
  const [limit, setLimit] = useState("");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState<"" | "new" | "limit">("");
  const [selected, setSelected] = useState<Expense | null>(null);
  const [action, setAction] = useState<"" | "reject" | "void" | "delete">("");
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    const q = new URLSearchParams({ take: "100", status });
    if (search.trim()) q.set("search", search.trim());
    finGet<Expense[]>(`/purchases/expenses?${q.toString()}`)
      .then((r) => {
        setRows(r.data);
        setTotals((r.meta as { totals?: Record<string, string | number> } | undefined)?.totals ?? {});
        setError("");
      })
      .catch((e) => setError(errMsg(e, "Could not load the expenses.")))
      .finally(() => setLoading(false));
    finGet<{ expenseApprovalLimit: string }>("/purchases/settings").then((r) => setLimit(r.data.expenseApprovalLimit)).catch(() => undefined);
  }, [status, search]);
  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  async function approve(e: Expense) {
    setBusy(e.id);
    setError("");
    try {
      await finSend("POST", `/purchases/expenses/${e.id}/approve`);
      setSelected(null);
      load();
    } catch (err) {
      setError(errMsg(err, "Could not approve it."));
    } finally {
      setBusy("");
    }
  }
  async function remove(e: Expense) {
    setBusy(e.id);
    try {
      await finSend("DELETE", `/purchases/expenses/${e.id}`);
      setAction("");
      setSelected(null);
      load();
    } catch (err) {
      setError(errMsg(err, "Could not delete it."));
      setAction("");
    } finally {
      setBusy("");
    }
  }

  return (
    <FinGuard permission="fin.purchases.view">
      <PurchasesTabs />
      <div className="space-y-4">
        <ErrorNote message={error} />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <div className="app-card p-4"><p className="text-xs uppercase tracking-wide text-ink/45">Posted (this list)</p><p className="mt-1 text-xl font-bold tabular-nums">{money(String(totals.posted ?? "0"))}</p></div>
          <div className="app-card p-4"><p className="text-xs uppercase tracking-wide text-ink/45">Waiting for approval</p><p className={`mt-1 text-xl font-bold tabular-nums ${Number(totals.pendingCount) > 0 ? "text-amber-600" : ""}`}>{Number(totals.pendingCount ?? 0)} · {money(String(totals.pendingAmount ?? "0"))}</p></div>
          <div className="app-card col-span-2 p-4 lg:col-span-1">
            <p className="text-xs uppercase tracking-wide text-ink/45">Approval limit</p>
            <p className="mt-1 text-xl font-bold tabular-nums">{limit ? money(limit) : ""}</p>
            <p className="text-xs text-ink/50">Above this, someone else must approve.{canApprove && <> <button className="font-medium text-brand hover:underline" onClick={() => setModal("limit")}>Change</button></>}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <input className="app-control w-64" placeholder="Search number, who was paid, description" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search expenses" />
          <select className="app-control" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="all">All statuses</option>
            <option value="pending">Waiting for approval</option>
            <option value="posted">Posted</option>
            <option value="rejected">Rejected</option>
            <option value="void">Void</option>
          </select>
          <div className="flex-1" />
          {canCreate && <button className="app-button-primary" onClick={() => setModal("new")}><Plus className="h-4 w-4" aria-hidden /> New expense</button>}
        </div>
        <div className="app-card overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
              <tr><th className="px-4 py-3">Number</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Paid to</th><th className="px-4 py-3">For</th><th className="px-4 py-3 text-right">Total</th><th className="px-4 py-3">Status</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-field/60" onClick={() => setSelected(r)}>
                  <td className="px-4 py-2.5 font-semibold text-brand">{r.number}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{r.expenseDate}</td>
                  <td className="px-4 py-2.5">{r.payeeName}</td>
                  <td className="px-4 py-2.5">{r.description}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{money(r.total)}</td>
                  <td className="px-4 py-2.5"><Badge variant={STATUS_VARIANT[r.status]}>{STATUS_LABEL[r.status]}</Badge></td>
                </tr>
              ))}
              {loading && rows.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center"><Spinner /></td></tr>}
              {!loading && rows.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center text-ink/50">No expenses found.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <NewExpenseModal open={modal === "new"} onClose={() => setModal("")} onDone={() => { setModal(""); load(); }} />
      <LimitModal open={modal === "limit"} current={limit} onClose={() => setModal("")} onDone={() => { setModal(""); load(); }} />

      <Modal open={!!selected} onClose={() => setSelected(null)} title={selected ? `${selected.number} · ${selected.payeeName}` : ""} size="md">
        {selected && (
          <div className="grid gap-4">
            <div className="flex items-center gap-2"><Badge variant={STATUS_VARIANT[selected.status]}>{STATUS_LABEL[selected.status]}</Badge><span className="text-sm text-ink/60">{selected.expenseDate} · {METHODS.find((m) => m[0] === selected.method)?.[1] ?? selected.method}</span></div>
            <p className="text-sm">{selected.description}</p>
            <dl className="grid grid-cols-3 gap-3 text-sm">
              <div><dt className="text-xs uppercase text-ink/45">Amount</dt><dd className="tabular-nums">{money(selected.amount)}</dd></div>
              <div><dt className="text-xs uppercase text-ink/45">Tax</dt><dd className="tabular-nums">{money(selected.taxAmount)}</dd></div>
              <div><dt className="text-xs uppercase text-ink/45">Total</dt><dd className="font-bold tabular-nums">{money(selected.total)}</dd></div>
            </dl>
            {selected.reference && <p className="text-sm text-ink/60">Reference: {selected.reference}</p>}
            {selected.status === "REJECTED" && <p className="text-sm text-red-600">Rejected: {selected.rejectedReason}</p>}
            {selected.status === "VOID" && <p className="text-sm text-ink/60">Void: {selected.voidReason}</p>}
            <AttachmentsPanel type="EXPENSE" entityId={selected.id} />
            <div className="flex flex-wrap justify-end gap-2">
              {selected.status === "PENDING" && canApprove && (
                <>
                  <button className="app-button-danger" onClick={() => setAction("reject")}>Reject</button>
                  <button className="app-button-primary" disabled={busy === selected.id} onClick={() => void approve(selected)}>{busy === selected.id ? <Spinner size="xs" /> : null} Approve &amp; post</button>
                </>
              )}
              {(selected.status === "PENDING" || selected.status === "REJECTED") && canCreate && <button className="app-button-secondary" onClick={() => setAction("delete")}>Delete</button>}
              {selected.status === "POSTED" && canVoid && <button className="app-button-danger" onClick={() => setAction("void")}>Void</button>}
            </div>
            {selected.status === "PENDING" && <p className="text-xs text-ink/45">Whoever entered an expense cannot approve it themselves.</p>}
          </div>
        )}
      </Modal>
      {selected && (
        <>
          <VoidModal open={action === "reject"} title={`Reject ${selected.number}`} text="The expense is not posted and stays on record as rejected. Say why." path={`/purchases/expenses/${selected.id}/reject`} onClose={() => setAction("")} onDone={() => { setAction(""); setSelected(null); load(); }} />
          <VoidModal open={action === "void"} title={`Void ${selected.number}`} text="This posts an exact reversing entry and cancels the expense." path={`/purchases/expenses/${selected.id}/void`} onClose={() => setAction("")} onDone={() => { setAction(""); setSelected(null); load(); }} />
          <ConfirmModal open={action === "delete"} title="Delete this expense?" message="It was never posted to the books, so nothing else changes." confirmLabel="Delete" loading={busy === selected.id} onConfirm={() => void remove(selected)} onClose={() => setAction("")} />
        </>
      )}
    </FinGuard>
  );
}

function LimitModal({ open, current, onClose, onDone }: { open: boolean; current: string; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setValue(current);
      setError("");
    }
  }, [open, current]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await finSend("PUT", "/purchases/settings", { expenseApprovalLimit: value.trim() });
      onDone();
    } catch (err) {
      setError(errMsg(err, "Could not save the limit."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onClose} title="Expense approval limit" size="sm">
      <form onSubmit={submit} className="grid gap-4">
        <p className="text-sm text-ink/65">An expense above this amount waits until a different person approves it. Use 0 to send every expense for approval.</p>
        <FormField label={`Limit (${currencyCode()})`} required><input className={control} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} required autoFocus /></FormField>
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className="app-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="app-button-primary" disabled={busy || !value.trim()}>{busy ? <Spinner size="xs" /> : null} Save</button>
        </div>
      </form>
    </Modal>
  );
}

function NewExpenseModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { expense, moneyAccounts, taxCodes } = usePurchaseLookups();
  const [contactId, setContactId] = useState("");
  const [payee, setPayee] = useState("");
  const [date, setDate] = useState(today());
  const [accountId, setAccountId] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [taxCodeId, setTaxCodeId] = useState("");
  const [costCentreId, setCostCentreId] = useState("");
  const [paidFrom, setPaidFrom] = useState("");
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setContactId(""); setPayee(""); setDate(today()); setAccountId(""); setDescription(""); setAmount(""); setTaxCodeId(""); setPaidFrom(""); setMethod("CASH"); setReference(""); setError("");
    }
  }, [open]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await finSend("POST", "/purchases/expenses", {
        contactId: contactId || null,
        payeeName: payee.trim() || null,
        expenseDate: date,
        accountId,
        description: description.trim(),
        amount: amount.trim(),
        taxCodeId: taxCodeId || null,
        costCentreId: costCentreId || null,
        paidFromAccountId: paidFrom,
        method,
        reference: reference.trim() || null
      });
      onDone();
    } catch (err) {
      setError(errMsg(err, "Could not record the expense."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="New expense" size="lg">
      <form onSubmit={submit} className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Supplier (optional)"><SupplierSelect value={contactId} onChange={setContactId} /></FormField>
          <FormField label="Paid to" hint="If not a saved supplier, type the name"><input className={control} value={payee} onChange={(e) => setPayee(e.target.value)} maxLength={160} /></FormField>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Date" required><input type="date" className={control} value={date} onChange={(e) => setDate(e.target.value)} required /></FormField>
          <FormField label="Expense account" required>
            <select className={control} value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
              <option value="">Choose…</option>
              {expense.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
          </FormField>
          <FormField label="Amount before tax" required><input className={control} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required placeholder="0.00" /></FormField>
        </div>
        <FormField label="What was it for?" required><input className={control} value={description} onChange={(e) => setDescription(e.target.value)} minLength={2} maxLength={300} required /></FormField>
        <CostCentreField value={costCentreId} onChange={setCostCentreId} />
        <div className="grid gap-4 sm:grid-cols-4">
          <FormField label="Tax">
            <select className={control} value={taxCodeId} onChange={(e) => setTaxCodeId(e.target.value)}>
              <option value="">No tax</option>
              {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code}</option>)}
            </select>
          </FormField>
          <FormField label="Method" required><select className={control} value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></FormField>
          <FormField label="Paid from" required>
            <select className={control} value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)} required>
              <option value="">Choose…</option>
              {moneyAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
          </FormField>
          <FormField label="Reference"><input className={control} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} /></FormField>
        </div>
        <p className="text-xs text-ink/45">Above the approval limit this waits for someone else to approve it. You can attach the receipt after saving.</p>
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className="app-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="app-button-primary" disabled={busy || !accountId || !paidFrom || !amount.trim() || (!contactId && !payee.trim())}>{busy ? <Spinner size="xs" /> : null} Save expense</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── debit notes list ────────────────────────────────────────────────────────

type DebitNote = {
  id: string;
  number: string;
  billId: string;
  billNumber: string | null;
  debitDate: string;
  reason: string;
  total: string;
  status: "POSTED" | "VOID";
  voidReason: string | null;
  contact: { id: string; name: string } | null;
};

export function FinDebitNotesPage() {
  useFinHeader("Purchases", "Credits from suppliers for goods sent back or price cuts");
  const canVoid = useFinPermission("fin.purchases.void");
  const [rows, setRows] = useState<DebitNote[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [voiding, setVoiding] = useState<DebitNote | null>(null);
  const load = useCallback(() => {
    finGet<DebitNote[]>("/purchases/debit-notes?take=100")
      .then((r) => { setRows(r.data); setError(""); })
      .catch((e) => setError(errMsg(e, "Could not load the debit notes.")))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => load(), [load]);
  return (
    <FinGuard permission="fin.purchases.view">
      <PurchasesTabs />
      <div className="space-y-4">
        <ErrorNote message={error} />
        <p className="text-sm text-ink/60">Debit notes are raised from a bill: open the bill and choose <span className="font-medium">Debit note</span>.</p>
        <div className="app-card overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
              <tr><th className="px-4 py-3">Number</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Supplier</th><th className="px-4 py-3">Bill</th><th className="px-4 py-3">Reason</th><th className="px-4 py-3 text-right">Total</th><th className="px-4 py-3">Status</th><th /></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-field/60">
                  <td className="px-4 py-2.5 font-semibold">{r.number}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{r.debitDate}</td>
                  <td className="px-4 py-2.5">{r.contact?.name}</td>
                  <td className="px-4 py-2.5"><Link className="text-brand hover:underline" href={`/fin/purchases/bills/${r.billId}`}>{r.billNumber}</Link></td>
                  <td className="px-4 py-2.5">{r.reason}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{money(r.total)}</td>
                  <td className="px-4 py-2.5"><Badge variant={r.status === "POSTED" ? "success" : "neutral"}>{r.status === "POSTED" ? "Posted" : "Void"}</Badge></td>
                  <td className="px-4 py-2.5 text-right">{r.status === "POSTED" && canVoid && <button className="text-sm text-red-600 hover:underline" onClick={() => setVoiding(r)}>Void</button>}</td>
                </tr>
              ))}
              {loading && rows.length === 0 && <tr><td colSpan={8} className="px-4 py-10 text-center"><Spinner /></td></tr>}
              {!loading && rows.length === 0 && <tr><td colSpan={8} className="px-4 py-10 text-center text-ink/50">No debit notes yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {voiding && <VoidModal open title={`Void ${voiding.number}`} text="This posts an exact reversing entry, puts any returned stock back in at the same value, and restores what the bill owes." path={`/purchases/debit-notes/${voiding.id}/void`} onClose={() => setVoiding(null)} onDone={() => { setVoiding(null); load(); }} />}
    </FinGuard>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { Badge, Modal, Spinner, useConfirm } from "../ui";
import { FinAccount, amount, errMsg, finGet, finSend, useFinPermission } from "./fin-api";
import { CostCentreField } from "./fin-cost-centre-ui";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import type { FinBook } from "./fin-book-switcher";
import { currentFinBook } from "../../lib/fin-book";
import { TrailModal, WAITING_WARN_DAYS, when } from "./fin-inbox-trail";

type Item = {
  id: string;
  kind: "CUSTOMER_PAYMENT" | "SUPPLIER_PAYMENT" | "SUPPLIER_BILL" | "EXPENSE" | "SALE";
  source: string;
  sourceRef: string;
  eventDate: string;
  partyName: string;
  amount: number;
  method: string | null;
  detail: string | null;
  status: string;
  sourceGone: boolean;
  note: string | null;
  possibleDuplicate: boolean;
  /** Who typed the original record into the rest of the system, and when. */
  enteredBy?: { name: string; at: string } | null;
  /** Days a waiting item has been waiting. */
  waitingDays?: number;
  /** Changed where it was first entered after Finance saw it; the note says what changed. */
  sourceChanged?: boolean;
  sourceChangeNote?: string | null;
  /** Entered and accepted by the same person. */
  selfApproved?: boolean;
  resultType?: string | null;
  resultId?: string | null;
};

/** Where an accepted item now lives. */
function recordLink(type?: string | null, id?: string | null): { href: string; label: string } | null {
  if (!type || !id) return null;
  if (type === "INVOICE") return { href: `/fin/sales/invoices/${id}`, label: "Open the invoice" };
  if (type === "BILL") return { href: `/fin/purchases/bills/${id}`, label: "Open the bill" };
  if (type === "RECEIPT") return { href: "/fin/sales/receipts", label: "See it under Receipts" };
  if (type === "PAYMENT") return { href: "/fin/purchases/payments", label: "See it under Payments" };
  if (type === "EXPENSE") return { href: "/fin/purchases/expenses", label: "See it under Expenses" };
  return { href: "/fin/accounting/journals", label: "See it under Journals" };
}
type Doc = { id: string; number: string | null; balanceDue: string | number; contact?: { name: string } };

const KIND = { CUSTOMER_PAYMENT: "Money received", SUPPLIER_PAYMENT: "Paid a supplier", SUPPLIER_BILL: "Supplier invoice", EXPENSE: "Expense", SALE: "Sale" } as const;
const SOURCE: Record<string, string> = { SALES_PAYMENT: "Sales", FINANCE_CUSTOMER_PAYMENT: "Old finance / mobile", PROCUREMENT_PAYMENT: "Procurement", FINANCE_SUPPLIER_PAYMENT: "Old finance", SUPPLIER_INVOICE: "Procurement", OLD_EXPENSE: "Old finance / mobile", EGG_SALE: "Egg sales", SOYA_SALE: "Soya sales", MAINTENANCE_COST: "Maintenance", POULTRY_COST: "Flock costs", OLD_INCOME: "Old finance income", SALES_INVOICE: "Sales" };
const CHOICES: Record<Item["kind"], { value: string; label: string }[]> = {
  CUSTOMER_PAYMENT: [
    { value: "RECEIPT", label: "Payment from a customer (against an invoice, or kept as credit)" },
    { value: "INCOME", label: "Cash sale with no invoice (record as income)" }
  ],
  SUPPLIER_PAYMENT: [
    { value: "PAY_BILL", label: "Payment of a bill already in finance" },
    { value: "EXPENSE", label: "Paid on the spot (record as an expense)" }
  ],
  SUPPLIER_BILL: [{ value: "BILL", label: "Make a draft bill (you check and post it under Purchases)" }],
  EXPENSE: [{ value: "EXPENSE", label: "Record the expense" }],
  SALE: [
    { value: "INCOME", label: "Cash sale: the money has been received" },
    { value: "INVOICE", label: "Sold on credit: make a draft invoice (you issue it under Sales)" }
  ]
};
const FILTERS = [["PENDING", "Waiting"], ["ACCEPTED", "Accepted"], ["REJECTED", "Rejected"], ["LINKED", "Already recorded"], ["CANCELLED", "Cancelled"], ["ATTENTION", "Needs attention"]] as const;

type BulkKind = "sales" | "payments" | "cash";
const BULK_LABEL: Record<BulkKind, string> = { sales: "sales", payments: "customer payments", cash: "egg and soya sales" };
const bulkKind = (i: Item): BulkKind | null =>
  i.status !== "PENDING" ? null : i.source === "SALES_INVOICE" ? "sales" : i.kind === "CUSTOMER_PAYMENT" ? "payments" : i.source === "EGG_SALE" || i.source === "SOYA_SALE" ? "cash" : null;
const ORDER: BulkKind[] = ["sales", "payments", "cash"];

export function FinInboxPage() {
  const confirm = useConfirm();
  useFinHeader("Approval inbox", "Money recorded elsewhere in the system, waiting for the accountant");
  const canDecide = useFinPermission("fin.accounting.post");
  const [filter, setFilter] = useState<string>("PENDING");
  const [items, setItems] = useState<Item[] | null>(null);
  const [pending, setPending] = useState(0);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Item | null>(null);
  const [trailOf, setTrailOf] = useState<Item | null>(null);
  const stale = (items ?? []).filter((i) => i.status === "PENDING" && (i.waitingDays ?? 0) >= WAITING_WARN_DAYS).length;
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<{ live: boolean; goLiveDate: string | null; items: Item[] } | null>(null);
  const [posting, setPosting] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [done, setDone] = useState<{ text: string; href: string; label: string }[]>([]);
  useEffect(() => {
    finGet<{ live: boolean; goLiveDate: string | null; items: Item[] }>("/inbox/preview").then((r) => setPreview(r.data)).catch(() => undefined);
  }, []);

  const load = useCallback(() => {
    finGet<Item[]>(`/inbox?status=${filter}`)
      .then((r) => {
        setItems(r.data);
        setPending(r.meta?.total ?? 0);
      })
      .catch((e) => setError(errMsg(e)));
  }, [filter]);

  const check = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      const r = await finSend<{ added: number; needsGoLive: boolean }>("POST", "/inbox/sync");
      setNote(r.data.needsGoLive ? "Set a go-live date first (finance setup). Only records from that date come into this inbox." : r.data.added ? `${r.data.added} new item(s) found.` : "");
      load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setChecking(false);
    }
  }, [load]);

  useEffect(load, [load]);
  useEffect(() => {
    void check();
  }, [check]);

  const [moneyId, setMoneyId] = useState("");
  const [moneyAccounts, setMoneyAccounts] = useState<{ id: string; name: string; isActive: boolean }[]>([]);
  const [incomeAccounts, setIncomeAccounts] = useState<FinAccount[]>([]);
  useEffect(() => {
    finGet<{ id: string; name: string; isActive: boolean }[]>("/banking/accounts").then((r) => setMoneyAccounts(r.data.filter((a) => a.isActive))).catch(() => undefined);
    finGet<FinAccount[]>("/accounting/accounts").then((r) => setIncomeAccounts(r.data)).catch(() => undefined);
  }, []);

  const waiting = filter === "PENDING" ? (items ?? []).filter((i) => bulkKind(i)) : [];
  const chosen = waiting.filter((i) => picked.has(i.id));
  const needsMoney = chosen.some((i) => bulkKind(i) !== "sales");

  /** Each item is posted on its own: one that fails shows why on its own row, and the others still go through. */
  async function postMany(list: Item[]) {
    setError("");
    const ok: { text: string; href: string; label: string }[] = [];
    const failed: Record<string, string> = {};
    // Sales first, so their payments find them.
    const ordered = [...list].sort((a, b) => ORDER.indexOf(bulkKind(a)!) - ORDER.indexOf(bulkKind(b)!));
    for (const [n, i] of ordered.entries()) {
      setPosting(`Posting ${n + 1} of ${ordered.length}...`);
      const kind = bulkKind(i);
      const code = i.source === "EGG_SALE" ? "4100" : "4200";
      const body =
        kind === "sales"
          ? { action: "INVOICE" }
          : kind === "payments"
            ? { action: "RECEIPT", paymentAccountId: moneyId, requireInvoice: true }
            : { action: "INCOME", paymentAccountId: moneyId, accountId: incomeAccounts.find((a) => a.code === code && a.isActive)?.id };
      try {
        const r = await finSend<{ type: string; id: string }>("POST", `/inbox/${i.id}/accept`, body);
        const link = recordLink(r.data.type, r.data.id);
        if (link) ok.push({ text: `${i.partyName}, ${amount(i.amount)} posted.`, ...link });
      } catch (e) {
        failed[i.id] = errMsg(e);
      }
    }
    setRowError(failed);
    setDone(ok);
    setPicked(new Set());
    setPosting("");
    const bad = Object.keys(failed).length;
    if (bad) setError(`${ok.length} posted, ${bad} not posted. The reason is shown on each one below.`);
    load();
  }

  function reject(i: Item) {
    const reason = window.prompt(`Reject ${i.sourceRef} from ${i.partyName}? Say why:`)?.trim();
    if (!reason) return;
    if (reason.length < 3) return setError("Give a short reason (3 letters or more).");
    finSend("POST", `/inbox/${i.id}/dismiss`, { status: "REJECTED", note: reason }).then(load).catch((e) => setRowError((r) => ({ ...r, [i.id]: errMsg(e) })));
  }


  return (
    <FinGuard permission="fin.accounting.view">
      <div className="space-y-4">
        {preview && !preview.live && (
          <div className="app-card border-l-4 border-amber-400 p-4">
            <p className="text-sm font-bold text-ink">Preview: the books are not live yet</p>
            <p className="text-sm text-ink/65">{preview.goLiveDate ? `Records dated from ${preview.goLiveDate} will wait here for your approval.` : "Set a go-live date in finance setup. Records from that date will wait here for your approval."} Below is what came from the main system in the last 30 days ({preview.items.length}). Nothing here is in the books.</p>
            <ul className="mt-3 max-h-96 divide-y divide-line overflow-y-auto">
              {preview.items.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0"><b>{KIND[i.kind]}</b>: {i.partyName}<span className="block truncate text-xs text-ink/55">{i.eventDate} · {SOURCE[i.source] ?? i.source} {i.sourceRef}{i.detail ? ` · ${i.detail}` : ""}</span></span>
                  <span className="shrink-0 font-semibold tabular-nums">{amount(i.amount)}</span>
                </li>
              ))}
              {preview.items.length === 0 && <li className="py-3 text-sm text-ink/55">No transactions in the last 30 days for this company.</li>}
            </ul>
          </div>
        )}
        {canDecide && waiting.length > 0 && (
          <div className="app-card flex flex-wrap items-center gap-3 p-4">
            <span className="text-sm font-semibold">Tick several, or:</span>
            {ORDER.map((k) => {
              const list = waiting.filter((i) => bulkKind(i) === k);
              return list.length ? <button key={k} className="app-button-secondary" onClick={() => setPicked(new Set(list.map((i) => i.id)))}>Select all {list.length} {BULK_LABEL[k]}</button> : null;
            })}
            {chosen.length > 0 && <button className="text-sm underline" onClick={() => setPicked(new Set())}>Clear</button>}
            <div className="flex-1" />
            {needsMoney && (
              <label className="grid gap-1 text-xs text-ink/55">Money went into
                <select className="app-control" value={moneyId} onChange={(e) => setMoneyId(e.target.value)}>
                  <option value="">Choose an account</option>
                  {moneyAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            )}
            <button className="app-button-primary" disabled={!!posting || chosen.length === 0 || (needsMoney && !moneyId)} onClick={async () => (await confirm({ title: "Post to the books", confirmLabel: "Post", message: `Post ${chosen.length} item(s), total ${amount(chosen.reduce((n, i) => n + Math.round(i.amount * 100), 0) / 100)}, to the books?` })) && void postMany(chosen)}>
              Accept selected ({chosen.length})
            </button>
            {posting && <span className="text-sm text-ink/60">{posting}</span>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {FILTERS.map(([value, label]) => (
            <button key={value} className={filter === value ? "app-button-primary" : "app-button-secondary"} onClick={() => { setItems(null); setFilter(value); }}>
              {label}{value === "PENDING" && pending ? ` (${pending})` : ""}
            </button>
          ))}
          <div className="flex-1" />
          <button className="app-button-secondary" disabled={checking} onClick={() => void check()}><RefreshCw className="h-4 w-4" aria-hidden /> Check for new</button>
        </div>
        {note && <p className="rounded-lg border border-line bg-field px-4 py-3 text-sm text-ink/70">{note}</p>}
        {stale > 0 && <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900" role="status">{stale} item{stale === 1 ? " has" : "s have"} been waiting {WAITING_WARN_DAYS} days or more.</p>}
        <ErrorNote message={error} />
        {!items && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {items && items.length === 0 && <div className="app-card p-8 text-center text-sm text-ink/55">Nothing here.</div>}
        {done.length > 0 && (
          <div className="app-card border-l-4 border-emerald-500 p-4 text-sm">
            {done.slice(0, 8).map((d) => <p key={d.href + d.text}>{d.text} <Link className="font-semibold underline" href={d.href}>{d.label}</Link></p>)}
            {done.length > 8 && <p>and {done.length - 8} more, under Sales, Invoices.</p>}
          </div>
        )}
        {items?.map((i) => (
          <div key={i.id} className="app-card flex flex-wrap items-center gap-3 p-4">
            {canDecide && bulkKind(i) && (
              <input type="checkbox" aria-label={`Select ${i.sourceRef}`} checked={picked.has(i.id)} onChange={(e) => setPicked((p) => { const next = new Set(p); if (e.target.checked) next.add(i.id); else next.delete(i.id); return next; })} />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{KIND[i.kind]}: {i.partyName}</p>
              <p className="text-xs text-ink/60">{i.eventDate} · {SOURCE[i.source] ?? i.source} {i.sourceRef}{i.method ? ` · ${i.method.replace("_", " ").toLowerCase()}` : ""}</p>
              {i.enteredBy && <p className="text-xs text-ink/60">Entered by <span className="font-semibold text-ink/80">{i.enteredBy.name}</span> · {when(i.enteredBy.at)}</p>}
              {i.detail && <p className="text-xs text-ink/60">{i.detail}</p>}
              {i.note && <p className="text-xs text-ink/60">Note: {i.note}</p>}
              {i.sourceChanged && i.sourceChangeNote && (i.status === "PENDING" || i.status === "ACCEPTED") && <p className="text-xs font-semibold text-red-700">{i.sourceChangeNote}{i.status === "ACCEPTED" ? " Check that the books still agree." : ""}</p>}
              {rowError[i.id] && <p className="text-xs font-semibold text-red-600" role="alert">{rowError[i.id]}</p>}
              {i.status === "ACCEPTED" && recordLink(i.resultType, i.resultId) && <Link className="text-xs font-semibold underline" href={recordLink(i.resultType, i.resultId)!.href}>{recordLink(i.resultType, i.resultId)!.label}</Link>}
              <div className="mt-1 flex flex-wrap gap-2">
                {i.status === "PENDING" && (i.waitingDays ?? 0) >= WAITING_WARN_DAYS && <Badge variant="warning">Waiting {i.waitingDays} days</Badge>}
                {i.sourceChanged && (i.status === "PENDING" || i.status === "ACCEPTED") && <Badge variant="danger">Changed where it was recorded</Badge>}
                {i.selfApproved && <Badge variant="warning">Entered and accepted by the same person</Badge>}
                {i.possibleDuplicate && <Badge variant="danger">Possible duplicate: same amount and day</Badge>}
                {i.sourceGone && i.status === "ACCEPTED" && <Badge variant="danger">Cancelled at source after you accepted it: reverse it</Badge>}
              </div>
            </div>
            <p className="text-base font-bold tabular-nums">{amount(i.amount)}</p>
            <button className="app-button-secondary" onClick={() => setTrailOf(i)} title="Who recorded it, who changed it, what Finance did">History</button>
            {canDecide && i.status === "PENDING" && i.source === "SALES_INVOICE" && <button className="app-button-primary" disabled={!!posting} onClick={() => void postMany([i])}>Accept</button>}
            {canDecide && i.status === "PENDING" && <button className={i.source === "SALES_INVOICE" ? "app-button-secondary" : "app-button-primary"} onClick={() => setOpen(i)}>Review</button>}
            {canDecide && i.status === "PENDING" && <button className="app-button-secondary" onClick={() => reject(i)}>Reject</button>}
            {canDecide && (i.status === "REJECTED" || i.status === "LINKED") && (
              <button className="app-button-secondary" onClick={() => finSend("POST", `/inbox/${i.id}/reopen`).then(load).catch((e) => setError(errMsg(e)))}>Bring back</button>
            )}
          </div>
        ))}
      </div>
      {open && <ReviewModal item={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); }} />}
      {trailOf && <TrailModal id={trailOf.id} title={`${trailOf.partyName} ${trailOf.sourceRef}`} onClose={() => setTrailOf(null)} />}
    </FinGuard>
  );
}

function ReviewModal({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => void }) {
  const choices = item.source === "SALES_INVOICE" ? [{ value: "INVOICE", label: "Post this sale (customer owes it; income is credited)" }] : CHOICES[item.kind];
  const [action, setAction] = useState(choices[0].value);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [payAccounts, setPayAccounts] = useState<{ id: string; name: string }[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [books, setBooks] = useState<FinBook[]>([]);
  const [paymentAccountId, setPaymentAccountId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [costCentreId, setCostCentreId] = useState("");
  const [docId, setDocId] = useState("");
  const [reason, setReason] = useState("");
  const [moveTo, setMoveTo] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    finGet<FinAccount[]>("/accounting/accounts")
      .then((r) => {
        setAccounts(r.data);
        const code = item.source === "EGG_SALE" ? "4100" : item.source === "SOYA_SALE" ? "4200" : "";
        const match = r.data.find((a) => a.code === code && a.isActive);
        if (match) setAccountId(match.id);
      })
      .catch(() => undefined);
    finGet<{ id: string; name: string }[]>("/banking/accounts").then((r) => setPayAccounts(r.data)).catch(() => undefined);
    finGet<FinBook[]>("/books").then((r) => setBooks(r.data)).catch(() => undefined);
    if (item.kind === "CUSTOMER_PAYMENT") finGet<Doc[]>("/sales/invoices?take=200").then((r) => setDocs(r.data)).catch(() => undefined);
    if (item.kind === "SUPPLIER_PAYMENT") finGet<Doc[]>("/purchases/bills?take=200").then((r) => setDocs(r.data)).catch(() => undefined);
  }, [item.kind, item.source]);

  const needsMoney = action !== "BILL" && action !== "INVOICE";
  const accountType = action === "INCOME" || action === "INVOICE" ? "REVENUE" : "EXPENSE";
  const needsAccount = action === "INCOME" || action === "EXPENSE";
  const openDocs = docs.filter((d) => Number(d.balanceDue) > 0 && d.number);
  const here = currentFinBook() ?? books.find((b) => b.isDefault)?.id;

  async function send(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await finSend("POST", `/inbox/${item.id}/${path}`, body);
      onDone();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`${KIND[item.kind]}: ${amount(item.amount)}`}>
      <div className="space-y-3 text-sm">
        <p className="text-ink/70">{item.partyName}, {item.eventDate}, {item.sourceRef}</p>
        <ErrorNote message={error} />
        <label className="grid gap-1">How should this go into the books?
          <select className="app-control" value={action} onChange={(e) => { setAction(e.target.value); setAccountId(""); setDocId(""); }}>
            {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        {needsMoney && (
          <label className="grid gap-1">{item.kind === "CUSTOMER_PAYMENT" ? "Money went into" : "Money came from"}
            <select className="app-control" value={paymentAccountId} onChange={(e) => setPaymentAccountId(e.target.value)}>
              <option value="">Choose an account</option>
              {payAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        )}
        {(needsAccount || action === "BILL" || (action === "INVOICE" && item.source !== "SALES_INVOICE")) && (
          <label className="grid gap-1">{action === "INCOME" ? "Income account" : action === "INVOICE" ? "Income account (blank = General Sales)" : action === "BILL" ? "Expense account (blank = Purchases)" : "Expense account"}
            <select className="app-control" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Choose</option>
              {accounts.filter((a) => a.type === accountType && a.isPostable && a.isActive).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
          </label>
        )}
        {["INCOME", "EXPENSE", "BILL", "INVOICE"].includes(action) && <CostCentreField value={costCentreId} onChange={setCostCentreId} />}
        {(action === "RECEIPT" || action === "PAY_BILL") && (
          <label className="grid gap-1">{action === "RECEIPT" ? "Invoice paid (blank = keep as customer credit)" : "Bill paid"}
            <select className="app-control" value={docId} onChange={(e) => setDocId(e.target.value)}>
              <option value="">Choose</option>
              {openDocs.map((d) => <option key={d.id} value={d.id}>{d.number} {d.contact?.name ?? ""} (owes {amount(Number(d.balanceDue))})</option>)}
            </select>
          </label>
        )}
        <button
          className="app-button-primary"
          disabled={busy}
          onClick={() => void send("accept", { action, ...(costCentreId && ["INCOME", "EXPENSE", "BILL", "INVOICE"].includes(action) ? { costCentreId } : {}), ...(needsMoney && paymentAccountId ? { paymentAccountId } : {}), ...(accountId ? { accountId } : {}), ...(docId && action === "RECEIPT" ? { invoiceId: docId } : {}), ...(docId && action === "PAY_BILL" ? { billId: docId } : {}) })}
        >
          Accept into the books
        </button>

        <div className="border-t border-line pt-3">
          <label className="grid gap-1">Or leave it out. Why?
            <input className="app-control" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: typed in twice" />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="app-button-secondary" disabled={busy || reason.trim().length < 3} onClick={() => void send("dismiss", { status: "REJECTED", note: reason.trim() })}>Reject</button>
            <button className="app-button-secondary" disabled={busy || reason.trim().length < 3} onClick={() => void send("dismiss", { status: "LINKED", note: reason.trim() })}>I already recorded it</button>
          </div>
        </div>
        {books.length > 1 && (
          <div className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
            <label className="grid gap-1">Belongs to another company?
              <select className="app-control" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                <option value="">Choose</option>
                {books.filter((b) => b.id !== here).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            <button className="app-button-secondary" disabled={busy || !moveTo} onClick={() => void send("move", { bookId: moveTo })}>Move</button>
          </div>
        )}
      </div>
    </Modal>
  );
}

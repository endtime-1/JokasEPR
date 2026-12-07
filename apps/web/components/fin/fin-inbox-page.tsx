"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Badge, Modal, Spinner } from "../ui";
import { FinAccount, amount, errMsg, finGet, finSend, useFinPermission } from "./fin-api";
import { ErrorNote, FinGuard } from "./fin-common";
import { useFinHeader } from "./fin-shell";
import type { FinBook } from "./fin-book-switcher";
import { currentFinBook } from "../../lib/fin-book";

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
};
type Doc = { id: string; number: string | null; balanceDue: string | number; contact?: { name: string } };

const KIND = { CUSTOMER_PAYMENT: "Money received", SUPPLIER_PAYMENT: "Paid a supplier", SUPPLIER_BILL: "Supplier invoice", EXPENSE: "Expense", SALE: "Sale" } as const;
const SOURCE: Record<string, string> = { SALES_PAYMENT: "Sales", FINANCE_CUSTOMER_PAYMENT: "Old finance / mobile", PROCUREMENT_PAYMENT: "Procurement", FINANCE_SUPPLIER_PAYMENT: "Old finance", SUPPLIER_INVOICE: "Procurement", OLD_EXPENSE: "Old finance / mobile", EGG_SALE: "Egg sales", SOYA_SALE: "Soya sales", MAINTENANCE_COST: "Maintenance", POULTRY_COST: "Flock costs", OLD_INCOME: "Old finance income" };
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

export function FinInboxPage() {
  useFinHeader("Approval inbox", "Money recorded elsewhere in the system, waiting for the accountant");
  const canDecide = useFinPermission("fin.accounting.post");
  const [filter, setFilter] = useState<string>("PENDING");
  const [items, setItems] = useState<Item[] | null>(null);
  const [pending, setPending] = useState(0);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Item | null>(null);
  const [checking, setChecking] = useState(false);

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

  return (
    <FinGuard permission="fin.accounting.view">
      <div className="space-y-4">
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
        <ErrorNote message={error} />
        {!items && !error && <div className="flex justify-center py-16"><Spinner /></div>}
        {items && items.length === 0 && <div className="app-card p-8 text-center text-sm text-ink/55">Nothing here.</div>}
        {items?.map((i) => (
          <div key={i.id} className="app-card flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{KIND[i.kind]}: {i.partyName}</p>
              <p className="text-xs text-ink/60">{i.eventDate} · {SOURCE[i.source] ?? i.source} {i.sourceRef}{i.method ? ` · ${i.method.replace("_", " ").toLowerCase()}` : ""}</p>
              {i.detail && <p className="text-xs text-ink/60">{i.detail}</p>}
              {i.note && <p className="text-xs text-ink/60">Note: {i.note}</p>}
              <div className="mt-1 flex gap-2">
                {i.possibleDuplicate && <Badge variant="danger">Possible duplicate: same amount and day</Badge>}
                {i.sourceGone && i.status === "ACCEPTED" && <Badge variant="danger">Cancelled at source after you accepted it: reverse it</Badge>}
              </div>
            </div>
            <p className="text-base font-bold tabular-nums">{amount(i.amount)}</p>
            {canDecide && i.status === "PENDING" && <button className="app-button-primary" onClick={() => setOpen(i)}>Review</button>}
            {canDecide && (i.status === "REJECTED" || i.status === "LINKED") && (
              <button className="app-button-secondary" onClick={() => finSend("POST", `/inbox/${i.id}/reopen`).then(load).catch((e) => setError(errMsg(e)))}>Bring back</button>
            )}
          </div>
        ))}
      </div>
      {open && <ReviewModal item={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); }} />}
    </FinGuard>
  );
}

function ReviewModal({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => void }) {
  const [action, setAction] = useState(CHOICES[item.kind][0].value);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [payAccounts, setPayAccounts] = useState<{ id: string; name: string }[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [books, setBooks] = useState<FinBook[]>([]);
  const [paymentAccountId, setPaymentAccountId] = useState("");
  const [accountId, setAccountId] = useState("");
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
            {CHOICES[item.kind].map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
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
        {(needsAccount || action === "BILL" || action === "INVOICE") && (
          <label className="grid gap-1">{action === "INCOME" ? "Income account" : action === "INVOICE" ? "Income account (blank = General Sales)" : action === "BILL" ? "Expense account (blank = Purchases)" : "Expense account"}
            <select className="app-control" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Choose</option>
              {accounts.filter((a) => a.type === accountType && a.isPostable && a.isActive).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
          </label>
        )}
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
          onClick={() => void send("accept", { action, ...(needsMoney && paymentAccountId ? { paymentAccountId } : {}), ...(accountId ? { accountId } : {}), ...(docId && action === "RECEIPT" ? { invoiceId: docId } : {}), ...(docId && action === "PAY_BILL" ? { billId: docId } : {}) })}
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

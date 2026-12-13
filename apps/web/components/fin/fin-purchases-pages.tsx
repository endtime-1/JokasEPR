"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { FormField } from "../form-field";
import { Badge, ConfirmModal, Modal, Spinner } from "../ui";
import { FinAccount, FinContact, errMsg, finGet, finSend, today, useFinPermission } from "./fin-api";
import { ActionBar, ErrorNote, FinGuard } from "./fin-common";
import { calcDoc, fmtPesewas } from "./fin-sales-calc";
import { TaxCodeLite } from "./fin-sales-api";
import { control, money } from "./fin-sales-parts";
import { VoidModal } from "./fin-sales-invoice-pages";
import { useFinHeader } from "./fin-shell";
import { BaseValueNote, CurrencyRateFields, useCurrencies } from "./fin-currency-ui";
import { CostCentreField } from "./fin-cost-centre-ui";
import { AttachmentsPanel, DebitNoteModal } from "./fin-purchases-extras";

// ─── types and helpers ───────────────────────────────────────────────────────

type BillStatus = "DRAFT" | "OPEN" | "PARTIALLY_PAID" | "PAID" | "OVERDUE" | "VOID";
const STATUS_LABEL: Record<BillStatus, string> = { DRAFT: "Draft", OPEN: "Open", PARTIALLY_PAID: "Partially paid", PAID: "Paid", OVERDUE: "Overdue", VOID: "Void" };
const STATUS_VARIANT: Record<BillStatus, "neutral" | "info" | "warning" | "success" | "danger"> = { DRAFT: "neutral", OPEN: "info", PARTIALLY_PAID: "warning", PAID: "success", OVERDUE: "danger", VOID: "neutral" };

type ContactLite = { id: string; code: string; name: string };
type BillLine = {
  id?: string;
  itemId: string | null;
  description: string;
  quantity: string;
  unitCost: string;
  discountPercent: string;
  taxCodeId: string | null;
  accountId: string | null;
  taxRatePercent?: string;
  lineNet?: string;
  lineTax?: string;
  lineTotal?: string;
};
type Bill = {
  id: string;
  number: string | null;
  supplierRef: string | null;
  contactId: string;
  billDate: string;
  dueDate: string;
  status: "DRAFT" | "POSTED" | "VOID";
  displayStatus: BillStatus;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  paidAmount: string;
  debitedAmount: string;
  balanceDue: string;
  notes: string | null;
  voidReason: string | null;
  externalRef: string | null;
  costCentreId?: string | null;
  currency?: string;
  exchangeRate?: string;
  baseTotal?: string;
  contact?: FinContact | ContactLite;
  lines?: BillLine[];
  allocations?: { id: string; amount: string; payment: { id: string; number: string; paymentDate: string; status: string; method: string } }[];
  duplicateOf?: { id: string; number: string | null } | null;
};
type SupplierPayment = {
  id: string;
  number: string;
  contact: ContactLite;
  paymentDate: string;
  amount: string;
  method: string;
  reference: string | null;
  status: "POSTED" | "VOID";
  voidReason: string | null;
  allocations: { billId: string; billNumber: string | null; amount: string }[];
};
type ItemLite = { id: string; sku: string; name: string; unit: string; kind: string; trackStock: boolean; isActive: boolean };

const METHODS = [["CASH", "Cash"], ["MOBILE_MONEY", "Mobile money"], ["BANK_TRANSFER", "Bank transfer"], ["CHEQUE", "Cheque"], ["CARD", "Card"]] as const;
const emptyLine = (): BillLine => ({ itemId: null, description: "", quantity: "1", unitCost: "", discountPercent: "", taxCodeId: null, accountId: null });

function StatusPill({ status }: { status: BillStatus }) {
  return <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>;
}

/** The section's pages are listed once, in the portal header (see fin-nav.tsx), so there is no second row here. */
export function PurchasesTabs() {
  return null;
}

function useSupplierSearch(search: string) {
  const [rows, setRows] = useState<FinContact[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams({ type: "supplier", activeOnly: "true", take: "100" });
      if (search.trim()) q.set("search", search.trim());
      finGet<FinContact[]>(`/contacts?${q.toString()}`).then((r) => setRows(r.data)).catch(() => setRows([]));
    }, 250);
    return () => clearTimeout(t);
  }, [search]);
  return rows;
}

export function SupplierSelect({ value, onChange, selected, disabled }: { value: string; onChange: (id: string) => void; selected?: ContactLite; disabled?: boolean }) {
  const [search, setSearch] = useState("");
  const rows = useSupplierSearch(search);
  const options = useMemo(() => {
    const list: ContactLite[] = rows.map((r) => ({ id: r.id, code: r.code, name: r.name }));
    if (selected && !list.some((r) => r.id === selected.id)) list.unshift(selected);
    return list;
  }, [rows, selected]);
  return (
    <div className="grid gap-1.5">
      {!disabled && <input className="app-control w-full" placeholder="Search suppliers by name, code or phone" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search suppliers" />}
      <select className={control} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} required aria-label="Supplier">
        <option value="">Choose a supplier…</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}
      </select>
    </div>
  );
}

/** Accounts, tax codes and stock items the purchase screens need. */
export function usePurchaseLookups() {
  const [expense, setExpense] = useState<FinAccount[]>([]);
  const [moneyAccounts, setMoneyAccounts] = useState<FinAccount[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCodeLite[]>([]);
  const [items, setItems] = useState<ItemLite[]>([]);
  useEffect(() => {
    finGet<FinAccount[]>("/accounting/accounts")
      .then((r) => {
        setExpense(r.data.filter((a) => a.type === "EXPENSE" && a.isPostable && a.isActive));
        setMoneyAccounts(r.data.filter((a) => a.type === "ASSET" && a.isPostable && a.isActive && a.systemRole !== "receivable" && a.systemRole !== "supplier_advances" && !(a.systemRole ?? "").startsWith("inventory")));
      })
      .catch(() => undefined);
    finGet<TaxCodeLite[]>("/tax-codes").then((r) => setTaxCodes(r.data.filter((t) => t.isActive && t.appliesTo !== "SALES"))).catch(() => undefined);
    finGet<ItemLite[]>("/items?take=200").then((r) => setItems(r.data.filter((i) => i.isActive))).catch(() => undefined);
  }, []);
  return { expense, moneyAccounts, taxCodes, items };
}

const toApiLines = (lines: BillLine[]) =>
  lines.map((l) => ({
    description: l.description.trim(),
    quantity: l.quantity.trim(),
    unitCost: l.unitCost.trim(),
    discountPercent: l.discountPercent.trim() || null,
    taxCodeId: l.taxCodeId || null,
    accountId: l.itemId ? null : l.accountId || null,
    itemId: l.itemId || null
  }));

const fromApiLines = (lines?: BillLine[]): BillLine[] =>
  lines?.length
    ? lines.map((l) => ({ id: l.id, itemId: l.itemId, description: l.description, quantity: String(Number(l.quantity)), unitCost: l.unitCost, discountPercent: Number(l.discountPercent) ? String(Number(l.discountPercent)) : "", taxCodeId: l.taxCodeId, accountId: l.accountId, taxRatePercent: l.taxRatePercent, lineNet: l.lineNet, lineTax: l.lineTax, lineTotal: l.lineTotal }))
    : [emptyLine()];

// ─── bills: list ─────────────────────────────────────────────────────────────

export function FinBillsPage() {
  useFinHeader("Purchases", "Supplier bills, payments and what you owe");
  const canCreate = useFinPermission("fin.purchases.create");
  const [rows, setRows] = useState<Bill[]>([]);
  const [totals, setTotals] = useState<Record<string, string>>({});
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const take = 50;

  useEffect(() => {
    setLoading(true);
    const t = setTimeout(() => {
      const q = new URLSearchParams({ page: String(page), take: String(take), status });
      if (search.trim()) q.set("search", search.trim());
      finGet<Bill[]>(`/purchases/bills?${q.toString()}`)
        .then((r) => {
          setRows(r.data);
          setTotal(r.meta?.total ?? 0);
          setTotals((r.meta as { totals?: Record<string, string> } | undefined)?.totals ?? {});
          setError("");
        })
        .catch((e) => setError(errMsg(e, "Could not load the bills.")))
        .finally(() => setLoading(false));
    }, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [page, status, search]);

  const pages = Math.max(1, Math.ceil(total / take));
  return (
    <FinGuard permission="fin.purchases.view">
      <PurchasesTabs />
      <div className="space-y-4">
        <ErrorNote message={error} />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[["Billed", totals.billed], ["Paid", totals.paid], ["We owe", totals.outstanding], ["Overdue", totals.overdue]].map(([label, v]) => (
            <div key={label} className="app-card p-4">
              <p className="text-xs uppercase tracking-wide text-ink/45">{label}</p>
              <p className={`mt-1 text-xl font-bold tabular-nums ${label === "Overdue" && Number(v) > 0 ? "text-red-600" : "text-ink"}`}>{money(v ?? "0")}</p>
            </div>
          ))}
        </div>
        {Array.isArray((totals as unknown as { foreign?: unknown }).foreign) && ((totals as unknown as { foreign: { currency: string; invoiced: string; outstanding: string }[] }).foreign).length > 0 && (
          <p className="text-sm text-ink/65">In other currencies: {((totals as unknown as { foreign: { currency: string; invoiced: string; outstanding: string }[] }).foreign).map((g) => `${g.currency} ${money(g.invoiced)} billed, ${money(g.outstanding)} outstanding`).join(" · ")}</p>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <input className="app-control w-64" placeholder="Search number, supplier invoice or supplier" value={search} onChange={(e) => { setPage(1); setSearch(e.target.value); }} aria-label="Search bills" />
          <select className="app-control" value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }} aria-label="Status">
            <option value="all">All statuses</option>
            <option value="draft">Draft</option>
            <option value="open">Open (unpaid)</option>
            <option value="partial">Partially paid</option>
            <option value="paid">Paid</option>
            <option value="overdue">Overdue</option>
            <option value="void">Void</option>
          </select>
          <div className="flex-1" />
          {canCreate && <Link href="/fin/purchases/bills/new" className="app-button-primary"><Plus className="h-4 w-4" aria-hidden /> New bill</Link>}
        </div>
        <div className="app-card overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
              <tr>
                <th className="px-4 py-3">Number</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3">Their invoice</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Due</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3 text-right">Balance</th>
                <th className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-field/60">
                  <td className="px-4 py-2.5"><Link className="font-semibold text-brand hover:underline" href={`/fin/purchases/bills/${r.id}`}>{r.number ?? "Draft"}</Link></td>
                  <td className="px-4 py-2.5">{r.contact?.name}</td>
                  <td className="px-4 py-2.5">{r.supplierRef ?? ""}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{r.billDate}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{r.dueDate}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{r.currency && r.currency !== (totals as unknown as { baseCurrency?: string }).baseCurrency && (totals as unknown as { baseCurrency?: string }).baseCurrency ? `${r.currency} ` : ""}{money(r.total)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{r.status === "POSTED" ? money(r.balanceDue) : ""}</td>
                  <td className="px-4 py-2.5"><StatusPill status={r.displayStatus} /></td>
                </tr>
              ))}
              {loading && rows.length === 0 && <tr><td colSpan={8} className="px-4 py-10 text-center"><Spinner /></td></tr>}
              {!loading && rows.length === 0 && <tr><td colSpan={8} className="px-4 py-10 text-center text-ink/50">No bills found.</td></tr>}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-between text-sm">
            <button className="app-button-secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <span className="text-ink/60">Page {page} of {pages} · {total} bills</span>
            <button className="app-button-secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        )}
      </div>
    </FinGuard>
  );
}

// ─── bills: editor / viewer ──────────────────────────────────────────────────

function BillLineEditor({ lines, onChange, expense, taxCodes, items, disabled }: { lines: BillLine[]; onChange: (l: BillLine[]) => void; expense: FinAccount[]; taxCodes: TaxCodeLite[]; items: ItemLite[]; disabled?: boolean }) {
  const rateOf = (id: string | null) => taxCodes.find((t) => t.id === id)?.currentRate ?? "0";
  const calc = useMemo(
    () => calcDoc(lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitCost, discountPercent: l.discountPercent, taxRatePercent: l.taxRatePercent && disabled ? l.taxRatePercent : rateOf(l.taxCodeId) }))),
    [lines, taxCodes, disabled]
  );
  const set = (i: number, patch: Partial<BillLine>) => onChange(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const pick = (i: number, itemId: string) => {
    const it = items.find((x) => x.id === itemId);
    set(i, it ? { itemId, accountId: null, description: lines[i].description.trim() ? lines[i].description : it.name } : { itemId: null });
  };
  return (
    <div className="app-card overflow-x-auto">
      <table className="w-full min-w-[980px] text-left text-sm">
        <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
          <tr>
            <th className="px-3 py-2.5">Stock item (optional)</th>
            <th className="px-3 py-2.5">Description</th>
            <th className="px-3 py-2.5 w-24">Qty</th>
            <th className="px-3 py-2.5 w-28">Unit cost</th>
            <th className="px-3 py-2.5 w-20">Disc %</th>
            <th className="px-3 py-2.5">Tax</th>
            <th className="px-3 py-2.5">Expense account</th>
            <th className="px-3 py-2.5 text-right">Total</th>
            <th className="w-10" />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {lines.map((l, i) => (
            <tr key={i} className="align-top">
              <td className="px-3 py-2">
                <select className="app-control w-44" value={l.itemId ?? ""} onChange={(e) => pick(i, e.target.value)} disabled={disabled} aria-label="Stock item">
                  <option value="">Not stock</option>
                  {items.map((it) => <option key={it.id} value={it.id}>{it.sku} · {it.name}</option>)}
                </select>
              </td>
              <td className="px-3 py-2"><input className="app-control w-full min-w-48" value={l.description} onChange={(e) => set(i, { description: e.target.value })} maxLength={300} disabled={disabled} aria-label="Description" /></td>
              <td className="px-3 py-2"><input className="app-control w-full" inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} disabled={disabled} aria-label="Quantity" /></td>
              <td className="px-3 py-2"><input className="app-control w-full" inputMode="decimal" value={l.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} disabled={disabled} aria-label="Unit cost" /></td>
              <td className="px-3 py-2"><input className="app-control w-full" inputMode="decimal" value={l.discountPercent} onChange={(e) => set(i, { discountPercent: e.target.value })} disabled={disabled} aria-label="Discount percent" /></td>
              <td className="px-3 py-2">
                <select className="app-control w-32" value={l.taxCodeId ?? ""} onChange={(e) => set(i, { taxCodeId: e.target.value || null })} disabled={disabled} aria-label="Tax">
                  <option value="">No tax</option>
                  {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code}{t.currentRate ? ` ${Number(t.currentRate)}%` : ""}</option>)}
                </select>
              </td>
              <td className="px-3 py-2">
                <select className="app-control w-44" value={l.itemId ? "" : l.accountId ?? ""} onChange={(e) => set(i, { accountId: e.target.value || null })} disabled={disabled || !!l.itemId} aria-label="Expense account">
                  <option value="">{l.itemId ? "Stock account" : "Purchases (default)"}</option>
                  {!l.itemId && expense.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                </select>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{disabled && l.lineTotal ? money(l.lineTotal) : calc.rows[i]?.valid ? fmtPesewas(calc.rows[i].total) : ""}</td>
              <td className="px-1 py-2">{!disabled && lines.length > 1 && <button className="rounded p-1.5 text-ink/45 hover:bg-field hover:text-red-600" onClick={() => onChange(lines.filter((_, idx) => idx !== i))} aria-label="Remove line"><Trash2 className="h-4 w-4" /></button>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-line text-sm">
          <tr>
            <td colSpan={7} className="px-3 py-2 text-right text-ink/55">Tax</td>
            <td className="px-3 py-2 text-right tabular-nums">{fmtPesewas(calc.taxTotal)}</td>
            <td />
          </tr>
          <tr>
            <td colSpan={7} className="px-3 py-2 text-right font-semibold">Bill total</td>
            <td className="px-3 py-2 text-right text-base font-bold tabular-nums">{fmtPesewas(calc.total)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
      {!disabled && (
        <div className="border-t border-line p-3">
          <button className="app-button-secondary" onClick={() => onChange([...lines, emptyLine()])}><Plus className="h-4 w-4" aria-hidden /> Add a line</button>
        </div>
      )}
    </div>
  );
}

export function FinBillDetailPage({ id }: { id?: string }) {
  const router = useRouter();
  const canCreate = useFinPermission("fin.purchases.create");
  const canPost = useFinPermission("fin.purchases.post");
  const canVoid = useFinPermission("fin.purchases.void");
  const { expense, moneyAccounts, taxCodes, items } = usePurchaseLookups();
  const [bill, setBill] = useState<Bill | null>(null);
  const [loading, setLoading] = useState(!!id);
  const [contactId, setContactId] = useState("");
  const [billDate, setBillDate] = useState(today());
  const [dueDate, setDueDate] = useState("");
  const [supplierRef, setSupplierRef] = useState("");
  const [notes, setNotes] = useState("");
  const [currency, setCurrency] = useState("");
  const [rate, setRate] = useState("");
  const [costCentreId, setCostCentreId] = useState("");
  const { base } = useCurrencies();
  const [lines, setLines] = useState<BillLine[]>([emptyLine()]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [modal, setModal] = useState<"" | "pay" | "void" | "delete" | "debit">("");

  useFinHeader(bill ? (bill.number ?? "Draft bill") : "New bill", bill ? `${bill.contact?.name ?? ""}` : "Record what a supplier invoiced you");

  const hydrate = useCallback((b: Bill) => {
    setBill(b);
    setContactId(b.contactId);
    setBillDate(b.billDate);
    setDueDate(b.dueDate);
    setSupplierRef(b.supplierRef ?? "");
    setNotes(b.notes ?? "");
    setCostCentreId(b.costCentreId ?? "");
    setCurrency(b.currency ?? "");
    setRate(b.currency && b.exchangeRate ? String(Number(b.exchangeRate)) : "");
    setLines(fromApiLines(b.lines));
  }, []);
  const load = useCallback(() => {
    if (!id) return Promise.resolve();
    return finGet<Bill>(`/purchases/bills/${id}`).then((r) => hydrate(r.data)).catch((e) => setError(errMsg(e, "Could not load the bill.")));
  }, [id, hydrate]);
  useEffect(() => {
    setLoading(!!id);
    void load().finally(() => setLoading(false));
  }, [id, load]);

  const editable = !bill || bill.status === "DRAFT";
  const opening = !!bill?.externalRef?.startsWith("OPENING:");

  async function save(thenPost: boolean) {
    setBusy(thenPost ? "post" : "save");
    setError("");
    try {
      const body = { contactId, billDate, ...(dueDate ? { dueDate } : {}), supplierRef: supplierRef.trim() || null, notes: notes.trim() || null, costCentreId: costCentreId || null, ...(currency ? { currency, ...(currency !== base && rate.trim() ? { exchangeRate: rate.trim() } : {}) } : {}), lines: toApiLines(lines) };
      let saved: Bill;
      if (bill) saved = (await finSend<Bill>("PATCH", `/purchases/bills/${bill.id}`, body)).data;
      else saved = (await finSend<Bill>("POST", "/purchases/bills", body)).data;
      if (thenPost) saved = (await finSend<Bill>("POST", `/purchases/bills/${saved.id}/post`)).data;
      if (!bill) router.replace(`/fin/purchases/bills/${saved.id}`);
      hydrate(saved);
    } catch (e) {
      setError(errMsg(e, "Could not save the bill."));
    } finally {
      setBusy("");
    }
  }

  async function remove() {
    if (!bill) return;
    setBusy("delete");
    try {
      await finSend("DELETE", `/purchases/bills/${bill.id}`);
      router.replace("/fin/purchases");
    } catch (e) {
      setError(errMsg(e));
      setModal("");
      setBusy("");
    }
  }

  if (loading) return <div className="flex justify-center py-16"><Spinner /></div>;
  const open = bill?.status === "POSTED" && Number(bill.balanceDue) > 0;
  const validLines = lines.every((l) => l.description.trim() && l.quantity.trim() && l.unitCost.trim());

  return (
    <FinGuard permission="fin.purchases.view">
      <div className="mx-auto max-w-6xl space-y-5">
        <ErrorNote message={error} />
        {bill && (
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill status={bill.displayStatus} />
            {bill.number && <span className="text-lg font-bold tracking-tight text-ink">{bill.number}</span>}
            {opening && <Badge variant="info">Opening balance</Badge>}
            {bill.status === "VOID" && bill.voidReason && <span className="text-sm text-ink/55">Void: {bill.voidReason}</span>}
          </div>
        )}
        {bill?.duplicateOf && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            This supplier already has a bill with the invoice number “{bill.supplierRef}”{bill.duplicateOf.number ? <> (<Link className="font-semibold underline" href={`/fin/purchases/bills/${bill.duplicateOf.id}`}>{bill.duplicateOf.number}</Link>)</> : <> (a draft)</>}. Check it is not entered twice.
          </div>
        )}

        <h2 className="-mb-2 text-sm font-bold text-ink">Details</h2>
        <div className="app-card grid gap-4 p-5 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <FormField label="Supplier" required>
              <SupplierSelect value={contactId} onChange={setContactId} selected={bill?.contact as ContactLite | undefined} disabled={!editable || opening} />
            </FormField>
          </div>
          <FormField label="Bill date" required><input type="date" className={control} value={billDate} onChange={(e) => setBillDate(e.target.value)} disabled={!editable} required /></FormField>
          <FormField label="Due date" hint={editable ? "Blank = supplier's payment terms" : undefined}><input type="date" className={control} value={dueDate} min={billDate} onChange={(e) => setDueDate(e.target.value)} disabled={!editable} /></FormField>
          <CurrencyRateFields currency={currency} rate={rate} date={billDate} disabled={!editable || opening} onChange={(c, r) => { setCurrency(c); setRate(r); }} />
          <CostCentreField value={costCentreId} onChange={setCostCentreId} disabled={!editable || opening} />
          <div className="sm:col-span-2">
            <FormField label="Supplier's invoice number" hint="As printed on their invoice"><input className={control} value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} maxLength={80} disabled={!editable} /></FormField>
          </div>
        </div>

        <h2 className="-mb-2 text-sm font-bold text-ink">Items</h2>
        <BillLineEditor lines={lines} onChange={setLines} expense={expense} taxCodes={taxCodes} items={items} disabled={!editable || opening} />
        {editable && <p className="text-xs text-ink/45">Lines with a stock item add the goods to stock at this cost when the bill is posted. Tax that can be claimed back is booked separately; any other tax is part of the cost.</p>}

        <h2 className="-mb-2 text-sm font-bold text-ink">Notes</h2>
        <div className="app-card p-5">
          <FormField label="Notes"><textarea className={`${control} min-h-20 py-2`} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} disabled={!editable} /></FormField>
        </div>

        {bill && bill.status !== "DRAFT" && (
          <div className="app-card p-5">
            <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
              <div className="rounded-xl bg-field p-3"><p className="text-xs font-medium text-muted">Total{bill.currency && bill.currency !== base ? ` (${bill.currency})` : ""}</p><p className="text-lg font-bold tabular-nums">{money(bill.total)}</p></div>
              <div className="rounded-xl bg-field p-3"><p className="text-xs font-medium text-muted">Paid</p><p className="text-lg font-bold tabular-nums">{money(bill.paidAmount)}</p></div>
              <div className="rounded-xl bg-field p-3"><p className="text-xs font-medium text-muted">Debit notes</p><p className="text-lg font-bold tabular-nums">{money(bill.debitedAmount)}</p></div>
              <div className="rounded-xl bg-field p-3"><p className="text-xs font-medium text-muted">Still owed</p><p className="text-lg font-bold tabular-nums text-brand">{money(bill.balanceDue)}</p></div>
            </div>
            <div className="mt-3"><BaseValueNote currency={bill.currency} base={base} rate={bill.exchangeRate} baseTotal={bill.baseTotal} /></div>
            {bill.allocations?.length ? (
              <ul className="mt-4 divide-y divide-line border-t border-line text-sm">
                {bill.allocations.map((a) => <li key={a.id} className="flex justify-between py-2"><span>Payment {a.payment.number} · {a.payment.paymentDate.slice(0, 10)}{a.payment.status === "VOID" && " (void)"}</span><span className="tabular-nums">{money(a.amount)}</span></li>)}
              </ul>
            ) : null}
          </div>
        )}

        <ActionBar wide>
          {editable && canCreate && !opening && (
            <>
              <button className="app-button-secondary" disabled={!!busy || !contactId || !validLines} onClick={() => save(false)}>{busy === "save" ? <Spinner size="xs" /> : null} Save draft</button>
              {canPost && <button className="app-button-primary" disabled={!!busy || !contactId || !validLines} onClick={() => save(true)}>{busy === "post" ? <Spinner size="xs" /> : null} Save &amp; post</button>}
              {bill && <button className="app-button-danger" disabled={!!busy} onClick={() => setModal("delete")}>Delete draft</button>}
            </>
          )}
          {bill && bill.status === "POSTED" && (
            <>
              {open && canPost && <button className="app-button-primary" onClick={() => setModal("pay")}>Pay this bill</button>}
              {open && canPost && !opening && <button className="app-button-secondary" onClick={() => setModal("debit")}>Debit note</button>}
              {canVoid && <button className="app-button-danger" onClick={() => setModal("void")}>Void</button>}
            </>
          )}
          <Link href="/fin/purchases" className="ml-auto text-sm text-ink/60 hover:underline">Back to bills</Link>
        </ActionBar>
        {bill && bill.status !== "DRAFT" && <AttachmentsPanel type="BILL" entityId={bill.id} />}
        {bill?.status === "POSTED" && <p className="text-xs text-ink/45">A posted bill can never be edited. To correct it, void it (after undoing any payments) and enter it again.</p>}

        {bill && (
          <>
            <DebitNoteModal open={modal === "debit"} bill={{ id: bill.id, number: bill.number, balanceDue: bill.balanceDue, lines: (bill.lines ?? []).map((l) => ({ id: l.id, description: l.description, quantity: l.quantity, lineTotal: l.lineTotal, itemId: l.itemId })) }} items={items} onClose={() => setModal("")} onDone={() => { setModal(""); void load(); }} />
            <PayBillsModal open={modal === "pay"} contactId={bill.contactId} contactName={bill.contact?.name ?? ""} presetBillId={bill.id} accounts={moneyAccounts} onClose={() => setModal("")} onDone={() => { setModal(""); void load(); }} />
            <VoidModal open={modal === "void"} title={`Void ${bill.number}`} text="This posts an exact reversing entry and cancels the bill (and takes any stock back out). It is refused if payments exist or the stock has already been used." onClose={() => setModal("")} onDone={() => { setModal(""); void load(); }} path={`/purchases/bills/${bill.id}/void`} />
            <ConfirmModal open={modal === "delete"} title="Delete this draft?" message="Only drafts can be deleted. Nothing has been posted." confirmLabel="Delete" loading={busy === "delete"} onConfirm={remove} onClose={() => setModal("")} />
          </>
        )}
      </div>
    </FinGuard>
  );
}

// ─── paying bills ────────────────────────────────────────────────────────────

/** Pays one or more of a supplier's open bills in one go. The amount you type per bill is what is paid; the total is added up for you. */
export function PayBillsModal({ open, contactId, contactName, presetBillId, accounts, onClose, onDone }: { open: boolean; contactId: string; contactName: string; presetBillId?: string; accounts: FinAccount[]; onClose: () => void; onDone: () => void }) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [paymentDate, setPaymentDate] = useState(today());
  const [method, setMethod] = useState<string>("CASH");
  const [account, setAccount] = useState("");
  const [reference, setReference] = useState("");
  const [wht, setWht] = useState("");
  const [bankAmount, setBankAmount] = useState("");
  const { base } = useCurrencies();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !contactId) return;
    setBankAmount("");
    setError("");
    setReference("");
    setWht("");
    setPaymentDate(today());
    finGet<Bill[]>(`/purchases/bills?contactId=${contactId}&status=open&take=200`)
      .then((r) => {
        const rows = r.data.filter((b) => b.status === "POSTED" && Number(b.balanceDue) > 0).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
        setBills(rows);
        setAmounts(presetBillId ? Object.fromEntries(rows.filter((b) => b.id === presetBillId).map((b) => [b.id, b.balanceDue])) : {});
      })
      .catch((e) => setError(errMsg(e, "Could not load the open bills.")));
  }, [open, contactId, presetBillId]);

  const cents = (s: string) => Math.round(Number(s || 0) * 100);
  const total = Object.values(amounts).reduce((s, v) => s + cents(v), 0);
  const overpaying = bills.some((b) => cents(amounts[b.id]) > cents(b.balanceDue));
  const picked = bills.filter((b) => cents(amounts[b.id]) > 0);
  const foreignCur = picked.find((b) => b.currency && b.currency !== base)?.currency ?? "";
  const mixed = picked.some((b) => (b.currency ?? base) !== (foreignCur || base));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const allocations = bills.filter((b) => cents(amounts[b.id]) > 0).map((b) => ({ billId: b.id, amount: String(amounts[b.id]).trim() }));
      await finSend("POST", "/purchases/payments", { contactId, paymentDate, method, paidFromAccountId: account, ...(foreignCur ? { currency: foreignCur, ...(bankAmount.trim() ? { baseAmount: bankAmount.trim() } : {}) } : {}), ...(!foreignCur && wht.trim() ? { withholdingAmount: wht.trim() } : {}), reference: reference.trim() || null, allocations });
      onDone();
    } catch (err) {
      setError(errMsg(err, "Could not record the payment."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Pay ${contactName}`} size="lg">
      <form onSubmit={submit} className="grid gap-4">
        {bills.length === 0 ? (
          <p className="text-sm text-ink/60">This supplier has no open bills to pay.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
                <tr><th className="px-3 py-2">Bill</th><th className="px-3 py-2">Due</th><th className="px-3 py-2 text-right">Owed</th><th className="px-3 py-2 w-36">Pay now</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {bills.map((b) => (
                  <tr key={b.id}>
                    <td className="px-3 py-2">{b.number}{b.supplierRef ? <span className="text-ink/45"> · {b.supplierRef}</span> : null}</td>
                    <td className="whitespace-nowrap px-3 py-2">{b.dueDate}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{b.currency && b.currency !== base ? `${b.currency} ` : ""}{money(b.balanceDue)}</td>
                    <td className="px-3 py-2"><input className="app-control w-full" inputMode="decimal" value={amounts[b.id] ?? ""} onChange={(e) => setAmounts({ ...amounts, [b.id]: e.target.value })} placeholder="0.00" aria-label={`Amount for ${b.number}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Payment date" required><input type="date" className={control} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} required /></FormField>
          <FormField label="Method" required>
            <select className={control} value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </FormField>
          <FormField label="Paid from" required>
            <select className={control} value={account} onChange={(e) => setAccount(e.target.value)} required>
              <option value="">Choose an account…</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
          </FormField>
        </div>
        <FormField label="Reference" hint="Cheque number, transfer reference, MoMo transaction ID"><input className={control} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} /></FormField>
        {foreignCur ? <FormField label={`Amount that left the bank (${base})`} hint="What your bank actually took. Leave blank to use the saved rate. The difference from the booked value is posted as an exchange gain or loss."><input className={control} inputMode="decimal" value={bankAmount} onChange={(e) => setBankAmount(e.target.value)} placeholder="0.00" /></FormField> : <FormField label="Withholding tax held back (optional)" hint="Tax you hold back from the supplier and owe to the tax authority. The supplier receives the amount less this, and the bills are still cleared in full."><input className={control} inputMode="decimal" value={wht} onChange={(e) => setWht(e.target.value)} placeholder="0.00" /></FormField>}
        {mixed && <p className="text-sm text-red-600">Pay bills in one currency at a time.</p>}
        {overpaying && <p className="text-sm text-red-600">One of the amounts is more than that bill still owes.</p>}
        <ErrorNote message={error} />
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm">Total paying: <span className="text-lg font-bold tabular-nums">{fmtPesewas(total)}</span></p>
          <div className="flex gap-2">
            <button type="button" className="app-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="app-button-primary" disabled={busy || total <= 0 || overpaying || mixed || !account}>{busy ? <Spinner size="xs" /> : null} Record payment</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

// ─── payments list ───────────────────────────────────────────────────────────

export function FinSupplierPaymentsPage() {
  useFinHeader("Purchases", "Money paid to suppliers");
  const canPost = useFinPermission("fin.purchases.post");
  const canVoid = useFinPermission("fin.purchases.void");
  const { moneyAccounts } = usePurchaseLookups();
  const [rows, setRows] = useState<SupplierPayment[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [voiding, setVoiding] = useState<SupplierPayment | null>(null);
  const [paying, setPaying] = useState(false);
  const [supplier, setSupplier] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [version, setVersion] = useState(0);
  const take = 50;
  const suppliers = useSupplierSearch("");

  useEffect(() => {
    setLoading(true);
    finGet<SupplierPayment[]>(`/purchases/payments?page=${page}&take=${take}`)
      .then((r) => {
        setRows(r.data);
        setTotal(r.meta?.total ?? 0);
        setError("");
      })
      .catch((e) => setError(errMsg(e, "Could not load the payments.")))
      .finally(() => setLoading(false));
  }, [page, version]);
  const pages = Math.max(1, Math.ceil(total / take));

  return (
    <FinGuard permission="fin.purchases.view">
      <PurchasesTabs />
      <div className="space-y-4">
        <ErrorNote message={error} />
        {canPost && (
          <div className="app-card flex flex-wrap items-end gap-3 p-4">
            <label className="grid gap-1 text-xs text-ink/55">Pay a supplier
              <select className="app-control min-w-64" value={supplier} onChange={(e) => { setSupplier(e.target.value); setSupplierName(suppliers.find((s) => s.id === e.target.value)?.name ?? ""); }}>
                <option value="">Choose a supplier…</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
              </select>
            </label>
            <button className="app-button-primary" disabled={!supplier} onClick={() => setPaying(true)}>Pay their bills</button>
          </div>
        )}
        <div className="app-card overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
              <tr><th className="px-4 py-3">Number</th><th className="px-4 py-3">Supplier</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Bills paid</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3">Status</th><th className="w-20" /></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-field/60">
                  <td className="px-4 py-2.5 font-semibold">{r.number}</td>
                  <td className="px-4 py-2.5">{r.contact.name}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{r.paymentDate}</td>
                  <td className="px-4 py-2.5 text-ink/70">{r.allocations.map((a) => a.billNumber).filter(Boolean).join(", ")}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{money(r.amount)}</td>
                  <td className="px-4 py-2.5">{r.status === "VOID" ? <Badge variant="neutral">Void</Badge> : <Badge variant="success">Paid</Badge>}</td>
                  <td className="px-4 py-2.5 text-right">{r.status === "POSTED" && canVoid && <button className="text-sm text-red-600 hover:underline" onClick={() => setVoiding(r)}>Void</button>}</td>
                </tr>
              ))}
              {loading && rows.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center"><Spinner /></td></tr>}
              {!loading && rows.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-ink/50">No payments yet.</td></tr>}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-between text-sm">
            <button className="app-button-secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <span className="text-ink/60">Page {page} of {pages} · {total} payments</span>
            <button className="app-button-secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        )}
        <PayBillsModal open={paying} contactId={supplier} contactName={supplierName} accounts={moneyAccounts} onClose={() => setPaying(false)} onDone={() => { setPaying(false); setVersion((v) => v + 1); }} />
        <VoidModal open={!!voiding} title={`Void payment ${voiding?.number ?? ""}`} text="This posts an exact reversing entry and puts the bills it paid back to unpaid." onClose={() => setVoiding(null)} onDone={() => { setVoiding(null); setVersion((v) => v + 1); }} path={`/purchases/payments/${voiding?.id ?? ""}/void`} />
      </div>
    </FinGuard>
  );
}

// ─── aged payables ───────────────────────────────────────────────────────────

type Aged = { asAt: string; rows: ({ contact: ContactLite } & Record<string, string>)[]; totals: Record<string, string> };
const COLS: [string, string][] = [["current", "Not yet due"], ["d1_30", "1–30 days late"], ["d31_60", "31–60"], ["d61_90", "61–90"], ["d90_plus", "Over 90"], ["total", "Total owed"]];

export function FinPayablesPage() {
  useFinHeader("Purchases", "What we owe each supplier, by how late it is");
  const [data, setData] = useState<Aged | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    finGet<Aged>("/purchases/payables").then((r) => setData(r.data)).catch((e) => setError(errMsg(e, "Could not load the report.")));
  }, []);
  return (
    <FinGuard permission="fin.purchases.view">
      <PurchasesTabs />
      <div className="space-y-4">
        <ErrorNote message={error} />
        {data && <p className="text-sm text-ink/60">As at {data.asAt}. Lateness is counted from each bill's due date.</p>}
        <div className="app-card overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-ink/50">
              <tr><th className="px-4 py-3">Supplier</th>{COLS.map(([k, l]) => <th key={k} className="px-4 py-3 text-right">{l}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data?.rows.map((r) => (
                <tr key={r.contact.id} className="hover:bg-field/60">
                  <td className="px-4 py-2.5">{r.contact.name}</td>
                  {COLS.map(([k]) => <td key={k} className={`px-4 py-2.5 text-right tabular-nums ${k === "total" ? "font-semibold" : ""}`}>{Number(r[k]) ? money(r[k]) : "–"}</td>)}
                </tr>
              ))}
              {!data && !error && <tr><td colSpan={7} className="px-4 py-10 text-center"><Spinner /></td></tr>}
              {data && data.rows.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-ink/50">You owe no supplier anything.</td></tr>}
            </tbody>
            {data && data.rows.length > 0 && (
              <tfoot className="border-t-2 border-line font-semibold">
                <tr><td className="px-4 py-3">Total</td>{COLS.map(([k]) => <td key={k} className="px-4 py-3 text-right tabular-nums">{money(data.totals[k])}</td>)}</tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </FinGuard>
  );
}

// Thin wrapper so the app/ route file stays one line.
export function BillDetailRoute() {
  const params = useParams<{ id: string }>();
  return <FinBillDetailPage id={params.id} />;
}

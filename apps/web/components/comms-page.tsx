"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Mail, MessageCircle, Megaphone, Send, Smartphone, Trash2 } from "lucide-react";
import { DataTable } from "./data-table";
import { Badge, PageHeader, useConfirm, useToast } from "./ui";
import { ApiEnvelope, apiFetch, invalidateCache } from "../lib/api";

type Channel = "EMAIL" | "SMS" | "WHATSAPP";
type Status = Record<Channel, boolean>;
type Template = { id: string; key: string; name: string; channel: Channel; subject: string | null; body: string };
type LogRow = { id: string; channel: Channel; toName: string | null; toAddress: string; subject: string | null; body: string; status: string; error: string | null; createdAt: string; campaignId: string | null };
type Campaign = { id: string; name: string; channel: Channel; audience: string; status: string; totalCount: number; sentCount: number; failedCount: number; createdAt: string };
type Group = { id: string; name: string };
type Cust = { id: string; name: string; email: string | null; phone: string | null };

const inputClass = "min-h-11 rounded-md border border-line px-3";
const CH_LABEL: Record<Channel, string> = { EMAIL: "Email", SMS: "SMS", WHATSAPP: "WhatsApp" };
const CH_ICON = { EMAIL: Mail, SMS: Smartphone, WHATSAPP: MessageCircle };
const TABS = ["Send", "Campaigns", "Templates", "History"] as const;
const VARIABLES = "{{name}} the customer's name, {{company}} your company, {{amount}} what they owe (campaigns)";

export function CommsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Send");
  const [status, setStatus] = useState<Status | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [customers, setCustomers] = useState<Cust[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);

  const loadBase = useCallback(async () => {
    const [s, t, c, g] = await Promise.all([
      apiFetch<ApiEnvelope<Status>>("/comms/status"),
      apiFetch<ApiEnvelope<Template[]>>("/comms/templates"),
      apiFetch<ApiEnvelope<Cust[]>>("/sales/customers").catch(() => ({ data: [] as Cust[] })),
      apiFetch<ApiEnvelope<Group[]>>("/sales/customer-groups").catch(() => ({ data: [] as Group[] }))
    ]);
    setStatus(s.data);
    setTemplates(t.data);
    setCustomers(Array.isArray(c.data) ? c.data : []);
    setGroups(Array.isArray(g.data) ? g.data : []);
  }, []);
  useEffect(() => { void loadBase(); }, [loadBase]);

  const nothingSetUp = status && !status.EMAIL && !status.SMS && !status.WHATSAPP;

  return (
    <div>
      <PageHeader kicker="Commercial" title="Communications" description="Email, SMS and WhatsApp to customers, suppliers and staff, all from here. Every message is kept in the history." />
      <div className="mb-4 flex flex-wrap gap-2">
        {(Object.keys(CH_LABEL) as Channel[]).map((c) => {
          const Icon = CH_ICON[c];
          return (
            <Badge key={c} variant={status?.[c] ? "success" : "neutral"}>
              <Icon className="mr-1 h-3.5 w-3.5" />{CH_LABEL[c]}: {status ? (status[c] ? "ready" : "not set up") : "checking"}
            </Badge>
          );
        })}
      </div>
      {nothingSetUp && (
        <div className="mb-4 rounded-md border border-line bg-surface-muted p-3 text-sm">
          No sending service is connected on the server yet, so messages will be saved as <b>failed</b> and nothing leaves the system. Your host adds the mail settings once (see the setup note in docs/communications.md), then email works for everyone.
        </div>
      )}
      <div className="mb-4 flex gap-1 border-b border-line">
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`min-h-11 px-4 text-sm font-semibold ${tab === t ? "border-b-2 border-brand text-ink" : "text-ink/60"}`}>{t}</button>
        ))}
      </div>
      {tab === "Send" && <SendTab status={status} templates={templates} customers={customers} />}
      {tab === "Campaigns" && <CampaignsTab status={status} groups={groups} templates={templates} />}
      {tab === "Templates" && <TemplatesTab templates={templates} reload={loadBase} />}
      {tab === "History" && <HistoryTab />}
    </div>
  );
}

function SendTab({ status, templates, customers }: { status: Status | null; templates: Template[]; customers: Cust[] }) {
  const toast = useToast();
  const [channel, setChannel] = useState<Channel>("EMAIL");
  const [customerId, setCustomerId] = useState("");
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  function pickCustomer(id: string) {
    setCustomerId(id);
    const c = customers.find((x) => x.id === id);
    if (c) setTo((channel === "EMAIL" ? c.email : c.phone) ?? "");
  }
  function pickChannel(c: Channel) {
    setChannel(c);
    const cu = customers.find((x) => x.id === customerId);
    if (cu) setTo((c === "EMAIL" ? cu.email : cu.phone) ?? "");
  }
  function applyTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setChannel(t.channel);
    setSubject(t.subject ?? "");
    setBody(t.body);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiFetch<ApiEnvelope<{ status: string; error: string | null }>>("/comms/send", {
        method: "POST",
        body: JSON.stringify({ channel, to, toName: customers.find((c) => c.id === customerId)?.name, customerId: customerId || undefined, subject: subject || undefined, body })
      });
      if (res.data.status === "SENT") { toast.success("Message sent."); setBody(""); }
      else toast.error(res.data.error ?? "The message could not be sent.");
      invalidateCache("/comms", true);
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }
  const forChannel = templates.filter((t) => t.channel === channel);
  return (
    <form onSubmit={submit} className="grid max-w-2xl gap-3">
      <div className="flex gap-2">
        {(Object.keys(CH_LABEL) as Channel[]).map((c) => (
          <button type="button" key={c} onClick={() => pickChannel(c)} className={`min-h-11 rounded-md border px-4 text-sm font-semibold ${channel === c ? "border-brand bg-brand/10" : "border-line"}`}>{CH_LABEL[c]}</button>
        ))}
      </div>
      <label className="grid gap-1 text-sm font-semibold">Customer (optional)
        <select className={inputClass} value={customerId} onChange={(e) => pickCustomer(e.target.value)}>
          <option value="">Someone else</option>
          {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">{channel === "EMAIL" ? "Email address" : "Phone number"}
        <input required className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} placeholder={channel === "EMAIL" ? "name@example.com" : "0244 123 456"} />
      </label>
      {forChannel.length > 0 && (
        <label className="grid gap-1 text-sm font-semibold">Start from a template
          <select className={inputClass} value="" onChange={(e) => applyTemplate(e.target.value)}>
            <option value="">Choose…</option>
            {forChannel.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
      )}
      {channel === "EMAIL" && <label className="grid gap-1 text-sm font-semibold">Subject<input required className={inputClass} value={subject} onChange={(e) => setSubject(e.target.value)} /></label>}
      <label className="grid gap-1 text-sm font-semibold">Message
        <textarea required rows={7} className="rounded-md border border-line px-3 py-2" value={body} onChange={(e) => setBody(e.target.value)} />
        <span className="text-xs font-normal text-ink/60">You can use: {VARIABLES}.{channel === "SMS" ? ` ${body.length} characters, ${Math.max(1, Math.ceil(body.length / 160))} text message(s).` : ""}</span>
      </label>
      <button disabled={busy || !status?.[channel]} className="inline-flex min-h-11 w-fit items-center gap-2 app-button-primary disabled:opacity-60" type="submit">
        <Send className="h-4 w-4" />{busy ? "Sending…" : "Send"}
      </button>
      {status && !status[channel] && <p className="text-sm text-ink/60">{CH_LABEL[channel]} is not set up on the server yet.</p>}
    </form>
  );
}

function CampaignsTab({ status, groups, templates }: { status: Status | null; groups: Group[]; templates: Template[] }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState<Campaign[]>([]);
  const [form, setForm] = useState({ name: "", channel: "EMAIL" as Channel, subject: "", body: "", audience: "ALL_CUSTOMERS", groupId: "" });
  const [preview, setPreview] = useState<{ total: number; reachable: number; withoutContact: number } | null>(null);

  const load = useCallback(async () => {
    const r = await apiFetch<ApiEnvelope<Campaign[]>>("/comms/campaigns", { quiet: true });
    setRows(r.data);
  }, []);
  useEffect(() => { void load(); }, [load]);
  // while one is sending, refresh the counts
  useEffect(() => {
    if (!rows.some((r) => r.status === "SENDING")) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [rows, load]);
  useEffect(() => {
    const q = new URLSearchParams({ channel: form.channel, audience: form.audience, ...(form.groupId ? { groupId: form.groupId } : {}) });
    if (form.audience === "GROUP" && !form.groupId) { setPreview(null); return; }
    apiFetch<ApiEnvelope<{ total: number; reachable: number; withoutContact: number }>>(`/comms/audience?${q}`, { quiet: true }).then((r) => setPreview(r.data)).catch(() => setPreview(null));
  }, [form.channel, form.audience, form.groupId]);

  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch("/comms/campaigns", { method: "POST", body: JSON.stringify({ ...form, subject: form.subject || undefined, groupId: form.audience === "GROUP" ? form.groupId : undefined }) });
      toast.success("Saved as a draft. Check it, then send.");
      setForm({ ...form, name: "", subject: "", body: "" });
      await load();
    } catch (err) { toast.error((err as Error).message); }
  }
  async function send(c: Campaign) {
    if (!(await confirm({ title: `Send "${c.name}"?`, message: "It goes to every customer in the audience who has a usable contact. This cannot be undone.", confirmLabel: "Send now" }))) return;
    try { await apiFetch(`/comms/campaigns/${c.id}/send`, { method: "POST" }); toast.success("Sending has started."); await load(); }
    catch (err) { toast.error((err as Error).message); }
  }
  const forChannel = templates.filter((t) => t.channel === form.channel);
  return (
    <div className="grid gap-6">
      <form onSubmit={create} className="grid max-w-2xl gap-3">
        <h2 className="text-lg font-bold">New campaign</h2>
        <label className="grid gap-1 text-sm font-semibold">Name<input required className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="December price update" /></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold">Channel
            <select className={inputClass} value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value as Channel })}>
              {(Object.keys(CH_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CH_LABEL[c]}{status && !status[c] ? " (not set up)" : ""}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-semibold">Who gets it
            <select className={inputClass} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
              <option value="ALL_CUSTOMERS">All active customers</option>
              <option value="DEBTORS">Customers who owe us</option>
              <option value="GROUP">One customer group</option>
            </select>
          </label>
        </div>
        {form.audience === "GROUP" && (
          <label className="grid gap-1 text-sm font-semibold">Customer group
            <select required className={inputClass} value={form.groupId} onChange={(e) => setForm({ ...form, groupId: e.target.value })}>
              <option value="">Choose…</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
        )}
        {preview && <p className="text-sm text-ink/70">{preview.reachable} of {preview.total} customers can be reached{preview.withoutContact ? ` (${preview.withoutContact} have no ${form.channel === "EMAIL" ? "email" : "phone"} on file)` : ""}.</p>}
        {forChannel.length > 0 && (
          <label className="grid gap-1 text-sm font-semibold">Start from a template
            <select className={inputClass} value="" onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); if (t) setForm({ ...form, subject: t.subject ?? "", body: t.body }); }}>
              <option value="">Choose…</option>
              {forChannel.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        )}
        {form.channel === "EMAIL" && <label className="grid gap-1 text-sm font-semibold">Subject<input required className={inputClass} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></label>}
        <label className="grid gap-1 text-sm font-semibold">Message
          <textarea required rows={6} className="rounded-md border border-line px-3 py-2" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
          <span className="text-xs font-normal text-ink/60">You can use: {VARIABLES}.</span>
        </label>
        <button className="inline-flex min-h-11 w-fit items-center gap-2 app-button-primary" type="submit"><Megaphone className="h-4 w-4" />Save draft</button>
      </form>
      <DataTable<Campaign & Record<string, unknown>>
        rows={rows as Array<Campaign & Record<string, unknown>>}
        empty="No campaigns yet."
        columns={[
          { key: "name", label: "Campaign" },
          { key: "channel", label: "Channel", render: (r) => CH_LABEL[r.channel] },
          { key: "audience", label: "Audience", render: (r) => ({ ALL_CUSTOMERS: "All customers", DEBTORS: "Customers who owe", GROUP: "One group" } as Record<string, string>)[r.audience] ?? r.audience },
          { key: "status", label: "Status", render: (r) => <Badge variant={r.status === "SENT" ? "success" : r.status === "SENDING" ? "warning" : "neutral"}>{r.status === "SENT" ? "Sent" : r.status === "SENDING" ? "Sending…" : "Draft"}</Badge> },
          { key: "sentCount", label: "Delivered", align: "right", render: (r) => (r.status === "DRAFT" ? "—" : `${r.sentCount} of ${r.totalCount}${r.failedCount ? `, ${r.failedCount} failed` : ""}`) },
          { key: "id", label: "", render: (r) => (r.status === "DRAFT" ? <button className="app-button-primary min-h-9 px-3 text-sm" onClick={() => void send(r)}>Send</button> : null) }
        ]}
      />
    </div>
  );
}

function TemplatesTab({ templates, reload }: { templates: Template[]; reload: () => Promise<void> }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [form, setForm] = useState({ key: "", name: "", channel: "EMAIL" as Channel, subject: "", body: "" });
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch("/comms/templates", { method: "PUT", body: JSON.stringify({ ...form, key: form.key || form.name, subject: form.subject || undefined }) });
      toast.success("Template saved.");
      setForm({ key: "", name: "", channel: "EMAIL", subject: "", body: "" });
      await reload();
    } catch (err) { toast.error((err as Error).message); }
  }
  async function remove(t: Template) {
    if (!(await confirm({ title: `Delete "${t.name}" (${CH_LABEL[t.channel]})?`, message: "Messages already sent are not affected.", confirmLabel: "Delete" }))) return;
    await apiFetch(`/comms/templates/${t.id}`, { method: "DELETE" });
    await reload();
  }
  return (
    <div className="grid gap-6">
      <form onSubmit={save} className="grid max-w-2xl gap-3">
        <h2 className="text-lg font-bold">{form.name ? "Edit or add a template" : "New template"}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold">Name<input required className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="grid gap-1 text-sm font-semibold">Channel
            <select className={inputClass} value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value as Channel })}>
              {(Object.keys(CH_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CH_LABEL[c]}</option>)}
            </select>
          </label>
        </div>
        {form.channel === "EMAIL" && <label className="grid gap-1 text-sm font-semibold">Subject<input required className={inputClass} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></label>}
        <label className="grid gap-1 text-sm font-semibold">Message
          <textarea required rows={5} className="rounded-md border border-line px-3 py-2" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
          <span className="text-xs font-normal text-ink/60">You can use: {VARIABLES}.</span>
        </label>
        <button className="inline-flex min-h-11 w-fit items-center gap-2 app-button-primary" type="submit">Save template</button>
      </form>
      <DataTable<Template & Record<string, unknown>>
        rows={templates as Array<Template & Record<string, unknown>>}
        empty="No templates."
        columns={[
          { key: "name", label: "Template" },
          { key: "channel", label: "Channel", render: (r) => CH_LABEL[r.channel] },
          { key: "subject", label: "Subject", render: (r) => r.subject ?? "—" },
          { key: "body", label: "Message", render: (r) => <span className="line-clamp-2 max-w-md">{r.body}</span> },
          { key: "id", label: "", render: (r) => (
            <span className="flex gap-1">
              <button className="min-h-9 rounded-md border border-line px-3 text-sm" onClick={() => setForm({ key: r.key, name: r.name, channel: r.channel, subject: r.subject ?? "", body: r.body })}>Edit</button>
              <button aria-label="Delete template" className="min-h-9 rounded-md border border-line px-2" onClick={() => void remove(r)}><Trash2 className="h-4 w-4" /></button>
            </span>
          ) }
        ]}
      />
    </div>
  );
}

function HistoryTab() {
  const [rows, setRows] = useState<LogRow[]>([]);
  useEffect(() => { apiFetch<ApiEnvelope<LogRow[]>>("/comms/log").then((r) => setRows(r.data)).catch(() => undefined); }, []);
  return (
    <DataTable<LogRow & Record<string, unknown>>
      rows={rows as Array<LogRow & Record<string, unknown>>}
      empty="Nothing has been sent yet."
      searchPlaceholder="Search by name, address or words in the message"
      csvFilename="message-history"
      columns={[
        { key: "createdAt", label: "When", render: (r) => new Date(r.createdAt).toLocaleString() },
        { key: "channel", label: "Channel", render: (r) => CH_LABEL[r.channel] },
        { key: "toName", label: "To", render: (r) => `${r.toName ?? ""} ${r.toAddress}`.trim() },
        { key: "subject", label: "Subject", render: (r) => r.subject ?? "" },
        { key: "body", label: "Message", render: (r) => <span className="line-clamp-2 max-w-md">{r.body}</span> },
        { key: "status", label: "Result", render: (r) => <Badge variant={r.status === "SENT" ? "success" : "danger"}>{r.status === "SENT" ? "Sent" : `Failed${r.error ? `: ${r.error}` : ""}`}</Badge> }
      ]}
    />
  );
}

import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { OpeningImportDto } from "./dto/fin-import.dto";
import { RequestMeta } from "./fin-audit.service";
import { FinContactsService, nameKey } from "./fin-contacts.service";
import { isControlRole } from "./fin-control-roles";
import { toCsv } from "./fin-csv";
import { ParseNote, parsePartyList, parseTrialBalance } from "./fin-import-parse";
import { pesewasToDecimal } from "./fin-money";
import { FinOpeningService } from "./fin-opening.service";
import { readGrid } from "./fin-statement-parser";

export type PreviewRow = {
  line: number;
  label: string;
  status: "ready" | "create" | "skip" | "error";
  /** What it was matched to in the books. */
  matched?: string;
  amount?: string;
  debit?: string;
  credit?: string;
  message?: string;
};

type PartyInvoice = { amount: number; dueDate: string | null; reference: string | null; line: number };
type Party = { name: string; amount: number; dueDate: string | null; reference: string | null; lines: number[]; invoices: PartyInvoice[] };

/** Drops title rows above the real header (QuickBooks reports start with the company name and report title). */
export function trimToHeader(grid: string[][]): string[][] {
  const counts = grid.slice(0, 15).map((r) => r.filter((c) => c.trim() !== "").length);
  const widest = Math.max(0, ...counts);
  if (widest < 2) return grid;
  const start = counts.findIndex((n) => n >= Math.max(2, Math.ceil(widest * 0.6)));
  return start > 0 ? grid.slice(start) : grid;
}

@Injectable()
export class FinImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contacts: FinContactsService,
    private readonly opening: FinOpeningService
  ) {}

  /** Any CSV/Excel file to the plain CSV the contacts and items importers already read. */
  async toCsvText(input: { csv?: string; fileBase64?: string }) {
    const grid = trimToHeader(await readGrid(input));
    if (grid.length < 2) throw new BadRequestException("The file has no data rows.");
    const width = Math.max(...grid.map((r) => r.length));
    const pad = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? "");
    return { csv: toCsv(pad(grid[0]), grid.slice(1).map(pad)), rows: grid.length - 1 };
  }

  // ─── opening balances from a file ───────────────────────────────────────────

  async preview(companyId: string, dto: OpeningImportDto) {
    const plan = await this.plan(companyId, dto);
    return this.summary(dto, plan.rows, plan.notes);
  }

  async commit(companyId: string, userId: string, dto: OpeningImportDto, meta: RequestMeta) {
    if (dto.kind === "accounts") {
      if (!dto.key) throw new BadRequestException("Missing the booking key. Reload the page and try again.");
      const plan = await this.plan(companyId, dto);
      const lines = plan.accountLines;
      if (lines.length === 0) throw new BadRequestException("Nothing in the file can be booked. Check the preview for the reasons.");
      if (lines.length > 200) throw new BadRequestException("A trial balance can carry at most 200 accounts at a time. Split the file.");
      const r = await this.opening.postOther(companyId, userId, { asAt: dto.asAt, key: dto.key, note: "Opening balances imported from a file", lines }, meta);
      return { kind: dto.kind, booked: lines.length, skipped: plan.rows.filter((x) => x.status === "skip").length, reference: r.reference, created: r.created };
    }

    const plan = await this.plan(companyId, dto);
    if (plan.rows.some((r) => r.status === "error")) throw new BadRequestException("Fix the rows marked as errors first (see the preview), then import again.");
    const isCustomer = dto.kind === "customers";
    let created = 0;
    const rows: { contactId: string; amount: string; dueDate?: string; reference?: string; invoiceRef?: string }[] = [];
    for (const p of plan.parties) {
      let contactId = p.contactId;
      if (!contactId) {
        if (!dto.createMissing) continue;
        const c = await this.contacts.create(companyId, userId, { name: p.name.slice(0, 160), isCustomer, isSupplier: !isCustomer, confirmDuplicate: true }, meta);
        contactId = c.id;
        created++;
      }
      if (dto.separateInvoices) {
        // One invoice (or bill) per row of the file, each with its own due date, named by the old invoice number.
        const used = new Set<string>();
        for (const inv of p.invoices.filter((x) => x.amount !== 0)) {
          let ref = (inv.reference ?? `row ${inv.line}`).trim().slice(0, 40) || `row ${inv.line}`;
          if (used.has(ref.toLowerCase())) ref = `${ref.slice(0, 34)} r${inv.line}`;
          used.add(ref.toLowerCase());
          rows.push({ contactId, amount: pesewasToDecimal(inv.amount), invoiceRef: ref, ...(inv.dueDate ? { dueDate: inv.dueDate } : {}) });
        }
      } else rows.push({ contactId, amount: pesewasToDecimal(p.amount), ...(p.dueDate ? { dueDate: p.dueDate } : {}), ...(p.reference ? { reference: p.reference } : {}) });
    }
    if (rows.length === 0) throw new BadRequestException(dto.createMissing ? "Nothing to book: every balance is zero or was skipped." : "No row matches a person already in your books. Tick “create the ones that are missing” or import the contacts first.");
    const result = isCustomer
      ? await this.opening.postCustomers(companyId, userId, { asAt: dto.asAt, rows }, meta)
      : await this.opening.postSuppliers(companyId, userId, { asAt: dto.asAt, rows }, meta);
    return { kind: dto.kind, createdContacts: created, posted: result.posted.length, skipped: result.skipped, failed: result.failed };
  }

  // ─── matching ───────────────────────────────────────────────────────────────

  private async plan(companyId: string, dto: OpeningImportDto) {
    const grid = await readGrid({ csv: dto.csv, fileBase64: dto.fileBase64 });
    return dto.kind === "accounts" ? this.planAccounts(companyId, grid) : this.planParties(companyId, dto.kind, grid, !!dto.separateInvoices);
  }

  private async planParties(companyId: string, kind: "customers" | "suppliers", grid: string[][], separate = false) {
    let parsed;
    try {
      parsed = parsePartyList(grid);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : "Could not read the file.");
    }
    const isCustomer = kind === "customers";
    const word = isCustomer ? "customer" : "supplier";
    const existing = await this.prisma.finContact.findMany({ where: { companyId }, select: { id: true, code: true, name: true, isCustomer: true, isSupplier: true, isActive: true } });
    const byName = new Map<string, (typeof existing)[number][]>();
    for (const c of existing) {
      const k = nameKey(c.name);
      byName.set(k, [...(byName.get(k) ?? []), c]);
    }
    const byCode = new Map(existing.map((c) => [c.code.toLowerCase(), c]));

    // The same person listed twice (sub-customers, several invoices) is one balance.
    const merged = new Map<string, Party>();
    for (const r of parsed.rows) {
      const key = nameKey(r.name);
      const p = merged.get(key);
      if (p) {
        p.amount += r.amount;
        p.lines.push(r.line);
        p.reference = p.reference && r.reference ? `${p.reference}; ${r.reference}`.slice(0, 300) : p.reference ?? r.reference;
        if (r.dueDate && (!p.dueDate || r.dueDate < p.dueDate)) p.dueDate = r.dueDate;
        p.invoices.push({ amount: r.amount, dueDate: r.dueDate, reference: r.reference, line: r.line });
      } else {
        merged.set(key, { name: r.name, amount: r.amount, dueDate: r.dueDate, reference: r.reference, lines: [r.line], invoices: [{ amount: r.amount, dueDate: r.dueDate, reference: r.reference, line: r.line }] });
      }
    }

    const rows: PreviewRow[] = [];
    const parties: (Party & { contactId?: string })[] = [];
    for (const p of merged.values()) {
      const base = { line: p.lines[0], label: p.name, amount: pesewasToDecimal(p.amount) } as const;
      const dup = p.lines.length > 1 ? (separate ? ` ${p.lines.length} invoices, each kept with its own due date.` : ` Listed ${p.lines.length} times, added together.`) : "";
      if (separate && p.invoices.some((x) => x.amount < 0)) {
        rows.push({ ...base, status: "error", message: "Some lines are credits (negative). Keep-invoices-separate cannot net them off; turn that option off to add this person's lines together." });
        continue;
      }
      if (p.amount === 0) {
        rows.push({ ...base, status: "skip", message: `Zero, nothing to book.${dup}` });
        continue;
      }
      if (p.amount < 0) {
        rows.push({ ...base, status: "skip", message: isCustomer ? "A negative balance is a customer who paid in advance. Enter it as a deposit under Sales." : "A negative balance is a prepayment to a supplier. Enter it under Supplier Advances in the Everything else step." });
        continue;
      }
      const hits = byName.get(nameKey(p.name)) ?? (byCode.get(p.name.toLowerCase()) ? [byCode.get(p.name.toLowerCase())!] : []);
      if (hits.length > 1) {
        rows.push({ ...base, status: "error", message: `Two contacts in your books are called "${p.name}". Rename one and try again.` });
      } else if (hits.length === 1) {
        const c = hits[0];
        if (!(isCustomer ? c.isCustomer : c.isSupplier)) rows.push({ ...base, status: "error", matched: c.name, message: `${c.name} exists but is not marked as a ${word}. Edit the contact first.` });
        else {
          rows.push({ ...base, status: "ready", matched: `${c.code} ${c.name}`, ...(dup.trim() ? { message: dup.trim() } : {}) });
          parties.push({ ...p, contactId: c.id });
        }
      } else if (p.name.length < 2) {
        rows.push({ ...base, status: "error", message: "The name is too short." });
      } else {
        rows.push({ ...base, status: "create", message: `Not in your books yet. Will be created as a ${word}.${dup}` });
        parties.push(p);
      }
    }
    rows.sort((a, b) => a.line - b.line);
    return { rows, notes: parsed.notes, parties, accountLines: [] as never[] };
  }

  private async planAccounts(companyId: string, grid: string[][]) {
    let parsed;
    try {
      parsed = parseTrialBalance(grid);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : "Could not read the file.");
    }
    const [accounts, payment] = await Promise.all([
      this.prisma.finAccount.findMany({ where: { companyId }, select: { id: true, code: true, name: true, systemRole: true, isActive: true, isPostable: true } }),
      this.prisma.finPaymentAccount.findMany({ where: { companyId }, select: { ledgerAccountId: true } })
    ]);
    const payIds = new Set(payment.map((p) => p.ledgerAccountId));
    const byCode = new Map(accounts.map((a) => [a.code.toLowerCase(), a]));
    const byName = new Map<string, (typeof accounts)[number][]>();
    for (const a of accounts) byName.set(nameKey(a.name), [...(byName.get(nameKey(a.name)) ?? []), a]);

    const rows: PreviewRow[] = [];
    const accountLines: { accountId: string; debit?: string; credit?: string; description?: string }[] = [];
    const used = new Set<string>();
    for (const r of parsed.rows) {
      const label = `${r.code ? r.code + " " : ""}${r.name}`.trim();
      const base = { line: r.line, label, ...(r.debit > 0 ? { debit: pesewasToDecimal(r.debit) } : {}), ...(r.credit > 0 ? { credit: pesewasToDecimal(r.credit) } : {}) };
      const a = (r.code ? byCode.get(r.code.toLowerCase()) : undefined) ?? (() => { const h = byName.get(nameKey(r.name)); return h && h.length === 1 ? h[0] : undefined; })();
      if (!a) {
        const many = (byName.get(nameKey(r.name)) ?? []).length > 1;
        rows.push({ ...base, status: "error", message: many ? "Several accounts share this name. Add the account code column." : "No account in your chart matches. Add it in Chart of Accounts or fix the name/code." });
        continue;
      }
      const m = `${a.code} ${a.name}`;
      const skip = (message: string) => rows.push({ ...base, status: "skip", matched: m, message });
      if (!a.isActive || !a.isPostable) skip("This account cannot be posted to.");
      else if (a.systemRole === "receivable") skip("Customer balances go in through the Customers import, so each customer's statement ties.");
      else if (a.systemRole === "payable") skip("Supplier balances go in through the Suppliers import.");
      else if (a.systemRole === "customer_credit") skip("Customer deposits are entered under Sales, Deposits.");
      else if (a.systemRole === "opening_equity") skip("Opening Balance Equity balances automatically.");
      else if (isControlRole(a.systemRole)) skip("Stock is entered through Items (import with opening quantities).");
      else if (payIds.has(a.id)) skip("Cash and bank balances are entered in the Cash and bank step.");
      else if (used.has(a.id)) rows.push({ ...base, status: "error", matched: m, message: "This account appears twice in the file. Combine the lines." });
      else {
        used.add(a.id);
        rows.push({ ...base, status: "ready", matched: m });
        accountLines.push({ accountId: a.id, ...(r.debit > 0 ? { debit: pesewasToDecimal(r.debit) } : { credit: pesewasToDecimal(r.credit) }), description: "Opening balance (imported)" });
      }
    }
    return { rows, notes: parsed.notes, parties: [] as never[], accountLines };
  }

  private summary(dto: OpeningImportDto, rows: PreviewRow[], notes: ParseNote[]) {
    const count = (s: PreviewRow["status"]) => rows.filter((r) => r.status === s).length;
    let debit = 0;
    let credit = 0;
    let money = 0;
    for (const r of rows.filter((x) => x.status === "ready" || x.status === "create")) {
      if (r.debit) debit += Math.round(Number(r.debit) * 100);
      if (r.credit) credit += Math.round(Number(r.credit) * 100);
      if (r.amount) money += Math.round(Number(r.amount) * 100);
    }
    return {
      kind: dto.kind,
      asAt: dto.asAt,
      rows: rows.slice(0, 600),
      truncated: rows.length > 600,
      notes: notes.slice(0, 50),
      counts: { ready: count("ready"), create: count("create"), skip: count("skip"), error: count("error") },
      total: dto.kind === "accounts" ? { debit: pesewasToDecimal(debit), credit: pesewasToDecimal(credit), balancingToEquity: pesewasToDecimal(debit - credit) } : { amount: pesewasToDecimal(money) }
    };
  }
}

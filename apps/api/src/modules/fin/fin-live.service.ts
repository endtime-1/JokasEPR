import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { RequestMeta } from "./fin-audit.service";
import { bookScope } from "./fin-book-scope";
import { FinContactsService } from "./fin-contacts.service";
import { dayString } from "./fin-ledger.service";

const money = (n: number) => Math.round(n * 100) / 100;

/**
 * What the main system says right now: customers, suppliers, who owes us and whom we owe. Read-only: nothing here is
 * in the finance books, so there is nothing to undo later. Only importing contacts writes, and only to the contact list.
 */
@Injectable()
export class FinLiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contacts: FinContactsService
  ) {}

  /** Records with no branch of their own follow whoever entered them; with neither, they belong to the default books. */
  private async mine(bookId: string) {
    const scope = await bookScope(this.prisma, bookId);
    const links = scope.otherBranchIds.length || !scope.isDefault ? await this.prisma.finBookBranch.findMany({ where: { companyId: scope.companyId }, select: { bookId: true, branchId: true } }) : [];
    const bookOf = new Map(links.map((l) => [l.branchId, l.bookId]));
    const belongs = (branchId: string | null | undefined) => (bookOf.get(branchId ?? "") ?? scope.companyId) === bookId;
    return { owner: scope.companyId, belongs };
  }

  async overview(bookId: string) {
    const { owner, belongs } = await this.mine(bookId);
    const [customers, invoices, suppliers, bills, users] = await Promise.all([
      this.prisma.customer.findMany({ where: { companyId: owner, deletedAt: null }, select: { id: true, code: true, name: true, phone: true, branchId: true }, orderBy: { name: "asc" } }),
      this.prisma.invoice.findMany({ where: { companyId: owner, deletedAt: null, status: { in: ["ISSUED", "PARTIALLY_PAID", "OVERDUE"] } }, select: { invoiceNumber: true, invoiceDate: true, dueDate: true, balanceDue: true, customerId: true, branchId: true } }),
      this.prisma.supplier.findMany({ where: { companyId: owner, deletedAt: null }, select: { id: true, code: true, name: true, phone: true }, orderBy: { name: "asc" } }),
      this.prisma.supplierInvoice.findMany({ where: { companyId: owner, deletedAt: null, balanceDue: { gt: 0 } }, select: { invoiceNumber: true, invoiceDate: true, dueDate: true, balanceDue: true, supplierId: true, createdById: true, status: true } }),
      this.prisma.user.findMany({ where: { companyId: owner }, select: { id: true, branchId: true } })
    ]);
    const userBranch = new Map(users.map((u) => [u.id, u.branchId]));
    const owedToUs = invoices.filter((i) => belongs(i.branchId) && Number(i.balanceDue) > 0);
    const weOwe = bills.filter((b) => belongs(b.createdById ? userBranch.get(b.createdById) : null));

    const group = <T extends { id: string; code: string; name: string; phone: string | null }>(people: T[], docs: { who: string; number: string; date: Date; due: Date | null; balance: number }[]) => {
      const byId = new Map(people.map((p) => [p.id, p]));
      const rows = new Map<string, { id: string; code: string; name: string; phone: string | null; balance: number; overdue: number; documents: { number: string; date: string; due: string | null; balance: number }[] }>();
      const today = Date.now();
      for (const d of docs) {
        const p = byId.get(d.who);
        const row = rows.get(d.who) ?? { id: d.who, code: p?.code ?? "", name: p?.name ?? "Unknown", phone: p?.phone ?? null, balance: 0, overdue: 0, documents: [] };
        row.balance = money(row.balance + d.balance);
        if (d.due && d.due.getTime() < today) row.overdue = money(row.overdue + d.balance);
        row.documents.push({ number: d.number, date: dayString(d.date), due: d.due ? dayString(d.due) : null, balance: money(d.balance) });
        rows.set(d.who, row);
      }
      const list = [...rows.values()].sort((a, b) => b.balance - a.balance);
      return { rows: list, total: money(list.reduce((n, r) => n + r.balance, 0)), overdue: money(list.reduce((n, r) => n + r.overdue, 0)) };
    };

    return {
      debtors: group(customers, owedToUs.map((i) => ({ who: i.customerId, number: i.invoiceNumber, date: i.invoiceDate, due: i.dueDate, balance: Number(i.balanceDue) }))),
      creditors: group(suppliers, weOwe.map((b) => ({ who: b.supplierId, number: b.invoiceNumber, date: b.invoiceDate, due: b.dueDate, balance: Number(b.balanceDue) }))),
      customers: customers.filter((c) => belongs(c.branchId)).map((c) => ({ id: c.id, code: c.code, name: c.name, phone: c.phone })),
      // Suppliers are shared: either company may buy from any of them.
      suppliers
    };
  }

  /** Copies customers and suppliers into the finance contact list. Safe to repeat: ones already there are left alone. */
  async importContacts(bookId: string, userId: string, meta: RequestMeta) {
    const { customers, suppliers } = await this.overview(bookId);
    const existing = await this.prisma.finContact.findMany({ where: { companyId: bookId }, select: { externalRef: true, name: true, isCustomer: true, isSupplier: true } });
    const refs = new Set(existing.map((c) => c.externalRef).filter(Boolean));
    const names = new Set(existing.flatMap((c) => [c.isCustomer ? `C:${c.name.toLowerCase()}` : "", c.isSupplier ? `S:${c.name.toLowerCase()}` : ""]));
    let added = 0;
    const failed: string[] = [];
    const take = async (p: { id: string; name: string; phone: string | null }, kind: "C" | "S") => {
      const ref = `${kind === "C" ? "CUST" : "SUPP"}:${p.id}`;
      if (refs.has(ref) || names.has(`${kind}:${p.name.trim().toLowerCase()}`)) return;
      try {
        await this.contacts.create(bookId, userId, { name: p.name.trim(), phone: p.phone ?? undefined, isCustomer: kind === "C", isSupplier: kind === "S", externalRef: ref }, meta);
        added++;
        names.add(`${kind}:${p.name.trim().toLowerCase()}`);
      } catch (e) {
        failed.push(`${p.name}: ${e instanceof Error ? e.message : "could not be added"}`);
      }
    };
    for (const c of customers) await take(c, "C");
    for (const s of suppliers) await take(s, "S");
    return { added, failed: failed.slice(0, 50) };
  }
}

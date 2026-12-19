import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { decryptField } from "../../common/field-crypto";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { FinAuditService, RequestMeta } from "./fin-audit.service";
import { bookScope } from "./fin-book-scope";
import { assertCostCentre } from "./fin-cost-centres.service";
import { FinLedgerService, FinPostLine, dayString, parseDay } from "./fin-ledger.service";
import { decimalToPesewas, pesewasToDecimal, pesewasToNumber, toPesewas } from "./fin-money";
import { PayBand, PayExtra, PayInput, PayRates, computePay, employerContributions } from "./fin-payroll-math";
import { ensureWhtAccount } from "./fin-wht";

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
type Money = string | number;
export type RatesInput = { effectiveFrom: string; bands: PayBand[]; employeePct: number; employerPct: number; base: "BASIC" | "GROSS"; extra?: PayExtra };

/**
 * Monthly payroll for one set of books. Employees and salaries are read from HR and never changed there.
 * DRAFT (editable), then APPROVED by someone else (posted to the ledger), then PAID. Corrections are reversals.
 */
@Injectable()
export class FinPayrollService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: FinLedgerService,
    private readonly audit: FinAuditService
  ) {}

  // ─── rates ────────────────────────────────────────────────────────────────

  async listRates(companyId: string) {
    const rows = await this.prisma.finPayRate.findMany({ where: { companyId }, orderBy: { effectiveFrom: "desc" } });
    return rows.map((r) => ({ id: r.id, effectiveFrom: dayString(r.effectiveFrom), ...this.toRates(r) }));
  }

  async saveRates(companyId: string, userId: string, dto: RatesInput, meta: RequestMeta) {
    const from = parseDay(dto.effectiveFrom);
    const bands = (dto.bands ?? []).map((b) => ({ width: b.width ?? null, rate: b.rate }));
    const bad = bands.some((b, i) => !(b.rate >= 0 && b.rate <= 100) || (i < bands.length - 1 ? !(typeof b.width === "number" && b.width > 0) : b.width !== null));
    if (bands.length === 0 || bad) throw new BadRequestException("Each tax band needs a width and a rate from 0 to 100; only the last band has no width.");
    if (!(dto.employeePct >= 0 && dto.employeePct <= 50) || !(dto.employerPct >= 0 && dto.employerPct <= 50)) throw new BadRequestException("The SSNIT percentages must be between 0 and 50.");
    const extra = cleanExtra(dto.extra);
    if (await this.prisma.finPayRate.findFirst({ where: { companyId, effectiveFrom: from } })) {
      throw new BadRequestException("Rates already start on that date. Rates are never overwritten: give the new ones a different start date.");
    }
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.finPayRate.create({ data: { companyId, effectiveFrom: from, bands: bands as unknown as Prisma.InputJsonValue, employeePct: String(dto.employeePct), employerPct: String(dto.employerPct), base: dto.base, ...(extra ? { extra: extra as unknown as Prisma.InputJsonValue } : {}), createdById: userId } });
      await this.audit.write({ companyId, userId, area: "payroll", action: "CREATE", entityType: "FinPayRate", entityId: row.id, summary: `Saved payroll rates from ${dto.effectiveFrom}`, ...meta }, tx);
    });
    return this.listRates(companyId);
  }

  private async ratesFor(companyId: string, period: string) {
    const lastDay = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 0));
    const row = await this.prisma.finPayRate.findFirst({ where: { companyId, effectiveFrom: { lte: lastDay } }, orderBy: { effectiveFrom: "desc" } });
    if (!row) throw new BadRequestException("Enter the tax and SSNIT rates for that month first (Payroll, Rates).");
    return row;
  }

  private toRates(row: { bands: Prisma.JsonValue; employeePct: Prisma.Decimal; employerPct: Prisma.Decimal; base: string; extra?: Prisma.JsonValue | null }): PayRates {
    return { bands: row.bands as unknown as PayBand[], employeePct: Number(row.employeePct), employerPct: Number(row.employerPct), base: row.base as PayRates["base"], ...(row.extra && typeof row.extra === "object" ? { extra: row.extra as unknown as PayExtra } : {}) };
  }

  // ─── runs ─────────────────────────────────────────────────────────────────

  async list(companyId: string) {
    const runs = await this.prisma.finPayRun.findMany({ where: { companyId }, include: { lines: true }, orderBy: [{ period: "desc" }, { createdAt: "desc" }] });
    return runs.map((r) => this.present(r, false));
  }

  async get(companyId: string, id: string) {
    return this.present(await this.load(companyId, id), true);
  }

  private async load(companyId: string, id: string) {
    const run = await this.prisma.finPayRun.findFirst({ where: { id, companyId }, include: { lines: { orderBy: { employeeName: "asc" } } } });
    if (!run) throw new NotFoundException("Pay run not found.");
    return run;
  }

  /** Starts a month: every active employee of this company's branches, with last month's allowances and deductions carried over. */
  async create(companyId: string, userId: string, period: string, payDate: string, meta: RequestMeta) {
    if (!PERIOD.test(period)) throw new BadRequestException("Choose the month as YYYY-MM.");
    const date = parseDay(payDate);
    const settings = await this.prisma.finSettings.findUnique({ where: { companyId }, select: { goLiveDate: true } });
    if (settings?.goLiveDate && period < dayString(settings.goLiveDate).slice(0, 7)) {
      throw new BadRequestException("That month is before this company's go-live date, so its payroll was recorded elsewhere.");
    }
    if (await this.prisma.finPayRun.findFirst({ where: { companyId, periodKey: period } })) throw new BadRequestException("There is already a pay run for that month.");
    const rate = await this.ratesFor(companyId, period);

    const scope = await bookScope(this.prisma, companyId);
    // Staff with no branch belong to the default books.
    const where: Prisma.EmployeeWhereInput = {
      companyId: scope.companyId,
      deletedAt: null,
      status: "ACTIVE",
      ...(scope.isDefault && scope.otherBranchIds.length ? { OR: [{ branchId: null }, { branchId: { notIn: scope.otherBranchIds } }] } : scope.branch)
    };
    const employees = await this.prisma.employee.findMany({ where, orderBy: { fullName: "asc" } });
    const already = await this.prisma.finPayLine.findMany({ where: { periodKey: period, employeeId: { in: employees.map((e) => e.id) } }, select: { employeeId: true } });
    const paid = new Set(already.map((l) => l.employeeId));
    const todo = employees.filter((e) => !paid.has(e.id) && decimalToPesewas(e.basicSalary) > 0);
    if (todo.length === 0) throw new BadRequestException("No active employee with a basic salary is left to pay for that month. Check salaries and branches in HR.");
    const previous = await this.prisma.finPayLine.findMany({ where: { employeeId: { in: todo.map((e) => e.id) }, periodKey: { lt: period } }, orderBy: { periodKey: "asc" } });
    const last = new Map(previous.map((l) => [l.employeeId, l]));
    const activeCentres = new Set((await this.prisma.finCostCentre.findMany({ where: { companyId, isActive: true }, select: { id: true } })).map((c) => c.id));

    const rates = this.toRates(rate);
    const ytd = await this.bonusYtd(todo.map((e) => e.id), period);
    const lines = todo.map((e) => {
      const before = last.get(e.id);
      const input = { basic: decimalToPesewas(e.basicSalary), allowances: decimalToPesewas(before?.allowances), overtime: 0, deductions: decimalToPesewas(before?.deductions), bonus: 0, nonTaxable: decimalToPesewas(before?.nonTaxable), pension: decimalToPesewas(before?.pension), bonusYtdBefore: ytd.get(e.id) ?? 0 };
      return { employeeId: e.id, periodKey: period, employeeCode: e.code, employeeName: e.fullName, bankName: e.bankName, bankAccount: e.bankAccount, costCentreId: before?.costCentreId && activeCentres.has(before.costCentreId) ? before.costCentreId : null, ...this.money(input, rates, e.fullName) };
    });
    const run = await this.prisma.finPayRun.create({ data: { companyId, period, periodKey: period, payDate: date, rateId: rate.id, createdById: userId, lines: { create: lines } } });
    await this.audit.write({ companyId, userId, area: "payroll", action: "CREATE_DRAFT", entityType: "FinPayRun", entityId: run.id, summary: `Started payroll for ${period} (${lines.length} employees)`, ...meta });
    return { ...(await this.get(companyId, run.id)), skippedNoSalary: employees.filter((e) => decimalToPesewas(e.basicSalary) <= 0).map((e) => e.fullName) };
  }

  private money(input: PayInput, rates: PayRates, who: string) {
    const c = computePay(input, rates);
    const eo = employerContributions(input, rates);
    if (c.net < 0) throw new BadRequestException(`${who}: deductions are larger than the pay that is left.`);
    const d = pesewasToDecimal;
    return { basic: d(input.basic), allowances: d(input.allowances), overtime: d(input.overtime), deductions: d(input.deductions), bonus: d(input.bonus ?? 0), nonTaxable: d(input.nonTaxable ?? 0), pension: d(input.pension ?? 0), gross: d(c.gross), ssnitEmployee: d(c.ssnitEmployee), ssnitEmployer: d(c.ssnitEmployer), paye: d(c.paye), net: d(c.net), employerOther: d(eo.total), employerDetail: eo.detail.map((x) => ({ name: x.name, amount: d(x.amount) })) as unknown as Prisma.InputJsonValue };
  }

  /** Bonus already paid to each person earlier in the same calendar year (it has used up part of the yearly limit). */
  private async bonusYtd(employeeIds: string[], period: string) {
    const rows = await this.prisma.finPayLine.findMany({ where: { employeeId: { in: employeeIds }, periodKey: { gte: `${period.slice(0, 4)}-01`, lt: period } }, select: { employeeId: true, bonus: true } });
    const out = new Map<string, number>();
    for (const r of rows) out.set(r.employeeId, (out.get(r.employeeId) ?? 0) + decimalToPesewas(r.bonus));
    return out;
  }

  async updateLine(companyId: string, userId: string, runId: string, lineId: string, dto: { basic?: Money; allowances?: Money; overtime?: Money; deductions?: Money; bonus?: Money; nonTaxable?: Money; pension?: Money; costCentreId?: string | null }, meta: RequestMeta) {
    const run = await this.load(companyId, runId);
    this.mustBe(run.status, "DRAFT");
    const line = run.lines.find((l) => l.id === lineId);
    if (!line) throw new NotFoundException("That employee is not in this pay run.");
    const rate = await this.prisma.finPayRate.findFirstOrThrow({ where: { id: run.rateId, companyId } });
    const pick = (v: Money | undefined, current: Prisma.Decimal, label: string) => {
      const n = v === undefined ? decimalToPesewas(current) : toPesewas(v, label);
      if (n < 0) throw new BadRequestException(`${label} cannot be negative.`);
      return n;
    };
    const input = { basic: pick(dto.basic, line.basic, "Basic"), allowances: pick(dto.allowances, line.allowances, "Allowances"), overtime: pick(dto.overtime, line.overtime, "Overtime"), deductions: pick(dto.deductions, line.deductions, "Deductions"), bonus: pick(dto.bonus, line.bonus, "Bonus"), nonTaxable: pick(dto.nonTaxable, line.nonTaxable, "Non-taxable allowances"), pension: pick(dto.pension, line.pension, "Pension"), bonusYtdBefore: (await this.bonusYtd([line.employeeId], run.period)).get(line.employeeId) ?? 0 };
    const data = this.money(input, this.toRates(rate), line.employeeName);
    const centre = dto.costCentreId !== undefined ? await assertCostCentre(this.prisma, companyId, dto.costCentreId) : undefined;
    await this.prisma.finPayLine.update({ where: { id: line.id }, data: { ...data, ...(centre !== undefined ? { costCentreId: centre } : {}) } });
    await this.audit.write({ companyId, userId, area: "payroll", action: "UPDATE", entityType: "FinPayRun", entityId: runId, summary: `Changed ${line.employeeName}'s pay for ${run.period}`, after: data, ...meta });
    return this.get(companyId, runId);
  }

  async removeLine(companyId: string, userId: string, runId: string, lineId: string, meta: RequestMeta) {
    const run = await this.load(companyId, runId);
    this.mustBe(run.status, "DRAFT");
    const line = run.lines.find((l) => l.id === lineId);
    if (!line) throw new NotFoundException("That employee is not in this pay run.");
    await this.prisma.finPayLine.delete({ where: { id: line.id } });
    await this.audit.write({ companyId, userId, area: "payroll", action: "UPDATE", entityType: "FinPayRun", entityId: runId, summary: `Left ${line.employeeName} out of payroll ${run.period}`, ...meta });
    return this.get(companyId, runId);
  }

  async deleteDraft(companyId: string, userId: string, runId: string, meta: RequestMeta) {
    const run = await this.load(companyId, runId);
    this.mustBe(run.status, "DRAFT");
    await this.prisma.finPayRun.delete({ where: { id: run.id } });
    await this.audit.write({ companyId, userId, area: "payroll", action: "DELETE", entityType: "FinPayRun", entityId: runId, summary: `Deleted the draft payroll for ${run.period}`, ...meta });
    return { deleted: true };
  }

  // ─── approve, pay, send to GRA and SSNIT ─────────────────────────────────────

  async approve(companyId: string, userId: string, runId: string, meta: RequestMeta, ownAllowed = false) {
    const run = await this.load(companyId, runId);
    this.mustBe(run.status, "DRAFT");
    if (run.createdById === userId && !ownAllowed) throw new ForbiddenException("A pay run must be approved by someone else, not the person who prepared it.");
    // Changing the figures and then approving them is approving your own work too.
    if (!ownAllowed && (await this.prisma.finAuditLog.findFirst({ where: { companyId, entityType: "FinPayRun", entityId: runId, userId, action: "UPDATE" }, select: { id: true } }))) {
      throw new ForbiddenException("You changed this pay run, so someone else has to approve it.");
    }
    const t = this.totals(run.lines);
    if (run.lines.length === 0 || t.gross <= 0) throw new BadRequestException("There is nobody to pay in this run.");
    const byCode = (code: string) => this.prisma.finAccount.findFirst({ where: { companyId, code, isActive: true, isPostable: true }, select: { id: true } });
    const employerExpense = await byCode("6220");
    const advances = t.deductions > 0 ? await byCode("1220") : null;
    if (t.deductions > 0 && !advances) throw new BadRequestException("Deductions are credited to account 1220 (Staff Advances and Loans). Add or switch on that account first.");

    const d = pesewasToDecimal;
    // The salary cost is booked once for each cost centre the staff are charged to (staff with none are booked together),
    // so profit can be read for each farm, flock or department. The credits below are the company's, not the centre's.
    const byCentre = new Map<string | null, typeof run.lines>();
    for (const l of run.lines) byCentre.set(l.costCentreId ?? null, [...(byCentre.get(l.costCentreId ?? null) ?? []), l]);
    const lines: FinPostLine[] = [];
    for (const [centre, group] of byCentre) {
      const g = this.totals(group);
      const tag = centre ? { costCentreId: centre } : {};
      const employerAccount = employerExpense ? { accountId: employerExpense.id } : { role: "salaries_expense" };
      if (g.gross > 0) lines.push({ role: "salaries_expense", debit: d(g.gross), description: "Gross pay", ...tag });
      if (g.ssnitEmployer > 0) lines.push({ ...employerAccount, debit: d(g.ssnitEmployer), description: "Employer SSNIT", ...tag });
      if (g.employerOther > 0) lines.push({ ...employerAccount, debit: d(g.employerOther), description: "Employer pension and other contributions", ...tag });
    }
    if (t.paye > 0) lines.push({ role: "paye_payable", credit: d(t.paye), description: "PAYE" });
    if (t.ssnitEmployee + t.ssnitEmployer > 0) lines.push({ role: "ssnit_payable", credit: d(t.ssnitEmployee + t.ssnitEmployer), description: "SSNIT, employee and employer" });
    if (t.pension > 0 || t.employerOther > 0) await ensureWhtAccount(this.prisma as never, companyId, userId, "pension_payable");
    if (t.pension > 0) lines.push({ role: "pension_payable", credit: d(t.pension), description: "Employee pension contributions" });
    if (t.employerOther > 0) lines.push({ role: "pension_payable", credit: d(t.employerOther), description: "Employer pension and other contributions" });
    if (advances) lines.push({ accountId: advances.id, credit: d(t.deductions), description: "Deductions from pay" });
    if (t.net > 0) lines.push({ role: "salaries_payable", credit: d(t.net), description: "Net pay owed to staff" });

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.finPayRun.updateMany({ where: { id: run.id, status: "DRAFT" }, data: { status: "APPROVED", approvedById: userId, approvals: { increment: 1 } } });
      if (claimed.count !== 1) throw new BadRequestException("This pay run has just been changed by someone else.");
      const posted = await this.ledger.post({ companyId, userId, entryDate: run.payDate, description: `Payroll ${run.period}`, sourceModule: "FIN_PAYROLL", sourceId: `${run.id}#${run.approvals + 1}`, lines, meta }, tx);
      await tx.finPayRun.update({ where: { id: run.id }, data: { journalEntryId: posted.id } });
      await this.audit.write({ companyId, userId, area: "payroll", action: "APPROVE", entityType: "FinPayRun", entityId: run.id, summary: `Approved payroll ${run.period}: net ${d(t.net)}`, ...meta }, tx);
    });
    return this.get(companyId, runId);
  }

  private async payingAccount(companyId: string, paymentAccountId: string) {
    const pa = await this.prisma.finPaymentAccount.findFirst({ where: { id: paymentAccountId, companyId, isActive: true } });
    if (!pa) throw new BadRequestException("Choose a bank, cash or mobile money account.");
    return pa;
  }

  async pay(companyId: string, userId: string, runId: string, paymentAccountId: string, date: string, meta: RequestMeta) {
    const run = await this.load(companyId, runId);
    this.mustBe(run.status, "APPROVED");
    const pa = await this.payingAccount(companyId, paymentAccountId);
    const net = pesewasToDecimal(this.totals(run.lines).net);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.finPayRun.updateMany({ where: { id: run.id, status: "APPROVED" }, data: { status: "PAID", paymentAccountId: pa.id, payments: { increment: 1 } } });
      if (claimed.count !== 1) throw new BadRequestException("This pay run has just been changed by someone else.");
      const posted = await this.ledger.post({ companyId, userId, entryDate: parseDay(date), description: `Salaries paid ${run.period}`, sourceModule: "FIN_PAYROLL_PAY", sourceId: `${run.id}#${run.payments + 1}`, lines: [{ role: "salaries_payable", debit: net }, { accountId: pa.ledgerAccountId, credit: net }], meta }, tx);
      await tx.finPayRun.update({ where: { id: run.id }, data: { paymentEntryId: posted.id } });
      await this.audit.write({ companyId, userId, area: "payroll", action: "PAY", entityType: "FinPayRun", entityId: run.id, summary: `Paid salaries for ${run.period} from ${pa.name}`, ...meta }, tx);
    });
    return this.get(companyId, runId);
  }

  /** Records sending the month's PAYE to GRA, or its SSNIT. */
  async remit(companyId: string, userId: string, runId: string, kind: "PAYE" | "SSNIT", paymentAccountId: string, date: string, meta: RequestMeta) {
    const run = await this.load(companyId, runId);
    if (run.status !== "APPROVED" && run.status !== "PAID") throw new BadRequestException("Approve the pay run first.");
    const field = kind === "PAYE" ? "payeEntryId" : "ssnitEntryId";
    if (run[field]) throw new BadRequestException(`The ${kind} for this month is already recorded as sent.`);
    const t = this.totals(run.lines);
    const owed = kind === "PAYE" ? t.paye : t.ssnitEmployee + t.ssnitEmployer;
    if (owed <= 0) throw new BadRequestException("There is nothing to send.");
    const amount = pesewasToDecimal(owed);
    const pa = await this.payingAccount(companyId, paymentAccountId);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.finPayRun.updateMany({ where: { id: run.id, [field]: null }, data: { updatedAt: new Date() } });
      if (claimed.count !== 1) throw new BadRequestException("This has just been recorded by someone else.");
      const posted = await this.ledger.post({ companyId, userId, entryDate: parseDay(date), description: `${kind} for ${run.period} sent`, sourceModule: `FIN_PAYROLL_${kind}`, sourceId: `${run.id}#${run.approvals}`, lines: [{ role: kind === "PAYE" ? "paye_payable" : "ssnit_payable", debit: amount }, { accountId: pa.ledgerAccountId, credit: amount }], meta }, tx);
      await tx.finPayRun.update({ where: { id: run.id }, data: { [field]: posted.id } });
      await this.audit.write({ companyId, userId, area: "payroll", action: "PAY", entityType: "FinPayRun", entityId: run.id, summary: `Recorded ${kind} ${amount} for ${run.period} as sent`, ...meta }, tx);
    });
    return this.get(companyId, runId);
  }

  /** Cancels an approved or paid run: every ledger entry it made is reversed and the month can be run again. */
  async voidRun(companyId: string, userId: string, runId: string, reason: string, meta: RequestMeta) {
    const run = await this.load(companyId, runId);
    if (run.status !== "APPROVED" && run.status !== "PAID") throw new BadRequestException("Only an approved or paid run can be voided. Delete a draft instead.");
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.finPayRun.updateMany({ where: { id: run.id, status: run.status }, data: { status: "VOID", periodKey: null } });
      if (claimed.count !== 1) throw new BadRequestException("This pay run has just been changed by someone else.");
      await tx.finPayLine.updateMany({ where: { runId: run.id }, data: { periodKey: null } });
      for (const entryId of [run.payeEntryId, run.ssnitEntryId, run.paymentEntryId, run.journalEntryId]) {
        if (entryId) await this.ledger.reverse(companyId, userId, entryId, reason, meta, tx);
      }
      await this.audit.write({ companyId, userId, area: "payroll", action: "VOID", entityType: "FinPayRun", entityId: run.id, summary: `Voided payroll ${run.period}: ${reason}`, ...meta }, tx);
    });
    return this.get(companyId, runId);
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private mustBe(status: string, wanted: string) {
    if (status !== wanted) throw new BadRequestException(`This can only be done while the pay run is ${wanted.toLowerCase()}.`);
  }

  private totals(lines: Prisma.FinPayLineGetPayload<object>[]) {
    const keys = ["basic", "allowances", "overtime", "deductions", "bonus", "nonTaxable", "pension", "gross", "ssnitEmployee", "ssnitEmployer", "employerOther", "paye", "net"] as const;
    return Object.fromEntries(keys.map((k) => [k, lines.reduce((n, l) => n + decimalToPesewas(l[k]), 0)])) as Record<(typeof keys)[number], number>;
  }

  private present(run: Prisma.FinPayRunGetPayload<{ include: { lines: true } }>, withLines: boolean) {
    const num = (v: Prisma.Decimal) => pesewasToNumber(decimalToPesewas(v));
    const totals = Object.fromEntries(Object.entries(this.totals(run.lines)).map(([k, v]) => [k, pesewasToNumber(v)]));
    return {
      id: run.id,
      period: run.period,
      payDate: dayString(run.payDate),
      status: run.status,
      employees: run.lines.length,
      totals,
      createdById: run.createdById,
      payeSent: !!run.payeEntryId,
      ssnitSent: !!run.ssnitEntryId,
      lines: withLines
        ? run.lines.map((l) => ({ id: l.id, employeeCode: l.employeeCode, employeeName: l.employeeName, bankName: l.bankName, bankAccount: decryptField(l.bankAccount, "bankAccount"), basic: num(l.basic), allowances: num(l.allowances), overtime: num(l.overtime), deductions: num(l.deductions), bonus: num(l.bonus), nonTaxable: num(l.nonTaxable), pension: num(l.pension), gross: num(l.gross), ssnitEmployee: num(l.ssnitEmployee), ssnitEmployer: num(l.ssnitEmployer), employerOther: num(l.employerOther), paye: num(l.paye), net: num(l.net), costCentreId: l.costCentreId }))
        : undefined
    };
  }
}

/** The optional payroll rules, checked and tidied. Returns undefined when none are entered. */
function cleanExtra(extra: PayExtra | undefined): PayExtra | undefined {
  if (!extra) return undefined;
  const out: PayExtra = {};
  const pctOf = (v: unknown, label: string) => {
    if (v === undefined || v === null) return undefined;
    const n = Number(v);
    if (!(n >= 0 && n <= 100)) throw new BadRequestException(`${label} must be between 0 and 100.`);
    return n;
  };
  const bonusRate = pctOf(extra.bonusRatePercent, "The bonus tax rate");
  const bonusCap = pctOf(extra.bonusCapPctOfAnnualBasic, "The bonus limit");
  const pensionCap = pctOf(extra.pensionDeductibleMaxPctOfBasic, "The pension relief limit");
  if (bonusRate !== undefined) out.bonusRatePercent = bonusRate;
  if (bonusCap !== undefined) out.bonusCapPctOfAnnualBasic = bonusCap;
  if (pensionCap !== undefined) out.pensionDeductibleMaxPctOfBasic = pensionCap;
  if (extra.bonusCapScope !== undefined) {
    if (extra.bonusCapScope !== "YEAR" && extra.bonusCapScope !== "PAYMENT") throw new BadRequestException("The bonus limit applies either across the year or to each payment.");
    if (bonusCap !== undefined) out.bonusCapScope = extra.bonusCapScope;
  }
  if (extra.employerContributions?.length) {
    if (extra.employerContributions.length > 8) throw new BadRequestException("At most 8 employer contributions can be set up.");
    out.employerContributions = extra.employerContributions.map((c, i) => {
      const name = String(c.name ?? "").trim();
      if (name.length < 2 || name.length > 60) throw new BadRequestException(`Employer contribution ${i + 1}: give it a name (2 to 60 letters).`);
      if (c.base !== "BASIC" && c.base !== "GROSS") throw new BadRequestException(`${name}: choose basic or gross pay.`);
      const pctValue = pctOf(c.pct, `${name} rate`);
      if (pctValue === undefined) throw new BadRequestException(`${name}: enter the rate.`);
      return { name, pct: pctValue, base: c.base };
    });
  }
  const ot = extra.overtime;
  if (ot) {
    const max = Number(ot.qualifyingAnnualBasicMax);
    if (!(max > 0)) throw new BadRequestException("The overtime rule needs the yearly basic pay limit.");
    out.overtime = { qualifyingAnnualBasicMax: max, withinPct: pctOf(ot.withinPct, "The overtime rate") ?? 0, withinCapPctOfMonthlyBasic: pctOf(ot.withinCapPctOfMonthlyBasic, "The overtime limit") ?? 0, abovePct: pctOf(ot.abovePct, "The higher overtime rate") ?? 0 };
  }
  return Object.keys(out).length ? out : undefined;
}

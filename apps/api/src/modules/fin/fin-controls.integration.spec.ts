/**
 * The owner's controls review (real MySQL/MariaDB with the fin migrations applied). The other modules' tables are stand-ins;
 * everything finance writes is real.
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-controls
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinControlsService } from "./fin-controls.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

type Rows = Record<string, unknown>[];
const other: Record<string, Rows> = { payment: [], user: [] };

maybe("owner's controls review (real database)", () => {
  let prisma: PrismaClient;
  let controls: FinControlsService;
  let ledger: FinLedgerService;
  let chart: FinAccountsService;
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const db = new Proxy(prisma, {
      get: (t, k) => {
        const rows = other[k as string];
        if (!rows) return (t as never)[k as never];
        return { findMany: async ({ where }: { where: { companyId: string } }) => rows.filter((r) => r.companyId === where.companyId).map((r) => ({ createdAt: new Date("2026-01-15T08:00:00Z"), ...r })) };
      }
    }) as never;
    const audit = new FinAuditService(db);
    const numbering = new FinNumberingService(db, audit);
    ledger = new FinLedgerService(db, numbering, audit);
    chart = new FinAccountsService(db, audit);
    controls = new FinControlsService(db);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function build() {
    const companyId = randomUUID();
    await prisma.finBook.create({ data: { id: companyId, companyId, name: "Akoko", isDefault: true } });
    await chart.applyTemplate(companyId, "user-1", meta);
    // ordinary people who signed in today: not accounts to look at
    const person = { lastLoginAt: new Date(), totpEnabledAt: new Date(), roles: [] };
    other.user.push({ id: "u-ama", companyId, fullName: "Ama Clerk", ...person }, { id: "u-kwesi", companyId, fullName: "Kwesi Accountant", ...person });
    return companyId;
  }
  const item = (companyId: string, over: Record<string, unknown>) => ({ ownerCompanyId: companyId, companyId, kind: "CUSTOMER_PAYMENT", source: "SALES_PAYMENT", sourceId: randomUUID(), sourceRef: "X", eventDate: parseDay(new Date()), partyName: "Ama Traders", amount: "500.00", ...over });
  const get = (r: Awaited<ReturnType<FinControlsService["review"]>>, key: string) => r.sections.find((s) => s.key === key)!;

  it("says so plainly when nothing needs a second look", async () => {
    const c = await build();
    const r = await controls.review(c, undefined, undefined);
    expect(r.sections.map((s) => s.key)).toEqual(["same-person", "changed", "waiting", "manual-journals", "reversals", "voids", "handled", "after-hours", "accounts", "sensitive-views"]);
    // Setting the books up wrote audit lines stamped with the time this test runs, so "after hours" depends on the clock: leave it out.
    const rest = r.sections.filter((s) => s.key !== "after-hours");
    expect(rest.every((s) => s.count === 0)).toBe(true);
  });

  it("lists what was entered and accepted by one person, and not what a second person accepted", async () => {
    const c = await build();
    const mine = randomUUID();
    const theirs = randomUUID();
    other.payment.push({ id: mine, companyId: c, createdById: "u-kwesi" }, { id: theirs, companyId: c, createdById: "u-ama" });
    await prisma.finInboxItem.createMany({ data: [
      item(c, { sourceId: mine, sourceRef: "PMT-SELF", status: "ACCEPTED", decidedById: "u-kwesi", decidedAt: new Date() }),
      item(c, { sourceId: theirs, sourceRef: "PMT-OK", status: "ACCEPTED", decidedById: "u-kwesi", decidedAt: new Date() })
    ] });
    const s = get(await controls.review(c, undefined, undefined), "same-person");
    expect(s.count).toBe(1);
    expect(s.items[0]).toMatchObject({ who: "Kwesi Accountant", amount: "500.00" });
    expect(s.items[0]!.what).toMatch(/PMT-SELF/);
  });

  it("lists records changed after Finance saw them, and items that have waited too long", async () => {
    const c = await build();
    await prisma.finInboxItem.createMany({ data: [
      item(c, { sourceRef: "CHG", sourceChanged: true, sourceChangeNote: "Changed where it was recorded: the amount 500.00 became 5000.00." }),
      item(c, { sourceRef: "OLD", createdAt: new Date(Date.now() - 6 * 86_400_000) }),
      item(c, { sourceRef: "FRESH" })
    ] });
    const r = await controls.review(c, undefined, undefined);
    expect(get(r, "changed").items[0]!.what).toMatch(/CHG.*500\.00 became 5000\.00/);
    expect(get(r, "waiting").items.map((i) => i.what)).toEqual(["Ama Traders: OLD"]);
  });

  it("lists manual journals and reversals (not entries that came from sales or purchases), and what was voided or done at night", async () => {
    const c = await build();
    const manual = await ledger.post({ companyId: c, userId: "u-kwesi", entryDate: dayString(new Date()), description: "Fix opening cash", lines: [{ role: "cash", debit: "300" }, { role: "sales", credit: "300" }] });
    await ledger.post({ companyId: c, userId: "u-kwesi", entryDate: dayString(new Date()), description: "From a sale", sourceModule: "TEST", sourceId: randomUUID(), lines: [{ role: "cash", debit: "80" }, { role: "sales", credit: "80" }] });
    await ledger.reverse(c, "u-kwesi", manual.id, "Wrong account", meta);
    const today = dayString(new Date());
    await prisma.finAuditLog.createMany({ data: [
      { companyId: c, userId: "u-kwesi", area: "sales", action: "VOID", entityType: "FinInvoice", summary: "Voided invoice INV-9", createdAt: new Date(`${today}T23:10:00Z`) },
      { companyId: c, userId: "u-kwesi", area: "sales", action: "UPDATE", entityType: "FinInvoice", summary: "Edited a note at lunchtime", createdAt: new Date(`${today}T12:00:00Z`) }
    ] });
    const r = await controls.review(c, undefined, undefined);
    const journals = get(r, "manual-journals").items.map((i) => i.what);
    expect(journals.some((w) => /Fix opening cash/.test(w))).toBe(true);
    expect(journals.some((w) => /From a sale/.test(w))).toBe(false);
    expect(get(r, "reversals").items.map((i) => i.who)).toContain("Kwesi Accountant");
    expect(get(r, "voids").items.map((i) => i.what)).toContain("Voided invoice INV-9");
    const night = get(r, "after-hours").items.map((i) => i.what);
    expect(night).toContain("Voided invoice INV-9");
    expect(night).not.toContain("Edited a note at lunchtime");
    expect(r.anyFound).toBe(true);
  });

  it("lists who opened staff and payroll records, newest first, and does not count it as a problem found", async () => {
    const c = await build();
    const today = dayString(new Date());
    await prisma.sensitiveAccessLog.createMany({ data: [
      { companyId: c, userId: "u-kwesi", area: "PAYROLL", action: "VIEW", entityType: "FinPayRun", summary: "Viewed a pay run: 2026-12", createdAt: new Date(`${today}T08:00:00Z`) },
      { companyId: c, userId: "u-ama", area: "HR", action: "VIEW", entityType: "Employee", summary: "Viewed a staff record: Kofi Mensah", createdAt: new Date(`${today}T09:30:00Z`) },
      { companyId: "another-company", userId: "u-ama", area: "HR", action: "LIST", entityType: "Employee", summary: "Viewed the staff list", createdAt: new Date(`${today}T09:45:00Z`) }
    ] });
    const r = await controls.review(c, undefined, undefined);
    const s = get(r, "sensitive-views");
    expect(s.count).toBe(2); // the other company's line is not shown
    expect(s.items.map((i) => [i.who, i.what])).toEqual([["Ama Clerk", "Viewed a staff record: Kofi Mensah"], ["Kwesi Accountant", "Viewed a pay run: 2026-12"]]);
    expect(s.info).toBe(true);
    // looking is not wrong in itself: it is not one of the checks that finds a problem (after-hours depends on the clock, so it is left out)
    expect(r.sections.filter((x) => !x.info && x.key !== "after-hours").every((x) => x.count === 0)).toBe(true);
  });

  it("lists sign-in accounts that are shared, duplicated, unused or unprotected, and not ordinary people", async () => {
    const c = await build();
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    other.user.push(
      { id: "u-shared", companyId: c, fullName: "Farm manager", lastLoginAt: daysAgo(2), totpEnabledAt: new Date(), roles: [] },
      { id: "u-old", companyId: c, fullName: "Efua Boateng", lastLoginAt: daysAgo(80), totpEnabledAt: new Date(), roles: [] },
      { id: "u-cash", companyId: c, fullName: "Yaw Owusu", lastLoginAt: daysAgo(1), totpEnabledAt: null, roles: [{ role: { name: "Accountant", level: "OFFICER", permissions: [{ key: "fin.dashboard.view" }] } }] }
    );
    const s = get(await controls.review(c, undefined, undefined), "accounts");
    const byName = Object.fromEntries(s.items.map((i) => [i.who, i.what]));
    expect(byName["Farm manager"]).toMatch(/job or a shared login/);
    expect(byName["Efua Boateng"]).toMatch(/Has not signed in for 80 days/);
    expect(byName["Yaw Owusu"]).toMatch(/no two-step sign-in/);
    expect(byName["Ama Clerk"]).toBeUndefined(); // an ordinary person who signed in today is not listed
    expect(s.count).toBe(3);
  });

  it("reads real accounts, roles and permissions from the database (not a stand-in)", async () => {
    const real = new FinControlsService(prisma as never);
    const companyId = randomUUID();
    await prisma.company.create({ data: { id: companyId, name: "Real Accounts Co" } });
    const perm = await prisma.permission.create({ data: { companyId, key: "fin.dashboard.view", module: "Finance (new)" } });
    const role = await prisma.role.create({ data: { companyId, name: "Accountant", level: "OFFICER", permissions: { connect: [{ id: perm.id }] } } });
    const mk = async (email: string, fullName: string, extra: Record<string, unknown> = {}) => {
      const u = await prisma.user.create({ data: { companyId, email, passwordHash: "x", fullName, status: "ACTIVE", lastLoginAt: new Date(), ...extra } });
      await prisma.userRole.create({ data: { userId: u.id, roleId: role.id, companyId } });
      return u;
    };
    await mk("a@x.test", "Accountant"); // named after the job, handles money, no two-step
    await mk("b@x.test", "Kwesi Owusu", { totpEnabledAt: new Date() }); // a real person with two-step: fine
    const r = await real.review(companyId, undefined, undefined);
    const s = r.sections.find((x) => x.key === "accounts")!;
    expect(s.items.map((i) => i.who)).toEqual(["Accountant"]);
    expect(s.items[0]!.what).toMatch(/job or a shared login.*no two-step/);
  });

  it("refuses a backwards range and one longer than about three months", async () => {
    const c = await build();
    await expect(controls.review(c, "2026-12-10", "2026-12-01")).rejects.toThrow(/before the start/);
    await expect(controls.review(c, "2026-01-01", "2026-12-01")).rejects.toThrow(/at most 92 days/);
  });
});

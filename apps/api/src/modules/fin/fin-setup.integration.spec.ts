/**
 * Finance v2 company setup and two-company isolation (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-setup
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinContactsService } from "./fin-contacts.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { FinReportsService } from "./fin-reports.service";
import { FinSettingsService } from "./fin-settings.service";
import { FinSetupService, parseGoLiveDate } from "./fin-setup.service";
import { createHmac } from "crypto";
import { FinPaymentProviders } from "./fin-online-payments.service";
import { FIN_ACCOUNT_ROLES, FIN_CHART_TEMPLATES } from "./fin-chart-template";
import { FinProviderSettingsService } from "./fin-provider-settings.service";
import { decryptSecret, encryptSecret } from "./fin-secrets";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

describe("chart templates", () => {
  const roles = (accounts: { role?: string }[]) => accounts.map((a) => a.role).filter(Boolean).sort();
  it("every template is ordered parents-first, with unique codes", () => {
    for (const t of Object.values(FIN_CHART_TEMPLATES)) {
      const seen = new Set<string>();
      for (const a of t.accounts) {
        expect(seen.has(a.code)).toBe(false);
        if (a.parent) expect(seen.has(a.parent)).toBe(true);
        seen.add(a.code);
      }
    }
  });
  it("the essentials and general charts keep every role the ledger posts to, except the poultry-only egg stock", () => {
    const all = roles(FIN_CHART_TEMPLATES.poultry_feed.accounts);
    expect(roles(FIN_CHART_TEMPLATES.essentials.accounts)).toEqual(all);
    expect(roles(FIN_CHART_TEMPLATES.general_business.accounts)).toEqual(all.filter((r) => r !== "inventory_eggs"));
    for (const r of all) expect(FIN_ACCOUNT_ROLES[r as string]).toBeDefined();
  });
  it("the general chart has no poultry accounts and is smaller than the poultry chart", () => {
    const names = FIN_CHART_TEMPLATES.general_business.accounts.map((a) => a.name).join("|");
    expect(names).not.toMatch(/Egg|Flock|Chicks|Feed Sales/);
    expect(FIN_CHART_TEMPLATES.general_business.accounts.length).toBeLessThan(FIN_CHART_TEMPLATES.poultry_feed.accounts.length);
    expect(FIN_CHART_TEMPLATES.essentials.accounts.length).toBeLessThan(FIN_CHART_TEMPLATES.general_business.accounts.length);
  });
});

describe("stored secrets", () => {
  beforeAll(() => {
    process.env.FIN_SECRETS_KEY = "unit-test-secret-key-0123456789";
  });
  it("round-trips, differs each time, and refuses a tampered value", () => {
    const a = encryptSecret("sk_test_abcdef1234567890");
    expect(decryptSecret(a)).toBe("sk_test_abcdef1234567890");
    expect(encryptSecret("sk_test_abcdef1234567890")).not.toBe(a);
    expect(a).not.toContain("abcdef");
    expect(() => decryptSecret(a.slice(0, -2) + "xx")).toThrow();
    expect(() => decryptSecret("nonsense")).toThrow();
  });
});

describe("go-live date parsing", () => {
  it("accepts a real date and rejects the rest", () => {
    expect(parseGoLiveDate("2027-01-01").toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(() => parseGoLiveDate("2027-02-30")).toThrow(/does not exist/);
    expect(() => parseGoLiveDate("01/01/2027")).toThrow(/YYYY-MM-DD/);
    expect(() => parseGoLiveDate("")).toThrow(/YYYY-MM-DD/);
  });
});

maybe("finance v2 setup and isolation (real database)", () => {
  let prisma: PrismaClient;
  let setup: FinSetupService;
  let settings: FinSettingsService;
  let chart: FinAccountsService;
  let payAccounts: FinPaymentAccountsService;
  let contacts: FinContactsService;
  let ledger: FinLedgerService;
  let reports: FinReportsService;
  let providerSettings: FinProviderSettingsService;
  let providers: FinPaymentProviders;
  const user = "user-1";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    process.env.FIN_SECRETS_KEY = "unit-test-secret-key-0123456789";
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    setup = new FinSetupService(p, audit);
    settings = new FinSettingsService(p, audit, numbering);
    chart = new FinAccountsService(p, audit);
    payAccounts = new FinPaymentAccountsService(p, audit);
    contacts = new FinContactsService(p, audit, numbering);
    ledger = new FinLedgerService(p, numbering, audit);
    reports = new FinReportsService(p);
    providerSettings = new FinProviderSettingsService(p, audit);
    providers = new FinPaymentProviders(p);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  const step = (s: Awaited<ReturnType<FinSetupService["status"]>>, key: string) => s.steps.find((x) => x.key === key)!;

  it("starts a new company with nothing done and refuses to finish", async () => {
    const companyId = randomUUID();
    const s = await setup.status(companyId);
    expect(s.complete).toBe(false);
    expect(s.canComplete).toBe(false);
    expect(s.goLiveDate).toBeNull();
    expect(s.steps.filter((x) => x.required).every((x) => !x.done)).toBe(true);
    await expect(setup.complete(companyId, user, meta)).rejects.toThrow(/Finish these steps first/);
  });

  it("ticks each step as the company does it, then completes", async () => {
    const companyId = randomUUID();
    await settings.update(companyId, user, { businessName: "Jokas Farm" }, meta);
    await chart.applyTemplate(companyId, user, meta);
    await payAccounts.create(companyId, user, { name: "Cash box", type: "CASH", createLedgerAccount: true }, meta);
    let s = await setup.status(companyId);
    expect(step(s, "profile").done).toBe(true);
    expect(step(s, "chart").done).toBe(true);
    expect(step(s, "paymentAccounts").done).toBe(true);
    expect(step(s, "goLive").done).toBe(false);
    expect(s.canComplete).toBe(false);

    s = await setup.setGoLive(companyId, user, "2027-01-01", meta);
    expect(s.goLiveDate).toBe("2027-01-01");
    expect(s.canComplete).toBe(true);
    expect(step(s, "opening").required).toBe(false);

    s = await setup.complete(companyId, user, meta);
    expect(s.complete).toBe(true);
    // Repeating is harmless, and the date is now fixed.
    expect((await setup.complete(companyId, user, meta)).complete).toBe(true);
    await expect(setup.setGoLive(companyId, user, "2027-02-01", meta)).rejects.toThrow(/can no longer be changed/);
    const audits = await prisma.finAuditLog.count({ where: { companyId, summary: { contains: "setup complete" } } });
    expect(audits).toBe(1);
  });

  it("lets the go-live date be changed until setup is complete", async () => {
    const companyId = randomUUID();
    await setup.setGoLive(companyId, user, "2027-01-01", meta);
    const s = await setup.setGoLive(companyId, user, "2027-03-01", meta);
    expect(s.goLiveDate).toBe("2027-03-01");
    await expect(setup.setGoLive(companyId, user, "2027-13-01", meta)).rejects.toThrow();
  });

  describe("two companies never see each other", () => {
    it("keeps settings, chart, bank accounts, contacts, ledger and reports apart", async () => {
      const a = randomUUID();
      const b = randomUUID();
      await settings.update(a, user, { businessName: "Akoko Solution" }, meta);
      await settings.update(b, user, { businessName: "Jokas Farm" }, meta);
      await chart.applyTemplate(a, user, meta);
      await chart.applyTemplate(b, user, meta);

      // Same codes and same numbers can exist in both companies.
      const codesA = (await prisma.finAccount.findMany({ where: { companyId: a } })).map((x) => x.code).sort();
      const codesB = (await prisma.finAccount.findMany({ where: { companyId: b } })).map((x) => x.code).sort();
      expect(codesA.length).toBeGreaterThan(10);
      expect(codesA).toEqual(codesB);

      const cashA = await payAccounts.create(a, user, { name: "Cash box", type: "CASH", createLedgerAccount: true }, meta);
      expect((await payAccounts.list(b)).map((x: { id: string }) => x.id)).not.toContain(cashA.id);
      await expect(payAccounts.create(b, user, { name: "Stolen", type: "CASH", ledgerAccountId: cashA.ledgerAccount.id }, meta)).rejects.toThrow();

      const adaA = await contacts.create(a, user, { name: "Ada", paymentTermsDays: 30 }, meta);
      const adaB = await contacts.create(b, user, { name: "Ada", paymentTermsDays: 30 }, meta);
      expect(adaA.id).not.toBe(adaB.id);
      expect(adaA.code).toBe(adaB.code);
      await expect(contacts.get(b, adaA.id)).rejects.toThrow();

        await ledger.post({
        companyId: a,
        userId: user,
        entryDate: "2027-01-05",
        description: "Capital in",
        sourceModule: "TEST",
        sourceId: "same-id",
        lines: [
          { accountId: cashA.ledgerAccount.id, debit: "1000.00" },
          { role: "opening_equity", credit: "1000.00" }
        ]
      });
      const tbA = await reports.trialBalance(a, { asOf: "2027-12-31" });
      const tbB = await reports.trialBalance(b, { asOf: "2027-12-31" });
      expect(tbA.rows.length).toBe(2);
      expect(tbB.rows.length).toBe(0);

      // The same idempotency key is fine in the other company: it is a separate set of books.
      await ledger.post({
        companyId: b,
        userId: user,
        entryDate: "2027-01-05",
        description: "Capital in",
        sourceModule: "TEST",
        sourceId: "same-id",
        lines: [
          { role: "cash", debit: "50.00" },
          { role: "opening_equity", credit: "50.00" }
        ]
      });
      expect(await prisma.finJournalEntry.count({ where: { companyId: b, sourceModule: "TEST" } })).toBe(1);
      expect(await prisma.finJournalEntry.count({ where: { companyId: a, sourceModule: "TEST" } })).toBe(1);
    });
  });

  it("loads each starting chart into an empty company, and refuses a second load", async () => {
    for (const key of ["poultry_feed", "general_business", "essentials"] as const) {
      const companyId = randomUUID();
      const r = await chart.applyTemplate(companyId, user, meta, key);
      expect(r.created).toBe(FIN_CHART_TEMPLATES[key].accounts.length);
      expect(await prisma.finAccount.count({ where: { companyId } })).toBe(r.created);
      await expect(chart.applyTemplate(companyId, user, meta, key)).rejects.toThrow(/not empty/);
    }
  });

  describe("each company's own Paystack account", () => {
    const sig = (secret: string, body: string) => createHmac("sha512", secret).update(body).digest("hex");
    it("stores the key encrypted, never returns it, and gives each company its own webhook address", async () => {
      const a = randomUUID();
      const b = randomUUID();
      await expect(providerSettings.save(a, user, { secretKey: "not-a-key" }, meta)).rejects.toThrow(/Paystack secret key/);
      await expect(providerSettings.save(a, user, {}, meta)).rejects.toThrow(/Enter the Paystack/);
      const sa = await providerSettings.save(a, user, { secretKey: "sk_test_AAAAAAAAAAAA1111" }, meta);
      const sb = await providerSettings.save(b, user, { secretKey: "sk_test_BBBBBBBBBBBB2222" }, meta);
      expect(sa.keyLast4).toBe("1111");
      expect(JSON.stringify(sa)).not.toContain("AAAAAAAA");
      expect(sa.webhookPath).not.toBe(sb.webhookPath);
      const row = await prisma.finProviderSetting.findUniqueOrThrow({ where: { companyId: a } });
      expect(row.secretKeyEnc).not.toContain("AAAAAAAA");
      expect(decryptSecret(row.secretKeyEnc)).toBe("sk_test_AAAAAAAAAAAA1111");
    });
    it("checks a webhook against the key of the company whose address it came to", async () => {
      const a = randomUUID();
      const b = randomUUID();
      await providerSettings.save(a, user, { secretKey: "sk_test_AAAAAAAAAAAA1111" }, meta);
      await providerSettings.save(b, user, { secretKey: "sk_test_BBBBBBBBBBBB2222" }, meta);
      const tokenA = (await prisma.finProviderSetting.findUniqueOrThrow({ where: { companyId: a } })).webhookToken;
      const body = JSON.stringify({ event: "charge.success", data: { reference: "x" } });
      const viaA = await providers.forWebhookToken(tokenA);
      expect(viaA?.companyId).toBe(a);
      expect(viaA!.provider.verifySignature(Buffer.from(body), { "x-paystack-signature": sig("sk_test_AAAAAAAAAAAA1111", body) })).toBe(true);
      // Company B's key cannot sign a webhook that was sent to company A's address.
      expect(viaA!.provider.verifySignature(Buffer.from(body), { "x-paystack-signature": sig("sk_test_BBBBBBBBBBBB2222", body) })).toBe(false);
      expect(await providers.forWebhookToken("no-such-token")).toBeNull();
    });
    it("switching off or disconnecting stops online payment for that company only", async () => {
      const a = randomUUID();
      const b = randomUUID();
      await providerSettings.save(a, user, { secretKey: "sk_test_AAAAAAAAAAAA1111" }, meta);
      await providerSettings.save(b, user, { secretKey: "sk_test_BBBBBBBBBBBB2222" }, meta);
      expect((await providers.forCompany(a)).isConfigured()).toBe(true);
      await providerSettings.save(a, user, { enabled: false }, meta);
      expect((await providers.forCompany(a)).isConfigured()).toBe(false);
      const tokenA = (await prisma.finProviderSetting.findUniqueOrThrow({ where: { companyId: a } })).webhookToken;
      expect(await providers.forWebhookToken(tokenA)).toBeNull();
      expect((await providers.forCompany(b)).isConfigured()).toBe(true);
      await providerSettings.remove(b, user, meta);
      expect((await providerSettings.get(b)).connected).toBe(false);
    });
  });
});

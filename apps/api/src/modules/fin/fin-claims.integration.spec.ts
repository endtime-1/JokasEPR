/**
 * Staff expense claims (real MySQL/MariaDB with the fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/books npx jest --runInBand src/modules/fin/fin-claims
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAttachmentsService } from "./fin-attachments.service";
import { FinAuditService } from "./fin-audit.service";
import { FinClaimsService } from "./fin-claims.service";
import { FinCostCentresService } from "./fin-cost-centres.service";
import { FinLedgerService, dayString, parseDay } from "./fin-ledger.service";
import { FinNumberingService } from "./fin-numbering.service";
import { addDays } from "./fin-sales-math";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("expense claims (real database)", () => {
  let prisma: PrismaClient;
  let chart: FinAccountsService;
  let claims: FinClaimsService;
  let centres: FinCostCentresService;
  let attachments: FinAttachmentsService;
  const staff = "user-staff";
  const boss = "user-boss";
  const meta = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const ymd = (offset = 0) => dayString(addDays(parseDay(new Date()), offset));

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const p = prisma as never;
    const audit = new FinAuditService(p);
    const numbering = new FinNumberingService(p, audit);
    chart = new FinAccountsService(p, audit);
    centres = new FinCostCentresService(p, audit);
    attachments = new FinAttachmentsService(p, audit);
    claims = new FinClaimsService(p, new FinLedgerService(p, numbering, audit), numbering, audit);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function setup() {
    const companyId = randomUUID();
    await chart.applyTemplate(companyId, staff, meta);
    const make = async (code: string, name: string, type: "ASSET" | "EXPENSE") => (await prisma.finAccount.create({ data: { companyId, code, name, type } })).id;
    return { companyId, travel: await make("6897", "Travel", "EXPENSE"), fuel: await make("6896", "Fuel", "EXPENSE"), bank: await make("1197", "Claims bank", "ASSET"), centre: await centres.create(companyId, staff, { code: "farm1", name: "Farm One" }, meta) };
  }
  async function balance(companyId: string, where: { id?: string; role?: string }) {
    const acc = await prisma.finAccount.findFirstOrThrow({ where: { companyId, ...(where.id ? { id: where.id } : { systemRole: where.role }) } });
    const a = await prisma.finJournalLine.aggregate({ where: { accountId: acc.id, journalEntry: { companyId, status: { in: ["POSTED", "REVERSED"] as never } } }, _sum: { debit: true, credit: true } });
    return Number(a._sum.debit ?? 0) - Number(a._sum.credit ?? 0);
  }
  const body = (c: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) => ({ description: "Trip to the market", lines: [{ expenseDate: ymd(-3), description: "Taxi", accountId: c.travel, amount: "40.50" }, { expenseDate: ymd(-2), description: "Fuel", accountId: c.fuel, amount: "100", costCentreId: c.centre.id }], ...over }) as never;

  it("takes a claim from draft to paid, booking the costs when approved and the repayment when paid", async () => {
    const c = await setup();
    const made = await claims.create(c.companyId, staff, "Ama Mensah", body(c), meta);
    expect(made.number).toMatch(/^CLM-/);
    let one = await claims.getOne(c.companyId, made.id);
    expect(one).toMatchObject({ status: "DRAFT", claimant: "Ama Mensah", total: 140.5 });
    await claims.submit(c.companyId, staff, made.id, meta);
    await expect(claims.approve(c.companyId, staff, made.id, meta)).rejects.toThrow(/someone else/);
    await claims.approve(c.companyId, boss, made.id, meta);
    expect(await balance(c.companyId, { id: c.travel })).toBe(40.5);
    expect(await balance(c.companyId, { id: c.fuel })).toBe(100);
    expect(await balance(c.companyId, { role: "claims_payable" })).toBe(-140.5);
    // the fuel line carried its cost centre into the books
    const tagged = await prisma.finJournalLine.findMany({ where: { costCentreId: c.centre.id, journalEntry: { companyId: c.companyId } } });
    expect(tagged).toHaveLength(1);
    await expect(claims.pay(c.companyId, boss, made.id, { paidOn: ymd(0), paidFromAccountId: c.travel } as never, meta)).rejects.toThrow(/cash, bank/);
    await claims.pay(c.companyId, boss, made.id, { paidOn: ymd(0), paidFromAccountId: c.bank, reference: "MoMo 123" } as never, meta);
    expect(await balance(c.companyId, { role: "claims_payable" })).toBe(0);
    expect(await balance(c.companyId, { id: c.bank })).toBe(-140.5);
    one = await claims.getOne(c.companyId, made.id);
    expect(one).toMatchObject({ status: "PAID", paymentReference: "MoMo 123" });
    await expect(claims.pay(c.companyId, boss, made.id, { paidOn: ymd(0), paidFromAccountId: c.bank } as never, meta)).rejects.toThrow(/approved/);
    await expect(claims.voidClaim(c.companyId, boss, made.id, "Oops", meta)).rejects.toThrow(/paid/);
  });

  it("lets a rejected claim be corrected and sent again, and refuses bad lines", async () => {
    const c = await setup();
    const made = await claims.create(c.companyId, staff, "Ama", body(c), meta);
    await expect(claims.approve(c.companyId, boss, made.id, meta)).rejects.toThrow(/submitted/);
    await claims.submit(c.companyId, staff, made.id, meta);
    await claims.reject(c.companyId, boss, made.id, "No receipt for the taxi", meta);
    expect(await claims.getOne(c.companyId, made.id)).toMatchObject({ status: "REJECTED", rejectedReason: "No receipt for the taxi" });
    await expect(claims.update(c.companyId, boss, made.id, { description: "x2" } as never, meta)).rejects.toThrow(/person who entered/);
    await claims.update(c.companyId, staff, made.id, { lines: [{ expenseDate: ymd(-1), description: "Taxi with receipt", accountId: c.travel, amount: "40.50" }] } as never, meta);
    expect(await claims.getOne(c.companyId, made.id)).toMatchObject({ status: "DRAFT", total: 40.5 });
    await expect(claims.create(c.companyId, staff, "Ama", body(c, { lines: [{ expenseDate: ymd(-1), description: "Cash", accountId: (await prisma.finAccount.findFirstOrThrow({ where: { companyId: c.companyId, systemRole: "cash" } })).id, amount: "5" }] }), meta)).rejects.toThrow(/expense or asset|money or control/);
    await expect(claims.create(c.companyId, staff, "Ama", body(c, { lines: [{ expenseDate: ymd(2), description: "Later", accountId: c.travel, amount: "5" }] }), meta)).rejects.toThrow(/future/);
    await expect(claims.create(c.companyId, staff, "Ama", body(c, { lines: [{ expenseDate: ymd(-1), description: "Free", accountId: c.travel, amount: "0" }] }), meta)).rejects.toThrow(/more than zero/);
  });

  it("voids an approved unpaid claim with an exact reversal, and deletes drafts", async () => {
    const c = await setup();
    const made = await claims.create(c.companyId, staff, "Ama", body(c), meta);
    await claims.submit(c.companyId, staff, made.id, meta);
    await claims.approve(c.companyId, boss, made.id, meta);
    await claims.voidClaim(c.companyId, boss, made.id, "Entered twice", meta);
    expect(await balance(c.companyId, { id: c.travel })).toBe(0);
    expect(await balance(c.companyId, { role: "claims_payable" })).toBe(0);
    expect((await claims.getOne(c.companyId, made.id)).status).toBe("VOID");
    const draft = await claims.create(c.companyId, staff, "Ama", body(c), meta);
    await expect(claims.remove(c.companyId, boss, draft.id, meta)).rejects.toThrow(/person who entered/);
    await claims.remove(c.companyId, staff, draft.id, meta);
    await expect(claims.getOne(c.companyId, draft.id)).rejects.toThrow(/not found/);
  });

  const png = { originalname: "taxi receipt.png", buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]) };

  it("can require a receipt before a claim is submitted, and keeps receipts frozen once approved", async () => {
    const c = await setup();
    expect(await claims.getRules(c.companyId)).toEqual({ requireReceipt: false });
    const made = await claims.create(c.companyId, staff, "Ama", body(c), meta);
    await claims.setRules(c.companyId, boss, true, meta);
    expect(await claims.getRules(c.companyId)).toEqual({ requireReceipt: true });
    await expect(claims.submit(c.companyId, staff, made.id, meta)).rejects.toThrow(/receipt/);
    // only the person who entered the claim can add its receipts, and only real PDF/PNG/JPG files
    await expect(attachments.add(c.companyId, boss, "CLAIM", made.id, png, meta)).rejects.toThrow(/person who entered/);
    await expect(attachments.add(c.companyId, staff, "CLAIM", made.id, { originalname: "x.png", buffer: Buffer.from("not an image") }, meta)).rejects.toThrow(/PDF, PNG and JPG/);
    const file = await attachments.add(c.companyId, staff, "CLAIM", made.id, png, meta);
    expect((await claims.list(c.companyId))[0].receipts).toBe(1);
    await claims.submit(c.companyId, staff, made.id, meta);
    await claims.approve(c.companyId, boss, made.id, meta);
    await expect(attachments.add(c.companyId, staff, "CLAIM", made.id, png, meta)).rejects.toThrow(/approved/);
    await expect(attachments.remove(c.companyId, staff, file.id, meta)).rejects.toThrow(/approved/);
    expect((await attachments.list(c.companyId, "CLAIM", made.id)).length).toBe(1);
    // switched off again, a claim needs no receipt
    await claims.setRules(c.companyId, boss, false, meta);
    const second = await claims.create(c.companyId, staff, "Ama", body(c), meta);
    await claims.submit(c.companyId, staff, second.id, meta);
  });

  it("deletes a claim's receipts with the claim", async () => {
    const c = await setup();
    const made = await claims.create(c.companyId, staff, "Ama", body(c), meta);
    await attachments.add(c.companyId, staff, "CLAIM", made.id, png, meta);
    await claims.remove(c.companyId, staff, made.id, meta);
    expect(await prisma.finAttachment.count({ where: { companyId: c.companyId, entityType: "CLAIM" } })).toBe(0);
  });
});

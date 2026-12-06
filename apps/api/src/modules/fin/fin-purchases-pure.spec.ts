/**
 * The purchases screens send these exact request shapes. This runs them through the same ValidationPipe settings as main.ts
 * (whitelist + forbidNonWhitelisted + transform), which the service-level tests bypass.
 */
import { ArgumentMetadata, ValidationPipe } from "@nestjs/common";
import { BillQueryDto, CreateBillDto, PayBillsDto, UpdateBillDto, VoidDto } from "./dto/fin-purchases.dto";

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const run = (type: "body" | "query", metatype: new () => unknown, value: unknown) => pipe.transform(value, { type, metatype } as ArgumentMetadata);
const id = "3f2b1c64-8f0e-4a55-9b53-1d6f2a7c9e10";

describe("purchases requests as the screens send them", () => {
  it("accepts the bill list query with text page and take", async () => {
    const q = (await run("query", BillQueryDto, { page: "2", take: "50", status: "all", search: "BILL-1" })) as BillQueryDto;
    expect(q.page).toBe(2);
    expect(q.take).toBe(50);
  });
  it("accepts a new bill with a stock line and an expense line", async () => {
    const body = {
      contactId: id,
      billDate: "2026-12-07",
      supplierRef: "INV-77",
      notes: null,
      lines: [
        { description: "Maize", quantity: "20", unitCost: "180", discountPercent: null, taxCodeId: null, accountId: null, itemId: id },
        { description: "Freight", quantity: "1", unitCost: "50.50", discountPercent: "5", taxCodeId: id, accountId: id, itemId: null }
      ]
    };
    const dto = (await run("body", CreateBillDto, body)) as CreateBillDto;
    expect(dto.lines).toHaveLength(2);
    await expect(run("body", UpdateBillDto, { ...body, dueDate: "2027-01-06" })).resolves.toBeTruthy();
  });
  it("refuses a bill with no lines or an unknown field", async () => {
    await expect(run("body", CreateBillDto, { contactId: id, billDate: "2026-12-07", lines: [] })).rejects.toThrow();
    await expect(run("body", CreateBillDto, { contactId: id, billDate: "2026-12-07", total: "5", lines: [{ description: "x", quantity: "1", unitCost: "1" }] })).rejects.toThrow();
  });
  it("accepts a payment of several bills and a void reason", async () => {
    const pay = { contactId: id, paymentDate: "2026-12-07", method: "MOBILE_MONEY", paidFromAccountId: id, reference: null, allocations: [{ billId: id, amount: "300.00" }, { billId: id, amount: "50" }] };
    await expect(run("body", PayBillsDto, pay)).resolves.toBeTruthy();
    await expect(run("body", PayBillsDto, { ...pay, method: "BARTER" })).rejects.toThrow();
    await expect(run("body", PayBillsDto, { ...pay, allocations: [] })).rejects.toThrow();
    await expect(run("body", VoidDto, { reason: "Duplicate" })).resolves.toBeTruthy();
    await expect(run("body", VoidDto, { reason: "x" })).rejects.toThrow();
  });
});

describe("purchases list responses", () => {
  // The screens do rows.map(...) on `data`, so a list must come back as a plain array with the counts in `meta`
  // (a crash on the live Purchases page came from sending an object here).
  it("sends bills and payments as arrays, with totals in meta", async () => {
    const { FinPurchasesController } = await import("./fin-purchases.controller");
    const bills = { list: async () => ({ rows: [{ id: "b1" }], total: 1, page: 1, take: 50, totals: { billed: "10.00" } }) };
    const payments = { list: async () => ({ rows: [{ id: "p1" }], total: 1, page: 1, take: 50 }) };
    const c = new FinPurchasesController(bills as never, payments as never);
    const user = { companyId: "c", id: "u" } as never;
    const b = await c.listBills(user, {} as never);
    expect(Array.isArray(b.data)).toBe(true);
    expect(b.meta).toMatchObject({ total: 1, totals: { billed: "10.00" } });
    const p = await c.listPayments(user);
    expect(Array.isArray(p.data)).toBe(true);
    expect(p.meta).toMatchObject({ total: 1 });
  });
});

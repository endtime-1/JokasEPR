import { carryingBase, impliedRate, openBalanceInBase, paymentFx, rateText, receiptFx, revaluePayable, revalueReceivable, toBase, toBaseAmount } from "./fin-fx-math";

describe("fx math", () => {
  it("converts with half-up rounding and no float error", () => {
    expect(toBase(10000, "15.5")).toBe(155000);
    expect(toBase(1, "0.5")).toBe(1); // 0.5 rounds away from zero
    expect(toBase(333, "0.00300000")).toBe(1);
    expect(toBase(-10001, "1.5")).toBe(-15002); // -15001.5 rounds away from zero
    expect(toBase(123456789, "12.12345678")).toBe(1496723046);
  });
  it("refuses a rate that is zero, negative, text or over eight decimals", () => {
    for (const bad of ["0", "-1", "abc", "1.123456789", ""]) expect(() => toBase(100, bad)).toThrow();
  });
  it("stores a rate with eight decimals", () => {
    expect(rateText("15.5")).toBe("15.50000000");
    expect(rateText(12)).toBe("12.00000000");
  });
  it("finds the rate a bank actually gave", () => {
    expect(impliedRate(1550000, 100000)).toBe("15.50000000");
    expect(impliedRate(0, 5)).toBeNull();
  });
  it("clears a share of a foreign invoice, and the exact remainder on the last payment", () => {
    const doc = { total: 30000, baseTotal: 100000 }; // 300.00 USD booked at 1000.00 GHS (3.3333.. per USD)
    const first = carryingBase(doc, { foreign: 0, base: 0 }, 10000);
    expect(first).toBe(33333);
    const second = carryingBase(doc, { foreign: 10000, base: first }, 10000);
    expect(second).toBe(33333);
    const last = carryingBase(doc, { foreign: 20000, base: first + second }, 10000);
    expect(first + second + last).toBe(100000); // nothing stranded
  });
  it("values an open balance in the base currency", () => {
    expect(openBalanceInBase({ total: 30000, baseTotal: 100000, balanceDue: 10000 })).toBe(33333);
    expect(openBalanceInBase({ total: 30000, baseTotal: 0, balanceDue: 10000 })).toBe(10000);
  });
  it("signs gains and losses so a gain is always positive", () => {
    expect(receiptFx(160000, 150000)).toBe(10000); // got more cedis than booked
    expect(paymentFx(160000, 150000)).toBe(-10000); // paid more cedis than booked
    expect(revalueReceivable(10000, 150000, "16")).toBe(10000);
    expect(revaluePayable(10000, 150000, "16")).toBe(-10000);
  });
  it("counts any part of a document in the base currency at its booked rate, and leaves base-currency and old documents alone", () => {
    // USD 1,000.00 booked at 15 = 15,000.00 base: its 150.00 of tax is 2,250.00 and 400.00 still owed is 6,000.00
    const usd = { total: 100_000, baseTotal: 1_500_000 };
    expect(toBaseAmount(usd, 15_000)).toBe(225_000);
    expect(toBaseAmount(usd, 40_000)).toBe(600_000);
    expect(toBaseAmount({ total: 100_000, baseTotal: 100_000 }, 40_000)).toBe(40_000);
    expect(toBaseAmount({ total: 100_000, baseTotal: 0 }, 40_000)).toBe(40_000);
  });
});

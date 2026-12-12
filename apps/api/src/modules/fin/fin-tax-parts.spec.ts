import { effectiveBasisPoints, partContributions, splitTaxByParts } from "./fin-tax-math";

describe("composite tax", () => {
  it("adds parts that are each worked out on the net amount", () => {
    expect(effectiveBasisPoints([{ ratePercent: 15 }, { ratePercent: 2.5 }, { ratePercent: 2.5 }])).toBe(200_000); // 20%
  });
  it("works a part out on net plus the earlier parts when it is on top", () => {
    // levies 2.5 + 2.5 + 1 on net, then 15 on top of net + levies: 6 + 15 x 1.06 = 21.9
    const parts = [{ ratePercent: 2.5 }, { ratePercent: 2.5 }, { ratePercent: 1 }, { ratePercent: 15, onTop: true }];
    expect(effectiveBasisPoints(parts)).toBe(219_000);
    expect(partContributions(parts)).toEqual([25_000, 25_000, 10_000, 159_000]);
  });
  it("splits a tax amount so the pieces add up exactly", () => {
    const parts = [{ ratePercent: 2.5 }, { ratePercent: 2.5 }, { ratePercent: 1 }, { ratePercent: 15, onTop: true }];
    for (const tax of [1, 7, 100, 2190, 123_457, 99_999_999]) {
      const pieces = splitTaxByParts(tax, parts);
      expect(pieces.reduce((s, x) => s + x, 0)).toBe(tax);
      expect(pieces.every((x) => x >= 0)).toBe(true);
    }
    expect(splitTaxByParts(2190, parts)).toEqual([250, 250, 100, 1590]);
    expect(splitTaxByParts(-2190, parts)).toEqual([-250, -250, -100, -1590]);
    expect(splitTaxByParts(0, parts)).toEqual([0, 0, 0, 0]);
  });
});

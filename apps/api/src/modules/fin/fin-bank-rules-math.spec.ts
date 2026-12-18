import { firstRule, ruleMatches, ruleWords, RuleShape } from "./fin-bank-rules-math";

const rule = (o: Partial<RuleShape> = {}): RuleShape => ({ id: "r", paymentAccountId: null, direction: "ANY", contains: "mtn", minAmount: null, maxAmount: null, priority: 100, ...o });
const line = (o = {}) => ({ paymentAccountId: "a1", description: "MTN MoMo fee", reference: null, amount: -250, ...o });

describe("bank rules", () => {
  it("splits words and ignores blanks", () => expect(ruleWords(" MTN, ,momo fee ")).toEqual(["mtn", "momo fee"]));
  it("matches any word, ignoring case, in the description or the reference", () => {
    expect(ruleMatches(rule({ contains: "airtime, mtn" }), line())).toBe(true);
    expect(ruleMatches(rule({ contains: "ref77" }), line({ reference: "REF77" }))).toBe(true);
    expect(ruleMatches(rule({ contains: "vodafone" }), line())).toBe(false);
  });
  it("respects direction", () => {
    expect(ruleMatches(rule({ direction: "OUT" }), line())).toBe(true);
    expect(ruleMatches(rule({ direction: "IN" }), line())).toBe(false);
    expect(ruleMatches(rule({ direction: "IN" }), line({ amount: 500 }))).toBe(true);
  });
  it("respects the amount range on the size of the line", () => {
    expect(ruleMatches(rule({ minAmount: 300 }), line())).toBe(false);
    expect(ruleMatches(rule({ maxAmount: 250 }), line())).toBe(true);
    expect(ruleMatches(rule({ maxAmount: 249 }), line())).toBe(false);
  });
  it("is limited to its own account when it names one", () => {
    expect(ruleMatches(rule({ paymentAccountId: "a2" }), line())).toBe(false);
    expect(ruleMatches(rule({ paymentAccountId: "a1" }), line())).toBe(true);
  });
  it("never matches an empty rule", () => expect(ruleMatches(rule({ contains: " , " }), line())).toBe(false));
  it("takes the first rule in the order given", () => {
    const a = rule({ id: "a", contains: "mtn" }), b = rule({ id: "b", contains: "fee" });
    expect(firstRule([a, b], line())?.id).toBe("a");
    expect(firstRule([b, a], line())?.id).toBe("b");
    expect(firstRule([], line())).toBeNull();
  });
});

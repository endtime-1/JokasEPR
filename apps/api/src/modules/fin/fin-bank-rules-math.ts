/** Matching a bank statement line against the saved rules. Pure: amounts are whole pesewas, no database. */

export type RuleShape = {
  id: string;
  paymentAccountId: string | null;
  direction: string; // IN | OUT | ANY
  contains: string; // comma-separated words, any one is enough
  minAmount: number | null; // pesewas, compared with the size of the line (no sign)
  maxAmount: number | null;
  priority: number;
};
export type LineShape = { paymentAccountId: string; description: string; reference: string | null; amount: number };

/** "mtn, momo fee" -> ["mtn", "momo fee"]; empty pieces are dropped. */
export function ruleWords(contains: string): string[] {
  return contains.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
}

export function ruleMatches(rule: RuleShape, line: LineShape): boolean {
  if (rule.paymentAccountId && rule.paymentAccountId !== line.paymentAccountId) return false;
  if (rule.direction === "IN" && line.amount <= 0) return false;
  if (rule.direction === "OUT" && line.amount >= 0) return false;
  const size = Math.abs(line.amount);
  if (rule.minAmount !== null && size < rule.minAmount) return false;
  if (rule.maxAmount !== null && size > rule.maxAmount) return false;
  const words = ruleWords(rule.contains);
  if (words.length === 0) return false;
  const text = `${line.description} ${line.reference ?? ""}`.toLowerCase();
  return words.some((w) => text.includes(w));
}

/** The first matching rule: lowest priority number first, then the oldest rule. Callers pass rules already sorted that way. */
export function firstRule<T extends RuleShape>(rules: T[], line: LineShape): T | null {
  for (const r of rules) if (ruleMatches(r, line)) return r;
  return null;
}

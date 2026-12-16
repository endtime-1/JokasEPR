/**
 * An amount written out in words for receipts and cheques: "One thousand two hundred and fifty cedis and fifty pesewas only".
 * Currency names are a small built-in list; any other code is written as the code itself with "cents" for the part after the point.
 */
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: [number, string][] = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];

const CURRENCIES: Record<string, { major: [string, string]; minor: [string, string] }> = {
  GHS: { major: ["cedi", "cedis"], minor: ["pesewa", "pesewas"] },
  USD: { major: ["dollar", "dollars"], minor: ["cent", "cents"] },
  EUR: { major: ["euro", "euros"], minor: ["cent", "cents"] },
  GBP: { major: ["pound", "pounds"], minor: ["penny", "pence"] },
  NGN: { major: ["naira", "naira"], minor: ["kobo", "kobo"] },
  XOF: { major: ["CFA franc", "CFA francs"], minor: ["centime", "centimes"] }
};

function below1000(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h > 0) parts.push(`${ONES[h]} hundred`);
  if (rest > 0) {
    const t = rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? `-${ONES[rest % 10]}` : ""}`;
    parts.push(h > 0 ? `and ${t}` : t);
  }
  return parts.join(" ");
}

/** A whole number in words, from zero up to just under one quadrillion. */
export function integerInWords(value: number): string {
  let n = Math.floor(Math.abs(value));
  if (n === 0) return "zero";
  const parts: string[] = [];
  for (const [size, name] of SCALES) {
    if (n >= size) {
      parts.push(`${below1000(Math.floor(n / size))} ${name}`);
      n %= size;
    }
  }
  if (n > 0) parts.push(parts.length > 0 && n < 100 ? `and ${below1000(n)}` : below1000(n));
  return parts.join(" ");
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function amountInWords(amount: string | number, currencyCode = "GHS"): string {
  const cents = Math.round(Math.abs(Number(amount)) * 100);
  if (!Number.isFinite(cents)) return "";
  const major = Math.floor(cents / 100);
  const minor = cents % 100;
  const c = CURRENCIES[currencyCode.toUpperCase()] ?? { major: [currencyCode.toUpperCase(), currencyCode.toUpperCase()], minor: ["cent", "cents"] };
  const noun = (n: number, forms: [string, string]) => (n === 1 ? forms[0] : forms[1]);
  let text = `${integerInWords(major)} ${noun(major, c.major)}`;
  if (minor > 0) text += ` and ${integerInWords(minor)} ${noun(minor, c.minor)}`;
  return `${capital(text)} only`;
}

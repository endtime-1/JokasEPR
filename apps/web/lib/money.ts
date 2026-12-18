// The company's currency, in one place. The API says what it is when the person's profile loads; every amount on screen
// reads it from here, so a company that keeps its money in another currency needs no change to any page.
//
// Read it with currencyCode() while a page is being drawn. Do not read it in a value that is built once when the file loads
// (a constant at the top of a file): that runs before the profile arrives and would keep the default.

let code = "GHS";

/** Called once, when the signed-in profile arrives. Anything that is not a three-letter code is ignored. */
export function setCurrency(value: unknown): void {
  if (typeof value === "string" && /^[A-Za-z]{3}$/.test(value)) code = value.toUpperCase();
}

/** The company's currency code, e.g. "GHS". */
export function currencyCode(): string {
  return code;
}

const plain = new Intl.NumberFormat("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "GHS 1,234.50": an amount with the company's currency in front. */
export function money(value: number | string | null | undefined, options?: { decimals?: number }): string {
  const n = Number(value ?? 0);
  const text = options?.decimals === undefined ? plain.format(n) : n.toLocaleString("en-GH", { minimumFractionDigits: options.decimals, maximumFractionDigits: options.decimals });
  return `${code} ${text}`;
}

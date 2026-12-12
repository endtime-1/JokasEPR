import { parseAmountCell, parseDateCell } from "./fin-statement-parser";

/**
 * Reads the files people bring from QuickBooks, Sage, Excel or a bookkeeper's notebook:
 *  - "who owes us" / "whom we owe" lists (A/R aging, A/P aging, open balance exports)
 *  - a trial balance (account, debit, credit)
 * It only turns rows of text into plain figures. Matching to real customers and accounts happens in the service.
 */

export type PartyRow = { line: number; name: string; amount: number; dueDate: string | null; reference: string | null };
export type TrialRow = { line: number; code: string | null; name: string; debit: number; credit: number };
export type ParseNote = { line: number; message: string };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

const NAME_COLS = ["customer", "customer_name", "customer_full_name", "supplier", "supplier_name", "vendor", "vendor_name", "display_name", "name", "contact", "company", "company_name"];
const AMOUNT_COLS = ["open_balance", "balance_due", "amount_due", "outstanding", "balance", "amount", "total"];
const DUE_COLS = ["due_date", "due"];
const REF_COLS = ["reference", "ref", "invoice_no", "invoice_number", "invoice", "bill_no", "memo", "notes", "note"];

const ACCOUNT_CODE_COLS = ["account_code", "account_number", "account_no", "acct_no", "acct", "code", "number", "no"];
const ACCOUNT_NAME_COLS = ["account", "account_name", "name", "description"];
const DEBIT_COLS = ["debit", "debits", "dr"];
const CREDIT_COLS = ["credit", "credits", "cr"];

function pick(header: string[], wanted: string[]): number {
  for (const w of wanted) {
    const i = header.indexOf(w);
    if (i >= 0) return i;
  }
  return -1;
}

/** Title rows sit above the real header in many exports, so look through the first rows for one that fits. */
function findHeader(grid: string[][], fits: (h: string[]) => boolean): { index: number; header: string[] } | null {
  for (let i = 0; i < Math.min(grid.length, 20); i++) {
    const h = grid[i].map(norm);
    if (fits(h)) return { index: i, header: h };
  }
  return null;
}

const isTotal = (s: string) => /^(grand\s+)?totals?\b/i.test(s.trim());

export function parsePartyList(grid: string[][]): { rows: PartyRow[]; notes: ParseNote[] } {
  const found = findHeader(grid, (h) => pick(h, NAME_COLS) >= 0 && pick(h, AMOUNT_COLS) >= 0);
  if (!found) throw new Error("Could not find the columns. The file needs a name column (Customer, Supplier or Vendor) and an amount column (Balance, Open balance, Amount due or Total).");
  const { index, header } = found;
  const nameAt = pick(header, NAME_COLS);
  const amountAt = pick(header, AMOUNT_COLS);
  const dueAt = pick(header, DUE_COLS);
  const refAt = pick(header, REF_COLS);
  const rows: PartyRow[] = [];
  const notes: ParseNote[] = [];
  for (let i = index + 1; i < grid.length; i++) {
    const cells = grid[i];
    const line = i + 1;
    const name = (cells[nameAt] ?? "").trim();
    const rawAmount = (cells[amountAt] ?? "").trim();
    if (!name && !rawAmount) continue;
    if (isTotal(name)) continue;
    if (!name) {
      notes.push({ line, message: "A balance with no name." });
      continue;
    }
    let amount: number | null;
    try {
      amount = parseAmountCell(rawAmount);
    } catch {
      notes.push({ line, message: `${name}: "${rawAmount}" is not an amount.` });
      continue;
    }
    if (amount === null) continue;
    let dueDate: string | null = null;
    if (dueAt >= 0 && (cells[dueAt] ?? "").trim()) {
      dueDate = parseDateCell(cells[dueAt]);
      if (!dueDate) {
        notes.push({ line, message: `${name}: "${cells[dueAt]}" is not a date, so it is treated as due on the balance date.` });
      }
    }
    const reference = refAt >= 0 ? (cells[refAt] ?? "").trim().slice(0, 300) || null : null;
    rows.push({ line, name, amount, dueDate, reference });
  }
  return { rows, notes };
}

export function parseTrialBalance(grid: string[][]): { rows: TrialRow[]; notes: ParseNote[] } {
  const found = findHeader(grid, (h) => pick(h, DEBIT_COLS) >= 0 && pick(h, CREDIT_COLS) >= 0 && (pick(h, ACCOUNT_NAME_COLS) >= 0 || pick(h, ACCOUNT_CODE_COLS) >= 0));
  if (!found) throw new Error("Could not find the columns. A trial balance needs an Account column plus Debit and Credit columns.");
  const { index, header } = found;
  const debitAt = pick(header, DEBIT_COLS);
  const creditAt = pick(header, CREDIT_COLS);
  const codeAt = pick(header, ACCOUNT_CODE_COLS);
  let nameAt = pick(header, ACCOUNT_NAME_COLS);
  // "Account" alone often holds "1000 Cash at bank"; a separate code column is optional.
  if (nameAt < 0) nameAt = codeAt;
  const rows: TrialRow[] = [];
  const notes: ParseNote[] = [];
  for (let i = index + 1; i < grid.length; i++) {
    const cells = grid[i];
    const line = i + 1;
    let name = (cells[nameAt] ?? "").trim();
    let code = codeAt >= 0 && codeAt !== nameAt ? (cells[codeAt] ?? "").trim() : "";
    const rawDebit = (cells[debitAt] ?? "").trim();
    const rawCredit = (cells[creditAt] ?? "").trim();
    if (!name && !code && !rawDebit && !rawCredit) continue;
    if (isTotal(name) || isTotal(code)) continue;
    if (!code) {
      const m = /^(\d{3,10})\s*[-:.]?\s+(.+)$/.exec(name);
      if (m) {
        code = m[1];
        name = m[2].trim();
      }
    }
    let debit: number | null;
    let credit: number | null;
    try {
      debit = parseAmountCell(rawDebit);
      credit = parseAmountCell(rawCredit);
    } catch {
      notes.push({ line, message: `${name || code}: the debit or credit is not an amount.` });
      continue;
    }
    // A negative figure in one column is the same as a positive in the other.
    let d = debit ?? 0;
    let c = credit ?? 0;
    if (d < 0) { c += -d; d = 0; }
    if (c < 0) { d += -c; c = 0; }
    if (d > 0 && c > 0) {
      const net = d - c;
      d = net > 0 ? net : 0;
      c = net < 0 ? -net : 0;
    }
    if (d === 0 && c === 0) continue;
    if (!name && !code) {
      notes.push({ line, message: "A figure with no account name." });
      continue;
    }
    rows.push({ line, code: code || null, name, debit: d, credit: c });
  }
  return { rows, notes };
}

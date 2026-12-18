import { ParseNote } from "./fin-import-parse";
import { parseAmountCell, parseDateCell } from "./fin-statement-parser";

/**
 * Reads a journal or transaction-history export (QuickBooks "Journal", Sage "Audit trail", an Excel ledger).
 * One row = one account line. Lines of the same transaction are grouped; each group is one journal entry.
 * It only turns text into plain figures: matching accounts and posting happen in the service.
 */

export type HistoryLine = { line: number; code: string | null; name: string; debit: number; credit: number; memo: string };
export type HistoryEntry = { line: number; date: string; type: string; num: string; party: string; memo: string; lines: HistoryLine[]; debit: number; credit: number };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const DATE_COLS = ["date", "transaction_date", "trans_date", "posting_date", "entry_date"];
const ACCOUNT_COLS = ["account", "account_name", "account_full_name", "ledger_account", "gl_account"];
const CODE_COLS = ["account_code", "account_number", "account_no", "acct_no", "gl_code"];
const DEBIT_COLS = ["debit", "debits", "dr"];
const CREDIT_COLS = ["credit", "credits", "cr"];
const TYPE_COLS = ["type", "transaction_type", "trans_type", "entry_type", "source"];
const NUM_COLS = ["num", "no", "number", "transaction_no", "transaction_number", "entry_no", "entry_number", "journal_no", "journal_number", "ref", "reference", "doc_no", "document_no"];
const ID_COLS = ["transaction_id", "entry_id", "trans_id", "journal_id", "id"];
const PARTY_COLS = ["name", "payee", "customer", "vendor", "supplier", "party"];
const MEMO_COLS = ["memo", "description", "memo_description", "narration", "details", "particulars"];

function pick(header: string[], wanted: string[]): number {
  for (const w of wanted) {
    const i = header.indexOf(w);
    if (i >= 0) return i;
  }
  return -1;
}

const isTotal = (s: string) => /^(grand\s+)?totals?\b/i.test(s.trim());

export function parseJournalHistory(grid: string[][]): { entries: HistoryEntry[]; notes: ParseNote[]; lineCount: number } {
  let index = -1;
  let header: string[] = [];
  for (let i = 0; i < Math.min(grid.length, 20); i++) {
    const h = grid[i].map(norm);
    if (pick(h, DATE_COLS) >= 0 && (pick(h, ACCOUNT_COLS) >= 0 || pick(h, CODE_COLS) >= 0) && pick(h, DEBIT_COLS) >= 0 && pick(h, CREDIT_COLS) >= 0) {
      index = i;
      header = h;
      break;
    }
  }
  if (index < 0) throw new Error("Could not find the columns. A transaction history needs Date, Account, Debit and Credit columns (a Num or Type column and a Memo column are read too).");
  const at = { date: pick(header, DATE_COLS), account: pick(header, ACCOUNT_COLS), code: pick(header, CODE_COLS), debit: pick(header, DEBIT_COLS), credit: pick(header, CREDIT_COLS), type: pick(header, TYPE_COLS), num: pick(header, NUM_COLS), id: pick(header, ID_COLS), party: pick(header, PARTY_COLS), memo: pick(header, MEMO_COLS) };
  const nameAt = at.account >= 0 ? at.account : at.code;

  const entries: HistoryEntry[] = [];
  const notes: ParseNote[] = [];
  let cur: HistoryEntry | null = null;
  let curKey = "";
  let lineCount = 0;
  // Reports print the date, number and name once per transaction; the lines below it are blank, so carry the values down.
  let date = "";
  let type = "";
  let num = "";
  let id = "";
  let party = "";
  const balanced = (e: HistoryEntry) => e.debit === e.credit;

  for (let i = index + 1; i < grid.length; i++) {
    const cells = grid[i];
    const line = i + 1;
    const cell = (k: number) => (k >= 0 ? (cells[k] ?? "").trim() : "");
    let name = cell(nameAt);
    let code = at.code >= 0 && at.code !== nameAt ? cell(at.code) : "";
    const rawDebit = cell(at.debit);
    const rawCredit = cell(at.credit);
    const rawDate = cell(at.date);
    if (!name && !code && !rawDebit && !rawCredit) continue;
    if (isTotal(rawDate) || isTotal(name) || isTotal(code) || isTotal(cell(at.type)) || isTotal(cell(at.num))) continue;
    if (!name && !code) {
      notes.push({ line, message: "A figure with no account name." });
      continue;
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

    const startsOwn = rawDate !== "";
    if (rawDate) {
      const parsed = parseDateCell(rawDate);
      if (!parsed) {
        notes.push({ line, message: `${name || code}: "${rawDate}" is not a date.` });
        continue;
      }
      date = parsed;
    }
    if (!date) {
      notes.push({ line, message: `${name || code}: no date on this line or above it.` });
      continue;
    }
    if (cell(at.type)) type = cell(at.type);
    if (cell(at.num)) num = cell(at.num);
    if (cell(at.id)) id = cell(at.id);
    if (cell(at.party)) party = cell(at.party);
    if (startsOwn && !cell(at.type) && at.type >= 0) type = "";
    if (startsOwn && !cell(at.num) && at.num >= 0) num = "";
    if (startsOwn && !cell(at.id) && at.id >= 0) id = "";

    if (!code) {
      const m = /^(\d{3,10})\s*[-:.·]?\s+(.+)$/.exec(name);
      if (m) {
        code = m[1];
        name = m[2].trim();
      }
    }

    const key = [id, date, type, num].join("|");
    const keyChanged = cur !== null && key !== curKey;
    // A new transaction starts when its key changes, or when the same key prints its date again and the last one is complete.
    if (!cur || (keyChanged && (id !== "" || balanced(cur) || startsOwn)) || (startsOwn && balanced(cur))) {
      cur = { line, date, type, num, party, memo: cell(at.memo), lines: [], debit: 0, credit: 0 };
      curKey = key;
      entries.push(cur);
    }
    if (!cur.memo && cell(at.memo)) cur.memo = cell(at.memo);
    if (!cur.party && party) cur.party = party;
    cur.lines.push({ line, code: code || null, name, debit: d, credit: c, memo: cell(at.memo).slice(0, 240) });
    cur.debit += d;
    cur.credit += c;
    lineCount++;
  }
  return { entries, notes, lineCount };
}

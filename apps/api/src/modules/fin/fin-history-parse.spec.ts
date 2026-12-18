import { parseJournalHistory } from "./fin-history-parse";

describe("parseJournalHistory", () => {
  it("groups QuickBooks-style rows (date and number only on the first line) into balanced transactions", () => {
    const g = [
      ["Jokas Farms", "", "", "", "", "", ""],
      ["Journal", "", "", "", "", "", ""],
      ["Date", "Transaction Type", "Num", "Name", "Memo", "Account", "Debit", "Credit"],
      ["2026-03-01", "Invoice", "101", "Ada Farms", "Eggs", "1200 Accounts receivable", "100.00", ""],
      ["", "", "", "", "Eggs", "4000 Egg sales", "", "100.00"],
      ["2026-03-02", "Bill", "B7", "Maize Co", "Maize", "5000 Feed cost", "60", ""],
      ["", "", "", "", "", "2000 Accounts payable", "", "60"],
      ["TOTAL", "", "", "", "", "", "160", "160"]
    ];
    const r = parseJournalHistory(g);
    expect(r.entries).toHaveLength(2);
    expect(r.entries[0]).toMatchObject({ date: "2026-03-01", type: "Invoice", num: "101", party: "Ada Farms", debit: 10000, credit: 10000 });
    expect(r.entries[0].lines.map((l) => l.code)).toEqual(["1200", "4000"]);
    expect(r.entries[1]).toMatchObject({ date: "2026-03-02", num: "B7", debit: 6000, credit: 6000 });
    expect(r.lineCount).toBe(4);
  });

  it("splits entries when every line repeats its own date, and keeps an unbalanced one so it can be flagged", () => {
    const g = [
      ["Date", "Account", "Debit", "Credit"],
      ["2026-04-01", "Cash", "50", ""],
      ["2026-04-01", "Sales", "", "50"],
      ["2026-04-01", "Fuel", "20", ""],
      ["2026-04-01", "Cash", "", "15"]
    ];
    const r = parseJournalHistory(g);
    expect(r.entries).toHaveLength(2);
    expect(r.entries[0].debit).toBe(r.entries[0].credit);
    expect(r.entries[1].debit).not.toBe(r.entries[1].credit);
  });

  it("uses an explicit transaction id column to keep entries apart", () => {
    const g = [
      ["Transaction ID", "Date", "Account", "Debit", "Credit"],
      ["T1", "2026-05-01", "Cash", "10", ""],
      ["T1", "2026-05-01", "Sales", "", "10"],
      ["T2", "2026-05-01", "Cash", "5", ""],
      ["T2", "2026-05-01", "Sales", "", "5"]
    ];
    expect(parseJournalHistory(g).entries).toHaveLength(2);
  });

  it("explains a file with the wrong columns, and notes bad dates and amounts", () => {
    expect(() => parseJournalHistory([["Foo", "Bar"], ["1", "2"]])).toThrow(/Date, Account, Debit and Credit/);
    const r = parseJournalHistory([["Date", "Account", "Debit", "Credit"], ["not a date", "Cash", "5", ""], ["2026-01-01", "Cash", "abc", ""]]);
    expect(r.entries).toHaveLength(0);
    expect(r.notes).toHaveLength(2);
  });
});

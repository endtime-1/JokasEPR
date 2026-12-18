import { parsePartyList, parseTrialBalance } from "./fin-import-parse";
import { trimToHeader } from "./fin-import.service";
import { parseCsvObjects } from "./fin-csv";

describe("import parsing", () => {
  it("reads a QuickBooks A/R aging summary with title rows and a total line", () => {
    const grid = [
      ["Akoko Feeds"], ["A/R Aging Summary"], ["As of December 31, 2026"], [],
      ["", "Current", "1 - 30", "Total"],
      ["Kofi Mensah", "100.00", "", "1,250.50"],
      ["Ama Poultry", "", "", "(40.00)"],
      ["TOTAL", "", "", "1,210.50"]
    ];
    // the first column header is blank in QuickBooks, so give it the name the user maps it to
    grid[4][0] = "Customer";
    const { rows } = parsePartyList(grid);
    expect(rows.map((r) => [r.name, r.amount])).toEqual([["Kofi Mensah", 125050], ["Ama Poultry", -4000]]);
  });

  it("prefers open balance over total and reads due dates", () => {
    const { rows } = parsePartyList([["Vendor", "Total", "Open balance", "Due date", "Memo"], ["Feed Co", "5", "300", "15/01/2027", "INV 12"]]);
    expect(rows[0]).toMatchObject({ name: "Feed Co", amount: 30000, dueDate: "2027-01-15", reference: "INV 12" });
  });

  it("explains a file with no usable columns", () => {
    expect(() => parsePartyList([["a", "b"], ["1", "2"]])).toThrow(/name column/);
  });

  it("reads a trial balance, splitting a code from the account name and netting both-sided rows", () => {
    const { rows } = parseTrialBalance([
      ["Trial Balance"], ["Account", "Debit", "Credit"],
      ["1000 Cash at bank", "500.00", ""],
      ["Sales", "", "900.00"],
      ["Rent", "50", "20"],
      ["Total", "550", "920"]
    ]);
    expect(rows.map((r) => [r.code, r.name, r.debit, r.credit])).toEqual([
      ["1000", "Cash at bank", 50000, 0],
      [null, "Sales", 0, 90000],
      [null, "Rent", 3000, 0]
    ]);
  });

  it("trims title rows to the real header", () => {
    expect(trimToHeader([["Company"], ["Report"], ["Name", "Phone", "Email"], ["a", "b", "c"]])[0][0]).toBe("Name");
  });

  it("lets a nickname yield when it would clash with another column", () => {
    const { headers } = parseCsvObjects("Customer,Company,Phone\nA,B,1", { customer: "name", company: "name" });
    expect(headers).toEqual(["name", "company", "phone"]);
  });
});

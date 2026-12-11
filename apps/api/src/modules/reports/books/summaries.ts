// The first sheet of each report: the headline figures, what to look at, and the
// same figures broken down. Works on whatever records are in the report, so it
// serves a whole module and one customer, employee or machine alike.
import { Cell, ColumnFormat, Finding, Period, Table, bags, col, dayKey, num, percent, round } from "./book.types";
import { Access, Names, Row } from "./register";

export type SummaryInput = {
  rows: (model: string) => Row[];
  names: Names;
  access: Access;
  period: Period;
  today: string;
};
export type Summary = { findings: Finding[]; tables: Table[] };

const sum = (rows: Row[], field: string) => round(rows.reduce((s, r) => s + num(r[field]), 0), 2);
const words = (v: unknown) => (v === null || v === undefined || v === "" ? "Not set" : String(v).replace(/_/g, " "));
const isOneOf = (value: unknown, ...allowed: string[]) => allowed.includes(String(value));
const before = (value: unknown, day: string) => value instanceof Date && dayKey(value) < day;
const within = (value: unknown, day: string, days: number) => value instanceof Date && dayKey(value) >= day && dayKey(value) <= new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

type Measure = { label: string; format: ColumnFormat; pick: (rows: Row[]) => number; money?: boolean };
const count = (label = "Records"): Measure => ({ label, format: "int", pick: (rows) => rows.length });
const total = (label: string, field: string, format: ColumnFormat = "num"): Measure => ({ label, format, pick: (rows) => sum(rows, field) });
const money = (label: string, field: string): Measure => ({ label, format: "money", pick: (rows) => sum(rows, field), money: true });

/** One line per group, biggest first. */
function breakdown(input: SummaryInput, title: string, heading: string, rows: Row[], key: (row: Row) => string, measures: Measure[]): Table | null {
  if (!rows.length) return null;
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const k = key(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(row);
  }
  const shown = measures.filter((m) => !m.money || input.access.money);
  const lines = [...groups].map(([name, list]) => [name, ...shown.map((m) => m.pick(list))] as Cell[]);
  const last = shown.length;
  lines.sort((a, b) => num(b[last]) - num(a[last]) || String(a[0]).localeCompare(String(b[0])));
  return { title, columns: [col(heading), ...shown.map((m) => col(m.label, m.format, true))], rows: lines };
}

const named = (input: SummaryInput, model: string, field: string) => (row: Row) => input.names.get(model)?.get(row[field] as string) ?? "Not set";
const by = (field: string) => (row: Row) => words(row[field]);
const headline = (lines: Array<[string, number | string | null, string] | null>): Table => ({
  title: "The headline",
  columns: [col(""), col("Figure", "num"), col("Unit")],
  rows: lines.filter((l): l is [string, number | string | null, string] => l !== null),
});
const flag = (findings: Finding[], bad: Row[], title: string, detail: (rows: Row[]) => string, good?: string) => {
  if (bad.length) findings.push({ level: "WATCH", title, detail: detail(bad) });
  else if (good) findings.push({ level: "OK", title: good, detail: "" });
};
const listed = (rows: Row[], pick: (row: Row) => string, limit = 8) => rows.slice(0, limit).map(pick).join("; ") + (rows.length > limit ? `; and ${rows.length - limit} more` : "") + ".";
const tables = (...list: Array<Table | null>) => list.filter((t): t is Table => t !== null);

type Builder = (input: SummaryInput) => Summary;

const feed: Builder = (input) => {
  const batches = input.rows("FeedProductionBatch"), usage = input.rows("FeedRawMaterialUsage"), costs = input.rows("FeedProductionCost");
  const made = sum(batches, "producedQuantityKg"), used = sum(usage, "quantityKg"), wasted = sum(batches, "wastageKg");
  const cost = sum(costs, "rawMaterialCost") + sum(costs, "laborCost") + sum(costs, "packagingCost") + sum(costs, "overheadCost");
  const findings: Finding[] = [];
  flag(findings, input.rows("FeedQualityCheck").filter((q) => isOneOf(q.status, "FAILED", "REJECTED")), "Failed quality checks", (r) => `${r.length} check(s) did not pass.`);
  if (used > 0 && made > 0) findings.push({ level: Math.abs(made - used) / used > 0.02 ? "WATCH" : "OK", title: "Feed made against materials used", detail: `${made} kg made from ${used} kg of materials (${percent(made, used)}%).` });
  return {
    findings,
    tables: tables(
      headline([["Feed produced", made, "kg"], ["Feed produced", bags(made), "bags (50 kg)"], ["Materials used", used, "kg"], ["Wastage", wasted, "kg"],
        input.access.money ? ["Production cost", round(cost, 2), "GHS"] : null,
        input.access.money && made > 0 ? ["Cost for each bag", round(cost / (made / 50), 2), "GHS"] : null,
        ["Sent to farms", sum(input.rows("FeedInternalTransfer"), "quantityKg"), "kg"], ["Sold outside", sum(input.rows("FeedExternalSale"), "quantityKg"), "kg"]]),
      breakdown(input, "Materials used", "Material", usage, named(input, "Product", "rawMaterialId"), [total("Kg", "quantityKg"), total("Wastage kg", "wastageKg")]),
    ),
  };
};

const soya: Builder = (input) => {
  const batches = input.rows("SoyaProcessingBatch"), beans = sum(batches, "beansUsedKg");
  const cake = sum(input.rows("SoyaCakeOutput"), "quantityKg"), oil = sum(input.rows("SoyaOilOutput"), "quantityLitres"), waste = sum(input.rows("SoyaWasteRecord"), "quantityKg");
  const costs = input.rows("SoyaProductionCost");
  const cost = sum(costs, "rawBeanCost") + sum(costs, "laborCost") + sum(costs, "packagingCost") + sum(costs, "overheadCost");
  const findings: Finding[] = [];
  flag(findings, input.rows("SoyaQualityCheck").filter((q) => isOneOf(q.status, "FAILED", "REJECTED")), "Failed quality checks", (r) => `${r.length} check(s) did not pass.`);
  return {
    findings,
    tables: tables(headline([["Beans processed", beans, "kg"], ["Cake produced", cake, "kg"], ["Cake yield", percent(cake, beans), "%"], ["Oil produced", oil, "litres"],
      ["Oil yield", percent(oil, beans), "litres per 100 kg"], ["Waste", waste, "kg"], input.access.money ? ["Production cost", round(cost, 2), "GHS"] : null])),
  };
};

const inventory: Builder = (input) => {
  const items = input.rows("InventoryItem"), lots = input.rows("StockBatch"), movements = input.rows("StockMovement");
  const product = (row: Row) => input.names.get("Product")?.get(row.productId as string) ?? "Unnamed item";
  const low = items.filter((i) => num(i.reorderLevel) > 0 && num(i.quantityOnHand) <= num(i.reorderLevel));
  const expired = lots.filter((l) => num(l.quantityRemaining) > 0 && before(l.expiryDate, input.today));
  const soon = lots.filter((l) => num(l.quantityRemaining) > 0 && within(l.expiryDate, input.today, 30));
  const findings: Finding[] = [];
  flag(findings, low, "At or below the reorder level", (r) => listed(r, (i) => `${product(i)}: ${round(num(i.quantityOnHand), 2)}`), "Nothing is below its reorder level");
  flag(findings, items.filter((i) => num(i.quantityOnHand) < 0), "Stock shows below zero", (r) => listed(r, (i) => `${product(i)}: ${round(num(i.quantityOnHand), 2)}`));
  flag(findings, expired, "Expired stock still held", (r) => listed(r, (l) => `${product(l)} lot ${l.batchNumber}`));
  flag(findings, soon, "Expiring within 30 days", (r) => listed(r, (l) => `${product(l)} lot ${l.batchNumber}, ${dayKey(l.expiryDate as Date)}`));
  flag(findings, input.rows("StockAdjustment").filter((a) => isOneOf(a.status, "PENDING", "SUBMITTED")), "Adjustments waiting for approval", (r) => `${r.length} waiting.`);
  flag(findings, input.rows("TransferDiscrepancy").filter((d) => !isOneOf(d.status, "RESOLVED", "CLOSED")), "Transfers that did not arrive in full", (r) => `${r.length} not yet settled.`);
  const value = round(lots.reduce((s, l) => s + num(l.quantityRemaining) * num(l.unitCost), 0), 2);
  return {
    findings,
    tables: tables(
      headline([["Items kept in stock", items.length, "items"], ["Stock lots with something left", lots.filter((l) => num(l.quantityRemaining) > 0).length, "lots"],
        input.access.money ? ["Value of remaining lots, where priced", value, "GHS"] : null, ["Movements in these dates", movements.length, "movements"]]),
      breakdown(input, "Stock on hand by product", "Product", items, product, [total("On hand", "quantityOnHand")]),
      breakdown(input, "Movements by kind", "Kind", movements, by("movementType"), [count("Movements"), total("Quantity", "quantity")]),
    ),
  };
};

const sales: Builder = (input) => {
  const orders = input.rows("SalesOrder").filter((o) => String(o.status) !== "CANCELLED"), invoices = input.rows("Invoice").filter((i) => !isOneOf(i.status, "CANCELLED", "VOID"));
  const payments = input.rows("Payment").filter((p) => !isOneOf(p.status, "CANCELLED", "FAILED", "REVERSED"));
  const lineOrders = new Set(orders.map((o) => o.id as string));
  const lines = input.rows("SalesOrderItem").filter((l) => lineOrders.has(l.salesOrderId as string));
  const customer = named(input, "Customer", "customerId");
  const overdue = invoices.filter((i) => num(i.balanceDue) > 0 && before(i.dueDate, input.today));
  const findings: Finding[] = [];
  if (input.access.money) flag(findings, overdue, "Overdue invoices", (r) => `GHS ${sum(r, "balanceDue")} on ${r.length} invoice(s): ` + listed(r, (i) => `${i.invoiceNumber} ${customer(i)}`), "No overdue invoices in these dates");
  flag(findings, orders.filter((o) => isOneOf(o.status, "DRAFT", "PENDING")), "Orders not yet taken further", (r) => `${r.length} order(s).`);
  return {
    findings,
    tables: tables(
      headline([["Orders", orders.length, "orders"], ["Value of orders", sum(orders, "totalAmount"), "GHS"], ["Invoiced", sum(invoices, "totalAmount"), "GHS"],
        ["Money received", sum(payments, "amount"), "GHS"], ["Still owed on these invoices", sum(invoices, "balanceDue"), "GHS"],
        ["Quotes", input.rows("SalesQuote").length, "quotes"], ["Returns", input.rows("SalesReturn").length, "returns"]]),
      breakdown(input, "By customer", "Customer", orders, customer, [count("Orders"), money("GHS", "totalAmount")]),
      breakdown(input, "By product", "Product", lines, named(input, "Product", "productId"), [total("Quantity", "quantity"), money("GHS", "lineTotal")]),
      breakdown(input, "Orders by state", "State", orders, by("status"), [count("Orders"), money("GHS", "totalAmount")]),
      breakdown(input, "Money received by method", "Method", payments, by("method"), [count("Payments"), money("GHS", "amount")]),
    ),
  };
};

const eggSales: Builder = (input) => {
  const rows = input.rows("EggSale");
  const crates = sum(rows, "quantityCrates");
  return {
    findings: [],
    tables: tables(
      headline([["Sales", rows.length, "sales"], ["Crates sold", crates, "crates"], ["Eggs sold", sum(rows, "quantityPieces"), "eggs"], ["Money", sum(rows, "totalAmount"), "GHS"],
        ["Average for a crate", crates > 0 ? round(sum(rows, "totalAmount") / crates, 2) : null, "GHS"]]),
      breakdown(input, "By buyer", "Buyer", rows, by("buyerName"), [total("Crates", "quantityCrates"), money("GHS", "totalAmount")]),
    ),
  };
};

const marketing: Builder = (input) => {
  const plans = input.rows("MarketingPlan"), lines = input.rows("MarketingPlanLine");
  const planOwner = new Map(plans.map((p) => [p.id as string, p.marketerId as string]));
  const marketer = (l: Row) => input.names.get("User")?.get(planOwner.get(l.planId as string) ?? "") ?? "Not set";
  const planned = sum(lines, "plannedValue"), actual = sum(lines, "actualValue");
  const findings: Finding[] = [];
  flag(findings, plans.filter((p) => String(p.status) === "SUBMITTED"), "Plans waiting for approval", (r) => `${r.length} plan(s).`);
  if (planned > 0) findings.push({ level: actual < planned * 0.8 ? "WATCH" : "INFO", title: "Sold against planned", detail: `GHS ${actual} recorded against GHS ${planned} planned (${percent(actual, planned)}%). Actual figures are filled in when a week is closed.` });
  return {
    findings,
    tables: tables(
      headline([["Weekly plans", plans.length, "plans"], ["Planned", planned, "GHS"], ["Recorded as sold", actual, "GHS"],
        ["Field visits", input.rows("FieldVisit").length, "visits"], ["Prospect visits", input.rows("ProspectVisit").length, "visits"]]),
      breakdown(input, "By marketer", "Marketer", lines, marketer, [count("Lines"), money("Planned GHS", "plannedValue"), money("Sold GHS", "actualValue")]),
      breakdown(input, "By product", "Product", lines, named(input, "Product", "productId"), [total("Planned quantity", "plannedQuantity"), total("Sold quantity", "actualQuantity")]),
    ),
  };
};

const procurement: Builder = (input) => {
  const orders = input.rows("PurchaseOrder").filter((o) => String(o.status) !== "CANCELLED"), bills = input.rows("SupplierInvoice");
  const supplier = named(input, "Supplier", "supplierId");
  const overdue = bills.filter((b) => num(b.balanceDue) > 0 && before(b.dueDate, input.today));
  const findings: Finding[] = [];
  flag(findings, overdue, "Supplier invoices past due", (r) => `GHS ${sum(r, "balanceDue")}: ` + listed(r, (b) => `${b.invoiceNumber ?? b.reference} ${supplier(b)}`));
  flag(findings, input.rows("GoodsReceivedItem").filter((g) => num(g.rejectedQty) > 0), "Goods were rejected on delivery", (r) => listed(r, (g) => `${g.productName}: ${round(num(g.rejectedQty), 2)}`));
  flag(findings, orders.filter((o) => before(o.expectedDelivery, input.today) && !/RECEIVED|CLOSED|COMPLETE/.test(String(o.status))), "Orders past their delivery date", (r) => listed(r, (o) => `${o.reference} ${supplier(o)}`));
  return {
    findings,
    tables: tables(
      headline([["Purchase orders", orders.length, "orders"], ["Value ordered", sum(orders, "totalAmount"), "GHS"], ["Supplier invoices", sum(bills, "totalAmount"), "GHS"],
        ["Still owed on them", sum(bills, "balanceDue"), "GHS"], ["Paid to suppliers", sum(input.rows("ProcurementPayment"), "amount"), "GHS"], ["Deliveries received", input.rows("GoodsReceivedNote").length, "deliveries"]]),
      breakdown(input, "By supplier", "Supplier", orders, supplier, [count("Orders"), money("GHS", "totalAmount")]),
      breakdown(input, "By item", "Item", input.rows("PurchaseOrderItem"), by("productName"), [total("Ordered", "quantity"), total("Received", "receivedQty"), money("GHS", "lineTotal")]),
    ),
  };
};

const finance: Builder = (input) => {
  const live = (model: string) => input.rows(model).filter((r) => !isOneOf(r.status, "DRAFT", "VOID", "VOIDED", "CANCELLED", "REJECTED", "PENDING"));
  const invoices = live("FinInvoice"), bills = live("FinBill"), expenses = live("FinExpense"), receipts = live("FinReceipt");
  const paidOut = [...live("FinSupplierPayment"), ...live("FinPayment")];
  const entries = input.rows("FinJournalEntry");
  const contact = named(input, "FinContact", "contactId");
  const overdue = invoices.filter((i) => num(i.balanceDue) > 0 && before(i.dueDate, input.today));
  const findings: Finding[] = [];
  flag(findings, entries.filter((e) => Math.abs(num(e.totalDebit) - num(e.totalCredit)) > 0.005), "Journal entries that do not balance", (r) => listed(r, (e) => String(e.reference)), "Every journal entry balances");
  flag(findings, overdue, "Customers owing past the due date", (r) => `GHS ${sum(r, "balanceDue")}: ` + listed(r, (i) => `${i.number} ${contact(i)}`));
  flag(findings, bills.filter((b) => num(b.balanceDue) > 0 && before(b.dueDate, input.today)), "Bills past due", (r) => `GHS ${sum(r, "balanceDue")}: ` + listed(r, (b) => `${b.number} ${contact(b)}`));
  flag(findings, input.rows("FinInboxItem").filter((i) => String(i.status) === "PENDING"), "Waiting in the finance inbox", (r) => `${r.length} item(s) not yet decided.`);
  const account = named(input, "FinAccount", "accountId");
  return {
    findings,
    tables: tables(
      headline([["Invoiced", sum(invoices, "total"), "GHS"], ["Money received", sum(receipts, "amount"), "GHS"], ["Owed to you on these invoices", sum(invoices, "balanceDue"), "GHS"],
        ["Billed by suppliers", sum(bills, "total"), "GHS"], ["You owe on these bills", sum(bills, "balanceDue"), "GHS"], ["Expenses", sum(expenses, "total"), "GHS"], ["Paid out", sum(paidOut, "amount"), "GHS"]]),
      breakdown(input, "Invoices by customer", "Customer", invoices, contact, [count("Invoices"), money("GHS", "total")]),
      breakdown(input, "Expenses by account", "Account", expenses, account, [count("Expenses"), money("GHS", "total")]),
      breakdown(input, "Journal totals by account", "Account", input.rows("FinJournalLine"), account, [money("Debit", "debit"), money("Credit", "credit")]),
    ),
  };
};

const financeOld: Builder = (input) => {
  const expenses = input.rows("Expense").filter((e) => !isOneOf(e.status, "REJECTED", "CANCELLED")), revenue = input.rows("Revenue");
  const entries = input.rows("JournalEntry");
  const category = named(input, "ExpenseCategory", "categoryId");
  const findings: Finding[] = [];
  flag(findings, input.rows("Expense").filter((e) => isOneOf(e.status, "PENDING", "SUBMITTED")), "Expenses waiting for approval", (r) => `GHS ${sum(r, "amount")} in ${r.length} expense(s).`);
  flag(findings, entries.filter((e) => Math.abs(num(e.totalDebit) - num(e.totalCredit)) > 0.005), "Journal entries that do not balance", (r) => listed(r, (e) => String(e.reference)));
  return {
    findings,
    tables: tables(
      headline([["Revenue recorded", sum(revenue, "amount"), "GHS"], ["Expenses", sum(expenses, "amount"), "GHS"], ["Customer payments", sum(input.rows("CustomerPayment"), "amount"), "GHS"],
        ["Supplier payments", sum(input.rows("SupplierPayment"), "amount"), "GHS"], ["Net pay on payroll", sum(input.rows("PayrollRecord"), "netPay"), "GHS"]]),
      breakdown(input, "Expenses by category", "Category", expenses, category, [count("Expenses"), money("GHS", "amount")]),
      breakdown(input, "Revenue by source", "Source", revenue, by("source"), [count("Entries"), money("GHS", "amount")]),
    ),
  };
};

const hr: Builder = (input) => {
  const staff = input.rows("Employee"), attendance = input.rows("AttendanceRecord");
  const person = named(input, "Employee", "employeeId");
  const findings: Finding[] = [];
  flag(findings, input.rows("LeaveRequest").filter((l) => String(l.status) === "PENDING"), "Leave waiting for an answer", (r) => listed(r, (l) => `${l.employeeName ?? person(l)} from ${dayKey(l.startDate as Date)}`));
  flag(findings, input.rows("GrievanceRecord").filter((g) => !/RESOLVED|CLOSED/.test(String(g.status))), "Grievances still open", (r) => `${r.length} open.`);
  flag(findings, input.rows("EmployeeDocument").filter((d) => before(d.expiryDate, input.today)), "Expired documents", (r) => listed(r, (d) => `${person(d)}: ${d.title}`));
  flag(findings, input.rows("Task").filter((t) => before(t.dueDate, input.today) && !/COMPLETED|DONE|CANCELLED/.test(String(t.status))), "Tasks past their date", (r) => listed(r, (t) => String(t.title)));
  const attendanceByPerson = breakdown(input, "Attendance by person", "Employee", attendance, person, [
    count("Days recorded"), { label: "Present", format: "int", pick: (r) => r.filter((a) => isOneOf(a.status, "PRESENT", "LATE")).length },
    { label: "Late", format: "int", pick: (r) => r.filter((a) => String(a.status) === "LATE").length },
    { label: "Absent", format: "int", pick: (r) => r.filter((a) => String(a.status) === "ABSENT").length },
    total("Hours", "hoursWorked"), total("Overtime hours", "overtimeHours"),
  ]);
  return {
    findings,
    tables: tables(
      headline([["Employees on record", staff.length, "people"], ["Active", staff.filter((s) => String(s.status) === "ACTIVE").length, "people"],
        ["Attendance records in these dates", attendance.length, "records"], ["Leave requests", input.rows("LeaveRequest").length, "requests"],
        input.access.pay ? ["Monthly basic salaries, active staff", sum(staff.filter((s) => String(s.status) === "ACTIVE"), "basicSalary"), "GHS"] : null]),
      breakdown(input, "Staff by state", "State", staff, by("status"), [count("People")]),
      breakdown(input, "Staff by role", "Role", staff, named(input, "EmployeeRole", "employeeRoleId"), [count("People")]),
      attendanceByPerson,
    ),
  };
};

const maintenance: Builder = (input) => {
  const breakdowns = input.rows("BreakdownRecord"), costs = input.rows("MaintenanceCost"), parts = input.rows("SparePartUsage"), downtime = input.rows("MachineDowntimeRecord");
  const machine = named(input, "Machine", "machineId");
  const findings: Finding[] = [];
  flag(findings, breakdowns.filter((b) => !/RESOLVED|CLOSED/.test(String(b.status))), "Breakdowns still open", (r) => listed(r, (b) => `${machine(b)}: ${b.description}`), "No open breakdowns in these dates");
  flag(findings, input.rows("MaintenanceSchedule").filter((s) => before(s.nextDueDate, input.today) && !/INACTIVE|CANCELLED|PAUSED/.test(String(s.status))), "Servicing overdue", (r) => listed(r, (s) => `${s.title}, due ${dayKey(s.nextDueDate as Date)}`));
  return {
    findings,
    tables: tables(
      headline([["Machines", input.rows("Machine").length, "machines"], ["Maintenance jobs", input.rows("MaintenanceRecord").length, "jobs"], ["Breakdowns", breakdowns.length, "breakdowns"],
        ["Time out of use", sum(downtime, "durationHours"), "hours"], input.access.money ? ["Maintenance costs", sum(costs, "amount"), "GHS"] : null,
        input.access.money ? ["Spare parts", sum(parts, "totalCost"), "GHS"] : null]),
      breakdown(input, "Breakdowns by machine", "Machine", breakdowns, machine, [count("Breakdowns")]),
      breakdown(input, "Downtime by machine", "Machine", downtime, machine, [total("Hours", "durationHours")]),
      input.access.money ? breakdown(input, "Costs by machine", "Machine", costs, machine, [money("GHS", "amount")]) : null,
    ),
  };
};

const quality: Builder = (input) => {
  const checks = input.rows("QualityCheck"), actions = input.rows("CorrectiveAction");
  const findings: Finding[] = [];
  flag(findings, input.rows("RejectedBatch"), "Rejected batches", (r) => listed(r, (b) => `${b.batchNumber ?? b.reference}: ${b.rejectionReason}`), "Nothing rejected in these dates");
  flag(findings, actions.filter((a) => !/COMPLETED|VERIFIED|CLOSED/.test(String(a.status)) && before(a.dueDate, input.today)), "Corrective actions overdue", (r) => listed(r, (a) => String(a.title)));
  return {
    findings,
    tables: tables(
      headline([["Quality checks", checks.length, "checks"], ["Approved batches", input.rows("ApprovedBatch").length, "batches"], ["Rejected batches", input.rows("RejectedBatch").length, "batches"], ["Corrective actions", actions.length, "actions"]]),
      breakdown(input, "Checks by decision", "Decision", checks, by("decision"), [count("Checks")]),
      breakdown(input, "Checks by kind", "Kind", checks, by("checkType"), [count("Checks")]),
    ),
  };
};

export const SUMMARIES: Record<string, Builder> = {
  feed, soya, inventory, sales, "egg-sales": eggSales, marketing, procurement, finance, "finance-old": financeOld, hr, maintenance, quality,
};

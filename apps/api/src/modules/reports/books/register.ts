// A "register" is one sheet holding every record of one kind, with every field the
// system stores for it. The columns come from the database schema itself, so a
// field added later appears in the reports without anyone remembering to add it.
import { Prisma } from "@prisma/client";
import { Cell, Column, ColumnFormat, Table, dayKey, num, round } from "./book.types";

export type Row = Record<string, unknown>;

export type Register = {
  model: string;
  name: string;
  /** The date the period is applied to. Without one the register lists everything held now. */
  date?: string;
  /** Rows that belong to another register's rows: [that model, the field here that points to it]. */
  parent?: [string, string];
  /** Apply the parent only when someone is limited to part of the company (so rows with no parent are not lost). */
  loose?: boolean;
  /** For one record's own report: the field here that points to it ("id" for the record itself). */
  link?: string;
  /** For one record's own report: reach it through another register instead. */
  via?: [string, string];
  /** Needed on top of the module's own permission. */
  permission?: string;
};

/** Which sensitive columns this person may see. */
export type Access = { money: boolean; pay: boolean; personal: boolean };

type Field = { name: string; kind: string; type: string; relationFromFields?: readonly string[] };
type Model = { name: string; fields: Field[] };

const MODELS = new Map<string, Model>((Prisma.dmmf.datamodel.models as unknown as Model[]).map((m) => [m.name, m]));

export const modelOf = (name: string): Model => {
  const found = MODELS.get(name);
  if (!found) throw new Error(`There is no record type called ${name}.`);
  return found;
};
export const has = (model: string, field: string) => modelOf(model).fields.some((f) => f.name === field);
export const delegateName = (model: string) => model.charAt(0).toLowerCase() + model.slice(1);

// Housekeeping and secrets: never printed.
const HIDDEN = new Set([
  "id", "companyId", "ownerCompanyId", "deletedAt", "updatedAt", "updatedById", "idempotencyKey", "clientKey", "fingerprint",
  "linkVersion", "linkEnabled", "publicSlug", "publicImageUrl", "logoDataUrl", "checkoutUrl", "isEncrypted", "passwordHash",
]);
const HIDDEN_PATTERN = /^qb[A-Z]|token|secret|password|Enc$/i;

const PERSONAL = new Set(["nationalId", "ssnitNumber", "tinNumber", "bankName", "bankAccount", "accountNumber", "dateOfBirth", "emergencyContactName", "emergencyContactPhone"]);
const PAY_FIELDS = new Set(["basicSalary", "minSalary", "midSalary", "maxSalary", "expectedSalary", "currentSalary"]);
const PAY_MODELS = new Set(["PayrollRecord", "SalaryBand", "FinPayLine", "FinPayRun"]);

const NOT_MONEY = /(Eggs|Kg|Qty|Quantity|Count|Rows|Orders|Parameters|Percent|Pct|Days|Hours|Score|Months|Method|Number|Type|Status|Source|Lines)/;
const MONEY = /(cost|price|amount|salary|allowance|deduction|subtotal|total|debit|credit|balance|ssnit|paye|cash|revenue|profit|salvage|proceeds|discount|value|float|variance|fee|pension)|^(basic|gross|net|tax|tendered|changeGiven|donation)$|(Pay|Float|Total|Tax)$/i;

const isNumber = (field: Field) => field.kind === "scalar" && ["Int", "Float", "Decimal", "BigInt"].includes(field.type);

export function isMoney(model: string, field: Field): boolean {
  if (!isNumber(field) || NOT_MONEY.test(field.name)) return false;
  if (field.name === "value") return /Fin|Budget|Metric/.test(model);
  if (field.name === "balance") return !/Leave/.test(model);
  return MONEY.test(field.name);
}

function isTotalled(field: Field, money: boolean): boolean {
  if (!isNumber(field)) return false;
  const name = field.name;
  if (money) return !/(unit|price|balance|limit|rate|opening|closing|min|mid|max|expectedValue)/i.test(name);
  if (/(unit|rate|percent|pct|average|reorder|minimum|maximum|capacity|per|balance|onHand|opening|closing|expected|counted|sample|number|version|moisture|protein|purity|target|total(Parameters|Lessons)|crate)/i.test(name)) return false;
  return /(quantity|count|kg|litres|eggs|birds|delta|hours|taken|received|rejected|rows|packages|daysRequested|^pieces)/i.test(name);
}

function formatOf(field: Field, money: boolean): ColumnFormat {
  if (!isNumber(field)) return "text";
  if (money) return "money";
  if (/percent|pct/i.test(field.name)) return "pct";
  return field.type === "Int" || field.type === "BigInt" ? "int" : "num";
}

const WORDS: Record<string, string> = { Id: "", Kg: "kg", Qty: "quantity", Pct: "%", Uom: "unit", Ssnit: "SSNIT", Paye: "PAYE", Tin: "TIN", Sku: "SKU", Url: "link", Momo: "MoMo" };

export function labelOf(name: string): string {
  const special: Record<string, string> = { createdById: "Entered by", createdAt: "Entered on", id: "ID", sku: "SKU", tin: "TIN", repId: "Rep", userId: "User" };
  if (special[name]) return special[name];
  const trimmed = name.replace(/ById$/, "By").replace(/Id$/, "");
  const words = trimmed.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Za-z])(\d+)/g, "$1 $2").split(" ");
  const text = words.map((w) => WORDS[w] ?? WORDS[w.charAt(0).toUpperCase() + w.slice(1)] ?? w.toLowerCase()).filter(Boolean).join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ── Turning stored ids into names ──────────────────────────────────────────
const USER_FIELDS = /(ById$|UserId$|^userId$|^repId$|^salespersonId$|^marketerId$|^technicianId$|^inspectorId$|^cashierId$|^approverId$|^assignedToId$|^reviewerId$)/;

const BY_NAME: Record<string, string> = {
  productId: "Product", finishedProductId: "Product", rawMaterialId: "Product", ingredientId: "Product", beanProductId: "Product", feedProductId: "Product",
  branchId: "Branch", warehouseId: "Warehouse", fromWarehouseId: "Warehouse", toWarehouseId: "Warehouse", centralWarehouseId: "Warehouse",
  rawMaterialWarehouseId: "Warehouse", finishedGoodsWarehouseId: "Warehouse", productionSiteId: "ProductionSite", toProductionSiteId: "ProductionSite",
  farmId: "Farm", customerId: "Customer", marketId: "Market", formulaId: "FeedFormula", alternativeOfId: "FeedFormula", flockBatchId: "FlockBatch",
  salesOrderId: "SalesOrder", salesQuoteId: "SalesQuote", intakeId: "SoyaBeanIntake", productionPlanId: "ProductionPlan", marketTargetId: "MarketTarget",
  materialRequirementPlanId: "MaterialRequirementPlan", purchaseRequestId: "PurchaseRequest", productionBatchId: "FeedProductionBatch",
  shiftId: "Shift", courseId: "TrainingCourse", jobPostingId: "JobPosting", bankAccountId: "BankAccount", stockBatchId: "StockBatch",
  supplierId: "Supplier", invoiceId: "Invoice", employeeId: "Employee", reviewerEmployeeId: "Employee", convertedEmployeeId: "Employee",
  department: "Department", salaryBandId: "SalaryBand", paymentId: "Payment",
};

// The finance books have their own accounts, contacts and invoices.
const FIN_BY_NAME: Record<string, string> = {
  contactId: "FinContact", invoiceId: "FinInvoice", billId: "FinBill", itemId: "FinItem", accountId: "FinAccount", debitAccountId: "FinAccount",
  chargeAccountId: "FinAccount", ledgerAccountId: "FinAccount", incomeAccountId: "FinAccount", cogsAccountId: "FinAccount", inventoryAccountId: "FinAccount",
  parentId: "FinAccount", paidToAccountId: "FinPaymentAccount", paidFromAccountId: "FinPaymentAccount", paymentAccountId: "FinPaymentAccount",
  fromAccountId: "FinPaymentAccount", toAccountId: "FinPaymentAccount", taxCodeId: "FinTaxCode", defaultTaxCodeId: "FinTaxCode", receiptId: "FinReceipt",
  paymentId: "FinPayment", quoteId: "FinQuote", creditNoteId: "FinCreditNote", sessionId: "FinPosSession", registerId: "FinPosRegister",
  saleId: "FinPosSale", runId: "FinPayRun", assetId: "FinAsset", depositId: "FinCustomerDeposit", debitNoteId: "FinDebitNote", recurringId: "FinRecurringInvoice",
};

/** The record type a field points to, or null when it is ordinary data. */
export function targetOf(model: string, field: Field): string | null {
  if (field.kind !== "scalar" || field.type !== "String") return null;
  const relation = modelOf(model).fields.find((f) => f.kind === "object" && f.relationFromFields?.length === 1 && f.relationFromFields[0] === field.name);
  if (relation) return relation.type;
  if (USER_FIELDS.test(field.name)) return "User";
  if (model.startsWith("Fin") && FIN_BY_NAME[field.name]) return FIN_BY_NAME[field.name];
  if (field.name === "accountId") return "Account";
  const known = BY_NAME[field.name];
  return known && MODELS.has(known) && field.name !== "department" ? known : null;
}

const LABEL_FIELDS = ["fullName", "name", "code", "batchNumber", "orderNumber", "invoiceNumber", "receiptNumber", "paymentNumber", "quoteNumber", "deliveryNumber", "adjustmentNumber", "transferNumber", "reservationNumber", "recordNumber", "breakdownNumber", "scheduleNumber", "planNumber", "mrpNumber", "targetNumber", "number", "reference", "title", "sku", "penNumber"];

export function labelFields(model: string): string[] {
  if (model === "User") return ["fullName"];
  if (model === "FlockBatch") return ["code"];
  const found = LABEL_FIELDS.filter((f) => has(model, f));
  return found.length ? [found[0]] : [];
}

export type Names = Map<string, Map<string, string>>;

export function idsNeeded(model: string, rows: Row[], into: Map<string, Set<string>>) {
  for (const field of modelOf(model).fields) {
    const target = targetOf(model, field);
    if (!target) continue;
    for (const row of rows) {
      const id = row[field.name];
      if (typeof id !== "string" || !id) continue;
      if (!into.has(target)) into.set(target, new Set());
      into.get(target)!.add(id);
    }
  }
}

// ── The table ──────────────────────────────────────────────────────────────
const plain = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(plain).join("; ");
  if (value instanceof Date) return dayKey(value);
  if (typeof value === "object") return Object.entries(value as Row).filter(([k]) => !/Id$|^id$/.test(k)).map(([k, v]) => `${labelOf(k)}: ${plain(v)}`).join(", ");
  return String(value);
};

function cellOf(model: string, field: Field, value: unknown, names: Names): Cell {
  if (value === null || value === undefined) return null;
  const target = targetOf(model, field);
  if (target) return names.get(target)?.get(value as string) ?? null;
  if (isNumber(field)) return round(num(value), 4);
  if (field.kind === "enum") return String(value).replace(/_/g, " ");
  if (field.type === "DateTime") {
    const iso = (value as Date).toISOString();
    return /At$|Time$/.test(field.name) ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
  }
  if (field.type === "Boolean") return value ? "Yes" : "No";
  if (field.type === "Json") return plain(value).slice(0, 2000);
  if (field.type === "Bytes") return null;
  return String(value);
}

/** The fields of a record type that this person's report shows, the date first. */
export function shownFields(model: string, access: Access, dateField?: string): Field[] {
  const fields = modelOf(model).fields.filter((field) => {
    if (field.kind === "object" || HIDDEN.has(field.name) || HIDDEN_PATTERN.test(field.name) || field.type === "Bytes") return false;
    if (PERSONAL.has(field.name) && !access.personal) return false;
    if (model === "Employee" && /^(address|phone|email)$/.test(field.name) && !access.personal) return false;
    if ((PAY_FIELDS.has(field.name) || (PAY_MODELS.has(model) && isMoney(model, field))) && !access.pay) return false;
    if (!PAY_FIELDS.has(field.name) && !PAY_MODELS.has(model) && isMoney(model, field) && !access.money) return false;
    // An id that cannot be turned into a name would only show as a long code.
    if (/Id$/.test(field.name) && field.type === "String" && !targetOf(model, field) && !/^(nationalId|taxId|realmId)$/.test(field.name)) return false;
    return true;
  });
  const first = (f: Field) => (f.name === dateField ? 0 : f.name === "createdById" ? 2 : f.name === "createdAt" ? 3 : 1);
  return fields.map((f, i) => ({ f, i })).sort((a, b) => first(a.f) - first(b.f) || a.i - b.i).map((x) => x.f);
}

export function registerTable(spec: Register, rows: Row[], names: Names, access: Access, note?: string): Table {
  const fields = shownFields(spec.model, access, spec.date);
  const cells = rows.map((row) => fields.map((f) => cellOf(spec.model, f, row[f.name], names)));
  // Columns nobody has ever filled in are named in the note instead of taking up space.
  const filled = fields.map((_, i) => !rows.length || cells.some((c) => c[i] !== null && c[i] !== ""));
  const columns: Column[] = fields.map((f) => {
    const money = isMoney(spec.model, f);
    return { label: labelOf(f.name), format: formatOf(f, money), ...(isTotalled(f, money) ? { total: true } : {}) };
  });
  const empty = columns.filter((_, i) => !filled[i]).map((c) => c.label);
  const notes = [note, empty.length ? `Not filled in on any of these records: ${empty.join(", ")}.` : ""].filter(Boolean).join(" ");
  return {
    title: `${spec.name} (${rows.length})`,
    ...(notes ? { note: notes } : {}),
    columns: columns.filter((_, i) => filled[i]),
    rows: cells.map((c) => c.filter((_, i) => filled[i])),
  };
}

/** One record's own details, a field to a line. */
export function factsTable(model: string, row: Row, names: Names, access: Access, title: string): Table {
  const rows: Cell[][] = [];
  for (const field of shownFields(model, access)) {
    const value = cellOf(model, field, row[field.name], names);
    if (value !== null && value !== "") rows.push([labelOf(field.name), value]);
  }
  return { title, columns: [{ label: "Detail", format: "text" }, { label: "Value", format: "text" }], rows };
}

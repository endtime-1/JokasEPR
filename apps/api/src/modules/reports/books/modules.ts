// What each module's report holds. Add a record type here and it gets its own sheet.
import { PERMISSIONS } from "@jokas/shared";
import { Register } from "./register";

export type Filter = "branch" | "farm" | "site";

export type ReportModule = {
  key: string;
  title: string;
  permission: string;
  filters: Filter[];
  /** One record of this kind can have a report of its own. */
  subject?: { model: string; label: string; date?: string };
  registers: Register[];
};

type Extra = Omit<Register, "model" | "name">;
const r = (model: string, name: string, extra: Extra = {}): Register => ({ model, name, ...extra });

const POULTRY: Register[] = [
  r("FlockBatch", "Flock batches", { link: "id" }),
  r("DailyPoultryRecord", "Daily records", { date: "recordDate", link: "flockBatchId" }),
  r("EggProductionRecord", "Egg records", { date: "recordDate", link: "flockBatchId" }),
  r("MortalityRecord", "Deaths and culls", { date: "recordDate", link: "flockBatchId" }),
  r("FeedConsumptionRecord", "Feed eaten", { date: "recordDate", link: "flockBatchId" }),
  r("FeedReceiptRecord", "Feed supplied", { date: "receiptDate" }),
  r("BirdWeightRecord", "Bird weights", { date: "recordDate", link: "flockBatchId" }),
  r("VaccinationRecord", "Vaccinations", { date: "vaccinationDate", link: "flockBatchId" }),
  r("MedicationRecord", "Medications", { date: "startDate", link: "flockBatchId" }),
  r("PoultryHealthObservation", "Health observations", { date: "observationDate", link: "flockBatchId" }),
  r("PoultryTransferRecord", "Bird transfers", { date: "transferDate", link: "flockBatchId" }),
  r("PoultryCountAdjustment", "Count corrections", { date: "adjustmentDate", link: "flockBatchId" }),
  r("PoultryCostRecord", "Batch costs", { date: "costDate", link: "flockBatchId" }),
  r("BatchPenAllocation", "Pen allocation", { link: "flockBatchId" }),
  r("PoultryHouse", "Houses"),
  r("Pen", "Pens"),
];

const FEED: Register[] = [
  r("FeedProductionOrder", "Production orders", { date: "scheduledDate" }),
  r("FeedProductionBatch", "Batch records", { date: "productionDate", link: "id" }),
  r("FeedRawMaterialUsage", "Materials used", { parent: ["FeedProductionBatch", "productionBatchId"], link: "productionBatchId" }),
  r("FeedProductionCost", "Production costs", { parent: ["FeedProductionBatch", "productionBatchId"], link: "productionBatchId" }),
  r("FeedQualityCheck", "Quality checks", { parent: ["FeedProductionBatch", "productionBatchId"], link: "productionBatchId" }),
  r("FeedPackagingRecord", "Packaging", { parent: ["FeedProductionBatch", "productionBatchId"], link: "productionBatchId" }),
  r("FeedInternalTransfer", "Transfers to farms", { date: "transferDate", link: "productionBatchId" }),
  r("FeedExternalSale", "Feed sales", { date: "saleDate", link: "productionBatchId" }),
  r("FinishedFeedStock", "Finished feed stock", { link: "productionBatchId" }),
  r("FeedFormula", "Formulas"),
  r("FeedFormulaIngredient", "Formula ingredients", { parent: ["FeedFormula", "formulaId"] }),
  r("FeedFormulaVersion", "Formula versions", { parent: ["FeedFormula", "formulaId"] }),
];

const SOYA: Register[] = [
  r("SoyaBeanIntake", "Bean intakes", { date: "receivedAt" }),
  r("SoyaMoistureReading", "Moisture readings", { parent: ["SoyaBeanIntake", "intakeId"] }),
  r("SoyaProcessingBatch", "Batch records", { date: "processingDate", link: "id" }),
  r("SoyaBatchLot", "Bean lots used", { parent: ["SoyaProcessingBatch", "productionBatchId"], link: "productionBatchId" }),
  r("SoyaOilOutput", "Oil produced", { parent: ["SoyaProcessingBatch", "productionBatchId"], link: "productionBatchId" }),
  r("SoyaCakeOutput", "Cake produced", { parent: ["SoyaProcessingBatch", "productionBatchId"], link: "productionBatchId" }),
  r("SoyaWasteRecord", "Waste", { parent: ["SoyaProcessingBatch", "productionBatchId"], link: "productionBatchId" }),
  r("SoyaQualityCheck", "Quality checks", { parent: ["SoyaProcessingBatch", "productionBatchId"], link: "productionBatchId" }),
  r("SoyaProductionCost", "Production costs", { parent: ["SoyaProcessingBatch", "productionBatchId"], link: "productionBatchId" }),
  r("SoyaInternalTransfer", "Transfers", { date: "transferDate", link: "productionBatchId" }),
  r("SoyaSalesLink", "Soya sales", { date: "saleDate", link: "productionBatchId" }),
];

const INVENTORY: Register[] = [
  r("InventoryItem", "Stock on hand", { link: "productId" }),
  r("StockBatch", "Stock lots", { link: "productId" }),
  r("StockMovement", "Stock movements", { date: "movementDate", link: "productId" }),
  r("StockAdjustment", "Adjustments", { date: "createdAt", link: "productId" }),
  r("StockTransfer", "Stock transfers", { date: "createdAt", link: "productId" }),
  r("TransferDiscrepancy", "Transfer differences", { date: "createdAt", via: ["StockTransfer", "stockTransferId"] }),
  r("StockReservation", "Reservations", { date: "createdAt", link: "productId" }),
  r("StockApproval", "Stock approvals", { date: "createdAt" }),
  r("StockReorderLevel", "Reorder levels", { link: "productId" }),
  r("StockExpiryAlert", "Expiry alerts", { link: "productId" }),
  r("InventoryValuation", "Valuations", { date: "valuationDate", link: "productId" }),
  r("Product", "Products", { link: "id" }),
  r("Warehouse", "Warehouses"),
];

const SALES: Register[] = [
  r("Customer", "Customers", { link: "id" }),
  r("SalesOrder", "Sales orders", { date: "orderDate", link: "customerId" }),
  r("SalesOrderItem", "Order lines", { parent: ["SalesOrder", "salesOrderId"] }),
  r("SalesQuote", "Quotes", { date: "quoteDate", link: "customerId" }),
  r("SalesQuoteItem", "Quote lines", { parent: ["SalesQuote", "salesQuoteId"] }),
  r("Invoice", "Invoices", { date: "invoiceDate", link: "customerId" }),
  r("Payment", "Payments", { date: "paymentDate", link: "customerId" }),
  r("Receipt", "Receipts", { date: "receiptDate", link: "customerId" }),
  r("DeliveryNote", "Deliveries", { date: "createdAt", via: ["SalesOrder", "salesOrderId"] }),
  r("SalesReturn", "Returns", { date: "createdAt", link: "customerId" }),
  r("CustomerStatement", "Statement entries", { date: "entryDate", link: "customerId" }),
  r("SalesCommission", "Commissions", { date: "createdAt", via: ["SalesOrder", "salesOrderId"] }),
  r("CustomerCreditLimit", "Credit limits", { link: "customerId" }),
  r("PriceList", "Price list"),
  r("CustomerGroup", "Customer groups"),
];

const EGGS: Register[] = [r("EggSale", "Egg sales", { date: "saleDate" })];

const MARKETING: Register[] = [
  r("Market", "Markets"),
  r("MarketingPlan", "Weekly plans", { date: "weekStart" }),
  r("MarketingPlanLine", "Plan lines", { parent: ["MarketingPlan", "planId"] }),
  r("MarketTarget", "Market targets", { date: "periodStart" }),
  r("MarketTargetItem", "Target lines", { parent: ["MarketTarget", "marketTargetId"] }),
  r("TargetAdjustment", "Target changes", { parent: ["MarketTarget", "marketTargetId"] }),
  r("ProductionPlan", "Production plans", { date: "createdAt" }),
  r("ProductionPlanItem", "Production plan lines", { parent: ["ProductionPlan", "productionPlanId"] }),
  r("MaterialRequirementPlan", "Material plans", { date: "createdAt" }),
  r("MaterialRequirementItem", "Material plan lines", { parent: ["MaterialRequirementPlan", "materialRequirementPlanId"] }),
  r("InventoryAvailabilityCheck", "Stock checks", { parent: ["MaterialRequirementPlan", "materialRequirementPlanId"] }),
  r("ProcurementRecommendation", "Buying suggestions", { date: "createdAt" }),
  r("ProductionExecution", "Production progress", { date: "createdAt" }),
  r("TargetVsActualReport", "Target vs actual", { date: "periodStart" }),
  r("ProspectVisit", "Prospect visits", { date: "visitedAt" }),
  r("FieldVisit", "Field visits", { date: "createdAt" }),
];

const PROCUREMENT: Register[] = [
  r("Supplier", "Suppliers", { link: "id" }),
  r("PurchaseRequest", "Purchase requests", { date: "createdAt" }),
  r("PurchaseRequestItem", "Request lines", { parent: ["PurchaseRequest", "purchaseRequestId"] }),
  r("PurchaseOrder", "Purchase orders", { date: "orderDate", link: "supplierId" }),
  r("PurchaseOrderItem", "Order lines", { parent: ["PurchaseOrder", "purchaseOrderId"] }),
  r("PurchaseApproval", "Approvals", { date: "createdAt", via: ["PurchaseOrder", "purchaseOrderId"] }),
  r("GoodsReceivedNote", "Goods received", { date: "receivedDate", link: "supplierId" }),
  r("GoodsReceivedItem", "Received lines", { parent: ["GoodsReceivedNote", "grnId"] }),
  r("SupplierInvoice", "Supplier invoices", { date: "invoiceDate", link: "supplierId" }),
  r("ProcurementPayment", "Supplier payments", { date: "paymentDate", link: "supplierId" }),
  r("SupplierPriceHistory", "Price history", { date: "effectiveDate", link: "supplierId" }),
  r("SupplierPerformanceRecord", "Supplier ratings", { date: "createdAt", link: "supplierId" }),
  r("SupplierCategory", "Supplier categories"),
];

const FINANCE: Register[] = [
  r("FinInvoice", "Invoices", { date: "issueDate" }),
  r("FinInvoiceLine", "Invoice lines", { parent: ["FinInvoice", "invoiceId"] }),
  r("FinReceipt", "Money received", { date: "receiptDate" }),
  r("FinReceiptAllocation", "Receipts to invoices", { parent: ["FinReceipt", "receiptId"] }),
  r("FinCustomerDeposit", "Customer deposits", { date: "depositDate" }),
  r("FinCreditNote", "Credit notes", { date: "creditDate" }),
  r("FinCreditNoteLine", "Credit note lines", { parent: ["FinCreditNote", "creditNoteId"] }),
  r("FinQuote", "Quotes", { date: "issueDate" }),
  r("FinQuoteLine", "Quote lines", { parent: ["FinQuote", "quoteId"] }),
  r("FinRecurringInvoice", "Repeating invoices"),
  r("FinBill", "Bills", { date: "billDate" }),
  r("FinBillLine", "Bill lines", { parent: ["FinBill", "billId"] }),
  r("FinSupplierPayment", "Bill payments", { date: "paymentDate" }),
  r("FinBillAllocation", "Payments to bills", { parent: ["FinSupplierPayment", "paymentId"] }),
  r("FinDebitNote", "Debit notes", { date: "debitDate" }),
  r("FinExpense", "Expenses", { date: "expenseDate" }),
  r("FinPayment", "Other payments", { date: "paymentDate" }),
  r("FinTransfer", "Account transfers", { date: "transferDate" }),
  r("FinPurchaseOrder", "Purchase orders", { date: "orderDate" }),
  r("FinPosSale", "Till sales", { date: "saleDate" }),
  r("FinPosSaleLine", "Till sale lines", { parent: ["FinPosSale", "saleId"] }),
  r("FinPosPayment", "Till payments", { parent: ["FinPosSale", "saleId"] }),
  r("FinPosRefund", "Till refunds", { date: "refundDate" }),
  r("FinPosSession", "Till sessions", { date: "openedAt" }),
  r("FinOnlinePayment", "Online payments", { date: "createdAt" }),
  r("FinStatementLine", "Bank statement", { date: "txnDate" }),
  r("FinJournalEntry", "Journal entries", { date: "entryDate" }),
  r("FinJournalLine", "Journal lines", { parent: ["FinJournalEntry", "journalEntryId"] }),
  r("FinPayRun", "Pay runs", { date: "payDate" }),
  r("FinPayLine", "Pay lines", { parent: ["FinPayRun", "runId"] }),
  r("FinItem", "Items"),
  r("FinStockMovement", "Item movements", { date: "movementDate" }),
  r("FinAsset", "Fixed assets"),
  r("FinAssetDepreciation", "Depreciation", { parent: ["FinAsset", "assetId"] }),
  r("FinBudget", "Budgets"),
  r("FinAccount", "Chart of accounts"),
  r("FinContact", "Contacts"),
  r("FinPaymentAccount", "Money accounts"),
  r("FinTaxCode", "Tax codes"),
  r("FinInboxItem", "Finance inbox", { date: "eventDate" }),
];

const FINANCE_OLD: Register[] = [
  r("Expense", "Expenses", { date: "expenseDate" }),
  r("Revenue", "Revenue", { date: "revenueDate" }),
  r("CustomerPayment", "Customer payments", { date: "paymentDate" }),
  r("SupplierPayment", "Supplier payments", { date: "paymentDate" }),
  r("PettyCashTransaction", "Petty cash", { date: "transactionDate" }),
  r("PayrollRecord", "Payroll", { date: "periodStart" }),
  r("JournalEntry", "Journal entries", { date: "entryDate" }),
  r("JournalEntryLine", "Journal lines", { parent: ["JournalEntry", "journalEntryId"] }),
  r("Account", "Accounts"),
  r("ExpenseCategory", "Expense categories"),
  r("BankAccount", "Bank accounts"),
  r("ProfitLossReport", "Saved profit and loss", { date: "createdAt" }),
  r("CashFlowReport", "Saved cash flow", { date: "createdAt" }),
  r("ProductProfitability", "Product profit", { date: "createdAt" }),
  r("BatchProfitability", "Batch profit", { date: "createdAt" }),
];

const ofEmployee: Extra = { parent: ["Employee", "employeeId"], loose: true, link: "employeeId" };

const HR: Register[] = [
  r("Employee", "Employees", { link: "id" }),
  r("AttendanceRecord", "Attendance", { date: "date", ...ofEmployee }),
  r("LeaveRequest", "Leave requests", { date: "startDate", ...ofEmployee }),
  r("LeaveBalance", "Leave balances", ofEmployee),
  r("HRPerformanceRecord", "Performance reviews", { date: "createdAt", ...ofEmployee }),
  r("PerformancePeerReview", "Peer reviews", { parent: ["HRPerformanceRecord", "performanceId"] }),
  r("TrainingRecord", "Training", { date: "trainingDate", ...ofEmployee }),
  r("DisciplinaryRecord", "Disciplinary", { date: "incidentDate", ...ofEmployee }),
  r("GrievanceRecord", "Grievances", { date: "submittedDate", ...ofEmployee }),
  r("EmployeeDocument", "Documents", ofEmployee),
  r("DepartmentAssignment", "Assignments", ofEmployee),
  r("OnboardingChecklist", "Onboarding", ofEmployee),
  r("Task", "Tasks", { date: "createdAt" }),
  r("TaskAssignment", "Task assignments", { parent: ["Task", "taskId"], link: "employeeId" }),
  r("PayrollRecord", "Payroll", { date: "periodStart", ...ofEmployee, permission: PERMISSIONS.FINANCE_READ }),
  r("JobPosting", "Job postings", { date: "createdAt" }),
  r("JobApplication", "Job applications", { date: "createdAt" }),
  r("SalaryBand", "Salary bands"),
  r("Shift", "Shifts"),
  r("LeavePolicy", "Leave rules"),
  r("PublicHoliday", "Public holidays"),
  r("TrainingCourse", "Courses"),
  r("EmployeeRole", "Job roles"),
  r("Department", "Departments"),
];

const MAINTENANCE: Register[] = [
  r("Machine", "Machines", { link: "id" }),
  r("Equipment", "Equipment", { link: "machineId" }),
  r("MaintenanceSchedule", "Schedules", { link: "machineId" }),
  r("MaintenanceRecord", "Maintenance done", { date: "maintenanceDate", link: "machineId" }),
  r("BreakdownRecord", "Breakdowns", { date: "reportedAt", link: "machineId" }),
  r("MachineDowntimeRecord", "Downtime", { date: "startAt", link: "machineId" }),
  r("SparePartUsage", "Spare parts used", { date: "usedAt", link: "machineId" }),
  r("TechnicianAssignment", "Technician jobs", { date: "assignedAt", link: "machineId" }),
  r("MaintenanceCost", "Maintenance costs", { date: "costDate", link: "machineId" }),
  r("AssetDocument", "Asset documents", { link: "machineId" }),
];

const QUALITY: Register[] = [
  r("QualityCheck", "Checks", { date: "createdAt" }),
  r("QualityInspectionResult", "Check results", { parent: ["QualityCheck", "checkId"] }),
  r("RejectedBatch", "Rejected batches", { date: "createdAt" }),
  r("ApprovedBatch", "Approved batches", { date: "createdAt" }),
  r("LabReportUpload", "Lab reports", { date: "createdAt" }),
  r("CorrectiveAction", "Corrective actions", { date: "createdAt" }),
  r("QualityCheckTemplate", "Check templates"),
  r("QualityCheckParameter", "Template items", { parent: ["QualityCheckTemplate", "templateId"] }),
];

export const REPORT_MODULES: ReportModule[] = [
  { key: "poultry", title: "Poultry", permission: PERMISSIONS.POULTRY_READ, filters: ["branch", "farm"], subject: { model: "FlockBatch", label: "Batch", date: "startDate" }, registers: POULTRY },
  { key: "feed", title: "Feed mill", permission: PERMISSIONS.FEED_READ, filters: ["branch", "site"], subject: { model: "FeedProductionBatch", label: "Production batch", date: "productionDate" }, registers: FEED },
  { key: "soya", title: "Soya", permission: PERMISSIONS.SOYA_READ, filters: ["branch", "site"], subject: { model: "SoyaProcessingBatch", label: "Processing batch", date: "processingDate" }, registers: SOYA },
  { key: "inventory", title: "Inventory", permission: PERMISSIONS.INVENTORY_READ, filters: ["branch"], subject: { model: "Product", label: "Product" }, registers: INVENTORY },
  { key: "sales", title: "Sales", permission: PERMISSIONS.SALES_READ, filters: ["branch"], subject: { model: "Customer", label: "Customer" }, registers: SALES },
  { key: "egg-sales", title: "Egg sales", permission: PERMISSIONS.EGG_SALES_READ, filters: ["branch"], registers: EGGS },
  { key: "marketing", title: "Marketing", permission: PERMISSIONS.MARKET_PLANNING_READ, filters: ["branch"], registers: MARKETING },
  { key: "procurement", title: "Procurement", permission: PERMISSIONS.PROCUREMENT_READ, filters: ["branch"], subject: { model: "Supplier", label: "Supplier" }, registers: PROCUREMENT },
  { key: "finance", title: "Finance", permission: PERMISSIONS.FINANCE_READ, filters: [], registers: FINANCE },
  { key: "finance-old", title: "Finance (old)", permission: PERMISSIONS.FINANCE_READ, filters: ["branch"], registers: FINANCE_OLD },
  { key: "hr", title: "HR", permission: PERMISSIONS.HR_READ, filters: ["branch"], subject: { model: "Employee", label: "Employee" }, registers: HR },
  { key: "maintenance", title: "Maintenance", permission: PERMISSIONS.MAINTENANCE_READ, filters: ["branch"], subject: { model: "Machine", label: "Machine" }, registers: MAINTENANCE },
  { key: "quality", title: "Quality", permission: PERMISSIONS.QUALITY_READ, filters: ["branch"], registers: QUALITY },
];

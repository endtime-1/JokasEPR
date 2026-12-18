import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { FinAccountingController } from "./fin-accounting.controller";
import { FinAccountsService } from "./fin-accounts.service";
import { FinAuditService } from "./fin-audit.service";
import { FinBankPaymentsService } from "./fin-bank-payments.service";
import { FinBankingController } from "./fin-banking.controller";
import { FinOnlinePaymentsService, FinPaymentProviders } from "./fin-online-payments.service";
import { FinPaymentAccountsService } from "./fin-payment-accounts.service";
import { FinReconciliationService } from "./fin-reconciliation.service";
import { FinBankRulesService } from "./fin-bank-rules.service";
import { FinWebhooksController } from "./fin-webhooks.controller";
import { FinContactsController, FinTaxController } from "./fin-contacts.controller";
import { FinContactsService } from "./fin-contacts.service";
import { FinCreditNotesService } from "./fin-credit-notes.service";
import { FinCustomerPaymentsService } from "./fin-customer-payments.service";
import { FinBillsService } from "./fin-bills.service";
import { FinPurchasesController } from "./fin-purchases.controller";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { FinAttachmentsService } from "./fin-attachments.service";
import { FinDebitNotesService } from "./fin-debit-notes.service";
import { FinExpensesService } from "./fin-expenses.service";
import { FinCurrencyController, FinRevaluationController } from "./fin-currency.controller";
import { FinCurrencyService } from "./fin-currency.service";
import { FinRevaluationService } from "./fin-revaluation.service";
import { FinCostCentresController } from "./fin-cost-centres.controller";
import { FinCostCentresService } from "./fin-cost-centres.service";
import { FinDeferralsController } from "./fin-deferrals.controller";
import { FinCollectionsController } from "./fin-collections.controller";
import { FinCollectionsService } from "./fin-collections.service";
import { FinAttentionController } from "./fin-attention.controller";
import { FinControlsController } from "./fin-controls.controller";
import { FinControlsService } from "./fin-controls.service";
import { FinAttentionService } from "./fin-attention.service";
import { FinCalendarController } from "./fin-calendar.controller";
import { FinCalendarService } from "./fin-calendar.service";
import { FinCustomerAnalysisController } from "./fin-customer-analysis.controller";
import { FinCustomerAnalysisService } from "./fin-customer-analysis.service";
import { FinPartyLedgerService } from "./fin-party-ledger.service";
import { FinSupplierAnalysisController } from "./fin-supplier-analysis.controller";
import { FinSupplierAnalysisService } from "./fin-supplier-analysis.service";
import { FinPaymentRunController } from "./fin-payment-run.controller";
import { FinPaymentRunService } from "./fin-payment-run.service";
import { FinRecurringBillsController } from "./fin-recurring-bills.controller";
import { FinRecurringBillsService } from "./fin-recurring-bills.service";
import { FinPortalController, FinPublicPortalController } from "./fin-portal.controller";
import { FinPortalService } from "./fin-portal.service";
import { FinClaimsController } from "./fin-claims.controller";
import { FinClaimsService } from "./fin-claims.service";
import { FinLoansController } from "./fin-loans.controller";
import { FinLoansService } from "./fin-loans.service";
import { FinDeferralsService } from "./fin-deferrals.service";
import { FinImportController } from "./fin-import.controller";
import { FinImportService } from "./fin-import.service";
import { FinHistoryImportService } from "./fin-history-import.service";
import { FinOpeningController } from "./fin-opening.controller";
import { FinOpeningService } from "./fin-opening.service";
import { FinPosController } from "./fin-pos.controller";
import { FinPosReceiptService } from "./fin-pos-receipt.service";
import { FinPosService } from "./fin-pos.service";
import { FinItemsController } from "./fin-items.controller";
import { FinItemsService } from "./fin-items.service";
import { FinStockService } from "./fin-stock.service";
import { FinIntegrationsController } from "./fin-integrations.controller";
import { FinIntegrationsScheduler } from "./fin-integrations.scheduler";
import { FinIntegrationsService } from "./fin-integrations.service";
import { PrismaSalesOrderSource, SALES_ORDER_SOURCE } from "./fin-integration-source";
import { FinInvoicesService } from "./fin-invoices.service";
import { FinLedgerService } from "./fin-ledger.service";
import { FinLinksService } from "./fin-links.service";
import { FinNumberingService } from "./fin-numbering.service";
import { FinPdfService } from "./fin-pdf.service";
import { FinPublicController } from "./fin-public.controller";
import { FinQuotesService } from "./fin-quotes.service";
import { FinRecurringService } from "./fin-recurring.service";
import { FinReminderService } from "./fin-reminders.service";
import { FinReportsService } from "./fin-reports.service";
import { FinSalesController } from "./fin-sales.controller";
import { FinSalesScheduler } from "./fin-sales.scheduler";
import { FinSalesShareService } from "./fin-sales-share.service";
import { FinSettingsController } from "./fin-settings.controller";
import { FinSettingsService } from "./fin-settings.service";
import { FinProviderSettingsService } from "./fin-provider-settings.service";
import { FinFinancialReportsController } from "./fin-financial-reports.controller";
import { FinFinancialReportsService } from "./fin-financial-reports.service";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { FinBookInterceptor } from "./fin-book.interceptor";
import { FinBooksController } from "./fin-books.controller";
import { FinBooksService } from "./fin-books.service";
import { FinPayrollController } from "./fin-payroll.controller";
import { FinPayrollService } from "./fin-payroll.service";
import { FinInboxController } from "./fin-inbox.controller";
import { FinInboxService } from "./fin-inbox.service";
import { FinOtherIncomeController } from "./fin-other-income.controller";
import { FinOtherIncomeService } from "./fin-other-income.service";
import { FinProfitabilityService } from "./fin-profitability.service";
import { FinLiveController } from "./fin-live.controller";
import { FinLiveService } from "./fin-live.service";
import { FinInboxScheduler } from "./fin-inbox.scheduler";
import { FinAssetsController } from "./fin-assets.controller";
import { FinAssetsService } from "./fin-assets.service";
import { FinGroupService } from "./fin-group.service";
import { FinPlanningController } from "./fin-planning.controller";
import { FinPlanningService } from "./fin-planning.service";
import { FinSetupService } from "./fin-setup.service";
import { FinYearEndController } from "./fin-year-end.controller";
import { FinYearEndService } from "./fin-year-end.service";
import { FinStatementService } from "./fin-statement.service";
import { FinTaxService } from "./fin-tax.service";

/**
 * Finance v2 ("fin"): a self-contained set of books. It owns its own fin_* tables, its own ledger,
 * its own audit log and its own settings, and does not read or write any other ERP module's data.
 * It borrows only plumbing: the email sender. Sales, purchases and payroll all post INTO the ledger
 * through FinLedgerService.post().
 */
@Module({
  imports: [NotificationsModule],
  controllers: [FinPlanningController, FinAssetsController, FinLiveController, FinOtherIncomeController, FinInboxController, FinPayrollController, FinBooksController, FinSettingsController, FinYearEndController, FinFinancialReportsController, FinAccountingController, FinContactsController, FinTaxController, FinSalesController, FinPublicController, FinBankingController, FinWebhooksController, FinIntegrationsController, FinItemsController, FinPosController, FinOpeningController, FinImportController, FinCurrencyController, FinRevaluationController, FinDeferralsController, FinLoansController, FinClaimsController, FinPortalController, FinPublicPortalController, FinRecurringBillsController, FinPaymentRunController, FinAttentionController, FinControlsController, FinCalendarController, FinCustomerAnalysisController, FinSupplierAnalysisController, FinCollectionsController, FinCostCentresController, FinPurchasesController],
  providers: [
    FinAuditService, FinNumberingService, FinSettingsService, FinSetupService, FinPlanningService, FinGroupService, FinAssetsService, FinInboxScheduler, FinLiveService, FinProfitabilityService, FinOtherIncomeService, FinInboxService, FinPayrollService, FinBooksService, { provide: APP_INTERCEPTOR, useClass: FinBookInterceptor }, FinYearEndService, FinFinancialReportsService, FinProviderSettingsService, FinAccountsService, FinLedgerService, FinReportsService, FinContactsService, FinTaxService,
    FinInvoicesService, FinQuotesService, FinCustomerPaymentsService, FinCreditNotesService, FinRecurringService, FinStatementService,
    FinLinksService, FinPdfService, FinSalesShareService, FinReminderService, FinSalesScheduler,
    FinPaymentAccountsService, FinBankPaymentsService, FinPaymentProviders, FinOnlinePaymentsService, FinReconciliationService, FinBankRulesService,
    FinIntegrationsService, FinIntegrationsScheduler, { provide: SALES_ORDER_SOURCE, useClass: PrismaSalesOrderSource },
    FinStockService, FinItemsService, FinPosService, FinPosReceiptService, FinOpeningService, FinImportService, FinHistoryImportService, FinCurrencyService, FinRevaluationService, FinDeferralsService, FinLoansService, FinClaimsService, FinPortalService, FinRecurringBillsService, FinPaymentRunService, FinAttentionService, FinControlsService, FinCalendarService, FinCustomerAnalysisService, FinSupplierAnalysisService, FinPartyLedgerService, FinCollectionsService, FinCostCentresService, FinBillsService, FinSupplierPaymentsService, FinExpensesService, FinDebitNotesService, FinAttachmentsService
  ],
  exports: [FinStockService, FinItemsService, FinLedgerService, FinNumberingService, FinAuditService, FinContactsService, FinTaxService, FinInvoicesService]
})
export class FinModule {}

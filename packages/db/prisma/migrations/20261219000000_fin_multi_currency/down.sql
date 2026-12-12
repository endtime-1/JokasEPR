-- Undo (only before foreign-currency documents exist): DROP the triggers, then the columns and tables.
DROP TRIGGER IF EXISTS `fin_bills_bu_fx`;
DROP TRIGGER IF EXISTS `fin_invoices_bu_fx`;
DROP TRIGGER IF EXISTS `fin_exchange_rates_bd`;
DROP TRIGGER IF EXISTS `fin_exchange_rates_bu`;
ALTER TABLE `fin_bill_allocations` DROP COLUMN `baseAmount`;
ALTER TABLE `fin_supplier_payments` DROP COLUMN `fxGainLoss`, DROP COLUMN `baseAmount`, DROP COLUMN `exchangeRate`, DROP COLUMN `currency`;
ALTER TABLE `fin_receipt_allocations` DROP COLUMN `baseAmount`;
ALTER TABLE `fin_receipts` DROP COLUMN `fxGainLoss`, DROP COLUMN `baseAmount`, DROP COLUMN `exchangeRate`, DROP COLUMN `currency`;
ALTER TABLE `fin_bills` DROP COLUMN `baseTotal`, DROP COLUMN `exchangeRate`;
ALTER TABLE `fin_invoices` DROP COLUMN `baseTotal`, DROP COLUMN `exchangeRate`;
DROP TABLE `fin_exchange_rates`;
DROP TABLE `fin_currencies`;

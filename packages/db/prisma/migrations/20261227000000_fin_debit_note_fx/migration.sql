-- Debit notes on foreign-currency bills: the base-currency value taken off the bill.
ALTER TABLE `fin_debit_notes` ADD COLUMN `baseApplied` DECIMAL(15, 2) NOT NULL DEFAULT 0;

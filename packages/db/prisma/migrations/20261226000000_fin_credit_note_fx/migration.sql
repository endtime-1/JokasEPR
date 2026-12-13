-- Credit notes on foreign-currency invoices: the base-currency value taken off the invoice.
ALTER TABLE `fin_credit_notes` ADD COLUMN `baseApplied` DECIMAL(15, 2) NOT NULL DEFAULT 0;

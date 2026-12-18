ALTER TABLE `fin_bills` DROP COLUMN `costCentreId`;
ALTER TABLE `fin_invoices` DROP COLUMN `costCentreId`;
ALTER TABLE `fin_expenses` DROP COLUMN `costCentreId`;
ALTER TABLE `fin_journal_lines` DROP COLUMN `costCentreId`;
DROP TABLE IF EXISTS `fin_cost_centres`;

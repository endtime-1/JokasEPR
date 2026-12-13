DROP INDEX `fin_bills_recurringId_recurringRunDate_key` ON `fin_bills`;
ALTER TABLE `fin_bills` DROP COLUMN `recurringRunDate`;
ALTER TABLE `fin_bills` DROP COLUMN `recurringId`;
DROP TABLE IF EXISTS `fin_recurring_bills`;

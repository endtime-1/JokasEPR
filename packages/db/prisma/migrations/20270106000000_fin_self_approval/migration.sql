-- Each company chooses what happens when someone accepts an inbox item, or posts a journal, that they entered themselves:
-- FLAG (allowed, shown in the owner's review: today's behaviour), LIMIT (allowed up to an amount) or NEVER.
ALTER TABLE `fin_settings` ADD COLUMN `selfApproval` VARCHAR(5) NOT NULL DEFAULT 'FLAG';
ALTER TABLE `fin_settings` ADD COLUMN `selfApprovalLimit` DECIMAL(15, 2) NOT NULL DEFAULT 0;

-- Finance setup: the date a company starts using the books, and when its setup was completed.
ALTER TABLE `fin_settings`
    ADD COLUMN `goLiveDate` DATE NULL,
    ADD COLUMN `setupCompletedAt` DATETIME(3) NULL,
    ADD COLUMN `setupCompletedById` VARCHAR(191) NULL;

-- Companies that already use the books are treated as set up, so nothing gets locked behind the new checklist.
UPDATE `fin_settings` s
SET s.`setupCompletedAt` = NOW(3)
WHERE EXISTS (SELECT 1 FROM `fin_accounts` a WHERE a.`companyId` = s.`companyId`);

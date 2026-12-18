-- Each company chooses how early an expense budget is flagged as nearly used up (default 90%).
ALTER TABLE `fin_settings` ADD COLUMN `budgetWarnPercent` INT NOT NULL DEFAULT 90;

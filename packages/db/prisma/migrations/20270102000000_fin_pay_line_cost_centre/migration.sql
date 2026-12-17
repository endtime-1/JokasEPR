-- Payroll lines can carry a cost centre, so salary costs show up in profit for each farm, flock or department.
ALTER TABLE `fin_pay_lines` ADD COLUMN `costCentreId` VARCHAR(36) NULL;

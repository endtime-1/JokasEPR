-- A till can carry a cost centre, so its sales and their cost show up in profit for each farm, shop or department.
ALTER TABLE `fin_pos_registers` ADD COLUMN `costCentreId` VARCHAR(36) NULL;

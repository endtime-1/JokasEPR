-- AlterTable
ALTER TABLE `fin_pay_rates` ADD COLUMN `extra` JSON NULL;

-- AlterTable
ALTER TABLE `fin_pay_lines` ADD COLUMN `bonus` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `nonTaxable` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `pension` DECIMAL(15, 2) NOT NULL DEFAULT 0;

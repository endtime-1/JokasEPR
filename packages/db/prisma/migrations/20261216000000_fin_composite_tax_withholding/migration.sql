-- AlterTable
ALTER TABLE `fin_tax_rates` ADD COLUMN `parts` JSON NULL;

-- AlterTable
ALTER TABLE `fin_receipts` ADD COLUMN `withholdingAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `fin_supplier_payments` ADD COLUMN `withholdingAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0;

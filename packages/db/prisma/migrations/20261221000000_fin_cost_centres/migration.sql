-- Cost centres: an optional tag on journal lines, and on the documents that create them.
CREATE TABLE `fin_cost_centres` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(20) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_cost_centres_companyId_code_key`(`companyId`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `fin_journal_lines` ADD COLUMN `costCentreId` VARCHAR(36) NULL;
ALTER TABLE `fin_expenses` ADD COLUMN `costCentreId` VARCHAR(36) NULL;
ALTER TABLE `fin_invoices` ADD COLUMN `costCentreId` VARCHAR(36) NULL;
ALTER TABLE `fin_bills` ADD COLUMN `costCentreId` VARCHAR(36) NULL;

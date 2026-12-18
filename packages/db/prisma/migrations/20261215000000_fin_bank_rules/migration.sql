-- CreateTable
CREATE TABLE `fin_bank_rules` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `paymentAccountId` VARCHAR(191) NULL,
    `direction` VARCHAR(3) NOT NULL DEFAULT 'ANY',
    `contains` VARCHAR(200) NOT NULL,
    `minAmount` DECIMAL(15, 2) NULL,
    `maxAmount` DECIMAL(15, 2) NULL,
    `counterAccountId` VARCHAR(191) NOT NULL,
    `priority` INTEGER NOT NULL DEFAULT 100,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_bank_rules_companyId_isActive_priority_idx`(`companyId`, `isActive`, `priority`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

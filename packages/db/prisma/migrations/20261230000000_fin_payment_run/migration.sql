-- Supplier payment details, for payment runs.
CREATE TABLE `fin_contact_banks` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `bankName` VARCHAR(100) NULL,
    `accountNumber` VARCHAR(40) NULL,
    `accountName` VARCHAR(120) NULL,
    `momoNumber` VARCHAR(20) NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_contact_banks_contactId_key`(`contactId`),
    INDEX `fin_contact_banks_companyId_idx`(`companyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

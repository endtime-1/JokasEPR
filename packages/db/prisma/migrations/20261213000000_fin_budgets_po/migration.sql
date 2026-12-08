-- Budgets (twelve monthly figures per account per year) and purchase orders. Neither posts to the ledger.
CREATE TABLE `fin_budgets` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `year` INTEGER NOT NULL,
    `accountId` VARCHAR(36) NOT NULL,
    `months` JSON NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_budgets_companyId_year_accountId_key`(`companyId`, `year`, `accountId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_purchase_orders` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `contactId` VARCHAR(36) NOT NULL,
    `orderDate` DATE NOT NULL,
    `expectedDate` DATE NULL,
    `lines` JSON NOT NULL,
    `total` DECIMAL(15, 2) NOT NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    `billId` VARCHAR(36) NULL,
    `notes` VARCHAR(500) NULL,
    `createdById` VARCHAR(191) NULL,
    `approvedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_purchase_orders_companyId_number_key`(`companyId`, `number`),
    INDEX `fin_purchase_orders_companyId_status_idx`(`companyId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

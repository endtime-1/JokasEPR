-- CreateTable
CREATE TABLE `fin_bills` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `number` VARCHAR(40) NULL,
    `supplierRef` VARCHAR(80) NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `billDate` DATE NOT NULL,
    `dueDate` DATE NOT NULL,
    `status` ENUM('DRAFT', 'POSTED', 'VOID') NOT NULL DEFAULT 'DRAFT',
    `paymentStatus` ENUM('UNPAID', 'PARTIAL', 'PAID') NOT NULL DEFAULT 'UNPAID',
    `currency` VARCHAR(3) NOT NULL DEFAULT 'GHS',
    `subtotal` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `discountTotal` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `taxTotal` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `total` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `paidAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `debitedAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `balanceDue` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `notes` VARCHAR(1000) NULL,
    `postedAt` DATETIME(3) NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidReason` VARCHAR(300) NULL,
    `journalEntryId` VARCHAR(36) NULL,
    `externalRef` VARCHAR(100) NULL,
    `createdById` VARCHAR(191) NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_bills_companyId_status_idx`(`companyId`, `status`),
    INDEX `fin_bills_companyId_contactId_idx`(`companyId`, `contactId`),
    INDEX `fin_bills_companyId_billDate_idx`(`companyId`, `billDate`),
    INDEX `fin_bills_companyId_dueDate_idx`(`companyId`, `dueDate`),
    INDEX `fin_bills_companyId_paymentStatus_idx`(`companyId`, `paymentStatus`),
    INDEX `fin_bills_companyId_contactId_supplierRef_idx`(`companyId`, `contactId`, `supplierRef`),
    UNIQUE INDEX `fin_bills_companyId_number_key`(`companyId`, `number`),
    UNIQUE INDEX `fin_bills_companyId_externalRef_key`(`companyId`, `externalRef`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fin_bill_lines` (
    `id` VARCHAR(191) NOT NULL,
    `billId` VARCHAR(191) NOT NULL,
    `lineNo` INTEGER NOT NULL,
    `itemId` VARCHAR(36) NULL,
    `description` VARCHAR(300) NOT NULL,
    `quantity` DECIMAL(15, 4) NOT NULL,
    `unitCost` DECIMAL(15, 2) NOT NULL,
    `discountPercent` DECIMAL(5, 2) NOT NULL DEFAULT 0,
    `discountAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `taxCodeId` VARCHAR(191) NULL,
    `taxRatePercent` DECIMAL(7, 4) NOT NULL DEFAULT 0,
    `taxRecoverable` BOOLEAN NOT NULL DEFAULT false,
    `accountId` VARCHAR(191) NULL,
    `lineNet` DECIMAL(15, 2) NOT NULL,
    `lineTax` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `lineTotal` DECIMAL(15, 2) NOT NULL,

    INDEX `fin_bill_lines_billId_idx`(`billId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fin_supplier_payments` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `paymentDate` DATE NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `method` ENUM('CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE', 'CARD') NOT NULL,
    `paidFromAccountId` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(100) NULL,
    `notes` VARCHAR(500) NULL,
    `status` ENUM('POSTED', 'VOID') NOT NULL DEFAULT 'POSTED',
    `journalEntryId` VARCHAR(36) NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidReason` VARCHAR(300) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_supplier_payments_companyId_paymentDate_idx`(`companyId`, `paymentDate`),
    INDEX `fin_supplier_payments_companyId_contactId_idx`(`companyId`, `contactId`),
    UNIQUE INDEX `fin_supplier_payments_companyId_number_key`(`companyId`, `number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fin_bill_allocations` (
    `id` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `billId` VARCHAR(191) NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,

    INDEX `fin_bill_allocations_billId_idx`(`billId`),
    UNIQUE INDEX `fin_bill_allocations_paymentId_billId_key`(`paymentId`, `billId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `fin_bills` ADD CONSTRAINT `fin_bills_contactId_fkey` FOREIGN KEY (`contactId`) REFERENCES `fin_contacts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fin_bill_lines` ADD CONSTRAINT `fin_bill_lines_billId_fkey` FOREIGN KEY (`billId`) REFERENCES `fin_bills`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fin_supplier_payments` ADD CONSTRAINT `fin_supplier_payments_contactId_fkey` FOREIGN KEY (`contactId`) REFERENCES `fin_contacts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fin_bill_allocations` ADD CONSTRAINT `fin_bill_allocations_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `fin_supplier_payments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fin_bill_allocations` ADD CONSTRAINT `fin_bill_allocations_billId_fkey` FOREIGN KEY (`billId`) REFERENCES `fin_bills`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


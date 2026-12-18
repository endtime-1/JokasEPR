-- CreateTable
CREATE TABLE `fin_purchase_settings` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `expenseApprovalLimit` DECIMAL(15, 2) NOT NULL DEFAULT 500,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_purchase_settings_companyId_key`(`companyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fin_expenses` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `contactId` VARCHAR(191) NULL,
    `payeeName` VARCHAR(160) NOT NULL,
    `expenseDate` DATE NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `description` VARCHAR(300) NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `taxCodeId` VARCHAR(191) NULL,
    `taxRatePercent` DECIMAL(7, 4) NOT NULL DEFAULT 0,
    `taxRecoverable` BOOLEAN NOT NULL DEFAULT false,
    `taxAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `total` DECIMAL(15, 2) NOT NULL,
    `paidFromAccountId` VARCHAR(191) NOT NULL,
    `method` ENUM('CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE', 'CARD') NOT NULL,
    `reference` VARCHAR(100) NULL,
    `notes` VARCHAR(500) NULL,
    `status` ENUM('PENDING', 'POSTED', 'REJECTED', 'VOID') NOT NULL DEFAULT 'PENDING',
    `approvedById` VARCHAR(191) NULL,
    `approvedAt` DATETIME(3) NULL,
    `rejectedReason` VARCHAR(300) NULL,
    `journalEntryId` VARCHAR(36) NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidReason` VARCHAR(300) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_expenses_companyId_status_idx`(`companyId`, `status`),
    INDEX `fin_expenses_companyId_expenseDate_idx`(`companyId`, `expenseDate`),
    UNIQUE INDEX `fin_expenses_companyId_number_key`(`companyId`, `number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fin_debit_notes` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `billId` VARCHAR(191) NOT NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `debitDate` DATE NOT NULL,
    `reason` VARCHAR(300) NOT NULL,
    `taxTotal` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `total` DECIMAL(15, 2) NOT NULL,
    `status` ENUM('POSTED', 'VOID') NOT NULL DEFAULT 'POSTED',
    `journalEntryId` VARCHAR(36) NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidReason` VARCHAR(300) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_debit_notes_companyId_billId_idx`(`companyId`, `billId`),
    INDEX `fin_debit_notes_companyId_debitDate_idx`(`companyId`, `debitDate`),
    UNIQUE INDEX `fin_debit_notes_companyId_number_key`(`companyId`, `number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fin_debit_note_lines` (
    `id` VARCHAR(191) NOT NULL,
    `debitNoteId` VARCHAR(191) NOT NULL,
    `billLineId` VARCHAR(191) NOT NULL,
    `description` VARCHAR(300) NOT NULL,
    `quantity` DECIMAL(15, 4) NOT NULL,
    `net` DECIMAL(15, 2) NOT NULL,
    `tax` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `total` DECIMAL(15, 2) NOT NULL,

    INDEX `fin_debit_note_lines_debitNoteId_idx`(`debitNoteId`),
    INDEX `fin_debit_note_lines_billLineId_idx`(`billLineId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fin_attachments` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `entityType` VARCHAR(20) NOT NULL,
    `entityId` VARCHAR(36) NOT NULL,
    `fileName` VARCHAR(200) NOT NULL,
    `mimeType` VARCHAR(100) NOT NULL,
    `size` INTEGER NOT NULL,
    `data` LONGBLOB NOT NULL,
    `uploadedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `fin_attachments_companyId_entityType_entityId_idx`(`companyId`, `entityType`, `entityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `fin_expenses` ADD CONSTRAINT `fin_expenses_contactId_fkey` FOREIGN KEY (`contactId`) REFERENCES `fin_contacts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fin_debit_notes` ADD CONSTRAINT `fin_debit_notes_billId_fkey` FOREIGN KEY (`billId`) REFERENCES `fin_bills`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fin_debit_note_lines` ADD CONSTRAINT `fin_debit_note_lines_debitNoteId_fkey` FOREIGN KEY (`debitNoteId`) REFERENCES `fin_debit_notes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fin_debit_note_lines` ADD CONSTRAINT `fin_debit_note_lines_billLineId_fkey` FOREIGN KEY (`billLineId`) REFERENCES `fin_bill_lines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


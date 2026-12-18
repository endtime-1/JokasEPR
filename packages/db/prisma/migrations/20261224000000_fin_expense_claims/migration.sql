-- Staff expense claims (submit, approve, reimburse).
CREATE TABLE `fin_expense_claims` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `claimant` VARCHAR(160) NOT NULL,
    `description` VARCHAR(300) NOT NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
    `total` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `rejectedReason` VARCHAR(300) NULL,
    `submittedAt` DATETIME(3) NULL,
    `approvedById` VARCHAR(191) NULL,
    `approvedAt` DATETIME(3) NULL,
    `journalEntryId` VARCHAR(36) NULL,
    `paidAt` DATE NULL,
    `paidFromAccountId` VARCHAR(191) NULL,
    `payEntryId` VARCHAR(36) NULL,
    `paymentReference` VARCHAR(100) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_expense_claims_companyId_number_key`(`companyId`, `number`),
    INDEX `fin_expense_claims_companyId_status_idx`(`companyId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_expense_claim_lines` (
    `id` VARCHAR(191) NOT NULL,
    `claimId` VARCHAR(191) NOT NULL,
    `lineNo` INTEGER NOT NULL,
    `expenseDate` DATE NOT NULL,
    `description` VARCHAR(240) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `costCentreId` VARCHAR(36) NULL,

    INDEX `fin_expense_claim_lines_claimId_idx`(`claimId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `fin_expense_claim_lines` ADD CONSTRAINT `fin_expense_claim_lines_claimId_fkey` FOREIGN KEY (`claimId`) REFERENCES `fin_expense_claims`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

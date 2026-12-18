-- Loans taken by the business, and their repayments.
CREATE TABLE `fin_loans` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `lender` VARCHAR(160) NOT NULL,
    `description` VARCHAR(200) NOT NULL,
    `principal` DECIMAL(15, 2) NOT NULL,
    `annualRatePercent` DECIMAL(7, 4) NOT NULL,
    `startDate` DATE NOT NULL,
    `termMonths` INTEGER NOT NULL,
    `liabilityAccountId` VARCHAR(191) NOT NULL,
    `interestAccountId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'ACTIVE',
    `drawdownEntryId` VARCHAR(191) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_loans_companyId_status_idx`(`companyId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_loan_payments` (
    `id` VARCHAR(191) NOT NULL,
    `loanId` VARCHAR(191) NOT NULL,
    `paymentDate` DATE NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `interest` DECIMAL(15, 2) NOT NULL,
    `principal` DECIMAL(15, 2) NOT NULL,
    `interestCarried` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `paidFromAccountId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'POSTED',
    `journalEntryId` VARCHAR(191) NULL,
    `reference` VARCHAR(100) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `fin_loan_payments_loanId_paymentDate_idx`(`loanId`, `paymentDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `fin_loan_payments` ADD CONSTRAINT `fin_loan_payments_loanId_fkey` FOREIGN KEY (`loanId`) REFERENCES `fin_loans`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

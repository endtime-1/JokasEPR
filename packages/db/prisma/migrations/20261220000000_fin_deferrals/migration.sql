-- Prepayments (spread over months) and accruals (booked ahead, reversed next day).
CREATE TABLE `fin_deferrals` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(12) NOT NULL,
    `description` VARCHAR(200) NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `startDate` DATE NOT NULL,
    `months` INTEGER NOT NULL DEFAULT 1,
    `balanceAccountId` VARCHAR(191) NOT NULL,
    `expenseAccountId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'ACTIVE',
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_deferrals_companyId_status_idx`(`companyId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_deferral_runs` (
    `id` VARCHAR(191) NOT NULL,
    `deferralId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(7) NOT NULL,
    `kind` VARCHAR(10) NOT NULL,
    `entryDate` DATE NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `journalEntryId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `fin_deferral_runs_deferralId_period_kind_key`(`deferralId`, `period`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `fin_deferral_runs` ADD CONSTRAINT `fin_deferral_runs_deferralId_fkey` FOREIGN KEY (`deferralId`) REFERENCES `fin_deferrals`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

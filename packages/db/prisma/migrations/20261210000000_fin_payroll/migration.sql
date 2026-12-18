-- Finance payroll: dated tax and pension rates, monthly pay runs and their lines.
CREATE TABLE `fin_pay_rates` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `effectiveFrom` DATE NOT NULL,
    `bands` JSON NOT NULL,
    `employeePct` DECIMAL(6, 3) NOT NULL,
    `employerPct` DECIMAL(6, 3) NOT NULL,
    `base` VARCHAR(5) NOT NULL DEFAULT 'BASIC',
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `fin_pay_rates_companyId_effectiveFrom_key`(`companyId`, `effectiveFrom`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_pay_runs` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(7) NOT NULL,
    `periodKey` VARCHAR(7) NULL,
    `payDate` DATE NOT NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    `rateId` VARCHAR(191) NOT NULL,
    `approvals` INTEGER NOT NULL DEFAULT 0,
    `payments` INTEGER NOT NULL DEFAULT 0,
    `journalEntryId` VARCHAR(36) NULL,
    `paymentEntryId` VARCHAR(36) NULL,
    `paymentAccountId` VARCHAR(36) NULL,
    `payeEntryId` VARCHAR(36) NULL,
    `ssnitEntryId` VARCHAR(36) NULL,
    `createdById` VARCHAR(191) NULL,
    `approvedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_pay_runs_companyId_periodKey_key`(`companyId`, `periodKey`),
    INDEX `fin_pay_runs_companyId_period_idx`(`companyId`, `period`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_pay_lines` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `employeeId` VARCHAR(191) NOT NULL,
    `periodKey` VARCHAR(7) NULL,
    `employeeCode` VARCHAR(30) NOT NULL,
    `employeeName` VARCHAR(160) NOT NULL,
    `bankName` VARCHAR(120) NULL,
    `bankAccount` VARCHAR(40) NULL,
    `basic` DECIMAL(15, 2) NOT NULL,
    `allowances` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `overtime` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `deductions` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `gross` DECIMAL(15, 2) NOT NULL,
    `ssnitEmployee` DECIMAL(15, 2) NOT NULL,
    `ssnitEmployer` DECIMAL(15, 2) NOT NULL,
    `paye` DECIMAL(15, 2) NOT NULL,
    `net` DECIMAL(15, 2) NOT NULL,

    UNIQUE INDEX `fin_pay_lines_runId_employeeId_key`(`runId`, `employeeId`),
    UNIQUE INDEX `fin_pay_lines_employeeId_periodKey_key`(`employeeId`, `periodKey`),
    PRIMARY KEY (`id`),
    CONSTRAINT `fin_pay_lines_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `fin_pay_runs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

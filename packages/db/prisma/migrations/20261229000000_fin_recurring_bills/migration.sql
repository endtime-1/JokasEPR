-- Recurring bills: a template plus a schedule, and a marker on each bill the schedule makes (one bill per run date).
CREATE TABLE `fin_recurring_bills` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `frequency` ENUM('WEEKLY', 'MONTHLY') NOT NULL,
    `startDate` DATE NOT NULL,
    `nextRunDate` DATE NOT NULL,
    `endDate` DATE NULL,
    `termsDays` INTEGER NOT NULL DEFAULT 0,
    `autoPost` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `notes` VARCHAR(1000) NULL,
    `costCentreId` VARCHAR(36) NULL,
    `lines` JSON NOT NULL,
    `lastRunAt` DATETIME(3) NULL,
    `runCount` INTEGER NOT NULL DEFAULT 0,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fin_recurring_bills_companyId_active_nextRunDate_idx`(`companyId`, `active`, `nextRunDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `fin_bills` ADD COLUMN `recurringId` VARCHAR(36) NULL;
ALTER TABLE `fin_bills` ADD COLUMN `recurringRunDate` DATE NULL;
CREATE UNIQUE INDEX `fin_bills_recurringId_recurringRunDate_key` ON `fin_bills`(`recurringId`, `recurringRunDate`);

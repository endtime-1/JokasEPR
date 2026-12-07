-- Money events from other modules, waiting for the accountant. Nothing here is in the books until accepted.
CREATE TABLE `fin_inbox_items` (
    `id` VARCHAR(191) NOT NULL,
    `ownerCompanyId` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `source` VARCHAR(30) NOT NULL,
    `sourceId` VARCHAR(191) NOT NULL,
    `sourceRef` VARCHAR(80) NOT NULL,
    `eventDate` DATE NOT NULL,
    `partyName` VARCHAR(160) NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `method` VARCHAR(20) NULL,
    `detail` VARCHAR(300) NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    `sourceGone` BOOLEAN NOT NULL DEFAULT false,
    `resultType` VARCHAR(20) NULL,
    `resultId` VARCHAR(36) NULL,
    `note` VARCHAR(300) NULL,
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `fin_inbox_items_ownerCompanyId_source_sourceId_key`(`ownerCompanyId`, `source`, `sourceId`),
    INDEX `fin_inbox_items_companyId_status_eventDate_idx`(`companyId`, `status`, `eventDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

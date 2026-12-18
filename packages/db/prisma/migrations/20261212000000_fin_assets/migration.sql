-- Fixed asset register and the depreciation charged on each asset, one row per asset per month.
CREATE TABLE `fin_assets` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(160) NOT NULL,
    `accountId` VARCHAR(36) NOT NULL,
    `purchaseDate` DATE NOT NULL,
    `cost` DECIMAL(15, 2) NOT NULL,
    `salvage` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `lifeMonths` INTEGER NOT NULL,
    `openingDepreciation` DECIMAL(15, 2) NOT NULL DEFAULT 0,
    `startPeriod` VARCHAR(7) NOT NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'ACTIVE',
    `acquisitionEntryId` VARCHAR(36) NULL,
    `disposalDate` DATE NULL,
    `disposalProceeds` DECIMAL(15, 2) NULL,
    `disposalEntryId` VARCHAR(36) NULL,
    `disposals` INTEGER NOT NULL DEFAULT 0,
    `notes` VARCHAR(500) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_assets_companyId_code_key`(`companyId`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_asset_depreciations` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(7) NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `journalEntryId` VARCHAR(36) NOT NULL,

    UNIQUE INDEX `fin_asset_depreciations_assetId_period_key`(`assetId`, `period`),
    INDEX `fin_asset_depreciations_companyId_period_idx`(`companyId`, `period`),
    PRIMARY KEY (`id`),
    CONSTRAINT `fin_asset_depreciations_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `fin_assets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

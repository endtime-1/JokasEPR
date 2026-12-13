-- Follow-up notes on customers who owe money (calls, messages, promises to pay).
CREATE TABLE `fin_collection_notes` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(10) NOT NULL,
    `note` VARCHAR(500) NOT NULL,
    `promiseDate` DATE NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `fin_collection_notes_companyId_contactId_createdAt_idx`(`companyId`, `contactId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

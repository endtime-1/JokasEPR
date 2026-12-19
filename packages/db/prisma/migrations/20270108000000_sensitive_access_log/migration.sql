-- Who looked at staff and payroll records, and when (separate from AuditLog, which records changes).
CREATE TABLE `SensitiveAccessLog` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `area` VARCHAR(20) NOT NULL,
    `action` VARCHAR(10) NOT NULL,
    `entityType` VARCHAR(40) NOT NULL,
    `entityId` VARCHAR(60) NULL,
    `summary` VARCHAR(300) NOT NULL,
    `ipAddress` VARCHAR(64) NULL,
    `userAgent` VARCHAR(300) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SensitiveAccessLog_companyId_createdAt_idx`(`companyId`, `createdAt`),
    INDEX `SensitiveAccessLog_companyId_userId_createdAt_idx`(`companyId`, `userId`, `createdAt`),
    INDEX `SensitiveAccessLog_companyId_area_createdAt_idx`(`companyId`, `area`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


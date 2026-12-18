-- Each company can connect its own online payment (Paystack) account. The secret key is stored encrypted.
CREATE TABLE `fin_provider_settings` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(20) NOT NULL DEFAULT 'paystack',
    `secretKeyEnc` TEXT NOT NULL,
    `keyLast4` VARCHAR(4) NOT NULL,
    `webhookToken` VARCHAR(64) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_provider_settings_companyId_key`(`companyId`),
    UNIQUE INDEX `fin_provider_settings_webhookToken_key`(`webhookToken`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Multi-currency: currencies, exchange rates, and the rate each foreign-currency document was booked at.
-- Existing documents keep rate 1 and base total 0 (all of them are in the base currency).

CREATE TABLE `fin_currencies` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(3) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `symbol` VARCHAR(8) NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_currencies_companyId_code_key`(`companyId`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fin_exchange_rates` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `rateDate` DATE NOT NULL,
    `rate` DECIMAL(18, 8) NOT NULL,
    `source` VARCHAR(40) NOT NULL DEFAULT 'MANUAL',
    `note` VARCHAR(200) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `fin_exchange_rates_companyId_currency_rateDate_idx`(`companyId`, `currency`, `rateDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `fin_invoices` ADD COLUMN `exchangeRate` DECIMAL(18, 8) NOT NULL DEFAULT 1, ADD COLUMN `baseTotal` DECIMAL(15, 2) NOT NULL DEFAULT 0;
ALTER TABLE `fin_bills` ADD COLUMN `exchangeRate` DECIMAL(18, 8) NOT NULL DEFAULT 1, ADD COLUMN `baseTotal` DECIMAL(15, 2) NOT NULL DEFAULT 0;
ALTER TABLE `fin_receipts` ADD COLUMN `currency` VARCHAR(3) NOT NULL DEFAULT 'GHS', ADD COLUMN `exchangeRate` DECIMAL(18, 8) NOT NULL DEFAULT 1, ADD COLUMN `baseAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0, ADD COLUMN `fxGainLoss` DECIMAL(15, 2) NOT NULL DEFAULT 0;
ALTER TABLE `fin_receipt_allocations` ADD COLUMN `baseAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0;
ALTER TABLE `fin_supplier_payments` ADD COLUMN `currency` VARCHAR(3) NOT NULL DEFAULT 'GHS', ADD COLUMN `exchangeRate` DECIMAL(18, 8) NOT NULL DEFAULT 1, ADD COLUMN `baseAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0, ADD COLUMN `fxGainLoss` DECIMAL(15, 2) NOT NULL DEFAULT 0;
ALTER TABLE `fin_bill_allocations` ADD COLUMN `baseAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0;

-- Rates are history: added, never changed or removed (a correction is a newer row for the same day: the latest wins).
CREATE TRIGGER `fin_exchange_rates_bu` BEFORE UPDATE ON `fin_exchange_rates` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: an exchange rate cannot be edited (add a newer rate)';
END;

CREATE TRIGGER `fin_exchange_rates_bd` BEFORE DELETE ON `fin_exchange_rates` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: an exchange rate cannot be deleted (add a newer rate)';
END;

-- Once an invoice or bill has left draft, the rate it was booked at is frozen. (Separate triggers: the earlier invoice and bill rules are untouched.)
CREATE TRIGGER `fin_invoices_bu_fx` BEFORE UPDATE ON `fin_invoices` FOR EACH ROW
BEGIN
  IF OLD.status <> 'DRAFT' AND NOT (NEW.exchangeRate <=> OLD.exchangeRate AND NEW.baseTotal <=> OLD.baseTotal) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: the exchange rate of an issued invoice cannot be changed';
  END IF;
END;

CREATE TRIGGER `fin_bills_bu_fx` BEFORE UPDATE ON `fin_bills` FOR EACH ROW
BEGIN
  IF OLD.status <> 'DRAFT' AND NOT (NEW.exchangeRate <=> OLD.exchangeRate AND NEW.baseTotal <=> OLD.baseTotal) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: the exchange rate of a posted bill cannot be changed';
  END IF;
END;

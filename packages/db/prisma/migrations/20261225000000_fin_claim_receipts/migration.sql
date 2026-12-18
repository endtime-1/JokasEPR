-- Company choice: staff claims must carry a receipt before they can be submitted.
ALTER TABLE `fin_purchase_settings` ADD COLUMN `claimsRequireReceipt` BOOLEAN NOT NULL DEFAULT false;

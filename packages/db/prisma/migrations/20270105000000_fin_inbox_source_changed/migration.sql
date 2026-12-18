-- The approval inbox notices when a record is changed where it was first entered, after Finance has seen it or booked it.
ALTER TABLE `fin_inbox_items` ADD COLUMN `sourceChanged` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `fin_inbox_items` ADD COLUMN `sourceChangeNote` VARCHAR(300) NULL;

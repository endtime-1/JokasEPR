-- Customer portal link: off by default, revocable by changing the version.
ALTER TABLE `fin_contacts` ADD COLUMN `portalEnabled` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `fin_contacts` ADD COLUMN `portalVersion` INTEGER NOT NULL DEFAULT 1;

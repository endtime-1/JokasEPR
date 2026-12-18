-- Back to short columns. Any title or body longer than 191 characters is cut short by this, so only use it if you must.
ALTER TABLE `Notification`
  MODIFY COLUMN `title` VARCHAR(191) NOT NULL,
  MODIFY COLUMN `body` VARCHAR(191) NOT NULL;

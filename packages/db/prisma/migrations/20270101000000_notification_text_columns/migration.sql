-- A notification can list several items (for example up to 10 expiring documents, one per line), which is far more than
-- the 191 characters a plain string column holds. On 2026-12-14 the daily "document renewal due" reminder failed with
-- "value too long for the column's type. Column: body". This is safe to run on a table that already has TEXT columns.
ALTER TABLE `Notification`
  MODIFY COLUMN `title` TEXT NOT NULL,
  MODIFY COLUMN `body` TEXT NOT NULL;

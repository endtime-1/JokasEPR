-- The access log is append-only: a line can be added, never edited or removed (same protection as the audit logs).
-- Kept in its own migration: creating triggers needs the TRIGGER privilege. Undo: down.sql.

CREATE TRIGGER `SensitiveAccessLog_bu` BEFORE UPDATE ON `SensitiveAccessLog` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit: the access log is append-only';
END;

CREATE TRIGGER `SensitiveAccessLog_bd` BEFORE DELETE ON `SensitiveAccessLog` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit: the access log is append-only';
END;

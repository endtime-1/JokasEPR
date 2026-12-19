-- The main audit log becomes append-only at the database level, like the finance audit log: a line can be added, never edited or removed.
-- Until now only the application kept its hands off it, so anyone with database access could alter the history.
-- Foreign-key clean-ups (a branch or user row removed) are not affected: MariaDB does not run triggers for them.
-- Kept in its own migration: creating triggers needs the TRIGGER privilege. Undo: down.sql.

CREATE TRIGGER `AuditLog_bu` BEFORE UPDATE ON `AuditLog` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit: the audit log is append-only';
END;

CREATE TRIGGER `AuditLog_bd` BEFORE DELETE ON `AuditLog` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit: the audit log is append-only';
END;

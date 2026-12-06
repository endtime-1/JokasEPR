-- Undo purchases slice 2 (only safe while no expense or debit note has been posted; those are in the ledger).
DROP TABLE IF EXISTS `fin_attachments`;
DROP TABLE IF EXISTS `fin_debit_note_lines`;
DROP TABLE IF EXISTS `fin_debit_notes`;
DROP TABLE IF EXISTS `fin_expenses`;
DROP TABLE IF EXISTS `fin_purchase_settings`;

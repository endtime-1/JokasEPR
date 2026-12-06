-- Finance v2 purchases, slice 2: the database itself keeps posted expenses and debit notes unchangeable.
--  * An expense that is waiting for approval (PENDING) or was REJECTED can be deleted; a POSTED or VOID one never can.
--    PENDING may become POSTED (it then needs a ledger entry and an approver) or REJECTED. POSTED may only become VOID.
--    Everything printed on an expense is frozen once it is POSTED.
--  * A debit note can only go POSTED -> VOID; its lines can never change.
-- Own migration: creating triggers needs the TRIGGER privilege. The app enforces all of this in code too. Undo: down.sql.

CREATE TRIGGER `fin_expenses_bd` BEFORE DELETE ON `fin_expenses` FOR EACH ROW
BEGIN
  IF OLD.status IN ('POSTED', 'VOID') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted expense cannot be deleted (void it instead)';
  END IF;
END;

CREATE TRIGGER `fin_expenses_bu` BEFORE UPDATE ON `fin_expenses` FOR EACH ROW
BEGIN
  IF OLD.status = 'VOID' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a void expense cannot be changed';
  ELSEIF OLD.status = 'REJECTED' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a rejected expense cannot be changed (enter a new one)';
  ELSEIF OLD.status = 'PENDING' THEN
    IF NEW.status = 'VOID' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: an expense that was never posted is rejected or deleted, not voided';
    ELSEIF NEW.status = 'POSTED' AND (NEW.journalEntryId IS NULL OR NEW.approvedAt IS NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted expense needs a ledger entry and an approval time';
    END IF;
    IF NOT (NEW.companyId <=> OLD.companyId AND NEW.number <=> OLD.number AND NEW.amount <=> OLD.amount AND NEW.total <=> OLD.total
            AND NEW.taxAmount <=> OLD.taxAmount AND NEW.accountId <=> OLD.accountId AND NEW.paidFromAccountId <=> OLD.paidFromAccountId
            AND NEW.expenseDate <=> OLD.expenseDate AND NEW.createdById <=> OLD.createdById) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: the amounts and accounts of an expense cannot be edited (reject it and enter a new one)';
    END IF;
  ELSE
    -- OLD.status = 'POSTED'
    IF NEW.status NOT IN ('POSTED', 'VOID') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted expense can only be voided';
    END IF;
    IF NOT (NEW.companyId <=> OLD.companyId AND NEW.number <=> OLD.number AND NEW.contactId <=> OLD.contactId AND NEW.payeeName <=> OLD.payeeName
            AND NEW.expenseDate <=> OLD.expenseDate AND NEW.accountId <=> OLD.accountId AND NEW.description <=> OLD.description
            AND NEW.amount <=> OLD.amount AND NEW.taxCodeId <=> OLD.taxCodeId AND NEW.taxRatePercent <=> OLD.taxRatePercent
            AND NEW.taxRecoverable <=> OLD.taxRecoverable AND NEW.taxAmount <=> OLD.taxAmount AND NEW.total <=> OLD.total
            AND NEW.paidFromAccountId <=> OLD.paidFromAccountId AND NEW.method <=> OLD.method AND NEW.reference <=> OLD.reference
            AND NEW.notes <=> OLD.notes AND NEW.approvedById <=> OLD.approvedById AND NEW.approvedAt <=> OLD.approvedAt
            AND NEW.journalEntryId <=> OLD.journalEntryId AND NEW.createdById <=> OLD.createdById) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted expense cannot be edited (void it instead)';
    END IF;
  END IF;
END;

CREATE TRIGGER `fin_debit_notes_bd` BEFORE DELETE ON `fin_debit_notes` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a debit note cannot be deleted (void it instead)';
END;

CREATE TRIGGER `fin_debit_notes_bu` BEFORE UPDATE ON `fin_debit_notes` FOR EACH ROW
BEGIN
  IF OLD.status <> 'POSTED' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a void debit note cannot be changed';
  END IF;
  IF NOT (NEW.companyId <=> OLD.companyId AND NEW.number <=> OLD.number AND NEW.billId <=> OLD.billId AND NEW.contactId <=> OLD.contactId
          AND NEW.debitDate <=> OLD.debitDate AND NEW.reason <=> OLD.reason AND NEW.taxTotal <=> OLD.taxTotal AND NEW.total <=> OLD.total
          AND NEW.journalEntryId <=> OLD.journalEntryId AND NEW.createdById <=> OLD.createdById) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a debit note cannot be edited (void it instead)';
  END IF;
END;

CREATE TRIGGER `fin_debit_note_lines_bu` BEFORE UPDATE ON `fin_debit_note_lines` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: debit note lines cannot be changed';
END;

CREATE TRIGGER `fin_debit_note_lines_bd` BEFORE DELETE ON `fin_debit_note_lines` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: debit note lines cannot be deleted';
END;

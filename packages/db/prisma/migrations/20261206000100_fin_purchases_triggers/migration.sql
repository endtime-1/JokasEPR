-- Finance v2 purchases: the database itself keeps posted bills and supplier payments unchangeable.
--  * A bill is editable only while DRAFT. Once POSTED only its payment counters and status (to VOID) can change, the balance must
--    always equal total - paid - debited and never go negative, and it can be voided only when nothing has been paid or debited.
--  * A supplier payment can only go POSTED -> VOID; its allocations can never change.
-- Own migration: creating triggers needs the TRIGGER privilege. The app enforces all of this in code too. Undo: down.sql.

CREATE TRIGGER `fin_bill_lines_bi` BEFORE INSERT ON `fin_bill_lines` FOR EACH ROW
BEGIN
  DECLARE s VARCHAR(10);
  SELECT `status` INTO s FROM `fin_bills` WHERE `id` = NEW.billId;
  IF s IS NULL OR s <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: lines can only be added to a draft bill';
  END IF;
END;

CREATE TRIGGER `fin_bill_lines_bu` BEFORE UPDATE ON `fin_bill_lines` FOR EACH ROW
BEGIN
  DECLARE s VARCHAR(10);
  SELECT `status` INTO s FROM `fin_bills` WHERE `id` = OLD.billId;
  IF s <> 'DRAFT' OR NEW.billId <> OLD.billId THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: the lines of a posted bill cannot be edited (void it or raise a debit note)';
  END IF;
END;

CREATE TRIGGER `fin_bill_lines_bd` BEFORE DELETE ON `fin_bill_lines` FOR EACH ROW
BEGIN
  DECLARE s VARCHAR(10);
  SELECT `status` INTO s FROM `fin_bills` WHERE `id` = OLD.billId;
  IF s <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: the lines of a posted bill cannot be deleted (void it or raise a debit note)';
  END IF;
END;

CREATE TRIGGER `fin_bills_bd` BEFORE DELETE ON `fin_bills` FOR EACH ROW
BEGIN
  IF OLD.status <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted bill cannot be deleted (void it instead)';
  END IF;
END;

CREATE TRIGGER `fin_bills_bu` BEFORE UPDATE ON `fin_bills` FOR EACH ROW
BEGIN
  IF OLD.status = 'VOID' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a void bill cannot be changed';
  ELSEIF OLD.status = 'DRAFT' THEN
    IF NEW.status = 'VOID' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a draft bill is deleted, not voided';
    ELSEIF NEW.status = 'POSTED' THEN
      IF NEW.number IS NULL OR NEW.journalEntryId IS NULL OR NEW.total <= 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a bill needs a number, a ledger entry and a total above zero to be posted';
      END IF;
      IF NEW.balanceDue <> NEW.total - NEW.paidAmount - NEW.debitedAmount THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: bill balance does not match total, paid and debited';
      END IF;
    END IF;
  ELSE
    -- OLD.status = 'POSTED': everything printed on the bill is frozen.
    IF NOT (NEW.companyId <=> OLD.companyId AND NEW.number <=> OLD.number AND NEW.supplierRef <=> OLD.supplierRef AND NEW.contactId <=> OLD.contactId
            AND NEW.billDate <=> OLD.billDate AND NEW.dueDate <=> OLD.dueDate AND NEW.currency <=> OLD.currency
            AND NEW.subtotal <=> OLD.subtotal AND NEW.discountTotal <=> OLD.discountTotal AND NEW.taxTotal <=> OLD.taxTotal
            AND NEW.total <=> OLD.total AND NEW.notes <=> OLD.notes AND NEW.postedAt <=> OLD.postedAt
            AND NEW.journalEntryId <=> OLD.journalEntryId AND NEW.externalRef <=> OLD.externalRef AND NEW.createdById <=> OLD.createdById) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted bill cannot be edited (void it or raise a debit note)';
    END IF;
    IF NEW.status = 'POSTED' THEN
      IF NEW.balanceDue <> NEW.total - NEW.paidAmount - NEW.debitedAmount OR NEW.balanceDue < 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: bill balance does not match total, paid and debited (or would go negative)';
      END IF;
    ELSEIF NEW.status = 'VOID' THEN
      IF OLD.paidAmount <> 0 OR OLD.debitedAmount <> 0 OR NEW.paidAmount <> 0 OR NEW.debitedAmount <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a bill with payments or debit notes cannot be voided';
      END IF;
    ELSE
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted bill cannot go back to draft';
    END IF;
  END IF;
END;

CREATE TRIGGER `fin_supplier_payments_bd` BEFORE DELETE ON `fin_supplier_payments` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a supplier payment cannot be deleted (void it instead)';
END;

CREATE TRIGGER `fin_supplier_payments_bu` BEFORE UPDATE ON `fin_supplier_payments` FOR EACH ROW
BEGIN
  IF OLD.status <> 'POSTED' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a void supplier payment cannot be changed';
  END IF;
  IF NOT (NEW.companyId <=> OLD.companyId AND NEW.number <=> OLD.number AND NEW.contactId <=> OLD.contactId AND NEW.paymentDate <=> OLD.paymentDate
          AND NEW.amount <=> OLD.amount AND NEW.method <=> OLD.method AND NEW.paidFromAccountId <=> OLD.paidFromAccountId
          AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes AND NEW.journalEntryId <=> OLD.journalEntryId) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: a posted supplier payment cannot be edited (void it instead)';
  END IF;
END;

CREATE TRIGGER `fin_bill_allocations_bu` BEFORE UPDATE ON `fin_bill_allocations` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: payment allocations cannot be changed';
END;

CREATE TRIGGER `fin_bill_allocations_bd` BEFORE DELETE ON `fin_bill_allocations` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fin: payment allocations cannot be deleted';
END;

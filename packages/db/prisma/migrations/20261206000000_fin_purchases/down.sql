-- Undo the purchases tables (only safe while no bill has been posted; posted bills are in the ledger).
DROP TABLE IF EXISTS `fin_bill_allocations`;
DROP TABLE IF EXISTS `fin_supplier_payments`;
DROP TABLE IF EXISTS `fin_bill_lines`;
DROP TABLE IF EXISTS `fin_bills`;

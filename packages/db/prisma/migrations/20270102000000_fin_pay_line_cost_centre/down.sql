-- Takes the cost centre off payroll lines. The tags are lost; the journal entries already posted keep theirs.
ALTER TABLE `fin_pay_lines` DROP COLUMN `costCentreId`;

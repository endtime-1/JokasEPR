-- Takes the cost centre off tills. The tags are lost; journal entries already posted keep theirs.
ALTER TABLE `fin_pos_registers` DROP COLUMN `costCentreId`;

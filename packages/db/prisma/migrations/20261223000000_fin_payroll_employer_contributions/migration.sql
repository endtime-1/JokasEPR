-- Employer contributions beyond SSNIT (named rules set in the payroll rates), kept per pay line.
ALTER TABLE `fin_pay_lines` ADD COLUMN `employerOther` DECIMAL(15, 2) NOT NULL DEFAULT 0;
ALTER TABLE `fin_pay_lines` ADD COLUMN `employerDetail` JSON NULL;

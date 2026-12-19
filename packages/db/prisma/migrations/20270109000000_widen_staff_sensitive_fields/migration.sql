-- Staff national ID, bank account, SSNIT and TIN (and the bank account copied onto pay-run lines) are stored encrypted, which makes them longer.
-- Widening only: no existing value changes. Not reversible once values are encrypted (narrowing would cut them off).
ALTER TABLE `Employee` MODIFY `nationalId` VARCHAR(191) NULL,
    MODIFY `bankAccount` VARCHAR(191) NULL,
    MODIFY `ssnitNumber` VARCHAR(191) NULL,
    MODIFY `tinNumber` VARCHAR(191) NULL;
ALTER TABLE `fin_pay_lines` MODIFY `bankAccount` VARCHAR(191) NULL;

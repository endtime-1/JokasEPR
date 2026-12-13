import { IsDateString, IsDefined, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from "class-validator";

export class CreateLoanDto {
  @IsString() @MinLength(2) @MaxLength(160) lender!: string;
  @IsString() @MinLength(2) @MaxLength(200) description!: string;
  @IsDefined() principal!: string | number;
  /** Annual interest as a percentage, for example 24. */
  @IsDefined() annualRatePercent!: string | number;
  /** The day the money was received. */
  @IsDateString() startDate!: string;
  @IsInt() @Min(1) @Max(600) termMonths!: number;
  /** The bank, cash or mobile money account the loan was paid into. */
  @IsUUID() receivedIntoAccountId!: string;
  /** The loan (liability) account. */
  @IsUUID() liabilityAccountId!: string;
  /** Where interest is charged (an expense account). */
  @IsUUID() interestAccountId!: string;
}

export class LoanPaymentDto {
  @IsDateString() paymentDate!: string;
  /** The whole amount paid to the lender, interest and principal together. */
  @IsDefined() amount!: string | number;
  @IsUUID() paidFromAccountId!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
}

export class VoidLoanPaymentDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

import { IsDateString, IsDefined, IsInt, IsString, IsUUID, Max, MaxLength, Min, MinLength } from "class-validator";

export class CreatePrepaymentDto {
  @IsString() @MinLength(2) @MaxLength(200) description!: string;
  @IsDefined() amount!: string | number;
  /** The month of this date is the first month released. */
  @IsDateString() startDate!: string;
  @IsInt() @Min(1) @Max(120) months!: number;
  /** The prepaid (asset) account the money sits in until it is released. */
  @IsUUID() balanceAccountId!: string;
  @IsUUID() expenseAccountId!: string;
}

export class CreateAccrualDto {
  @IsString() @MinLength(2) @MaxLength(200) description!: string;
  @IsDefined() amount!: string | number;
  /** The closing day the cost belongs to. */
  @IsDateString() asAt!: string;
  /** The accrued (liability) account. */
  @IsUUID() liabilityAccountId!: string;
  @IsUUID() expenseAccountId!: string;
}

export class RunDeferralsDto {
  @IsDateString() through!: string;
}

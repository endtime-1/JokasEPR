import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsDefined, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";

export class PayBandDto {
  /** Cedis of yearly pay in this band; null for "everything above". */
  @IsOptional() @IsNumber() width!: number | null;
  @IsNumber() rate!: number;
}

export class PayOvertimeRuleDto {
  @IsNumber() qualifyingAnnualBasicMax!: number;
  @IsNumber() withinPct!: number;
  @IsNumber() withinCapPctOfMonthlyBasic!: number;
  @IsNumber() abovePct!: number;
}

export class PayExtraDto {
  @IsOptional() @IsNumber() bonusRatePercent?: number;
  @IsOptional() @IsNumber() bonusCapPctOfAnnualBasic?: number;
  @IsOptional() @IsNumber() pensionDeductibleMaxPctOfBasic?: number;
  @IsOptional() @ValidateNested() @Type(() => PayOvertimeRuleDto) overtime?: PayOvertimeRuleDto;
}

export class PayRatesDto {
  @IsDateString() effectiveFrom!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PayBandDto) bands!: PayBandDto[];
  @IsNumber() employeePct!: number;
  @IsNumber() employerPct!: number;
  @IsIn(["BASIC", "GROSS"]) base!: "BASIC" | "GROSS";
  @IsOptional() @ValidateNested() @Type(() => PayExtraDto) extra?: PayExtraDto;
}

export class PayRunDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) period!: string;
  @IsDateString() payDate!: string;
}

export class PayLineDto {
  @IsOptional() @IsString() @MaxLength(20) basic?: string;
  @IsOptional() @IsString() @MaxLength(20) allowances?: string;
  @IsOptional() @IsString() @MaxLength(20) overtime?: string;
  @IsOptional() @IsString() @MaxLength(20) deductions?: string;
  @IsOptional() @IsString() @MaxLength(20) bonus?: string;
  @IsOptional() @IsString() @MaxLength(20) nonTaxable?: string;
  @IsOptional() @IsString() @MaxLength(20) pension?: string;
  /** The cost centre this person's pay is charged to. null takes it off; leaving it out changes nothing. */
  @IsOptional() @IsString() @MaxLength(36) costCentreId?: string | null;
}

export class PayRunPayDto {
  @IsUUID() paymentAccountId!: string;
  @IsDateString() date!: string;
}

export class PayRemitDto extends PayRunPayDto {
  @IsIn(["PAYE", "SSNIT"]) kind!: "PAYE" | "SSNIT";
}

export class PayVoidDto {
  @IsDefined() @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

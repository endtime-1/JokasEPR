import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsDefined, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from "class-validator";

export class ClaimLineDto {
  @IsDateString() expenseDate!: string;
  @IsString() @MinLength(2) @MaxLength(240) description!: string;
  /** What it was spent on (an expense account). */
  @IsUUID() accountId!: string;
  @IsDefined() amount!: string | number;
  @IsOptional() @IsUUID() costCentreId?: string | null;
}

export class CreateClaimDto {
  /** Who spent the money. Blank = the person entering the claim. */
  @IsOptional() @IsString() @MaxLength(160) claimant?: string;
  @IsString() @MinLength(2) @MaxLength(300) description!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ClaimLineDto) lines!: ClaimLineDto[];
}

export class UpdateClaimDto {
  @IsOptional() @IsString() @MaxLength(160) claimant?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(300) description?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ClaimLineDto) lines?: ClaimLineDto[];
}

export class ClaimRulesDto {
  @IsBoolean() requireReceipt!: boolean;
}

export class RejectClaimDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

export class PayClaimDto {
  @IsDateString() paidOn!: string;
  @IsUUID() paidFromAccountId!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
}

import { IsDateString, IsDefined, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from "class-validator";

export class AssetDto {
  @IsString() @MinLength(2) @MaxLength(160) name!: string;
  @IsUUID() accountId!: string;
  @IsDateString() purchaseDate!: string;
  @IsDefined() cost!: string | number;
  @IsOptional() salvage?: string | number;
  @IsInt() @Min(1) @Max(1200) lifeMonths!: number;
  @IsIn(["PAID", "RECORDED"]) acquisition!: "PAID" | "RECORDED";
  @IsOptional() @IsUUID() paymentAccountId?: string;
  @IsOptional() openingDepreciation?: string | number;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) startPeriod?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class DepreciationDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) period!: string;
}

export class DisposeDto {
  @IsDateString() date!: string;
  @IsDefined() proceeds!: string | number;
  @IsOptional() @IsUUID() paymentAccountId?: string;
}

export class ReasonDto {
  @IsDefined() @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

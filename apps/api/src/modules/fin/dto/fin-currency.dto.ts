import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsDefined, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";

export class CreateCurrencyDto {
  @IsString() @Matches(/^[A-Za-z]{3}$/, { message: "code: three letters, for example USD" }) code!: string;
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(8) symbol?: string;
}

export class UpdateCurrencyDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(8) symbol?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class AddRateDto {
  @IsString() @Matches(/^[A-Za-z]{3}$/) currency!: string;
  @IsDateString() rateDate!: string;
  /** How much of the base currency one unit of this currency is worth. */
  @IsDefined() rate!: string | number;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

export class RateRowDto {
  @IsString() @Matches(/^[A-Za-z]{3}$/) currency!: string;
  @IsDateString() rateDate!: string;
  @IsDefined() rate!: string | number;
}

export class BulkRatesDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => RateRowDto) rows!: RateRowDto[];
}

export class RevalueDto {
  @IsDateString() asAt!: string;
  /** Closing rates to use instead of the saved ones, by currency code. */
  @IsOptional() rates?: Record<string, string | number>;
}

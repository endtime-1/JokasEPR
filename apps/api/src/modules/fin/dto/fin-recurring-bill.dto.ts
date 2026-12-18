import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";
import { BillLineDto } from "./fin-purchases.dto";

export class RecurringBillDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsUUID() contactId!: string;
  @IsEnum(["WEEKLY", "MONTHLY"]) frequency!: "WEEKLY" | "MONTHLY";
  @IsDateString() startDate!: string;
  @IsOptional() @IsDateString() endDate?: string | null;
  /** Days from the bill date to the due date. Blank = the supplier's payment terms. */
  @IsOptional() @IsInt() @Min(0) @Max(365) termsDays?: number;
  /** Post each bill as soon as it is made. Off = leave it as a draft for someone to check. */
  @IsOptional() @IsBoolean() autoPost?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
  @IsOptional() @IsUUID() costCentreId?: string | null;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => BillLineDto) lines!: BillLineDto[];
}

export class RecurringBillStateDto {
  @IsBoolean() active!: boolean;
}

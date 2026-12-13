import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from "class-validator";

export class ContactBankDto {
  @IsOptional() @IsString() @MaxLength(100) bankName?: string | null;
  @IsOptional() @IsString() @MaxLength(40) accountNumber?: string | null;
  @IsOptional() @IsString() @MaxLength(120) accountName?: string | null;
  /** Mobile money number, for suppliers paid by phone. */
  @IsOptional() @IsString() @MaxLength(20) momoNumber?: string | null;
}

export class RunSupplierDto {
  @IsUUID() contactId!: string;
  /** The bills to clear in full for this supplier. */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsUUID("all", { each: true }) billIds!: string[];
}

export class PaymentRunDto {
  @IsDateString() paymentDate!: string;
  @IsEnum(["CASH", "BANK_TRANSFER", "MOBILE_MONEY", "CHEQUE", "CARD"]) method!: "CASH" | "BANK_TRANSFER" | "MOBILE_MONEY" | "CHEQUE" | "CARD";
  /** The cash, bank or mobile money account every payment in the run leaves from. */
  @IsUUID() paidFromAccountId!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string | null;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RunSupplierDto) suppliers!: RunSupplierDto[];
}

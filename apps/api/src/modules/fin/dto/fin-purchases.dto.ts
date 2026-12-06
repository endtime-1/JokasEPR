import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsDefined, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";

const PAY_METHODS = ["CASH", "BANK_TRANSFER", "MOBILE_MONEY", "CHEQUE", "CARD"] as const;

/** One line on a supplier bill. Amounts are decimal strings or numbers. */
export class BillLineDto {
  @IsString() @MinLength(1) @MaxLength(300) description!: string;
  @IsDefined() quantity!: string | number;
  @IsDefined() unitCost!: string | number;
  @IsOptional() discountPercent?: string | number | null;
  @IsOptional() @IsUUID() taxCodeId?: string | null;
  /** Expense (or asset) account for a line with no stock item. Blank = the Purchases account. */
  @IsOptional() @IsUUID() accountId?: string | null;
  /** A stock item: the goods are added to stock at this cost when the bill is posted. */
  @IsOptional() @IsUUID() itemId?: string | null;
}

export class CreateBillDto {
  @IsUUID() contactId!: string;
  @IsDateString() billDate!: string;
  /** Blank = bill date plus the supplier's payment terms. */
  @IsOptional() @IsDateString() dueDate?: string;
  /** The supplier's own invoice number. */
  @IsOptional() @IsString() @MaxLength(80) supplierRef?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BillLineDto) lines!: BillLineDto[];
}

export class UpdateBillDto {
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsDateString() billDate?: string;
  @IsOptional() @IsDateString() dueDate?: string;
  @IsOptional() @IsString() @MaxLength(80) supplierRef?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BillLineDto) lines?: BillLineDto[];
}

export class BillQueryDto {
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsString() @MaxLength(80) search?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) take?: number;
}

export class VoidDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

export class BillAllocationDto {
  @IsUUID() billId!: string;
  @IsDefined() amount!: string | number;
}

export class PayBillsDto {
  @IsUUID() contactId!: string;
  @IsDateString() paymentDate!: string;
  @IsEnum(PAY_METHODS) method!: (typeof PAY_METHODS)[number];
  /** The cash, bank or mobile money account the money leaves from. */
  @IsUUID() paidFromAccountId!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => BillAllocationDto) allocations!: BillAllocationDto[];
}

import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsDefined, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from "class-validator";

/** One cash, bank or mobile money account and the balance it held on the go-live date. A negative figure is an overdraft. */
export class OpeningCashRowDto {
  @IsUUID() paymentAccountId!: string;
  @IsDefined() amount!: string | number;
}

export class OpeningCashDto {
  /** The balance date: the last day BEFORE the new books start (for a 1 Jan start, 31 Dec). */
  @IsDateString() asAt!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OpeningCashRowDto) rows!: OpeningCashRowDto[];
}

/** What one customer owed on the balance date. */
export class OpeningCustomerRowDto {
  @IsUUID() contactId!: string;
  @IsDefined() amount!: string | number;
  /** Blank = due on the balance date (already due). */
  @IsOptional() @IsDateString() dueDate?: string;
  /** A note shown on the opening invoice, such as the old invoice numbers. */
  @IsOptional() @IsString() @MaxLength(300) reference?: string;
  /** Book this as one customer invoice with its own number (the old invoice number), so a customer can have several. Blank = one balance for the customer. */
  @IsOptional() @IsString() @MaxLength(40) invoiceRef?: string;
}

export class OpeningCustomersDto {
  @IsDateString() asAt!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => OpeningCustomerRowDto) rows!: OpeningCustomerRowDto[];
}

/** One account's opening balance: give a debit OR a credit. */
export class OpeningOtherLineDto {
  @IsUUID() accountId!: string;
  @IsOptional() debit?: string | number;
  @IsOptional() credit?: string | number;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
}

export class OpeningOtherDto {
  @IsDateString() asAt!: string;
  /** Made once by the screen. The same key can only ever post once, so a double click cannot double-book. */
  @IsString() @MinLength(8) @MaxLength(36) key!: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => OpeningOtherLineDto) lines!: OpeningOtherLineDto[];
}

/** What the business still owed one supplier on the balance date. */
export class OpeningSupplierRowDto {
  @IsUUID() contactId!: string;
  @IsDefined() amount!: string | number;
  /** Blank = due on the balance date (already due). */
  @IsOptional() @IsDateString() dueDate?: string;
  /** A note kept on the opening bill, such as the old invoice numbers. */
  @IsOptional() @IsString() @MaxLength(300) reference?: string;
  /** Book this as one supplier bill with its own number (the supplier's invoice number), so a supplier can have several. Blank = one balance for the supplier. */
  @IsOptional() @IsString() @MaxLength(40) invoiceRef?: string;
}

export class OpeningSuppliersDto {
  @IsDateString() asAt!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => OpeningSupplierRowDto) rows!: OpeningSupplierRowDto[];
}

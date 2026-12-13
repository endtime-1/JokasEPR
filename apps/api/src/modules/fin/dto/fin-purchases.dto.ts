import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsDefined, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";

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
  /** Optional cost centre applied to the cost lines. */
  @IsOptional() @IsUUID() costCentreId?: string | null;
  @IsUUID() contactId!: string;
  @IsDateString() billDate!: string;
  /** Blank = bill date plus the supplier's payment terms. */
  @IsOptional() @IsDateString() dueDate?: string;
  /** The supplier's own invoice number. */
  @IsOptional() @IsString() @MaxLength(80) supplierRef?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
  /** A currency other than the base currency (three letters). Blank = the base currency. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z]{3}$/) currency?: string;
  /** Base currency per 1 unit of the currency. Blank = the saved rate for the document date. */
  @IsOptional() exchangeRate?: string | number | null;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BillLineDto) lines!: BillLineDto[];
}

export class UpdateBillDto {
  @IsOptional() @IsUUID() costCentreId?: string | null;
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsDateString() billDate?: string;
  @IsOptional() @IsDateString() dueDate?: string;
  @IsOptional() @IsString() @MaxLength(80) supplierRef?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
  /** A currency other than the base currency (three letters). Blank = the base currency. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z]{3}$/) currency?: string;
  /** Base currency per 1 unit of the currency. Blank = the saved rate for the document date. */
  @IsOptional() exchangeRate?: string | number | null;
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
  /** Tax held back from this payment and owed to the tax authority. Part of the bills being paid, not extra. */
  @IsOptional() withholdingAmount?: string | number | null;
  /** Paying bills in a foreign currency: that currency (all bills must be in it). Amounts are then in that currency. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z]{3}$/) currency?: string;
  /** The base-currency money that actually left the account. Blank = worked out from the rate. */
  @IsOptional() baseAmount?: string | number | null;
  @IsOptional() exchangeRate?: string | number | null;
  @IsOptional() @IsString() @MaxLength(100) reference?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => BillAllocationDto) allocations!: BillAllocationDto[];
}

// ─── slice 2: expenses, debit notes, attachments ───

export class CreateExpenseDto {
  @IsOptional() @IsUUID() costCentreId?: string | null;
  @IsOptional() @IsUUID() contactId?: string | null;
  /** Who was paid, when they are not a saved supplier. */
  @IsOptional() @IsString() @MaxLength(160) payeeName?: string | null;
  @IsDateString() expenseDate!: string;
  @IsUUID() accountId!: string;
  @IsString() @MinLength(2) @MaxLength(300) description!: string;
  /** Before tax. */
  @IsDefined() amount!: string | number;
  @IsOptional() @IsUUID() taxCodeId?: string | null;
  @IsUUID() paidFromAccountId!: string;
  @IsEnum(PAY_METHODS) method!: (typeof PAY_METHODS)[number];
  @IsOptional() @IsString() @MaxLength(100) reference?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
}

export class ExpenseQueryDto {
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsString() @MaxLength(80) search?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) take?: number;
}

export class RejectExpenseDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

export class PurchaseSettingsDto {
  /** Expenses above this need someone else's approval. 0 = every expense needs approval. */
  @IsDefined() expenseApprovalLimit!: string | number;
}

export class DebitLineDto {
  @IsUUID() billLineId!: string;
  /** Goods sent back (stock lines, and other lines sold by quantity). Leave blank for a price credit. */
  @IsOptional() quantity?: string | number | null;
  /** A price credit, before tax. Not allowed on stock lines. */
  @IsOptional() amount?: string | number | null;
}

export class CreateDebitNoteDto {
  @IsUUID() billId!: string;
  @IsDateString() debitDate!: string;
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => DebitLineDto) lines!: DebitLineDto[];
}

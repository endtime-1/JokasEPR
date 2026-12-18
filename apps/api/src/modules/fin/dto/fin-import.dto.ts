import { IsBoolean, IsDateString, IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

/** A file the user picked: CSV text, or an Excel workbook sent as base64. */
export class ImportFileDto {
  @IsOptional() @IsString() @MaxLength(4_000_000) csv?: string;
  @IsOptional() @IsString() @MaxLength(4_200_000) fileBase64?: string;
  @IsOptional() @IsString() @MaxLength(200) fileName?: string;
}

export class OpeningImportDto extends ImportFileDto {
  /** customers = who owes us, suppliers = whom we owe, accounts = trial balance. */
  @IsIn(["customers", "suppliers", "accounts"]) kind!: "customers" | "suppliers" | "accounts";
  /** The balance date: the last day BEFORE the new books start. */
  @IsDateString() asAt!: string;
  /** Customers and suppliers only: book each row as its own invoice (or bill) with its own due date, so ageing stays true. Off = one balance per person. */
  @IsOptional() @IsBoolean() separateInvoices?: boolean;
  /** Create customers or suppliers that are not in the books yet. */
  @IsOptional() @IsBoolean() createMissing?: boolean;
  /** Made once by the screen so a double click cannot book the trial balance twice. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(36) key?: string;
}

/** Past transactions from a journal or ledger export. Each transaction becomes one balanced journal entry. */
export class HistoryImportDto extends ImportFileDto {
  /** Only transactions on or after this day (optional). */
  @IsOptional() @IsDateString() from?: string;
  /** Only transactions on or before this day (optional). */
  @IsOptional() @IsDateString() to?: string;
  /** Also bring in entries that touch debtors, creditors, customer deposits or stock. Their customer statements and stock records will not show those lines. */
  @IsOptional() @IsBoolean() allowControlAccounts?: boolean;
}

import { IsBoolean, IsDefined, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from "class-validator";

export class InboxQueryDto {
  @IsOptional() @IsIn(["PENDING", "ACCEPTED", "REJECTED", "LINKED", "CANCELLED", "ATTENTION", "ALL"]) status?: string;
}

export class InboxAcceptDto {
  @IsIn(["RECEIPT", "INCOME", "PAY_BILL", "EXPENSE", "BILL", "INVOICE"]) action!: "RECEIPT" | "INCOME" | "PAY_BILL" | "EXPENSE" | "BILL" | "INVOICE";
  @IsOptional() @IsUUID() paymentAccountId?: string;
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsUUID() invoiceId?: string;
  @IsOptional() @IsUUID() billId?: string;
  @IsOptional() @IsBoolean() requireInvoice?: boolean;
  /** The cost centre the income, expense, bill or invoice is charged to. */
  @IsOptional() @IsUUID() costCentreId?: string;
}

export class InboxDismissDto {
  @IsIn(["REJECTED", "LINKED"]) status!: "REJECTED" | "LINKED";
  @IsDefined() @IsString() @MinLength(3) @MaxLength(300) note!: string;
}

export class InboxMoveDto {
  @IsDefined() @IsString() @MaxLength(60) bookId!: string;
}

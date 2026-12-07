import { IsDateString, IsDefined, IsOptional, IsString, IsUUID, MaxLength, MinLength } from "class-validator";

export class OtherIncomeDto {
  @IsDateString() date!: string;
  @IsDefined() amount!: string | number;
  @IsUUID() accountId!: string;
  @IsUUID() paymentAccountId!: string;
  @IsOptional() @IsString() @MaxLength(120) receivedFrom?: string;
  @IsString() @MinLength(2) @MaxLength(200) description!: string;
  @IsString() @MinLength(8) @MaxLength(60) clientKey!: string;
}

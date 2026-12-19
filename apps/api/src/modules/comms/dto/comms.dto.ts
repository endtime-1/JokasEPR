import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

const CH = ["EMAIL", "SMS", "WHATSAPP"];

export class SendMessageDto {
  @IsIn(CH) channel!: string;
  /** Email address or phone number. */
  @IsString() @MaxLength(190) to!: string;
  @IsOptional() @IsString() @MaxLength(160) toName?: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MinLength(1) @MaxLength(5000) body!: string;
  @IsOptional() @IsString() @MaxLength(60) templateKey?: string;
  @IsOptional() @IsString() @MaxLength(191) customerId?: string;
  @IsOptional() @IsString() @MaxLength(40) entityType?: string;
  @IsOptional() @IsString() @MaxLength(191) entityId?: string;
}

export class SaveTemplateDto {
  @IsString() @MinLength(2) @MaxLength(60) key!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsIn(CH) channel!: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MinLength(1) @MaxLength(5000) body!: string;
}

export class SaveCampaignDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsIn(CH) channel!: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MinLength(1) @MaxLength(5000) body!: string;
  @IsIn(["ALL_CUSTOMERS", "GROUP", "DEBTORS"]) audience!: string;
  @IsOptional() @IsString() @MaxLength(191) groupId?: string;
}

export class LogQueryDto {
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsString() entityType?: string;
  @IsOptional() @IsString() entityId?: string;
  @IsOptional() @IsString() campaignId?: string;
  @IsOptional() @IsIn(["SENT", "FAILED"]) status?: string;
}

import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsDefined, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from "class-validator";

export class BudgetQueryDto {
  @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(12) month!: number;
}

export class SetBudgetDto {
  @IsInt() @Min(2000) @Max(2100) year!: number;
  @IsUUID() accountId!: string;
  @IsDefined() annual!: string | number;
}

export class OrderLineDto {
  @IsOptional() @IsUUID() itemId?: string | null;
  @IsString() @MaxLength(300) description!: string;
  @IsDefined() quantity!: string | number;
  @IsDefined() unitCost!: string | number;
}

export class OrderDto {
  @IsUUID() contactId!: string;
  @IsDateString() orderDate!: string;
  @IsOptional() @IsDateString() expectedDate?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OrderLineDto) lines!: OrderLineDto[];
}

export class OrderToBillDto {
  @IsDateString() billDate!: string;
  @IsOptional() @IsString() @MaxLength(80) supplierRef?: string;
}

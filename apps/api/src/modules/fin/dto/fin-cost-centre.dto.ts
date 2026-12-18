import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";

export class CreateCostCentreDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,20}$/, { message: "code: up to 20 letters, numbers, - or _" }) code!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
}

export class UpdateCostCentreDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

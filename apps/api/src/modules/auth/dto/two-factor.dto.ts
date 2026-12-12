import { IsString, MaxLength, MinLength } from "class-validator";

export class TwoFactorLoginDto {
  @IsString() @MinLength(10) @MaxLength(2000) challenge!: string;
  /** The 6-digit code from the app, or a recovery code. */
  @IsString() @MinLength(6) @MaxLength(20) code!: string;
}

export class EnableTwoFactorDto {
  @IsString() @MinLength(6) @MaxLength(10) code!: string;
}

export class DisableTwoFactorDto {
  @IsString() @MinLength(1) @MaxLength(200) password!: string;
  @IsString() @MinLength(6) @MaxLength(20) code!: string;
}

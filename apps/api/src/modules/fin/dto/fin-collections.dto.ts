import { IsDateString, IsEnum, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

export class AddCollectionNoteDto {
  /** CALL: you phoned them. MESSAGE: you sent one. PROMISE: they said they will pay by a date. NOTE: anything else. */
  @IsEnum(["CALL", "MESSAGE", "PROMISE", "NOTE"]) kind!: "CALL" | "MESSAGE" | "PROMISE" | "NOTE";
  @IsString() @MinLength(2) @MaxLength(500) note!: string;
  /** Required for a promise. */
  @IsOptional() @IsDateString() promiseDate?: string;
}

import { IsDateString, IsOptional } from "class-validator";

// Optional period for the HR dashboard's attendance figures. With none, it shows today.
export class HrDashboardQueryDto {
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;
}

import { IsIn } from "class-validator";
import { DashboardQueryDto } from "./dashboard-query.dto";

export const PERIOD_METRICS = ["mortality", "eggs", "feedConsumed", "feedProduced", "soya"] as const;

export class PeriodQueryDto extends DashboardQueryDto {
  @IsIn(PERIOD_METRICS)
  metric!: (typeof PERIOD_METRICS)[number];
}

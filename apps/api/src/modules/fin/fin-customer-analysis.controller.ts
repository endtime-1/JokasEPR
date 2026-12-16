import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { FinCustomerAnalysisService } from "./fin-customer-analysis.service";

/** Customer analysis: sales, balances, payment behaviour and trends. Read-only, for people who may see sales. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/customer-analysis")
export class FinCustomerAnalysisController {
  constructor(private readonly analysis: FinCustomerAnalysisService) {}

  @Get() @RequirePermissions(PERMISSIONS.FIN_SALES_VIEW)
  async ranking(@CurrentUser() u: AuthenticatedUser, @Query("months") months?: string) {
    return { data: await this.analysis.ranking(u.companyId, months) };
  }

  @Get(":id") @RequirePermissions(PERMISSIONS.FIN_SALES_VIEW)
  async one(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Query("months") months?: string) {
    return { data: await this.analysis.analysis(u.companyId, id, months) };
  }
}

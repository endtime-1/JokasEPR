import { Body, Controller, Get, Headers, Ip, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { CloseYearDto, ReopenYearDto } from "./dto/fin.dto";
import { FinYearEndService } from "./fin-year-end.service";

/** Closing a finished financial year into retained earnings, and reopening it. Needs the same right as closing a period. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/accounting/year-end")
export class FinYearEndController {
  constructor(private readonly yearEnd: FinYearEndService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: (await this.yearEnd.list(u.companyId)).years };
  }

  @Post("close")
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async close(@CurrentUser() u: AuthenticatedUser, @Body() dto: CloseYearDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.yearEnd.close(u.companyId, u.id, dto.through, dto.lockAfter ?? true, { ipAddress, userAgent }) };
  }

  @Post("reopen")
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async reopen(@CurrentUser() u: AuthenticatedUser, @Body() dto: ReopenYearDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.yearEnd.reopen(u.companyId, u.id, dto.through, dto.reason, { ipAddress, userAgent }) };
  }
}

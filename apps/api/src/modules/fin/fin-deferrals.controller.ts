import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { CreateAccrualDto, CreatePrepaymentDto, RunDeferralsDto } from "./dto/fin-deferral.dto";
import { FinDeferralsService } from "./fin-deferrals.service";

const P = PERMISSIONS;

/** Prepayments (spread a cost over months) and accruals (a cost booked before its bill arrives). */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/accounting/deferrals")
export class FinDeferralsController {
  constructor(private readonly deferrals: FinDeferralsService) {}

  @Get() @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.deferrals.list(u.companyId) };
  }

  @Post("prepayments") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async prepayment(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreatePrepaymentDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.deferrals.createPrepayment(u.companyId, u.id, dto, { ipAddress, userAgent }) };
  }

  @Post("accruals") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async accrual(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateAccrualDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.deferrals.createAccrual(u.companyId, u.id, dto, { ipAddress, userAgent }) };
  }

  @Post("run") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async run(@CurrentUser() u: AuthenticatedUser, @Body() dto: RunDeferralsDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.deferrals.runDue(u.companyId, u.id, dto.through, { ipAddress, userAgent }) };
  }

  @Post(":id/cancel") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async cancel(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.deferrals.cancel(u.companyId, u.id, id, { ipAddress, userAgent }) };
  }
}

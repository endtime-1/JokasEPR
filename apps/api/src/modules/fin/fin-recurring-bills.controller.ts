import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { RecurringBillDto, RecurringBillStateDto } from "./dto/fin-recurring-bill.dto";
import { FinRecurringBillsService } from "./fin-recurring-bills.service";

const P = PERMISSIONS;

/** Bills that repeat on a schedule: rent, a subscription, a retainer. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/purchases/recurring")
export class FinRecurringBillsController {
  constructor(private readonly recurring: FinRecurringBillsService) {}

  @Get() @RequirePermissions(P.FIN_PURCHASES_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.recurring.list(u.companyId) };
  }

  @Post() @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: RecurringBillDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.recurring.create(u.companyId, u.id, dto, { ipAddress, userAgent }) };
  }

  @Post(":id/state") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async state(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: RecurringBillStateDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.recurring.setActive(u.companyId, u.id, id, dto.active, { ipAddress, userAgent }) };
  }
}

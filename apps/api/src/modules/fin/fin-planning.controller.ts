import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS as P } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { BudgetQueryDto, OrderDto, OrderToBillDto, SetBudgetDto } from "./dto/fin-planning.dto";
import { FinPlanningService } from "./fin-planning.service";
import { mayApproveOwnWork } from "../../common/utils/own-work";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin")
export class FinPlanningController {
  constructor(private readonly planning: FinPlanningService) {}

  @Get("budgets") @RequirePermissions(P.FIN_REPORTS_VIEW)
  async budget(@CurrentUser() u: AuthenticatedUser, @Query() q: BudgetQueryDto) {
    return { data: await this.planning.budget(u.companyId, q.year, q.month) };
  }

  @Put("budgets") @RequirePermissions(P.FIN_ACCOUNTING_SETTINGS)
  async setBudget(@CurrentUser() u: AuthenticatedUser, @Body() dto: SetBudgetDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.planning.setBudget(u.companyId, u.id, dto, { ipAddress: ip, userAgent: ua }) };
  }

  @Get("purchase-orders") @RequirePermissions(P.FIN_PURCHASES_VIEW)
  async orders(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.planning.orders(u.companyId) };
  }

  @Post("purchase-orders") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: OrderDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.planning.createOrder(u.companyId, u.id, dto, { ipAddress: ip, userAgent: ua }) };
  }

  @Post("purchase-orders/:id/approve") @RequirePermissions(P.FIN_PURCHASES_APPROVE)
  async approve(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.planning.approve(u.companyId, u.id, id, { ipAddress: ip, userAgent: ua }, mayApproveOwnWork(u)) };
  }

  @Post("purchase-orders/:id/cancel") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async cancel(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.planning.cancel(u.companyId, u.id, id, { ipAddress: ip, userAgent: ua }) };
  }

  @Post("purchase-orders/:id/bill") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async bill(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: OrderToBillDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.planning.toBill(u.companyId, u.id, id, dto, { ipAddress: ip, userAgent: ua }) };
  }
}

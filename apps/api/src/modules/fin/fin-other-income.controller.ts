import { Body, Controller, Get, Headers, Ip, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS as P } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { OtherIncomeDto } from "./dto/fin-other-income.dto";
import { FinOtherIncomeService } from "./fin-other-income.service";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/other-income")
export class FinOtherIncomeController {
  constructor(private readonly income: FinOtherIncomeService) {}

  @Get() @RequirePermissions(P.FIN_BANKING_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.income.list(u.companyId) };
  }

  @Post() @RequirePermissions(P.FIN_BANKING_POST)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: OtherIncomeDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.income.create(u.companyId, u.id, dto, { ipAddress: ip, userAgent: ua }) };
  }
}

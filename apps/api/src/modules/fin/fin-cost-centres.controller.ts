import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { CreateCostCentreDto, UpdateCostCentreDto } from "./dto/fin-cost-centre.dto";
import { ReportRangeDto } from "./dto/fin.dto";
import { FinCostCentresService } from "./fin-cost-centres.service";

const P = PERMISSIONS;

/** Cost centres. Any finance user can pick one on a document; changing the list needs the settings permission. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin")
export class FinCostCentresController {
  constructor(private readonly centres: FinCostCentresService) {}

  @Get("cost-centres")
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.centres.list(u.companyId) };
  }

  @Post("cost-centres") @RequirePermissions(P.FIN_SETTINGS_SETTINGS)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateCostCentreDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.centres.create(u.companyId, u.id, dto, { ipAddress, userAgent }) };
  }

  @Patch("cost-centres/:id") @RequirePermissions(P.FIN_SETTINGS_SETTINGS)
  async update(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateCostCentreDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.centres.update(u.companyId, u.id, id, dto, { ipAddress, userAgent }) };
  }

  @Get("reports/cost-centres") @RequirePermissions(P.FIN_REPORTS_VIEW)
  async report(@CurrentUser() u: AuthenticatedUser, @Query() q: ReportRangeDto) {
    return { data: await this.centres.report(u.companyId, q) };
  }
}

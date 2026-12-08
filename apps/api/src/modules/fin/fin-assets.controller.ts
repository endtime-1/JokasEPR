import { Body, Controller, Delete, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS as P } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { AssetDto, DepreciationDto, DisposeDto, ReasonDto } from "./dto/fin-assets.dto";
import { FinAssetsService } from "./fin-assets.service";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/assets")
export class FinAssetsController {
  constructor(private readonly assets: FinAssetsService) {}

  @Get() @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.assets.list(u.companyId) };
  }

  @Get("depreciation") @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async periods(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.assets.periods(u.companyId) };
  }

  @Get("depreciation/preview") @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async preview(@CurrentUser() u: AuthenticatedUser, @Query() q: DepreciationDto) {
    return { data: await this.assets.preview(u.companyId, q.period) };
  }

  @Post("depreciation") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async run(@CurrentUser() u: AuthenticatedUser, @Body() dto: DepreciationDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.assets.run(u.companyId, u.id, dto.period, { ipAddress: ip, userAgent: ua }) };
  }

  @Post("depreciation/:period/undo") @RequirePermissions(P.FIN_ACCOUNTING_VOID)
  async undoRun(@CurrentUser() u: AuthenticatedUser, @Param("period") period: string, @Body() dto: ReasonDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.assets.undoRun(u.companyId, u.id, period, dto.reason, { ipAddress: ip, userAgent: ua }) };
  }

  @Post() @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: AssetDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.assets.create(u.companyId, u.id, dto, { ipAddress: ip, userAgent: ua }) };
  }

  @Delete(":id") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async remove(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.assets.remove(u.companyId, u.id, id, { ipAddress: ip, userAgent: ua }) };
  }

  @Post(":id/dispose") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async dispose(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: DisposeDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.assets.dispose(u.companyId, u.id, id, dto, { ipAddress: ip, userAgent: ua }) };
  }

  @Post(":id/undo-disposal") @RequirePermissions(P.FIN_ACCOUNTING_VOID)
  async undoDisposal(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.assets.undoDisposal(u.companyId, u.id, id, dto.reason, { ipAddress: ip, userAgent: ua }) };
  }
}

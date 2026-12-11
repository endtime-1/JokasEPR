import { Controller, Get, Headers, Ip, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS as P } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { FinLiveService } from "./fin-live.service";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/live")
export class FinLiveController {
  constructor(private readonly live: FinLiveService) {}

  @Get() @RequirePermissions(P.FIN_REPORTS_VIEW)
  async overview(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.live.overview(u.companyId) };
  }

  @Get("stock") @RequirePermissions(P.FIN_ITEMS_VIEW)
  async stock(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.live.stock(u.companyId) };
  }

  @Post("import-items") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async importItems(@CurrentUser() u: AuthenticatedUser, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.live.importItems(u.companyId, u.id, { ipAddress: ip, userAgent: ua }) };
  }

  @Post("import-contacts") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async importContacts(@CurrentUser() u: AuthenticatedUser, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.live.importContacts(u.companyId, u.id, { ipAddress: ip, userAgent: ua }) };
  }
}

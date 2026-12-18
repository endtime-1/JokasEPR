import { Body, Controller, Get, Header, Headers, Ip, Param, ParseUUIDPipe, Post, Put, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { IsBoolean } from "class-validator";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { FinPortalService } from "./fin-portal.service";

class PortalSwitchDto {
  @IsBoolean() enabled!: boolean;
}

const P = PERMISSIONS;

/** Staff side: switch a customer's portal link on or off, or make a new one. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/sales/portal")
export class FinPortalController {
  constructor(private readonly portal: FinPortalService) {}

  @Get(":contactId") @RequirePermissions(P.FIN_SALES_VIEW)
  async status(@CurrentUser() u: AuthenticatedUser, @Param("contactId", ParseUUIDPipe) id: string) {
    return { data: await this.portal.status(u.companyId, id) };
  }

  @Put(":contactId") @RequirePermissions(P.FIN_SALES_CREATE)
  async set(@CurrentUser() u: AuthenticatedUser, @Param("contactId", ParseUUIDPipe) id: string, @Body() dto: PortalSwitchDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.portal.setEnabled(u.companyId, u.id, id, dto.enabled, { ipAddress, userAgent }) };
  }

  @Post(":contactId/new-link") @RequirePermissions(P.FIN_SALES_CREATE)
  async renew(@CurrentUser() u: AuthenticatedUser, @Param("contactId", ParseUUIDPipe) id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.portal.replaceLink(u.companyId, u.id, id, { ipAddress, userAgent }) };
  }
}

/** Customer side: the portal page itself. No login; the token alone is the key. Tightly rate-limited and never cached. */
@Public()
@Controller("fin/public/portal")
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class FinPublicPortalController {
  constructor(private readonly portal: FinPortalService) {}

  @Get(":token")
  @Header("Cache-Control", "no-store")
  async view(@Param("token") token: string) {
    return { data: await this.portal.view(token) };
  }
}

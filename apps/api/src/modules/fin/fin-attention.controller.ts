import { Controller, Get, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { FinAttentionService } from "./fin-attention.service";

/** The home page's "needs your attention" list. Each item is included only if the person may act on it. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/attention")
export class FinAttentionController {
  constructor(private readonly attention: FinAttentionService) {}

  @Get() @RequirePermissions(PERMISSIONS.FIN_DASHBOARD_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.attention.list(u.companyId, (p) => u.hasGlobalAccess || u.permissions.includes(p)) };
  }

  @Get("recent") @RequirePermissions(PERMISSIONS.FIN_DASHBOARD_VIEW)
  async recent(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.attention.recent(u.companyId, (p) => u.hasGlobalAccess || u.permissions.includes(p)) };
  }
}

import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { FinCalendarService } from "./fin-calendar.service";

/** What is due when. Each kind of entry is included only if the person may see that part of the books. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/calendar")
export class FinCalendarController {
  constructor(private readonly calendar: FinCalendarService) {}

  @Get() @RequirePermissions(PERMISSIONS.FIN_DASHBOARD_VIEW)
  async range(@CurrentUser() u: AuthenticatedUser, @Query("from") from: string, @Query("to") to: string) {
    return { data: await this.calendar.range(u.companyId, (p) => u.hasGlobalAccess || u.permissions.includes(p), from, to) };
  }
}

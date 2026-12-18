import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { FinControlsService } from "./fin-controls.service";

/**
 * The owner's review of how the books are handled. It needs the right to read audit logs, which the owner and the Auditor have and
 * the accountant does not: it is a review OF the accountant's work.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/controls")
export class FinControlsController {
  constructor(private readonly controls: FinControlsService) {}

  @Get() @RequirePermissions(PERMISSIONS.AUDIT_READ)
  async review(@CurrentUser() u: AuthenticatedUser, @Query("from") from?: string, @Query("to") to?: string) {
    return { data: await this.controls.review(u.companyId, from, to) };
  }
}

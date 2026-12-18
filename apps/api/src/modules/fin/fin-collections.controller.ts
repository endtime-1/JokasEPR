import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { AddCollectionNoteDto } from "./dto/fin-collections.dto";
import { FinCollectionsService } from "./fin-collections.service";

const P = PERMISSIONS;

/** The follow-up list for money owed, and the notes people keep while chasing it. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/sales/follow-up")
export class FinCollectionsController {
  constructor(private readonly collections: FinCollectionsService) {}

  @Get() @RequirePermissions(P.FIN_SALES_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.collections.list(u.companyId) };
  }

  @Get(":contactId/notes") @RequirePermissions(P.FIN_SALES_VIEW)
  async history(@CurrentUser() u: AuthenticatedUser, @Param("contactId", ParseUUIDPipe) id: string) {
    return { data: await this.collections.history(u.companyId, id) };
  }

  @Post(":contactId/notes") @RequirePermissions(P.FIN_SALES_CREATE)
  async add(@CurrentUser() u: AuthenticatedUser, @Param("contactId", ParseUUIDPipe) id: string, @Body() dto: AddCollectionNoteDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.collections.add(u.companyId, u.id, id, dto, { ipAddress, userAgent }) };
  }
}

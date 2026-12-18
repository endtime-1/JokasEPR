import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS as P } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { InboxAcceptDto, InboxDismissDto, InboxMoveDto, InboxQueryDto } from "./dto/fin-inbox.dto";
import { FinInboxService } from "./fin-inbox.service";
import { mayApproveOwnWork } from "../../common/utils/own-work";

/** The accountant's approval inbox for money recorded in other modules. Deciding needs the right to post journals. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/inbox")
export class FinInboxController {
  constructor(private readonly inbox: FinInboxService) {}

  @Get() @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser, @Query() q: InboxQueryDto) {
    const r = await this.inbox.list(u.companyId, q.status ?? "PENDING");
    return { data: r.items, meta: { total: r.pending } };
  }

  @Get("preview") @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async preview(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.inbox.preview(u.companyId) };
  }

  @Get(":id/trail") @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async trail(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return { data: await this.inbox.trail(u.companyId, id) };
  }

  @Post("sync") @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async sync(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.inbox.sync(u.companyId) };
  }

  @Post(":id/accept") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async accept(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: InboxAcceptDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.inbox.accept(u.companyId, u.id, id, dto, { ipAddress: ip, userAgent: ua }, mayApproveOwnWork(u)) };
  }

  @Post(":id/dismiss") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async dismiss(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: InboxDismissDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.inbox.dismiss(u.companyId, u.id, id, dto.status, dto.note, { ipAddress: ip, userAgent: ua }) };
  }

  @Post(":id/reopen") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async reopen(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.inbox.reopen(u.companyId, u.id, id, { ipAddress: ip, userAgent: ua }) };
  }

  @Post(":id/move") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async move(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: InboxMoveDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.inbox.move(u.companyId, u.id, id, dto.bookId, { ipAddress: ip, userAgent: ua }) };
  }
}

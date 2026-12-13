import { Body, Controller, Delete, Get, Headers, Ip, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { mayApproveOwnWork } from "../../common/utils/own-work";
import { ClaimRulesDto, CreateClaimDto, PayClaimDto, RejectClaimDto, UpdateClaimDto } from "./dto/fin-claim.dto";
import { VoidDto } from "./dto/fin-purchases.dto";
import { FinClaimsService } from "./fin-claims.service";

const P = PERMISSIONS;

/** Staff expense claims: enter, submit, approve (by someone else), reimburse. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/purchases/claims")
export class FinClaimsController {
  constructor(private readonly claims: FinClaimsService) {}

  // The fixed "rules" routes come before ":id" so the word is never read as a claim id.
  @Get("rules") @RequirePermissions(P.FIN_PURCHASES_VIEW)
  async rules(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.claims.getRules(u.companyId) };
  }

  @Put("rules") @RequirePermissions(P.FIN_PURCHASES_APPROVE)
  async setRules(@CurrentUser() u: AuthenticatedUser, @Body() dto: ClaimRulesDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.setRules(u.companyId, u.id, dto.requireReceipt, { ipAddress, userAgent }) };
  }

  @Get() @RequirePermissions(P.FIN_PURCHASES_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser, @Query("status") status?: string) {
    return { data: await this.claims.list(u.companyId, status) };
  }

  @Get(":id") @RequirePermissions(P.FIN_PURCHASES_VIEW)
  async one(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return { data: await this.claims.getOne(u.companyId, id) };
  }

  @Post() @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateClaimDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.create(u.companyId, u.id, u.fullName, dto, { ipAddress, userAgent }) };
  }

  @Patch(":id") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async update(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateClaimDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.update(u.companyId, u.id, id, dto, { ipAddress, userAgent }) };
  }

  @Post(":id/submit") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async submit(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.submit(u.companyId, u.id, id, { ipAddress, userAgent }) };
  }

  @Delete(":id") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async remove(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.remove(u.companyId, u.id, id, { ipAddress, userAgent }) };
  }

  @Post(":id/approve") @RequirePermissions(P.FIN_PURCHASES_APPROVE)
  async approve(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.approve(u.companyId, u.id, id, { ipAddress, userAgent }, mayApproveOwnWork(u)) };
  }

  @Post(":id/reject") @RequirePermissions(P.FIN_PURCHASES_APPROVE)
  async reject(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: RejectClaimDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.reject(u.companyId, u.id, id, dto.reason, { ipAddress, userAgent }) };
  }

  @Post(":id/pay") @RequirePermissions(P.FIN_PURCHASES_POST)
  async pay(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: PayClaimDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.pay(u.companyId, u.id, id, dto, { ipAddress, userAgent }) };
  }

  @Post(":id/void") @RequirePermissions(P.FIN_PURCHASES_VOID)
  async voidClaim(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: VoidDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.claims.voidClaim(u.companyId, u.id, id, dto.reason, { ipAddress, userAgent }) };
  }
}

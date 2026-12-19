import { Body, Controller, Delete, Get, Headers, Ip, Param, ParseUUIDPipe, Patch, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS as P } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { LogView } from "../../common/decorators/log-view.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { PayLineDto, PayRatesDto, PayRemitDto, PayRunDto, PayRunPayDto, PayVoidDto } from "./dto/fin-payroll.dto";
import { FinPayrollService } from "./fin-payroll.service";
import { mayApproveOwnWork } from "../../common/utils/own-work";

/** Monthly payroll in the finance books: rates, pay runs, approval, payment, and what is sent to GRA and SSNIT. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/payroll")
export class FinPayrollController {
  constructor(private readonly payroll: FinPayrollService) {}

  @Get("rates") @RequirePermissions(P.FIN_PAYROLL_VIEW)
  async rates(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.payroll.listRates(u.companyId) };
  }

  @Post("rates") @RequirePermissions(P.FIN_PAYROLL_APPROVE)
  async saveRates(@CurrentUser() u: AuthenticatedUser, @Body() dto: PayRatesDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.saveRates(u.companyId, u.id, dto, { ipAddress: ip, userAgent: ua }) };
  }

  @Get("runs") @RequirePermissions(P.FIN_PAYROLL_VIEW)
  @LogView({ area: "PAYROLL", entityType: "FinPayRun", what: "the pay runs", action: "LIST" })
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.payroll.list(u.companyId) };
  }

  @Get("runs/:id") @RequirePermissions(P.FIN_PAYROLL_VIEW)
  @LogView({ area: "PAYROLL", entityType: "FinPayRun", what: "a pay run", idParam: "id", nameFrom: (body) => (body as { data?: { period?: string } })?.data?.period })
  async get(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return { data: await this.payroll.get(u.companyId, id) };
  }

  @Post("runs") @RequirePermissions(P.FIN_PAYROLL_CREATE)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: PayRunDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.create(u.companyId, u.id, dto.period, dto.payDate, { ipAddress: ip, userAgent: ua }) };
  }

  @Patch("runs/:id/lines/:lineId") @RequirePermissions(P.FIN_PAYROLL_CREATE)
  async updateLine(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Param("lineId", ParseUUIDPipe) lineId: string, @Body() dto: PayLineDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.updateLine(u.companyId, u.id, id, lineId, dto, { ipAddress: ip, userAgent: ua }) };
  }

  @Delete("runs/:id/lines/:lineId") @RequirePermissions(P.FIN_PAYROLL_CREATE)
  async removeLine(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Param("lineId", ParseUUIDPipe) lineId: string, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.removeLine(u.companyId, u.id, id, lineId, { ipAddress: ip, userAgent: ua }) };
  }

  @Delete("runs/:id") @RequirePermissions(P.FIN_PAYROLL_CREATE)
  async remove(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.deleteDraft(u.companyId, u.id, id, { ipAddress: ip, userAgent: ua }) };
  }

  @Post("runs/:id/approve") @RequirePermissions(P.FIN_PAYROLL_APPROVE)
  async approve(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.approve(u.companyId, u.id, id, { ipAddress: ip, userAgent: ua }, mayApproveOwnWork(u)) };
  }

  @Post("runs/:id/pay") @RequirePermissions(P.FIN_PAYROLL_POST)
  async pay(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: PayRunPayDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.pay(u.companyId, u.id, id, dto.paymentAccountId, dto.date, { ipAddress: ip, userAgent: ua }) };
  }

  @Post("runs/:id/remit") @RequirePermissions(P.FIN_PAYROLL_POST)
  async remit(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: PayRemitDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.remit(u.companyId, u.id, id, dto.kind, dto.paymentAccountId, dto.date, { ipAddress: ip, userAgent: ua }) };
  }

  @Post("runs/:id/void") @RequirePermissions(P.FIN_PAYROLL_VOID)
  async voidRun(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: PayVoidDto, @Ip() ip: string, @Headers("user-agent") ua?: string) {
    return { data: await this.payroll.voidRun(u.companyId, u.id, id, dto.reason, { ipAddress: ip, userAgent: ua }) };
  }
}

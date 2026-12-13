import { BadRequestException, Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { ContactBankDto, PaymentRunDto } from "./dto/fin-payment-run.dto";
import { FinPaymentRunService } from "./fin-payment-run.service";

const P = PERMISSIONS;

/** Paying many suppliers at once, and the bank details that make the transfer file useful. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/purchases")
export class FinPaymentRunController {
  constructor(private readonly run: FinPaymentRunService) {}

  @Get("payment-run") @RequirePermissions(P.FIN_PURCHASES_VIEW)
  async preview(@CurrentUser() u: AuthenticatedUser, @Query("dueOn") dueOn?: string) {
    if (!dueOn || !/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) throw new BadRequestException("Say which date to pay bills due up to (dueOn=YYYY-MM-DD).");
    return { data: await this.run.preview(u.companyId, dueOn) };
  }

  @Post("payment-run") @RequirePermissions(P.FIN_PURCHASES_POST)
  async execute(@CurrentUser() u: AuthenticatedUser, @Body() dto: PaymentRunDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.run.execute(u.companyId, u.id, dto, { ipAddress, userAgent }) };
  }

  @Get("supplier-bank/:contactId") @RequirePermissions(P.FIN_PURCHASES_VIEW)
  async getBank(@CurrentUser() u: AuthenticatedUser, @Param("contactId", ParseUUIDPipe) id: string) {
    return { data: await this.run.getBank(u.companyId, id) };
  }

  @Put("supplier-bank/:contactId") @RequirePermissions(P.FIN_PURCHASES_CREATE)
  async setBank(@CurrentUser() u: AuthenticatedUser, @Param("contactId", ParseUUIDPipe) id: string, @Body() dto: ContactBankDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.run.setBank(u.companyId, u.id, id, dto, { ipAddress, userAgent }) };
  }
}

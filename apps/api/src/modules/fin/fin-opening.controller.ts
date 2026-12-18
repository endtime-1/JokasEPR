import { Body, Controller, Get, Headers, Ip, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { OpeningCashDto, OpeningCustomersDto, OpeningOtherDto, OpeningSuppliersDto } from "./dto/fin-opening.dto";
import { FinOpeningService } from "./fin-opening.service";

/** Finance v2 opening balances wizard: what the business owned and owed the day before the new books start. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/accounting/opening")
export class FinOpeningController {
  constructor(private readonly opening: FinOpeningService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_VIEW)
  async status(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.opening.status(user.companyId) };
  }

  // Booking opening balances changes the starting position of the whole set of books, so it needs the same
  // permission as the chart of accounts and period closing (owner-level roles and the accountant).
  @Post("cash")
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async cash(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpeningCashDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.opening.postCash(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("customers")
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async customers(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpeningCustomersDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.opening.postCustomers(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("suppliers")
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async suppliers(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpeningSuppliersDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.opening.postSuppliers(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("other")
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async other(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpeningOtherDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.opening.postOther(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }
}

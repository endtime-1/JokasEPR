import { Body, Controller, Delete, Get, Headers, Ip, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { BillQueryDto, CreateBillDto, PayBillsDto, UpdateBillDto, VoidDto } from "./dto/fin-purchases.dto";
import { FinBillsService } from "./fin-bills.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";

/** Finance v2 purchases: supplier bills and payments to suppliers. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/purchases")
export class FinPurchasesController {
  constructor(
    private readonly bills: FinBillsService,
    private readonly payments: FinSupplierPaymentsService
  ) {}

  // ─── bills ────────────────────────────────────────────────────────────────

  @Get("bills")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async listBills(@CurrentUser() user: AuthenticatedUser, @Query() q: BillQueryDto) {
    const { rows, total, page, take, totals } = await this.bills.list(user.companyId, q);
    return { data: rows, meta: { total, page, take, totals } };
  }

  @Get("bills/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async getBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return { data: await this.bills.get(user.companyId, id) };
  }

  @Post("bills")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async createBill(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBillDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.createDraft(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Patch("bills/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async updateBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdateBillDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.updateDraft(user.companyId, user.id, id, dto, { ipAddress, userAgent }) };
  }

  @Delete("bills/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async deleteBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.deleteDraft(user.companyId, user.id, id, { ipAddress, userAgent }) };
  }

  @Post("bills/:id/post")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_POST)
  async postBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    await this.bills.post(user.companyId, user.id, id, { ipAddress, userAgent });
    return { data: await this.bills.get(user.companyId, id) };
  }

  @Post("bills/:id/void")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VOID)
  async voidBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: VoidDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.voidBill(user.companyId, user.id, id, dto.reason, { ipAddress, userAgent }) };
  }

  @Get("payables")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async payables(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.bills.aged(user.companyId) };
  }

  // ─── payments to suppliers ────────────────────────────────────────────────

  @Get("payments")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async listPayments(@CurrentUser() user: AuthenticatedUser, @Query("contactId") contactId?: string, @Query("page") page?: string, @Query("take") take?: string) {
    const r = await this.payments.list(user.companyId, { contactId, page: page ? Number(page) : undefined, take: take ? Number(take) : undefined });
    return { data: r.rows, meta: { total: r.total, page: r.page, take: r.take } };
  }

  @Get("payments/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async getPayment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return { data: await this.payments.get(user.companyId, id) };
  }

  @Post("payments")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_POST)
  async pay(@CurrentUser() user: AuthenticatedUser, @Body() dto: PayBillsDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.payments.pay(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("payments/:id/void")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VOID)
  async voidPayment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: VoidDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.payments.voidPayment(user.companyId, user.id, id, dto.reason, { ipAddress, userAgent }) };
  }
}

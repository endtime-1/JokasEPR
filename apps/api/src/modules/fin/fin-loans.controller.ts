import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { CreateLoanDto, LoanPaymentDto, VoidLoanPaymentDto } from "./dto/fin-loan.dto";
import { FinLoansService } from "./fin-loans.service";

const P = PERMISSIONS;

/** Loans the business has taken, and their repayments. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/accounting/loans")
export class FinLoansController {
  constructor(private readonly loans: FinLoansService) {}

  @Get() @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.loans.list(u.companyId) };
  }

  @Post() @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateLoanDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.loans.create(u.companyId, u.id, dto, { ipAddress, userAgent }) };
  }

  @Post(":id/payments") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async pay(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: LoanPaymentDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.loans.pay(u.companyId, u.id, id, dto, { ipAddress, userAgent }) };
  }

  @Post(":id/payments/:paymentId/void") @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async voidPayment(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Param("paymentId", ParseUUIDPipe) paymentId: string, @Body() dto: VoidLoanPaymentDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.loans.voidPayment(u.companyId, u.id, id, paymentId, dto.reason, { ipAddress, userAgent }) };
  }
}

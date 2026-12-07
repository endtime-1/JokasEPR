import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { ReportAsOfDto, ReportRangeDto } from "./dto/fin.dto";
import { FinFinancialReportsService } from "./fin-financial-reports.service";

/** Finance v2 statements: profit and loss, balance sheet, cash flow, aged receivables, tax, general ledger, dashboard. Read-only. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/reports")
export class FinFinancialReportsController {
  constructor(private readonly reports: FinFinancialReportsService) {}

  @Get("profit-loss")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_VIEW)
  async profitLoss(@CurrentUser() u: AuthenticatedUser, @Query() q: ReportRangeDto) {
    return { data: await this.reports.profitAndLoss(u.companyId, q) };
  }

  @Get("balance-sheet")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_VIEW)
  async balanceSheet(@CurrentUser() u: AuthenticatedUser, @Query() q: ReportAsOfDto) {
    return { data: await this.reports.balanceSheet(u.companyId, q) };
  }

  @Get("cash-flow")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_VIEW)
  async cashFlow(@CurrentUser() u: AuthenticatedUser, @Query() q: ReportRangeDto) {
    return { data: await this.reports.cashFlow(u.companyId, q) };
  }

  @Get("aged-receivables")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_VIEW)
  async agedReceivables(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.reports.agedReceivables(u.companyId) };
  }

  @Get("tax")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_VIEW)
  async tax(@CurrentUser() u: AuthenticatedUser, @Query() q: ReportRangeDto) {
    return { data: await this.reports.taxReport(u.companyId, q) };
  }

  @Get("general-ledger")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_EXPORT)
  async generalLedger(@CurrentUser() u: AuthenticatedUser, @Query() q: ReportRangeDto) {
    return { data: await this.reports.generalLedger(u.companyId, q) };
  }

  @Get("dashboard")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_VIEW)
  async dashboard(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.reports.dashboard(u.companyId) };
  }
}

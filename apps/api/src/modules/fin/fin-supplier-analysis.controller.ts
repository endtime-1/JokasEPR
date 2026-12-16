import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { FinPartyLedgerService } from "./fin-party-ledger.service";
import { FinSupplierAnalysisService } from "./fin-supplier-analysis.service";

/** Supplier analysis: spend, balances, how we pay and price trends. Read-only, for people who may see purchases. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/supplier-analysis")
export class FinSupplierAnalysisController {
  constructor(private readonly analysis: FinSupplierAnalysisService, private readonly ledger: FinPartyLedgerService) {}

  @Get() @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async ranking(@CurrentUser() u: AuthenticatedUser, @Query("months") months?: string, @Query("from") from?: string, @Query("to") to?: string) {
    return { data: await this.analysis.ranking(u.companyId, { months, from, to }) };
  }

  @Get(":id/ledger") @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async ledgerOf(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Query("from") from?: string, @Query("to") to?: string) {
    return { data: await this.ledger.supplier(u.companyId, id, { from, to }) };
  }

  @Get(":id") @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async one(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Query("months") months?: string, @Query("from") from?: string, @Query("to") to?: string) {
    return { data: await this.analysis.analysis(u.companyId, id, { months, from, to }) };
  }
}

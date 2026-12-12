import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { AddRateDto, BulkRatesDto, CreateCurrencyDto, RevalueDto, UpdateCurrencyDto } from "./dto/fin-currency.dto";
import { FinCurrencyService, baseCurrencyOf, rateOnDay } from "./fin-currency.service";
import { FinRevaluationService } from "./fin-revaluation.service";
import { parseDay } from "./fin-ledger.service";
import { PrismaService } from "../prisma/prisma.service";

const P = PERMISSIONS;

/** Currencies and exchange rates. Reading them is open to any signed-in finance user (documents need them); changing them needs the settings permission. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/currencies")
export class FinCurrencyController {
  constructor(private readonly currencies: FinCurrencyService, private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.currencies.list(user.companyId) };
  }

  /** The rate a document dated `date` would be booked at (null when none is saved). */
  @Get("rate")
  async rate(@CurrentUser() user: AuthenticatedUser, @Query("currency") currency: string, @Query("date") date?: string) {
    const base = await baseCurrencyOf(this.prisma, user.companyId);
    if (!currency || currency.toUpperCase() === base) return { data: { base, rate: "1.00000000", rateDate: null } };
    return { data: { base, ...((await rateOnDay(this.prisma, user.companyId, currency, date ? parseDay(date) : parseDay(new Date()))) ?? { rate: null, rateDate: null }) } };
  }

  @Get("rates")
  async rates(@CurrentUser() user: AuthenticatedUser, @Query("currency") currency?: string) {
    return { data: await this.currencies.listRates(user.companyId, currency) };
  }

  @Post() @RequirePermissions(P.FIN_SETTINGS_SETTINGS)
  async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCurrencyDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.currencies.create(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Patch(":id") @RequirePermissions(P.FIN_SETTINGS_SETTINGS)
  async update(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateCurrencyDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.currencies.update(user.companyId, user.id, id, dto, { ipAddress, userAgent }) };
  }

  @Post("rates") @RequirePermissions(P.FIN_SETTINGS_SETTINGS)
  async addRate(@CurrentUser() user: AuthenticatedUser, @Body() dto: AddRateDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.currencies.addRate(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("rates/bulk") @RequirePermissions(P.FIN_SETTINGS_SETTINGS)
  async addRates(@CurrentUser() user: AuthenticatedUser, @Body() dto: BulkRatesDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.currencies.addRates(user.companyId, user.id, dto.rows, { ipAddress, userAgent }) };
  }
}

/** Period-end revaluation of open foreign-currency invoices and bills. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/accounting/revaluation")
export class FinRevaluationController {
  constructor(private readonly reval: FinRevaluationService) {}

  @Post("preview") @RequirePermissions(P.FIN_ACCOUNTING_VIEW)
  async preview(@CurrentUser() user: AuthenticatedUser, @Body() dto: RevalueDto) {
    return { data: await this.reval.previewPresented(user.companyId, dto.asAt, dto.rates) };
  }

  @Post() @RequirePermissions(P.FIN_ACCOUNTING_POST)
  async post(@CurrentUser() user: AuthenticatedUser, @Body() dto: RevalueDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.reval.post(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }
}

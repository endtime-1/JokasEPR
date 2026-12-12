import { Body, Controller, Headers, Ip, Post, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { ImportFileDto, OpeningImportDto } from "./dto/fin-import.dto";
import { FinImportService } from "./fin-import.service";

/** Bring data in from QuickBooks, Sage or Excel: file reading and opening balances. Contacts and items reuse their own importers. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/import")
export class FinImportController {
  constructor(private readonly imports: FinImportService) {}

  /** Excel or CSV to clean CSV text (title rows removed), for the contacts and items importers. */
  @Post("convert")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  // Only reads and reshapes the file the user sent (nothing is saved), so any signed-in finance user may use it;
  // the contacts and items importers it feeds keep their own permissions.
  async convert(@Body() dto: ImportFileDto) {
    return { data: await this.imports.toCsvText(dto) };
  }

  @Post("opening/preview")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async preview(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpeningImportDto) {
    return { data: await this.imports.preview(user.companyId, dto) };
  }

  @Post("opening/commit")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions(PERMISSIONS.FIN_ACCOUNTING_SETTINGS)
  async commit(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpeningImportDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.imports.commit(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }
}

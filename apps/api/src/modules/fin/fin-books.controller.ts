import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { CreateBookDto, GroupReportDto, UpdateBookDto } from "./dto/fin.dto";
import { FinGroupService } from "./fin-group.service";
import { FinBooksService } from "./fin-books.service";

/** Which sets of books exist, which the signed-in person may open, and (owner only) setting them up. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/books")
export class FinBooksController {
  constructor(
    private readonly books: FinBooksService,
    private readonly group: FinGroupService
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.FIN_DASHBOARD_VIEW)
  async list(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.books.listFor(u) };
  }

  @Get("group")
  @RequirePermissions(PERMISSIONS.FIN_REPORTS_VIEW)
  async groupReport(@CurrentUser() u: AuthenticatedUser, @Query() q: GroupReportDto) {
    return { data: await this.group.report(u, q) };
  }

  @Get("options")
  @RequirePermissions(PERMISSIONS.FIN_SETTINGS_SETTINGS)
  async options(@CurrentUser() u: AuthenticatedUser) {
    return { data: await this.books.options(u) };
  }

  @Post()
  @RequirePermissions(PERMISSIONS.FIN_SETTINGS_SETTINGS)
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateBookDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.books.create(u, dto.name, { ipAddress, userAgent }) };
  }

  @Put(":id")
  @RequirePermissions(PERMISSIONS.FIN_SETTINGS_SETTINGS)
  async update(@CurrentUser() u: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateBookDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.books.update(u, id, dto, { ipAddress, userAgent }) };
  }
}

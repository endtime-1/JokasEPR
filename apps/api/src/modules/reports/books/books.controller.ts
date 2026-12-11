import { Controller, Get, Headers, Ip, Param, Query, Res, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";
import { Response } from "express";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../../common/guards/permissions.guard";
import { BooksService } from "./books.service";

export class BookQueryDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "from must be a date like 2026-11-24" }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "to must be a date like 2026-11-24" }) to?: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsUUID() farmId?: string;
  @IsOptional() @IsUUID() flockBatchId?: string;
  @IsOptional() @IsUUID() productionSiteId?: string;
  @IsOptional() @IsUUID() recordId?: string;
  // The first set of books has the company's own id.
  @IsOptional() @IsUUID() bookId?: string;
  // For a download of one sheet only, searched and sorted as on screen.
  @IsOptional() @IsString() @MaxLength(60) sheet?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @MaxLength(200) @Matches(/^\d{1,3}:\d{1,3}:(up|down)(,\d{1,3}:\d{1,3}:(up|down))*$/, { message: "sort is not in the expected form" }) sort?: string;
}

/** Spreadsheet-style reports, one workbook per module. Read-only. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("report-books")
export class BooksController {
  constructor(private readonly service: BooksService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user);
  }

  @Get(":module/records")
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  records(@CurrentUser() user: AuthenticatedUser, @Param("module") module: string, @Query() query: BookQueryDto) {
    return this.service.records(user, module, query);
  }

  // The module's own read permission is checked in the service.
  @Get(":module")
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async book(@CurrentUser() user: AuthenticatedUser, @Param("module") module: string, @Query() query: BookQueryDto) {
    return { data: await this.service.book(user, module, query) };
  }

  @Get(":module/export.xlsx")
  @RequirePermissions(PERMISSIONS.REPORTS_EXPORT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async excel(@CurrentUser() user: AuthenticatedUser, @Param("module") module: string, @Query() query: BookQueryDto, @Res() response: Response, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    const { buffer, filename } = await this.service.excel(user, module, query, { ipAddress, userAgent });
    response.setHeader("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader("content-disposition", `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`);
    response.setHeader("cache-control", "no-store");
    response.send(buffer);
  }
}

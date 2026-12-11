import { BadRequestException, Body, Controller, Delete, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Put, Res, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Throttle } from "@nestjs/throttler";
import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { Response } from "express";
import { memoryStorage } from "multer";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../../common/guards/permissions.guard";
import { MAX_FILE } from "./workspace.import";
import { WorkspacesService } from "./workspaces.service";

// The whole request has to stay under the server's 3 MB limit.
const MAX_DATA = 2_800_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export class CreateWorkspaceDto {
  @IsString() @IsNotEmpty() @MaxLength(40) module!: string;
  @IsString() @MaxLength(160) name!: string;
  @IsString() @MaxLength(MAX_DATA, { message: "This workspace is too large to save." }) @Matches(BASE64) data!: string;
}
export class UpdateWorkspaceDto {
  @IsOptional() @IsString() @MaxLength(160) name?: string;
  @IsOptional() @IsString() @MaxLength(MAX_DATA, { message: "This workspace is too large to save." }) @Matches(BASE64) data?: string;
}
export class ExportWorkspaceDto {
  @IsString() @MaxLength(160) name!: string;
  @IsString() @MaxLength(MAX_DATA, { message: "This workspace is too large to download." }) @Matches(BASE64) data!: string;
}

/** A person's own working copies of reports. Nothing here changes any record. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("report-workspaces")
export class WorkspacesController {
  constructor(private readonly service: WorkspacesService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  async list(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.service.list(user) };
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  async get(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return { data: await this.service.get(user, id) };
  }

  @Post()
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateWorkspaceDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.service.create(user, body, { ipAddress, userAgent }) };
  }

  /** An Excel or CSV file of the person's own, kept as a workspace. */
  @Post("upload")
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), limits: { fileSize: MAX_FILE, files: 1 } }))
  async upload(@CurrentUser() user: AuthenticatedUser, @UploadedFile() file: Express.Multer.File | undefined, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    if (!file) throw new BadRequestException("Choose a file to upload.");
    // The browser sends the name as UTF-8, which arrives read byte by byte.
    const originalname = Buffer.from(file.originalname, "latin1").toString("utf8");
    return { data: await this.service.upload(user, { buffer: file.buffer, originalname }, { ipAddress, userAgent }) };
  }

  @Put(":id")
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  async update(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateWorkspaceDto) {
    return { data: await this.service.update(user, id, body) };
  }

  @Delete(":id")
  @RequirePermissions(PERMISSIONS.PLATFORM_READ)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.service.remove(user, id, { ipAddress, userAgent }) };
  }

  @Post("export.xlsx")
  @RequirePermissions(PERMISSIONS.REPORTS_EXPORT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async excel(@CurrentUser() user: AuthenticatedUser, @Body() body: ExportWorkspaceDto, @Res() response: Response, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    const { buffer, filename } = await this.service.excel(user, body, { ipAddress, userAgent });
    response.setHeader("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader("content-disposition", `attachment; filename="${filename.replace(/[^A-Za-z0-9._ -]/g, "_")}"`);
    response.setHeader("cache-control", "no-store");
    response.send(buffer);
  }
}

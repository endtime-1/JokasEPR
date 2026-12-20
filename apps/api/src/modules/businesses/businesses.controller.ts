import { Body, Controller, Get, Headers, Ip, Put, UseGuards } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength } from "class-validator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { BusinessesService } from "./businesses.service";

export class BusinessModeDto {
  @IsBoolean() enabled!: boolean;
}

export class BusinessAppsDto {
  @IsString() @MaxLength(191) businessId!: string;
  /** The app pages to show, or null for all of them. */
  @IsOptional() @IsArray() @ArrayMaxSize(80) @IsString({ each: true }) @MaxLength(80, { each: true }) apps?: string[] | null;
}

@UseGuards(JwtAuthGuard)
@Controller("businesses")
export class BusinessesController {
  constructor(private readonly businesses: BusinessesService) {}

  /** The businesses the signed-in person may enter, and whether separate businesses are switched on. */
  @Get("mine")
  async mine(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.businesses.listFor(user) };
  }

  @Put("mode")
  async mode(@CurrentUser() user: AuthenticatedUser, @Body() dto: BusinessModeDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.businesses.setEnabled(user, dto.enabled, { ipAddress, userAgent }) };
  }

  @Put("apps")
  async apps(@CurrentUser() user: AuthenticatedUser, @Body() dto: BusinessAppsDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.businesses.setApps(user, dto.businessId, dto.apps ?? null, { ipAddress, userAgent }) };
  }
}

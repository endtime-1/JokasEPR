import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { CommsService } from "./comms.service";
import { LogQueryDto, SaveCampaignDto, SaveTemplateDto, SendMessageDto } from "./dto/comms.dto";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("comms")
export class CommsController {
  constructor(private readonly comms: CommsService) {}

  private async wrap<T>(p: T | Promise<T>): Promise<{ data: T }> {
    return { data: await p };
  }

  @Get("status") @RequirePermissions(PERMISSIONS.SALES_READ)
  status() { return this.wrap(this.comms.channelStatus()); }

  @Post("send") @RequirePermissions(PERMISSIONS.SALES_MANAGE)
  send(@CurrentUser() user: AuthenticatedUser, @Body() dto: SendMessageDto) { return this.wrap(this.comms.send(user, dto)); }

  @Get("log") @RequirePermissions(PERMISSIONS.SALES_READ)
  log(@CurrentUser() user: AuthenticatedUser, @Query() q: LogQueryDto) { return this.wrap(this.comms.log(user, q)); }

  @Get("templates") @RequirePermissions(PERMISSIONS.SALES_READ)
  templates(@CurrentUser() user: AuthenticatedUser) { return this.wrap(this.comms.listTemplates(user)); }

  @Put("templates") @RequirePermissions(PERMISSIONS.SALES_MANAGE)
  saveTemplate(@CurrentUser() user: AuthenticatedUser, @Body() dto: SaveTemplateDto) { return this.wrap(this.comms.saveTemplate(user, dto)); }

  @Delete("templates/:id") @RequirePermissions(PERMISSIONS.SALES_MANAGE)
  deleteTemplate(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) { return this.wrap(this.comms.deleteTemplate(user, id)); }

  @Get("audience") @RequirePermissions(PERMISSIONS.SALES_READ)
  audience(@CurrentUser() user: AuthenticatedUser, @Query("channel") channel: string, @Query("audience") audience: string, @Query("groupId") groupId?: string) {
    return this.wrap(this.comms.previewAudience(user, channel, audience, groupId));
  }

  @Get("campaigns") @RequirePermissions(PERMISSIONS.SALES_READ)
  campaigns(@CurrentUser() user: AuthenticatedUser) { return this.wrap(this.comms.listCampaigns(user)); }

  @Post("campaigns") @RequirePermissions(PERMISSIONS.SALES_MANAGE)
  createCampaign(@CurrentUser() user: AuthenticatedUser, @Body() dto: SaveCampaignDto) { return this.wrap(this.comms.createCampaign(user, dto)); }

  @Post("campaigns/:id/send") @RequirePermissions(PERMISSIONS.SALES_MANAGE)
  sendCampaign(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) { return this.wrap(this.comms.sendCampaign(user, id)); }
}

import { Body, Controller, Delete, Get, Headers, Ip, Param, ParseEnumPipe, Patch, Post, Query, Res, UseGuards } from "@nestjs/common";
import { Response } from "express";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import {
  AddPenDto,
  BatchLedgerQueryDto,
  CreateBirdWeightRecordDto,
  CreateDailyPoultryRecordDto,
  CreateEggProductionRecordDto,
  CreateFeedConsumptionRecordDto,
  CreateFlockBatchDto,
  CreateHealthObservationDto,
  CreateMedicationRecordDto,
  CreateMortalityRecordDto,
  CreatePoultryCountAdjustmentDto,
  CreatePoultryCostRecordDto,
  CreatePoultryHouseDto,
  CreatePoultryTransferDto,
  CreateVaccinationRecordDto,
  CreateFeedReceiptDto,
  UpdateFeedReceiptDto,
  FeedStockQueryDto,
  PoultryQueryDto,
  PoultryRecordType,
  UpdateBatchStatusDto,
  UpdateFlockBatchDto,
  UpdatePenDto,
  UpdatePoultryHouseDto,
  AllocateTransferPenDto,
  UpdatePoultryRecordDto,
  UpdatePoultryTransferStatusDto
} from "./dto/poultry.dto";
import { PoultryService } from "./poultry.service";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("poultry")
export class PoultryController {
  constructor(private readonly poultryService: PoultryService) {}

  @Get("dashboard")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  dashboard(@CurrentUser() user: AuthenticatedUser, @Query() query: PoultryQueryDto) {
    return this.poultryService.dashboard(user, query);
  }

  @Get("options")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  options(@CurrentUser() user: AuthenticatedUser) {
    return this.poultryService.options(user);
  }

  @Get("farms/:farmId/overview")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  farmOverview(@CurrentUser() user: AuthenticatedUser, @Param("farmId") farmId: string) {
    return this.poultryService.farmOverview(user, farmId);
  }

  // ─── Houses ───────────────────────────────────────────────────────────────

  @Get("houses")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  houses(@CurrentUser() user: AuthenticatedUser, @Query() query: PoultryQueryDto) {
    return this.poultryService.listHouses(user, query);
  }

  @Post("houses")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  createHouse(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePoultryHouseDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createHouse(user, dto, { ipAddress, userAgent });
  }

  // ─── Pens ─────────────────────────────────────────────────────────────────

  @Get("houses/:houseId/pens")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  listPens(@CurrentUser() user: AuthenticatedUser, @Param("houseId") houseId: string) {
    return this.poultryService.listPens(user, houseId);
  }

  @Post("houses/:houseId/pens")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  addPen(@CurrentUser() user: AuthenticatedUser, @Param("houseId") houseId: string, @Body() dto: AddPenDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.addPen(user, houseId, dto, { ipAddress, userAgent });
  }

  @Patch("houses/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  updateHouse(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdatePoultryHouseDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.updateHouse(user, id, dto, { ipAddress, userAgent });
  }

  @Delete("houses/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  deleteHouse(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.deleteHouse(user, id, { ipAddress, userAgent });
  }

  @Patch("pens/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  updatePen(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdatePenDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.updatePen(user, id, dto, { ipAddress, userAgent });
  }

  @Delete("pens/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  deletePen(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.deletePen(user, id, { ipAddress, userAgent });
  }

  // ─── Batches ──────────────────────────────────────────────────────────────

  @Get("flock-batches")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  flockBatches(@CurrentUser() user: AuthenticatedUser, @Query() query: PoultryQueryDto) {
    return this.poultryService.listBatches(user, query);
  }

  @Get("batches")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  batches(@CurrentUser() user: AuthenticatedUser, @Query() query: PoultryQueryDto) {
    return this.poultryService.listBatches(user, query);
  }

  @Get("batches/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  batch(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.poultryService.getBatch(user, id);
  }

  @Get("batches/:id/ledger")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  batchLedger(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Query() query: BatchLedgerQueryDto) {
    return this.poultryService.batchLedger(user, id, query);
  }

  @Post("batches")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  createBatch(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateFlockBatchDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createBatch(user, dto, { ipAddress, userAgent });
  }

  @Patch("batches/:id/status")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  updateBatchStatus(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdateBatchStatusDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.updateBatchStatus(user, id, dto, { ipAddress, userAgent });
  }

  @Patch("batches/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  updateBatch(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdateFlockBatchDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.updateBatch(user, id, dto, { ipAddress, userAgent });
  }

  @Delete("batches/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  deleteBatch(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.deleteBatch(user, id, { ipAddress, userAgent });
  }

  // ─── Records ──────────────────────────────────────────────────────────────

  @Get("records/:type")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  records(@CurrentUser() user: AuthenticatedUser, @Param("type", new ParseEnumPipe(PoultryRecordType)) type: PoultryRecordType, @Query() query: PoultryQueryDto) {
    return this.poultryService.listRecords(user, type, query);
  }

  @Get("costs")
  @RequirePermissions(PERMISSIONS.FINANCE_READ)
  costs(@CurrentUser() user: AuthenticatedUser, @Query() query: PoultryQueryDto) {
    return this.poultryService.listRecords(user, "costs", query);
  }

  @Get("daily-records/prefill")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  dailyPrefill(@CurrentUser() user: AuthenticatedUser, @Query("flockBatchId") flockBatchId: string, @Query("date") date: string, @Query("penId") penId?: string) {
    return this.poultryService.getDailyRecordPrefill(user, flockBatchId, date, penId);
  }

  @Post("daily-records")
  @RequirePermissions(PERMISSIONS.POULTRY_RECORD)
  createDaily(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateDailyPoultryRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createDailyRecord(user, dto, { ipAddress, userAgent });
  }

  @Post("mortality-records")
  @RequirePermissions(PERMISSIONS.POULTRY_RECORD)
  createMortality(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateMortalityRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createMortality(user, dto, { ipAddress, userAgent });
  }

  @Post("feed-consumption-records")
  @RequirePermissions(PERMISSIONS.POULTRY_RECORD)
  createFeed(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateFeedConsumptionRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createFeed(user, dto, { ipAddress, userAgent });
  }

  @Post("egg-production-records")
  @RequirePermissions(PERMISSIONS.POULTRY_RECORD)
  createEggs(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateEggProductionRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createEggs(user, dto, { ipAddress, userAgent });
  }

  // ─── Feed store: receipts + stock reconciliation (Poultry Supervisor) ──────

  @Get("feed-receipts")
  @RequirePermissions(PERMISSIONS.POULTRY_SUPERVISE)
  feedReceipts(@CurrentUser() user: AuthenticatedUser, @Query() query: FeedStockQueryDto) {
    return this.poultryService.listFeedReceipts(user, query);
  }

  @Post("feed-receipts")
  @RequirePermissions(PERMISSIONS.POULTRY_SUPERVISE)
  createFeedReceipt(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateFeedReceiptDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createFeedReceipt(user, dto, { ipAddress, userAgent });
  }

  @Patch("feed-receipts/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_SUPERVISE)
  updateFeedReceipt(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdateFeedReceiptDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.updateFeedReceipt(user, id, dto, { ipAddress, userAgent });
  }

  @Delete("feed-receipts/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_SUPERVISE)
  deleteFeedReceipt(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.deleteFeedReceipt(user, id, { ipAddress, userAgent });
  }

  @Get("feed-stock")
  @RequirePermissions(PERMISSIONS.POULTRY_SUPERVISE)
  feedStock(@CurrentUser() user: AuthenticatedUser, @Query() query: FeedStockQueryDto) {
    return this.poultryService.feedStock(user, query);
  }

  @Post("bird-weight-records")
  @RequirePermissions(PERMISSIONS.POULTRY_RECORD)
  createWeight(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBirdWeightRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createWeight(user, dto, { ipAddress, userAgent });
  }

  // The pen-by-pen recount sheet of one house: each pen with the batch it holds and the count the system expects.
  @Get("recount-sheet")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  recountSheet(@CurrentUser() user: AuthenticatedUser, @Query("poultryHouseId") poultryHouseId: string) {
    return this.poultryService.recountSheet(user, poultryHouseId);
  }

  @Post("count-adjustments")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  createCountAdjustment(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePoultryCountAdjustmentDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createCountAdjustment(user, dto, { ipAddress, userAgent });
  }

  @Post("medication-records")
  @RequirePermissions(PERMISSIONS.HEALTH_MANAGE)
  createMedication(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateMedicationRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createMedication(user, dto, { ipAddress, userAgent });
  }

  @Post("vaccination-records")
  @RequirePermissions(PERMISSIONS.HEALTH_MANAGE)
  createVaccination(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateVaccinationRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createVaccination(user, dto, { ipAddress, userAgent });
  }

  @Post("health-observations")
  @RequirePermissions(PERMISSIONS.HEALTH_MANAGE)
  createHealth(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateHealthObservationDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createHealthObservation(user, dto, { ipAddress, userAgent });
  }

  @Post("transfers")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  createTransfer(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePoultryTransferDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createTransfer(user, dto, { ipAddress, userAgent });
  }

  @Patch("transfers/:id/status")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  updateTransfer(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdatePoultryTransferStatusDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.updateTransferStatus(user, id, dto, { ipAddress, userAgent });
  }

  @Patch("transfers/:id/allocate-pen")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  allocateTransferPen(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: AllocateTransferPenDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.allocateTransferPen(user, id, dto, { ipAddress, userAgent });
  }

  @Post("costs")
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  createCost(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePoultryCostRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.createCost(user, dto, { ipAddress, userAgent });
  }

  @Patch("costs/:id/approve")
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  approveCost(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.approveCost(user, id, { ipAddress, userAgent });
  }

  @Patch("records/:type/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  updateRecord(@CurrentUser() user: AuthenticatedUser, @Param("type", new ParseEnumPipe(PoultryRecordType)) type: PoultryRecordType, @Param("id") id: string, @Body() dto: UpdatePoultryRecordDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.updateRecord(user, type, id, dto as Record<string, any>, { ipAddress, userAgent });
  }

  @Delete("records/:type/:id")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  softDelete(@CurrentUser() user: AuthenticatedUser, @Param("type", new ParseEnumPipe(PoultryRecordType)) type: PoultryRecordType, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.softDelete(user, type, id, { ipAddress, userAgent });
  }

  @Patch("records/:type/:id/approve")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  approveRecord(@CurrentUser() user: AuthenticatedUser, @Param("type", new ParseEnumPipe(PoultryRecordType)) type: PoultryRecordType, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.approveRecord(user, type, id, { ipAddress, userAgent });
  }

  @Post("records/:type/approve-all")
  @RequirePermissions(PERMISSIONS.POULTRY_MANAGE)
  approveRecordsBulk(@CurrentUser() user: AuthenticatedUser, @Param("type", new ParseEnumPipe(PoultryRecordType)) type: PoultryRecordType, @Query() query: PoultryQueryDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.poultryService.approveRecordsBulk(user, type, query, { ipAddress, userAgent });
  }

  @Get("reports/summary.csv")
  @RequirePermissions(PERMISSIONS.POULTRY_READ)
  async report(@CurrentUser() user: AuthenticatedUser, @Query() query: PoultryQueryDto, @Res() response: Response, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    const csv = await this.poultryService.reportCsv(user, query, { ipAddress, userAgent });
    response.setHeader("content-type", "text/csv");
    response.setHeader("content-disposition", "attachment; filename=poultry-summary.csv");
    response.send(csv);
  }
}

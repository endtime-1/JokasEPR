import { Body, Controller, Delete, Get, Headers, Ip, Param, Patch, Post, Query, Res, UseGuards } from "@nestjs/common";
import { Response } from "express";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import {
  AdjustmentQueryDto,
  ApproveStockDto,
  ApproveTransferDto,
  CreateInventoryItemDto,
  CreateWarehouseLocationDto,
  InventoryQueryDto,
  MergeWarehouseDto,
  MobileStockMovementDto,
  ReceiveTransferDto,
  RefreshAlertsDto,
  RejectTransferDto,
  ReleaseReservationDto,
  ResolveDiscrepancyDto,
  SetReorderLevelDto,
  StockAdjustmentDto,
  StockInDto,
  StockOutDto,
  StockReservationDto,
  StockTransferDto,
  TransferQueryDto,
  UpdateInventoryItemDto,
  UpdateWarehouseLocationDto
} from "./dto/inventory.dto";
import { InventoryService } from "./inventory.service";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("inventory")
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get("dashboard")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  dashboard(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventoryService.dashboard(user, query);
  }

  @Get("options")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  options(@CurrentUser() user: AuthenticatedUser) {
    return this.inventoryService.options(user);
  }

  @Get("products")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  products(@CurrentUser() user: AuthenticatedUser, @Query("type") type?: string) {
    return this.inventoryService.listProducts(user, type);
  }

  @Get("items")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  items(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventoryService.listItems(user, query);
  }

  @Post("items")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  createItem(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateInventoryItemDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.createItem(user, dto, { ipAddress, userAgent });
  }

  @Patch("items/:id")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  updateItem(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdateInventoryItemDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.updateItem(user, id, dto, { ipAddress, userAgent });
  }

  @Delete("items/:id")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  deleteItem(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.deleteItem(user, id, { ipAddress, userAgent });
  }

  @Post("stock-movements")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  createStockMovement(@CurrentUser() user: AuthenticatedUser, @Body() dto: MobileStockMovementDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.createStockMovement(user, dto, { ipAddress, userAgent });
  }

  @Post("stock-in")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  stockIn(@CurrentUser() user: AuthenticatedUser, @Body() dto: StockInDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.stockIn(user, dto, { ipAddress, userAgent });
  }

  @Post("stock-out")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  stockOut(@CurrentUser() user: AuthenticatedUser, @Body() dto: StockOutDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.stockOut(user, dto, { ipAddress, userAgent });
  }

  @Get("transfers")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  listTransfers(@CurrentUser() user: AuthenticatedUser, @Query() query: TransferQueryDto) {
    return this.inventoryService.listTransfers(user, query);
  }

  @Post("transfers")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  transfer(@CurrentUser() user: AuthenticatedUser, @Body() dto: StockTransferDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.transfer(user, dto, { ipAddress, userAgent });
  }

  @Patch("transfers/:id/approve")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  approveTransfer(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: ApproveTransferDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.approveTransfer(user, id, dto, { ipAddress, userAgent });
  }

  @Patch("transfers/:id/reject")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  rejectTransfer(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: RejectTransferDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.rejectTransfer(user, id, dto, { ipAddress, userAgent });
  }

  @Patch("transfers/:id/receive")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  receiveTransfer(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: ReceiveTransferDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.receiveTransfer(user, id, dto, { ipAddress, userAgent });
  }

  @Patch("transfers/:id/cancel")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  cancelTransfer(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.cancelTransfer(user, id, { ipAddress, userAgent });
  }

  @Get("transfer-discrepancies")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  listDiscrepancies(@CurrentUser() user: AuthenticatedUser) {
    return this.inventoryService.listDiscrepancies(user);
  }

  @Patch("transfer-discrepancies/:id/resolve")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  resolveDiscrepancy(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: ResolveDiscrepancyDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.resolveDiscrepancy(user, id, dto, { ipAddress, userAgent });
  }

  @Get("warehouse-overlap")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  warehouseOverlap(@CurrentUser() user: AuthenticatedUser) {
    return this.inventoryService.warehouseOverlap(user);
  }

  @Post("warehouses/:id/merge")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  mergeWarehouse(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: MergeWarehouseDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.mergeWarehouse(user, id, dto, { ipAddress, userAgent });
  }

  @Get("adjustments")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  adjustments(@CurrentUser() user: AuthenticatedUser, @Query() query: AdjustmentQueryDto) {
    return this.inventoryService.listAdjustments(user, query);
  }

  @Post("adjustments")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  adjustment(@CurrentUser() user: AuthenticatedUser, @Body() dto: StockAdjustmentDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.createAdjustment(user, dto, { ipAddress, userAgent });
  }

  @Patch("adjustments/:id/approve")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  approveAdjustment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: ApproveStockDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.approveAdjustment(user, id, dto, { ipAddress, userAgent });
  }

  @Post("reservations")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  reserve(@CurrentUser() user: AuthenticatedUser, @Body() dto: StockReservationDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.reserve(user, dto, { ipAddress, userAgent });
  }

  @Patch("reservations/:id/release")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  releaseReservation(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: ReleaseReservationDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.releaseReservation(user, id, dto, { ipAddress, userAgent });
  }

  @Get("locations")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  locations(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventoryService.listLocations(user, query);
  }

  @Post("locations")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  createLocation(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateWarehouseLocationDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.createLocation(user, dto, { ipAddress, userAgent });
  }

  @Patch("locations/:id")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  updateLocation(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdateWarehouseLocationDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.updateLocation(user, id, dto, { ipAddress, userAgent });
  }

  @Delete("locations/:id")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  deleteLocation(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.inventoryService.deleteLocation(user, id, { ipAddress, userAgent });
  }

  @Post("reorder-levels")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  setReorderLevel(@CurrentUser() user: AuthenticatedUser, @Body() dto: SetReorderLevelDto) {
    return this.inventoryService.setReorderLevel(user, dto);
  }

  @Get("movements")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  movements(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventoryService.movements(user, query);
  }

  @Get("stock-card")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  stockCard(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventoryService.stockCard(user, query);
  }

  @Get("low-stock")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  lowStock(@CurrentUser() user: AuthenticatedUser) {
    return this.inventoryService.lowStock(user);
  }

  @Get("expiry-alerts")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  expiryAlerts(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventoryService.expiryAlerts(user, query);
  }

  @Post("expiry-alerts/refresh")
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  refreshExpiryAlerts(@CurrentUser() user: AuthenticatedUser, @Body() dto: RefreshAlertsDto) {
    return this.inventoryService.refreshExpiryAlerts(user, dto);
  }

  @Get("valuation")
  @RequirePermissions(PERMISSIONS.FINANCE_READ)
  valuation(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventoryService.valuation(user, query);
  }

  @Get("warehouses-overview")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  warehousesOverview(@CurrentUser() user: AuthenticatedUser) {
    return this.inventoryService.warehousesOverview(user);
  }

  @Get("warehouses/:warehouseId")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  warehouseView(@CurrentUser() user: AuthenticatedUser, @Param("warehouseId") warehouseId: string, @Query() query: InventoryQueryDto) {
    return this.inventoryService.warehouseView(user, warehouseId, query);
  }

  @Get("farms/:farmId")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  farmView(@CurrentUser() user: AuthenticatedUser, @Param("farmId") farmId: string) {
    return this.inventoryService.farmView(user, farmId);
  }

  @Get("production-sites/:productionSiteId")
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  productionSiteView(@CurrentUser() user: AuthenticatedUser, @Param("productionSiteId") productionSiteId: string) {
    return this.inventoryService.productionSiteView(user, productionSiteId);
  }

  @Get("reports/valuation.csv")
  @RequirePermissions(PERMISSIONS.FINANCE_READ)
  async report(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto, @Res() response: Response, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    const csv = await this.inventoryService.reportCsv(user, query, { ipAddress, userAgent });
    response.setHeader("content-type", "text/csv");
    response.setHeader("content-disposition", "attachment; filename=inventory-valuation.csv");
    response.send(csv);
  }
}

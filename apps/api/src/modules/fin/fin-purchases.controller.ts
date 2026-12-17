import { Body, Controller, Delete, Get, Headers, Ip, Param, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import type { Response } from "express";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import { BillQueryDto, CreateBillDto, CreateDebitNoteDto, CreateExpenseDto, ExpenseQueryDto, PayBillsDto, PurchaseSettingsDto, RejectExpenseDto, UpdateBillDto, VoidDto } from "./dto/fin-purchases.dto";
import { ATTACHMENT_MAX_BYTES, FinAttachmentsService } from "./fin-attachments.service";
import { FinDebitNotesService } from "./fin-debit-notes.service";
import { FinExpensesService } from "./fin-expenses.service";
import { FinBillsService } from "./fin-bills.service";
import { FinSupplierPaymentsService } from "./fin-supplier-payments.service";
import { mayApproveOwnWork } from "../../common/utils/own-work";

/** Finance v2 purchases: supplier bills and payments to suppliers. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("fin/purchases")
export class FinPurchasesController {
  constructor(
    private readonly bills: FinBillsService,
    private readonly payments: FinSupplierPaymentsService,
    private readonly expenses: FinExpensesService,
    private readonly debitNotes: FinDebitNotesService,
    private readonly attachments: FinAttachmentsService
  ) {}

  // ─── bills ────────────────────────────────────────────────────────────────

  @Get("bills")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async listBills(@CurrentUser() user: AuthenticatedUser, @Query() q: BillQueryDto) {
    const { rows, total, page, take, totals } = await this.bills.list(user.companyId, q);
    return { data: rows, meta: { total, page, take, totals } };
  }

  @Get("bills/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async getBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return { data: await this.bills.get(user.companyId, id) };
  }

  @Post("bills")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async createBill(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBillDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.createDraft(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Patch("bills/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async updateBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: UpdateBillDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.updateDraft(user.companyId, user.id, id, dto, { ipAddress, userAgent }) };
  }

  @Delete("bills/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async deleteBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.deleteDraft(user.companyId, user.id, id, { ipAddress, userAgent }) };
  }

  @Post("bills/:id/post")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_POST)
  async postBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    await this.bills.post(user.companyId, user.id, id, { ipAddress, userAgent });
    return { data: await this.bills.get(user.companyId, id) };
  }

  @Post("bills/:id/void")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VOID)
  async voidBill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: VoidDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.bills.voidBill(user.companyId, user.id, id, dto.reason, { ipAddress, userAgent }) };
  }

  @Get("payables")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async payables(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.bills.aged(user.companyId) };
  }

  // ─── payments to suppliers ────────────────────────────────────────────────

  @Get("payments")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async listPayments(@CurrentUser() user: AuthenticatedUser, @Query("contactId") contactId?: string, @Query("page") page?: string, @Query("take") take?: string) {
    const r = await this.payments.list(user.companyId, { contactId, page: page ? Number(page) : undefined, take: take ? Number(take) : undefined });
    return { data: r.rows, meta: { total: r.total, page: r.page, take: r.take } };
  }

  @Get("payments/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async getPayment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return { data: await this.payments.get(user.companyId, id) };
  }

  @Post("payments")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_POST)
  async pay(@CurrentUser() user: AuthenticatedUser, @Body() dto: PayBillsDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.payments.pay(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("payments/:id/void")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VOID)
  async voidPayment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: VoidDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.payments.voidPayment(user.companyId, user.id, id, dto.reason, { ipAddress, userAgent }) };
  }

  // ─── expenses ─────────────────────────────────────────────────────────────

  @Get("expenses")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async listExpenses(@CurrentUser() user: AuthenticatedUser, @Query() q: ExpenseQueryDto) {
    const { rows, total, page, take, totals } = await this.expenses.list(user.companyId, q);
    return { data: rows, meta: { total, page, take, totals } };
  }

  @Get("expenses/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async getExpense(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return { data: await this.expenses.get(user.companyId, id) };
  }

  @Post("expenses")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async createExpense(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateExpenseDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.expenses.create(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("expenses/:id/approve")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_APPROVE)
  async approveExpense(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.expenses.approve(user.companyId, user.id, id, { ipAddress, userAgent }, mayApproveOwnWork(user)) };
  }

  @Post("expenses/:id/reject")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_APPROVE)
  async rejectExpense(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: RejectExpenseDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.expenses.reject(user.companyId, user.id, id, dto.reason, { ipAddress, userAgent }) };
  }

  @Post("expenses/:id/void")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VOID)
  async voidExpense(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: VoidDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.expenses.voidExpense(user.companyId, user.id, id, dto.reason, { ipAddress, userAgent }) };
  }

  @Delete("expenses/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async deleteExpense(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.expenses.deletePending(user.companyId, user.id, id, { ipAddress, userAgent }) };
  }

  @Get("settings")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async getSettings(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.expenses.getSettings(user.companyId) };
  }

  @Put("settings")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_APPROVE)
  async setSettings(@CurrentUser() user: AuthenticatedUser, @Body() dto: PurchaseSettingsDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.expenses.setSettings(user.companyId, user.id, dto.expenseApprovalLimit, { ipAddress, userAgent }) };
  }

  // ─── debit notes ──────────────────────────────────────────────────────────

  @Get("debit-notes")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async listDebitNotes(@CurrentUser() user: AuthenticatedUser, @Query("billId") billId?: string, @Query("contactId") contactId?: string, @Query("page") page?: string, @Query("take") take?: string) {
    const r = await this.debitNotes.list(user.companyId, { billId, contactId, page: page ? Number(page) : undefined, take: take ? Number(take) : undefined });
    return { data: r.rows, meta: { total: r.total, page: r.page, take: r.take } };
  }

  @Get("debit-notes/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async getDebitNote(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return { data: await this.debitNotes.get(user.companyId, id) };
  }

  @Post("debit-notes")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_POST)
  async createDebitNote(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateDebitNoteDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.debitNotes.create(user.companyId, user.id, dto, { ipAddress, userAgent }) };
  }

  @Post("debit-notes/:id/void")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VOID)
  async voidDebitNote(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() dto: VoidDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.debitNotes.voidNote(user.companyId, user.id, id, dto.reason, { ipAddress, userAgent }) };
  }

  // ─── attachments (the file routes come first so "file" is never read as a document type) ──

  /** Every attached file in one list, with what it belongs to. */
  @Get("attachments")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async documents(@CurrentUser() user: AuthenticatedUser, @Query("type") type?: string, @Query("search") search?: string, @Query("page") page?: string) {
    return { data: await this.attachments.documents(user.companyId, { type, search, page }) };
  }

  @Get("attachments/file/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async downloadAttachment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.attachments.download(user.companyId, id);
    res.set({ "Content-Type": f.mimeType, "Content-Disposition": `inline; filename="${f.fileName.replace(/"/g, "")}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
    return new StreamableFile(f.data);
  }

  @Delete("attachments/file/:id")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  async removeAttachment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.attachments.remove(user.companyId, user.id, id, { ipAddress, userAgent }) };
  }

  @Get("attachments/:type/:entityId")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_VIEW)
  async listAttachments(@CurrentUser() user: AuthenticatedUser, @Param("type") type: string, @Param("entityId") entityId: string) {
    return { data: await this.attachments.list(user.companyId, type.toUpperCase(), entityId) };
  }

  @Post("attachments/:type/:entityId")
  @RequirePermissions(PERMISSIONS.FIN_PURCHASES_CREATE)
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), limits: { fileSize: ATTACHMENT_MAX_BYTES, files: 1 } }))
  async addAttachment(@CurrentUser() user: AuthenticatedUser, @Param("type") type: string, @Param("entityId") entityId: string, @UploadedFile() file: { originalname?: string; buffer?: Buffer } | undefined, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return { data: await this.attachments.add(user.companyId, user.id, type.toUpperCase(), entityId, file, { ipAddress, userAgent }) };
  }
}

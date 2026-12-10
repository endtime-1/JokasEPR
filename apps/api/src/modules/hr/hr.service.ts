import { BadRequestException, ConflictException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException, Optional } from "@nestjs/common";
import { Response } from "express";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";
import { Prisma, EmployeeStatus, TaskStatus, PayrollStatus, HRPerformanceStatus, LeaveStatus } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { LedgerService } from "../finance/ledger.service";
import { EmailService } from "../notifications/email.service";
import { NotificationsService } from "../notifications/notifications.service";
import { PrismaService } from "../prisma/prisma.service";
import { sanitizeFormulaCell } from "../../common/utils/csv";
import { validateEnumFilter } from "../../common/utils/validate-enum-filter";
import { nextRef } from "../../common/next-ref";
import { roundMoney } from "../../common/utils/money";
import { createLimiter } from "../../common/concurrency-limit";
import { getCompanyBranding, CompanyBranding } from "../../common/company-branding";
import { renderCompanyPdfHeader } from "../../common/pdf-company-header";
import {
  AssignTaskDto,
  BulkAttendanceDto,
  CheckInSelfDto,
  CheckOutSelfDto,
  ComputePayrollDto,
  CreateDepartmentAssignmentDto,
  CreateEmployeeDocumentDto,
  CreateEmployeeDto,
  CreateEmployeeRoleDto,
  CreateLeaveRequestDto,
  CreateLeavePolicyDto,
  CreatePayrollRecordDto,
  CreatePerformanceRecordDto,
  CreatePublicHolidayDto,
  CreateShiftDto,
  CreateTaskDto,
  CreateTrainingRecordDto,
  HRQueryDto,
  InitializeLeaveBalanceDto,
  RecordAttendanceDto,
  ReviewLeaveRequestDto,
  ReviewPerformanceDto,
  UpdateAssignmentStatusDto,
  UpdateEmployeeDto,
  UpdateEmployeeRoleDto,
  UpdateLeavePolicyDto,
  UpdateShiftDto,
  UpdateTaskDto,
  UpdateTaskStatusDto,
  BulkPayrollRunDto,
  PayrollPrefillQueryDto,
  CreateDisciplinaryDto,
  CreateGrievanceDto,
  ResolveGrievanceDto,
  CreateTrainingCourseDto,
  UpdateTrainingCourseDto,
  CreateSalaryBandDto,
  UpdateSalaryBandDto,
  CreateJobPostingDto,
  UpdateJobPostingDto,
  CreateJobApplicationDto,
  UpdateApplicationStatusDto,
  CreateOnboardingItemDto,
  CreatePeerReviewDto,
  CreateApprovalChainDto,
  UpdateApprovalChainDto,
  ComplianceReportQueryDto,
} from "./dto/hr.dto";
import { mayApproveOwnWork, refuseOwnWork } from "../../common/utils/own-work";

type RequestContext = { ipAddress?: string; userAgent?: string };

function num(v: unknown) {
  return Number(v ?? 0);
}

// (M17) The bands below are hardcoded to Ghana's 2024 fiscal-year budget —
// Ghana's PAYE bands are revised in most annual budgets, so this table
// silently drifts out of date with no error, no crash, nothing to notice.
// Rather than guess at unverified updated figures, computePaye flags when
// the current year has moved past the year this table was last confirmed
// current, so Finance/HR know to verify against the current GRA schedule
// before trusting the numbers.
const PAYE_BANDS_TAX_YEAR = 2024;

// Shared shape for buildPayslipPdf/renderPayslipPdf/bulkEmailPayslips — see
// the DB stability audit (2026-08-16) comment on renderPayslipPdf for why
// this was split out.
type PayslipPdfRow = Prisma.PayrollRecordGetPayload<{
  include: {
    employee: { select: { ssnitNumber: true; tinNumber: true; bankName: true; bankAccount: true; email: true } };
    company: { select: { name: true } };
  };
}>;

export type LetterKind = "appointment" | "employment-certificate" | "disciplinary" | "grievance";
export const LETTER_KINDS: LetterKind[] = ["appointment", "employment-certificate", "disciplinary", "grievance"];
type LetterDraft = { title: string; body: string; filename: string; employeeId: string };

@Injectable()
export class HRService {
  private readonly logger = new Logger(HRService.name);

  // Medium (DB stability audit, 2026-08-16): caps how many payslip
  // renders + SMTP sends bulkEmailPayslips runs at once — see its own
  // comment for the full reasoning.
  private readonly bulkPayslipLimit = createLimiter(5);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly email: EmailService,
    private readonly notifications: NotificationsService,
    // Optional so unit tests can build the service without it; in the app it is always provided.
    @Optional() private readonly ledger?: LedgerService,
  ) {}

  // This module had NO branch/farm/warehouse/site scoping anywhere — every
  // method filtered only by companyId, so any HR_READ/HR_MANAGE holder, even
  // one meant to be restricted to a single branch, could read and edit every
  // employee, payslip, disciplinary record, and grievance company-wide.
  // Applied to the most sensitive surfaces (employee records, payroll,
  // disciplinary, grievances) following the same OR-null-or-allowed
  // convention used elsewhere (quality.service.ts, finance.service.ts).
  // The usual employee scope, plus an optional branch chosen on screen
  // ("show me this branch only") — so HR lists can be split by branch.
  private employeeInBranch(user: AuthenticatedUser, branchId?: string): Record<string, unknown> {
    const scope = this.employeeScope(user);
    return branchId ? { AND: [scope, { branchId }] } : scope;
  }

  private employeeScope(user: AuthenticatedUser): Record<string, unknown> {
    if (user.hasGlobalAccess) return {};
    const and: Record<string, unknown>[] = [];
    if (user.branchIds.length) and.push({ OR: [{ branchId: null }, { branchId: { in: user.branchIds } }] });
    if (user.farmIds.length) and.push({ OR: [{ farmId: null }, { farmId: { in: user.farmIds } }] });
    if (user.warehouseIds.length) and.push({ OR: [{ warehouseId: null }, { warehouseId: { in: user.warehouseIds } }] });
    if (user.productionSiteIds.length) and.push({ OR: [{ productionSiteId: null }, { productionSiteId: { in: user.productionSiteIds } }] });
    return and.length ? { AND: and } : {};
  }

  private assertEmployeeInScope(user: AuthenticatedUser, employee: { branchId?: string | null; farmId?: string | null; warehouseId?: string | null; productionSiteId?: string | null }) {
    if (user.hasGlobalAccess) return;
    const checks: Array<[string | null | undefined, string[]]> = [
      [employee.branchId, user.branchIds],
      [employee.farmId, user.farmIds],
      [employee.warehouseId, user.warehouseIds],
      [employee.productionSiteId, user.productionSiteIds]
    ];
    for (const [id, allowed] of checks) {
      if (id && allowed.length && !allowed.includes(id)) {
        throw new ForbiddenException("You do not have access to this employee's assigned location.");
      }
    }
  }

  // M13: self-service previously resolved "which employee am I" via
  // companyId + email — Employee.email has no unique constraint, so two
  // employees sharing or mistyping an email could bind a login to the wrong
  // person's attendance, leave balance, and payslips, on every single call.
  // userId is the correct binding (unique FK built for exactly this) but
  // nothing in the app populates it yet, so a hard cutover to userId-only
  // would break self-service for every employee. This tries userId first,
  // falls back to the email match only for employees not yet linked, and
  // self-heals the link on first successful match so future lookups for
  // that user become unambiguous.
  private async findMyEmployee<T extends Prisma.EmployeeSelect>(
    user: AuthenticatedUser,
    select: T
  ): Promise<Prisma.EmployeeGetPayload<{ select: T }> | null> {
    const byUserId = await this.prisma.employee.findFirst({
      where: { companyId: user.companyId, userId: user.id, deletedAt: null },
      select
    });
    if (byUserId) return byUserId;

    const unlinked = await this.prisma.employee.findFirst({
      where: { companyId: user.companyId, email: user.email, userId: null, deletedAt: null },
      select: { id: true }
    });
    if (!unlinked) return null;

    await this.prisma.employee.update({ where: { id: unlinked.id }, data: { userId: user.id } }).catch(() => {});
    return this.prisma.employee.findFirst({ where: { id: unlinked.id }, select });
  }

  // â"€â"€â"€ Dashboard â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async dashboard(user: AuthenticatedUser, query: { startDate?: string; endDate?: string } = {}) {
    const cid = user.companyId;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // With no period, attendance means today. With a period, it covers every day in that range.
    const attendanceDay = query.startDate || query.endDate
      ? { gte: query.startDate ? new Date(query.startDate) : undefined, lte: query.endDate ? new Date(`${query.endDate.slice(0, 10)}T23:59:59.999Z`) : undefined }
      : { gte: today };

    try {
    // Split 14 original queries into 3 sequential batches of ≤5 to stay within
    // Hostinger's 5-connection pool. Running all 14 in one Promise.all exhausted
    // the pool and caused the dashboard to time out.
    //
    // Deliberately no per-query .catch() here (M1): swallowing individual query
    // failures into 0/[] made a genuine DB error indistinguishable from "no
    // data" and rendered a dashboard that silently looked empty/wrong instead
    // of erroring. Let failures propagate to the outer catch below, which
    // surfaces a real 500 instead of fabricated zeros.
    const [totalEmployees, activeEmployees, onLeave, todayPresent, todayAbsent] = await Promise.all([
      this.prisma.employee.count({ where: { companyId: cid, deletedAt: null } }),
      this.prisma.employee.count({ where: { companyId: cid, deletedAt: null, status: "ACTIVE" } }),
      this.prisma.employee.count({ where: { companyId: cid, deletedAt: null, status: "ON_LEAVE" } }),
      this.prisma.attendanceRecord.count({ where: { companyId: cid, date: attendanceDay, status: "PRESENT" } }),
      this.prisma.attendanceRecord.count({ where: { companyId: cid, date: attendanceDay, status: "ABSENT" } }),
    ]);

    const [todayTotalAttendance, openTasks, urgentTasks, pendingPayroll, openLeaveRequests] = await Promise.all([
      this.prisma.attendanceRecord.count({ where: { companyId: cid, date: attendanceDay } }),
      this.prisma.task.count({ where: { companyId: cid, deletedAt: null, status: { in: ["OPEN", "IN_PROGRESS"] } } }),
      this.prisma.task.count({ where: { companyId: cid, deletedAt: null, status: "OPEN", priority: "URGENT" } }),
      this.prisma.payrollRecord.count({ where: { companyId: cid, deletedAt: null, status: "DRAFT" } }),
      this.prisma.leaveRequest.count({ where: { companyId: cid, deletedAt: null, status: "PENDING" } }),
    ]);

    const [recentLeaveRequests, recentEmployees, recentTasks] = await Promise.all([
      this.prisma.leaveRequest.findMany({ where: { companyId: cid, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, reference: true, employeeName: true, leaveType: true, startDate: true, endDate: true, daysRequested: true, status: true, createdAt: true } }),
      this.prisma.employee.findMany({ where: { companyId: cid, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 8, select: { id: true, code: true, fullName: true, status: true, photoUrl: true, employeeRole: { select: { name: true } }, branch: { select: { name: true } } } }),
      this.prisma.task.findMany({ where: { companyId: cid, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 8, select: { id: true, title: true, priority: true, status: true, dueDate: true, assignments: { select: { id: true, employeeId: true, employee: { select: { fullName: true } } } } } }),
    ]);

    const attendanceRate = todayTotalAttendance > 0 ? (todayPresent / todayTotalAttendance * 100) : 0;

    return {
      data: {
        totalEmployees,
        activeEmployees,
        onLeave,
        presentToday: todayPresent,
        absentToday: todayAbsent,
        attendanceRate,
        openLeaveRequests,
        recentLeaveRequests,
        openTasks,
        urgentTasks,
        pendingPayroll,
        recentEmployees,
        recentTasks,
      },
    };
    } catch (e: any) {
      console.error("[HR dash:outer]", e?.message, e?.stack);
      throw new InternalServerErrorException(e?.message || "HR dashboard failed to load");
    }
  }

  // â"€â"€â"€ Options â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async options(user: AuthenticatedUser) {
    const cid = user.companyId;
    const [branches, farms, warehouses, productionSites, employeeRoles, shifts, employees, bankAccounts] = await Promise.all([
      this.prisma.branch.findMany({ where: { companyId: cid, deletedAt: null }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.farm.findMany({ where: { companyId: cid, deletedAt: null }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.warehouse.findMany({ where: { companyId: cid, deletedAt: null }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.productionSite.findMany({ where: { companyId: cid, deletedAt: null }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.employeeRole.findMany({ where: { companyId: cid, deletedAt: null, isActive: true }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.shift.findMany({ where: { companyId: cid, deletedAt: null, isActive: true }, select: { id: true, code: true, name: true, startTime: true, endTime: true }, orderBy: { name: "asc" } }),
      this.prisma.employee.findMany({ where: { companyId: cid, deletedAt: null, status: "ACTIVE" }, select: { id: true, code: true, fullName: true }, orderBy: { fullName: "asc" } }),
      this.prisma.bankAccount.findMany({ where: { companyId: cid, deletedAt: null, isActive: true }, select: { id: true, accountName: true, bankName: true }, orderBy: { accountName: "asc" } }),
    ]);
    return { data: { branches, farms, warehouses, productionSites, employeeRoles, shifts, employees, bankAccounts } };
  }

  // â"€â"€â"€ Employee Roles â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async listEmployeeRoles(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.employeeRole.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        ...(query.search ? { OR: [{ name: { contains: query.search } }, { code: { contains: query.search } }] } : {}),
      },
      include: { _count: { select: { employees: true } } },
      orderBy: { name: "asc" },
      take: 200,
    });
    return { data: rows };
  }

  async createEmployeeRole(user: AuthenticatedUser, dto: CreateEmployeeRoleDto, ctx: RequestContext) {
    const exists = await this.prisma.employeeRole.findUnique({ where: { companyId_code: { companyId: user.companyId, code: dto.code } } });
    if (exists) throw new BadRequestException(`Role code "${dto.code}" already exists`);

    const row = await this.prisma.employeeRole.create({ data: { companyId: user.companyId, createdById: user.id, ...dto } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "EmployeeRole", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  // â"€â"€â"€ Employees â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async listEmployees(user: AuthenticatedUser, query: HRQueryDto) {
    const where = {
      companyId: user.companyId,
      deletedAt: null,
      ...this.employeeScope(user),
      ...(query.status ? { status: validateEnumFilter(query.status, Object.values(EmployeeStatus)) as never } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.search ? { OR: [{ fullName: { contains: query.search } }, { code: { contains: query.search } }, { phone: { contains: query.search } }] } : {}),
    };
    // M14: page/take are now actually honored instead of declared-and-ignored.
    // take keeps defaulting to 500 (the old hard cap) when the caller doesn't
    // ask for pagination, so the un-paginated admin UI is unaffected; a
    // caller that does pass page/take can now reach employees past 500.
    const take = query.take ?? 500;
    const page = query.page ?? 1;
    const [rows, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        select: {
          id: true,
          code: true,
          fullName: true,
          status: true,
          phone: true,
          startDate: true,
          photoUrl: true,
          email: true,
          employeeRoleId: true,
          branchId: true,
          farmId: true,
          employeeRole: { select: { name: true, code: true } },
          branch: { select: { name: true } },
          farm: { select: { name: true } },
        },
        orderBy: { fullName: "asc" },
        skip: (page - 1) * take,
        take,
      }),
      this.prisma.employee.count({ where })
    ]);
    this.logger.log(`[listEmployees] companyId=${user.companyId} found=${rows.length} total=${total}`);
    return { data: rows, meta: { total, page, take, totalPages: Math.max(1, Math.ceil(total / take)) } };
  }

  async getMyEmployee(user: AuthenticatedUser) {
    const emp = await this.findMyEmployee(user, {
      id: true, code: true, fullName: true, email: true, phone: true, photoUrl: true,
      employeeRole: { select: { name: true, code: true } },
      branch: { select: { id: true, name: true, code: true } },
      farm: { select: { id: true, name: true, code: true } },
    });
    return {
      data: {
        id:           emp?.id ?? user.id,
        fullName:     emp?.fullName ?? user.fullName,
        email:        emp?.email ?? user.email,
        phone:        emp?.phone ?? null,
        code:         emp?.code ?? null,
        roles:        user.roles,
        branch:       emp?.branch ?? null,
        farm:         emp?.farm ?? null,
        employeeRole: emp?.employeeRole ?? null,
      },
    };
  }

  async updateMyEmployee(user: AuthenticatedUser, dto: { phone?: string }, ctx: RequestContext) {
    const emp = await this.findMyEmployee(user, { id: true });
    if (!emp) throw new NotFoundException("No employee record linked to your account");
    await this.prisma.employee.update({ where: { id: emp.id }, data: { phone: dto.phone, updatedById: user.id }, select: { id: true } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Employee", entityId: emp.id, action: "UPDATE", ...ctx });
    return this.getMyEmployee(user);
  }

  async getEmployee(user: AuthenticatedUser, id: string) {
    const row = await this.prisma.employee.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null, ...this.employeeScope(user) },
      select: {
        id: true, companyId: true, userId: true, code: true,
        firstName: true, lastName: true, fullName: true,
        dateOfBirth: true, gender: true, phone: true, email: true,
        address: true, nationalId: true, startDate: true, endDate: true,
        status: true, employeeRoleId: true, branchId: true, farmId: true,
        warehouseId: true, productionSiteId: true, managerId: true,
        basicSalary: true, bankName: true, bankAccount: true,
        ssnitNumber: true, tinNumber: true,
        emergencyContactName: true, emergencyContactPhone: true,
        notes: true, photoUrl: true,
        createdById: true, updatedById: true, createdAt: true, updatedAt: true, deletedAt: true,
        employeeRole: { select: { id: true, code: true, name: true } },
        branch: { select: { name: true } },
        farm: { select: { name: true } },
        warehouse: { select: { name: true } },
        productionSite: { select: { name: true } },
        attendanceRecords: {
          orderBy: { date: "desc" }, take: 30,
          select: { id: true, date: true, status: true, checkInTime: true, checkOutTime: true, hoursWorked: true, overtimeHours: true, notes: true, createdAt: true },
        },
        taskAssignments: {
          where: { status: { notIn: ["COMPLETED", "REJECTED"] } },
          select: { id: true, status: true, task: { select: { title: true, priority: true, dueDate: true } } },
        },
        payrollRecords: {
          where: { deletedAt: null }, orderBy: { createdAt: "desc" }, take: 6,
          select: { id: true, reference: true, period: true, basicSalary: true, grossPay: true, netPay: true, status: true, paymentDate: true, createdAt: true },
        },
        trainingRecords: {
          where: { deletedAt: null }, orderBy: { trainingDate: "desc" }, take: 10,
          select: { id: true, title: true, trainingDate: true, outcome: true, certificate: true, notes: true, courseId: true, certificateExpiry: true, createdAt: true },
        },
        performanceRecords: {
          where: { deletedAt: null }, orderBy: { period: "desc" }, take: 6,
          select: { id: true, period: true, overallRating: true, status: true, reviewerId: true, createdAt: true },
        },
        departmentAssignments: {
          orderBy: { startDate: "desc" },
          select: { id: true, department: true, startDate: true, endDate: true, isPrimary: true, notes: true },
        },
      },
    });
    if (!row) throw new NotFoundException("Employee not found");
    return { data: row };
  }

  // L5: dateOfBirth/startDate were only checked for well-formed date-string
  // format (@IsDateString), with no sanity range — a dateOfBirth of 1800 or
  // 2200, or a startDate decades in the past/future, passed validation
  // untouched.
  private assertSaneEmployeeDates(dateOfBirth?: string, startDate?: string) {
    const now = new Date();
    if (dateOfBirth) {
      const dob = new Date(dateOfBirth);
      const hundredYearsAgo = new Date(now.getFullYear() - 100, now.getMonth(), now.getDate());
      if (dob > now) throw new BadRequestException("dateOfBirth cannot be in the future.");
      if (dob < hundredYearsAgo) throw new BadRequestException("dateOfBirth is more than 100 years ago — please check the value.");
    }
    if (startDate) {
      const start = new Date(startDate);
      // Generous on the past end — companies onboarding historical records
      // may have employees who started decades ago — but a real hire date
      // can't reasonably predate the company itself by a century, and
      // shouldn't be more than a year out.
      const sixtyYearsAgo = new Date(now.getFullYear() - 60, now.getMonth(), now.getDate());
      const oneYearFromNow = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate());
      if (start < sixtyYearsAgo) throw new BadRequestException("startDate is more than 60 years in the past — please check the value.");
      if (start > oneYearFromNow) throw new BadRequestException("startDate is more than a year in the future — please check the value.");
    }
  }

  async createEmployee(user: AuthenticatedUser, dto: CreateEmployeeDto, ctx: RequestContext) {
    const exists = await this.prisma.employee.findUnique({ where: { companyId_code: { companyId: user.companyId, code: dto.code } }, select: { id: true } });
    if (exists) throw new BadRequestException(`Employee code "${dto.code}" already exists`);
    this.assertSaneEmployeeDates(dto.dateOfBirth, dto.startDate);

    const fullName = `${dto.firstName} ${dto.lastName}`;
    const row = await this.prisma.employee.create({
      data: {
        companyId: user.companyId,
        createdById: user.id,
        ...(dto as any),
        fullName,
        startDate: new Date(dto.startDate),
        dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined,
        basicSalary: dto.basicSalary,
      },
      select: { id: true, code: true, fullName: true, status: true, startDate: true, email: true, phone: true, photoUrl: true, employeeRoleId: true, branchId: true, createdAt: true },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Employee", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async updateEmployee(user: AuthenticatedUser, id: string, dto: UpdateEmployeeDto, ctx: RequestContext) {
    const row = await this.prisma.employee.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, select: { id: true, firstName: true, lastName: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!row) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, row);
    this.assertSaneEmployeeDates(dto.dateOfBirth, undefined);

    const fullName = dto.firstName || dto.lastName
      ? `${dto.firstName ?? row.firstName} ${dto.lastName ?? row.lastName}`
      : undefined;

    const updated = await this.prisma.employee.update({
      where: { id },
      data: { updatedById: user.id, ...(dto as any), ...(fullName ? { fullName } : {}), dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined },
      select: { id: true, code: true, fullName: true, firstName: true, lastName: true, phone: true, email: true, status: true, startDate: true, photoUrl: true, employeeRoleId: true, branchId: true, farmId: true, updatedAt: true },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Employee", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async uploadEmployeePhoto(user: AuthenticatedUser, id: string, filename: string) {
    const row = await this.prisma.employee.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, select: { id: true } });
    if (!row) throw new NotFoundException("Employee not found");
    const photoUrl = `/api/v1/uploads/employees/${filename}`;
    await this.prisma.employee.update({ where: { id }, data: { photoUrl }, select: { id: true } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Employee", entityId: id, action: "UPDATE", summary: "Updated employee photo" });
    return { data: { photoUrl } };
  }

  // â"€â"€â"€ Attendance â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async listAttendance(user: AuthenticatedUser, query: HRQueryDto) {
    // AttendanceRecord has no location fields of its own — scoped via its employee relation.
    const where: Record<string, unknown> = { companyId: user.companyId, employee: this.employeeInBranch(user, query.branchId) };
    if (query.employeeId) where.employeeId = query.employeeId;
    if (query.status) where.status = query.status;
    if (query.dateFrom || query.dateTo) {
      where.date = {
        ...(query.dateFrom ? { gte: new Date(query.dateFrom) } : {}),
        ...(query.dateTo ? { lte: new Date(query.dateTo) } : {}),
      };
    }

    const rows = await this.prisma.attendanceRecord.findMany({
      where,
      select: {
        id: true, companyId: true, employeeId: true, date: true, status: true,
        checkInTime: true, checkOutTime: true, hoursWorked: true, overtimeHours: true,
        shiftId: true, notes: true, recordedById: true, createdAt: true, updatedAt: true,
        employee: { select: { fullName: true, code: true, branch: { select: { name: true } } } },
        shift: { select: { name: true, startTime: true, endTime: true } },
      },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      take: 200,
    });
    return { data: rows };
  }

  // A person checking themselves in records "I am here now" and nothing else.
  // The date and time come from the server, status and overtime belong to HR
  // (overtime is paid), and an existing record for today is never overwritten.
  async checkInSelf(user: AuthenticatedUser, dto: CheckInSelfDto, ctx: RequestContext) {
    const employee = await this.findMyEmployee(user, { id: true });
    if (!employee) throw new NotFoundException("No employee record found for your account. Contact HR to register your email.");

    const now = new Date();
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    const select = { id: true, date: true, status: true, checkInTime: true, checkOutTime: true, hoursWorked: true, overtimeHours: true, notes: true };

    const existing = await this.prisma.attendanceRecord.findUnique({
      where: { companyId_employeeId_date: { companyId: user.companyId, employeeId: employee.id, date } },
      select,
    });
    if (existing) return { data: existing };

    const row = await this.prisma.attendanceRecord.create({
      data: {
        companyId: user.companyId,
        employeeId: employee.id,
        date,
        checkInTime: now,
        status: "PRESENT",
        geoLat: dto.geoLat ?? undefined,
        geoLon: dto.geoLon ?? undefined,
        notes: dto.notes,
        recordedById: user.id,
      } as never,
      select,
    });

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "AttendanceRecord", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async recordAttendance(user: AuthenticatedUser, dto: RecordAttendanceDto, ctx: RequestContext) {
    const employee = await this.prisma.employee.findFirst({ where: { id: dto.employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!employee) throw new NotFoundException("Employee not found");
    // H14: employeeScope()/assertEmployeeInScope() were used consistently
    // on every list/read method, but this — and roughly fifteen sibling
    // write methods — looked the target employee up by id+companyId only.
    // A branch-scoped HR manager who obtained an out-of-scope employeeId
    // (trivially, via the org chart) could record attendance for employees
    // outside their assignment.
    this.assertEmployeeInScope(user, employee);

    const date = new Date(dto.date);
    date.setHours(0, 0, 0, 0);

    const existing = await this.prisma.attendanceRecord.findUnique({
      where: { companyId_employeeId_date: { companyId: user.companyId, employeeId: dto.employeeId, date } },
      select: { id: true },
    });

    let hoursWorked: number | undefined;
    if (dto.checkInTime && dto.checkOutTime) {
      const inTime = new Date(dto.checkInTime);
      const outTime = new Date(dto.checkOutTime);
      hoursWorked = (outTime.getTime() - inTime.getTime()) / 3_600_000;
    }

    const data = {
      companyId: user.companyId,
      employeeId: dto.employeeId,
      date,
      checkInTime: dto.checkInTime ? new Date(dto.checkInTime) : undefined,
      checkOutTime: dto.checkOutTime ? new Date(dto.checkOutTime) : undefined,
      status: dto.status ?? "PRESENT",
      hoursWorked,
      shiftId: dto.shiftId,
      geoLat: dto.geoLat ?? undefined,
      geoLon: dto.geoLon ?? undefined,
      notes: dto.notes,
      recordedById: user.id,
    };

    const row = existing
      ? await this.prisma.attendanceRecord.update({ where: { id: existing.id }, data: data as never, select: { id: true, date: true, status: true, checkInTime: true, checkOutTime: true, hoursWorked: true, overtimeHours: true, notes: true } })
      : await this.prisma.attendanceRecord.create({ data: data as never, select: { id: true, date: true, status: true, checkInTime: true, checkOutTime: true, hoursWorked: true, overtimeHours: true, notes: true } });

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "AttendanceRecord", entityId: row.id, action: existing ? "UPDATE" : "CREATE", ...ctx });
    return { data: row };
  }

  async bulkRecordAttendance(user: AuthenticatedUser, dto: BulkAttendanceDto, ctx: RequestContext) {
    const date = new Date(dto.date);
    date.setHours(0, 0, 0, 0);
    const results: unknown[] = [];

    // H14: this had no scope check on any employeeId in the batch at all —
    // see recordAttendance's single-record sibling for why that matters.
    const employeeIds = [...new Set(dto.records.map((r) => r.employeeId))];
    const employees = await this.prisma.employee.findMany({ where: { id: { in: employeeIds }, companyId: user.companyId, deletedAt: null }, select: { id: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    const employeeMap = new Map(employees.map((e) => [e.id, e]));
    for (const id of employeeIds) {
      const emp = employeeMap.get(id);
      if (!emp) throw new NotFoundException(`Employee ${id} not found`);
      this.assertEmployeeInScope(user, emp);
    }

    for (const rec of dto.records) {
      let hoursWorked: number | undefined;
      if (rec.checkInTime && rec.checkOutTime) {
        const inTime = new Date(rec.checkInTime);
        const outTime = new Date(rec.checkOutTime);
        hoursWorked = (outTime.getTime() - inTime.getTime()) / 3_600_000;
      }
      const row = await this.prisma.attendanceRecord.upsert({
        where: { companyId_employeeId_date: { companyId: user.companyId, employeeId: rec.employeeId, date } },
        create: { companyId: user.companyId, employeeId: rec.employeeId, date, status: rec.status, checkInTime: rec.checkInTime ? new Date(rec.checkInTime) : undefined, checkOutTime: rec.checkOutTime ? new Date(rec.checkOutTime) : undefined, hoursWorked, shiftId: rec.shiftId, notes: rec.notes, recordedById: user.id },
        update: { status: rec.status, checkInTime: rec.checkInTime ? new Date(rec.checkInTime) : undefined, checkOutTime: rec.checkOutTime ? new Date(rec.checkOutTime) : undefined, hoursWorked, shiftId: rec.shiftId, notes: rec.notes, recordedById: user.id },
        select: { id: true, date: true, status: true, checkInTime: true, checkOutTime: true, hoursWorked: true },
      });
      results.push(row);
    }

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "AttendanceRecord", entityId: "bulk", action: "CREATE", ...ctx });
    return { data: results };
  }

  // â"€â"€â"€ Shifts â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async listShifts(user: AuthenticatedUser) {
    const rows = await this.prisma.shift.findMany({
      where: { companyId: user.companyId, deletedAt: null },
      include: { branch: { select: { name: true } } },
      orderBy: { name: "asc" },
      take: 200,
    });
    return { data: rows };
  }

  async createShift(user: AuthenticatedUser, dto: CreateShiftDto, ctx: RequestContext) {
    const exists = await this.prisma.shift.findUnique({ where: { companyId_code: { companyId: user.companyId, code: dto.code } } });
    if (exists) throw new BadRequestException(`Shift code "${dto.code}" already exists`);

    const row = await this.prisma.shift.create({ data: { companyId: user.companyId, createdById: user.id, ...dto } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Shift", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  // â"€â"€â"€ Tasks â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async myTasks(user: AuthenticatedUser) {
    const employee = await this.findMyEmployee(user, { id: true });

    if (!employee) return { data: [] };

    const assignments = await this.prisma.taskAssignment.findMany({
      where: { companyId: user.companyId, employeeId: employee.id, status: { not: "CANCELLED" as never } },
      include: {
        task: {
          include: {
            farm:   { select: { name: true } },
            branch: { select: { name: true } },
          },
        },
      },
      orderBy: [{ task: { dueDate: "asc" } }, { createdAt: "desc" }],
      take: 50,
    });

    return {
      data: assignments.map((a) => ({
        id:          a.id,
        title:       a.task.title,
        description: a.task.description,
        status:      a.status,
        priority:    a.task.priority,
        dueDate:     a.task.dueDate?.toISOString(),
        farm:        a.task.farm,
        notes:       a.notes,
      })),
    };
  }

  async listTasks(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.task.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        ...(query.status ? { status: validateEnumFilter(query.status, Object.values(TaskStatus)) as never } : {}),
        ...(query.priority ? { priority: query.priority as never } : {}),
        ...(query.branchId ? { branchId: query.branchId } : {}),
        ...(query.search ? { OR: [{ title: { contains: query.search } }, { taskType: { contains: query.search } }] } : {}),
      },
      include: {
        branch: { select: { name: true } },
        farm: { select: { name: true } },
        assignments: { include: { employee: { select: { fullName: true, code: true } } } },
      },
      orderBy: [{ priority: "asc" }, { dueDate: "asc" }, { createdAt: "desc" }],
      take: 500,
    });
    return { data: rows };
  }

  async getTask(user: AuthenticatedUser, id: string) {
    const row = await this.prisma.task.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null },
      include: {
        branch: { select: { name: true } },
        farm: { select: { name: true } },
        productionSite: { select: { name: true } },
        assignedBy: { select: { fullName: true } },
        assignments: { include: { employee: { select: { id: true, fullName: true, code: true } }, assignedBy: { select: { fullName: true } } } },
      },
    });
    if (!row) throw new NotFoundException("Task not found");
    return { data: row };
  }

  async createTask(user: AuthenticatedUser, dto: CreateTaskDto, ctx: RequestContext) {
    const { assigneeIds, ...taskData } = dto;
    const row = await this.prisma.task.create({
      data: {
        companyId: user.companyId,
        ...taskData,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
        assignedById: user.id,
        createdById: user.id,
        ...(assigneeIds?.length
          ? {
              assignments: {
                create: assigneeIds.map((eid) => ({ companyId: user.companyId, employeeId: eid, assignedById: user.id })),
              },
            }
          : {}),
      },
      select: { id: true, companyId: true, title: true, priority: true, status: true, dueDate: true, notes: true, createdAt: true, assignments: { select: { id: true, employeeId: true, status: true } } },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Task", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async updateTaskStatus(user: AuthenticatedUser, id: string, dto: UpdateTaskStatusDto, ctx: RequestContext) {
    const row = await this.prisma.task.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Task not found");

    // (L1) Task status is the one true edit-sync endpoint (every other sync
    // endpoint is a create, where offline/online can't conflict by design).
    // Without this, whichever edit — an offline mobile change or a
    // meanwhile online web change — happens to sync last silently wins,
    // discarding the other with no trace.
    if (dto.expectedUpdatedAt && new Date(dto.expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
      throw new ConflictException(`This task was changed by someone else since you last viewed it (now "${row.status}"). Refresh and reapply your update.`);
    }

    const updated = await this.prisma.task.update({
      where: { id },
      data: {
        status: dto.status as never,
        notes: dto.notes,
        completedAt: dto.status === "COMPLETED" ? new Date() : undefined,
        updatedById: user.id,
      },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Task", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async assignTask(user: AuthenticatedUser, dto: AssignTaskDto, ctx: RequestContext) {
    const task = await this.prisma.task.findFirst({ where: { id: dto.taskId, companyId: user.companyId, deletedAt: null } });
    if (!task) throw new NotFoundException("Task not found");

    const created = await Promise.all(
      dto.employeeIds.map((eid) =>
        this.prisma.taskAssignment.upsert({
          where: { taskId_employeeId: { taskId: dto.taskId, employeeId: eid } },
          create: { companyId: user.companyId, taskId: dto.taskId, employeeId: eid, assignedById: user.id },
          update: { status: "ASSIGNED", assignedById: user.id },
        })
      )
    );

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "TaskAssignment", entityId: dto.taskId, action: "UPDATE", ...ctx });
    return { data: created };
  }

  async updateAssignmentStatus(user: AuthenticatedUser, assignmentId: string, dto: UpdateAssignmentStatusDto, ctx: RequestContext) {
    const assignment = await this.prisma.taskAssignment.findFirst({ where: { id: assignmentId, companyId: user.companyId } });
    if (!assignment) throw new NotFoundException("Assignment not found");

    const updated = await this.prisma.taskAssignment.update({
      where: { id: assignmentId },
      data: {
        status: dto.status as never,
        notes: dto.notes,
        completedAt: dto.status === "COMPLETED" ? new Date() : undefined,
      },
    });

    // Sync task status if all assignments are complete
    if (dto.status === "COMPLETED") {
      const allAssignments = await this.prisma.taskAssignment.findMany({ where: { taskId: assignment.taskId } });
      const allDone = allAssignments.every((a) => a.status === "COMPLETED" || a.status === "REJECTED");
      if (allDone) {
        await this.prisma.task.update({ where: { id: assignment.taskId }, data: { status: "COMPLETED", completedAt: new Date() } });
      }
    }

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "TaskAssignment", entityId: assignmentId, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // â"€â"€â"€ Payroll â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async getMyPayslips(user: AuthenticatedUser) {
    const emp = await this.findMyEmployee(user, { id: true });
    if (!emp) return { data: [] };

    const rows = await this.prisma.payrollRecord.findMany({
      where: { companyId: user.companyId, employeeId: emp.id, deletedAt: null },
      orderBy: [{ period: "desc" }, { createdAt: "desc" }],
      take: 24,
    });
    return { data: rows };
  }

  async listPayroll(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.payrollRecord.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        employeeId: { not: null },
        // PayrollRecord only has its own branchId (no farm/warehouse/site
        // fields) — scope via the linked employee's full location instead,
        // which is also more correct since payroll scope should follow the
        // employee's actual assignment.
        employee: this.employeeInBranch(user, query.branchId),
        ...(query.status ? { status: validateEnumFilter(query.status, Object.values(PayrollStatus)) as never } : {}),
        ...(query.period ? { period: query.period } : {}),
      },
      include: { employee: { select: { fullName: true, code: true } }, branch: { select: { name: true } } },
      orderBy: [{ period: "desc" }, { createdAt: "desc" }],
      take: 200,
    });
    return { data: rows };
  }

  async createPayrollRecord(user: AuthenticatedUser, dto: CreatePayrollRecordDto, ctx: RequestContext) {
    const employee = await this.prisma.employee.findFirst({ where: { id: dto.employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!employee) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, employee); // H14
    // M15: nothing previously stopped periodEnd from being on/before periodStart.
    if (new Date(dto.periodEnd) <= new Date(dto.periodStart)) {
      throw new BadRequestException("periodEnd must be after periodStart.");
    }
    // (M17) Nothing previously stopped payroll being run twice for the same
    // employee/period — a duplicate record meant a real double payment risk
    // once approved and paid. A soft-deleted record (a corrected mistake)
    // doesn't count, so re-running payroll after a legitimate correction
    // still works.
    const duplicate = await this.prisma.payrollRecord.findFirst({ where: { companyId: user.companyId, employeeId: dto.employeeId, period: dto.period, deletedAt: null } });
    if (duplicate) throw new BadRequestException(`A payroll record already exists for ${employee.fullName} for period ${dto.period}.`);

    const allowances = dto.allowances ?? 0;
    const deductions = dto.deductions ?? 0;
    const overtimePay = dto.overtimePay ?? 0;
    const grossPay = roundMoney(num(dto.basicSalary) + allowances + overtimePay - deductions);
    const computed = this.computePaye(grossPay);
    const taxDeduction = dto.taxDeduction ?? computed.paye;
    const ssnit = dto.ssnit ?? computed.ssnit;
    const employerSsnit = dto.employerSsnit ?? computed.employerSsnit;
    const pensionTier2 = dto.pensionTier2 ?? computed.pensionTier2;
    const pensionTier3 = dto.pensionTier3 ?? 0;
    const netPay = roundMoney(grossPay - taxDeduction - ssnit);
    if (netPay < 0) throw new BadRequestException("Net pay cannot be negative — check deductions/tax against gross pay.");

    const reference = await nextRef(this.prisma, user.companyId, "PAY");

    const row = await this.prisma.payrollRecord.create({
      data: {
        companyId: user.companyId,
        reference,
        period: dto.period,
        periodStart: new Date(dto.periodStart),
        periodEnd: new Date(dto.periodEnd),
        employeeName: employee.fullName,
        employeeCode: employee.code,
        employeeId: dto.employeeId,
        basicSalary: dto.basicSalary,
        allowances,
        deductions,
        grossPay,
        taxDeduction,
        ssnit,
        employerSsnit,
        pensionTier2,
        pensionTier3,
        overtimePay,
        allowanceBreakdown: dto.allowanceBreakdown ?? undefined,
        netPay,
        paymentDate: dto.paymentDate ? new Date(dto.paymentDate) : undefined,
        paymentMethod: dto.paymentMethod as never,
        bankAccountId: dto.bankAccountId,
        branchId: employee.branchId,
        notes: dto.notes,
        createdById: user.id,
      },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PayrollRecord", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async approvePayroll(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.payrollRecord.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null },
      include: { employee: { select: { branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } },
    });
    if (!row) throw new NotFoundException("Payroll record not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H-SEC: was missing — every other payroll/leave mutation checks this
    if (row.status !== "DRAFT") throw new BadRequestException("Only DRAFT records can be approved");
    if (row.createdById === user.id && !mayApproveOwnWork(user)) throw new ForbiddenException("You cannot approve a payroll record you created. A different manager must approve it.");

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.payrollRecord.update({ where: { id }, data: { status: "APPROVED", updatedById: user.id } });
      // Pay is a cost (and a debt to the employee and to the tax authorities) from the day it is approved.
      await this.ledger?.payrollApproved(tx, { companyId: user.companyId, userId: user.id }, { id: u.id, reference: u.reference, employeeName: u.employeeName, period: u.period, grossPay: u.grossPay, taxDeduction: u.taxDeduction, ssnit: u.ssnit, netPay: u.netPay, date: u.periodEnd ?? new Date() });
      return u;
    });
    // C-BACK (2026-08-15): this and 2 sibling calls in this file (plus 3 in
    // duty-reminders.service.ts) used to pass the literal string "HR_MANAGE"
    // — broadcast()'s requiredPermission compares directly against the real
    // Permission.key stored in the DB, always "hr.manage"/"poultry.manage"/
    // "maintenance.manage" (lowercase, dotted), never the uppercase form.
    // Every call using this convention silently notified zero users.
    void this.notifications.broadcast(user.companyId, PERMISSIONS.HR_MANAGE, { type: "PAYROLL_APPROVED" as never, title: "Payroll Approved", body: `${row.employeeName} ${row.period} payroll approved`, entityType: "PayrollRecord", entityId: id });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PayrollRecord", entityId: id, action: "APPROVE", ...ctx });
    return { data: updated };
  }

  async markPayrollPaid(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.payrollRecord.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null },
      include: { employee: { select: { email: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } },
    });
    if (!row) throw new NotFoundException("Payroll record not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H-SEC: was missing

    // H13: status-guarded updateMany instead of a separate check + update —
    // a concurrent double-call used to both pass the "status !== APPROVED"
    // check before either write landed, each going on to create its own
    // Finance expense row for the same single payment.
    const updated = await this.prisma.$transaction(async (tx) => {
      const advanced = await tx.payrollRecord.updateMany({
        where: { id, status: "APPROVED" },
        data: { status: "PAID", paymentDate: row.paymentDate ?? new Date(), updatedById: user.id },
      });
      if (advanced.count === 0) {
        throw new BadRequestException("Only APPROVED records can be marked as paid");
      }
      const u = await tx.payrollRecord.findUniqueOrThrow({ where: { id } });
      if (this.ledger) {
        const lctx = { companyId: user.companyId, userId: user.id };
        // The cost first (older records were approved before the ledger existed), then the payment.
        await this.ledger.payrollApproved(tx, lctx, { id: u.id, reference: u.reference, employeeName: u.employeeName, period: u.period, grossPay: u.grossPay, taxDeduction: u.taxDeduction, ssnit: u.ssnit, netPay: u.netPay, date: u.periodEnd ?? new Date() });
        await this.ledger.payrollPaid(tx, lctx, { id: u.id, reference: u.reference, employeeName: u.employeeName, netPay: u.netPay, paymentDate: u.paymentDate ?? new Date(), paymentMethod: u.paymentMethod });
      }
      return u;
    });

    // C-BACK (2026-08-15): this used to mirror the payment into Finance's
    // Expense table — but Finance's own markPayrollPaid never did the same,
    // so Cash Flow (which sums Expense AND PayrollRecord independently)
    // double-counted payroll paid through HR while dashboard/P&L net-profit
    // (which only reads Expense) never saw payroll paid through Finance at
    // all. PayrollRecord is now the single source of truth for payroll cash
    // cost — dashboard() and generateProfitLoss() in finance.service.ts sum
    // it directly, the same way generateCashFlow already did, so it's
    // counted exactly once regardless of which module marks it paid.

    // Notify employee
    const empEmail = (row as any).employee?.email;
    if (empEmail) {
      const empUser = await this.prisma.user.findFirst({ where: { email: empEmail, companyId: user.companyId, deletedAt: null } });
      if (empUser) void this.notifications.send({ companyId: user.companyId, userId: empUser.id, type: "PAYROLL_PAID" as never, title: "Payslip Ready", body: `Your ${row.period} salary has been processed. Net pay: GHS ${Number(row.netPay).toFixed(2)}`, entityType: "PayrollRecord", entityId: id });
    }

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PayrollRecord", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // â"€â"€â"€ Training â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async listTraining(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.trainingRecord.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        ...(query.status ? { outcome: query.status as never } : {}),
        ...(query.search ? { title: { contains: query.search } } : {}),
      },
      select: {
        id: true, companyId: true, employeeId: true, title: true, description: true,
        trainer: true, durationHours: true, trainingDate: true,
        outcome: true, certificate: true, notes: true, courseId: true, certificateExpiry: true,
        createdById: true, createdAt: true, updatedAt: true, deletedAt: true,
        employee: { select: { fullName: true, code: true } },
      },
      orderBy: { trainingDate: "desc" },
      take: 200,
    });
    return { data: rows };
  }

  async createTrainingRecord(user: AuthenticatedUser, dto: CreateTrainingRecordDto, ctx: RequestContext) {
    const employee = await this.prisma.employee.findFirst({ where: { id: dto.employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!employee) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, employee); // H14

    const row = await this.prisma.trainingRecord.create({
      data: {
        companyId: user.companyId, createdById: user.id,
        employeeId: dto.employeeId, title: dto.title,
        description: dto.description, trainer: dto.trainer,
        durationHours: dto.durationHours,
        outcome: dto.outcome, certificate: dto.certificate, notes: dto.notes,
        trainingDate: new Date(dto.trainingDate),
        courseId: dto.courseId ?? undefined,
        certificateExpiry: dto.certificateExpiry ? new Date(dto.certificateExpiry) : undefined,
      },
      select: { id: true, companyId: true, employeeId: true, title: true, description: true, trainer: true, durationHours: true, trainingDate: true, outcome: true, certificate: true, notes: true, courseId: true, certificateExpiry: true, createdAt: true },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "TrainingRecord", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  // â"€â"€â"€ Performance â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async listPerformance(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.hRPerformanceRecord.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        ...(query.period ? { period: query.period } : {}),
        ...(query.status ? { status: validateEnumFilter(query.status, Object.values(HRPerformanceStatus)) as never } : {}),
      },
      include: { employee: { select: { fullName: true, code: true } }, reviewer: { select: { fullName: true } } },
      orderBy: [{ period: "desc" }, { createdAt: "desc" }],
      take: 200,
    });
    return { data: rows };
  }

  async createPerformanceRecord(user: AuthenticatedUser, dto: CreatePerformanceRecordDto, ctx: RequestContext) {
    const employee = await this.prisma.employee.findFirst({ where: { id: dto.employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!employee) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, employee); // H14

    const exists = await this.prisma.hRPerformanceRecord.findUnique({
      where: { companyId_employeeId_period: { companyId: user.companyId, employeeId: dto.employeeId, period: dto.period } },
    });
    if (exists) throw new BadRequestException(`Performance record for ${dto.period} already exists for this employee`);

    const row = await this.prisma.hRPerformanceRecord.create({
      data: { companyId: user.companyId, reviewerId: user.id, createdById: user.id, ...dto },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "HRPerformanceRecord", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async acknowledgePerformance(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.hRPerformanceRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Performance record not found");
    if (row.status !== "REVIEWED") throw new BadRequestException("Only REVIEWED records can be acknowledged");

    const updated = await this.prisma.hRPerformanceRecord.update({ where: { id }, data: { status: "ACKNOWLEDGED", acknowledgedAt: new Date(), updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "HRPerformanceRecord", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // â"€â"€â"€ Department Assignments â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async listDepartmentAssignments(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.departmentAssignment.findMany({
      where: {
        companyId: user.companyId,
        ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        ...(query.branchId ? { branchId: query.branchId } : {}),
      },
      include: { employee: { select: { fullName: true, code: true } }, branch: { select: { name: true } }, farm: { select: { name: true } } },
      orderBy: { startDate: "desc" },
      take: 200,
    });
    return { data: rows };
  }

  async createDepartmentAssignment(user: AuthenticatedUser, dto: CreateDepartmentAssignmentDto, ctx: RequestContext) {
    const employee = await this.prisma.employee.findFirst({ where: { id: dto.employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!employee) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, employee); // H14

    if (dto.isPrimary !== false) {
      await this.prisma.departmentAssignment.updateMany({
        where: { employeeId: dto.employeeId, companyId: user.companyId, isPrimary: true },
        data: { isPrimary: false },
      });
    }

    const row = await this.prisma.departmentAssignment.create({
      data: { companyId: user.companyId, createdById: user.id, ...dto, startDate: new Date(dto.startDate), endDate: dto.endDate ? new Date(dto.endDate) : undefined },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "DepartmentAssignment", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  // â"€â"€â"€ Reports â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

  async productivityReport(user: AuthenticatedUser, query: HRQueryDto) {
    const cid = user.companyId;
    const dateFrom = query.dateFrom ? new Date(query.dateFrom) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const dateTo = query.dateTo ? new Date(query.dateTo) : new Date();

    const [attendanceSummary, taskSummary, employees] = await Promise.all([
      this.prisma.attendanceRecord.groupBy({
        by: ["employeeId", "status"],
        where: { companyId: cid, date: { gte: dateFrom, lte: dateTo } },
        _count: { status: true },
      }),
      this.prisma.taskAssignment.groupBy({
        by: ["employeeId", "status"],
        where: { companyId: cid, createdAt: { gte: dateFrom, lte: dateTo } },
        _count: { status: true },
      }),
      this.prisma.employee.findMany({
        where: { companyId: cid, deletedAt: null, ...(query.branchId ? { branchId: query.branchId } : {}) },
        select: { id: true, code: true, fullName: true, employeeRole: { select: { name: true } }, branch: { select: { name: true } } },
      }),
    ]);

    const report = employees.map((emp) => {
      const attendance = attendanceSummary.filter((a) => a.employeeId === emp.id);
      const tasks = taskSummary.filter((t) => t.employeeId === emp.id);
      const present = attendance.find((a) => a.status === "PRESENT")?._count.status ?? 0;
      const absent = attendance.find((a) => a.status === "ABSENT")?._count.status ?? 0;
      const late = attendance.find((a) => a.status === "LATE")?._count.status ?? 0;
      const totalAttendance = attendance.reduce((s, a) => s + a._count.status, 0);
      const completedTasks = tasks.find((t) => t.status === "COMPLETED")?._count.status ?? 0;
      const totalTasks = tasks.reduce((s, t) => s + t._count.status, 0);

      return {
        employee: emp,
        attendance: { present, absent, late, total: totalAttendance, rate: totalAttendance > 0 ? ((present + late * 0.5) / totalAttendance * 100).toFixed(1) : "0" },
        tasks: { completed: completedTasks, total: totalTasks, rate: totalTasks > 0 ? (completedTasks / totalTasks * 100).toFixed(1) : "0" },
      };
    });

    return { data: { period: { from: dateFrom, to: dateTo }, employees: report } };
  }

  // ─── Leave Requests ──────────────────────────────────────────────────────────

  async submitLeaveRequest(user: AuthenticatedUser, dto: CreateLeaveRequestDto, ctx: RequestContext) {
    // M15: nothing previously checked daysRequested against the actual
    // startDate/endDate span — a request could claim any number of days
    // regardless of the dates selected, corrupting the leave balance it
    // deducts against. Allows daysRequested to be less than the calendar
    // span (weekends/holidays excluded from a working-day count) but not more.
    const spanDays = Math.floor((new Date(dto.endDate).getTime() - new Date(dto.startDate).getTime()) / 86400000) + 1;
    if (spanDays <= 0) {
      throw new BadRequestException("endDate must be on or after startDate.");
    }
    if (dto.daysRequested > spanDays) {
      throw new BadRequestException(`daysRequested (${dto.daysRequested}) cannot exceed the selected date range (${spanDays} day(s)).`);
    }

    const emp = await this.findMyEmployee(user, { id: true, fullName: true, code: true });

    const reference = await nextRef(this.prisma, user.companyId, "LVR");

    const row = await this.prisma.leaveRequest.create({
      data: {
        companyId: user.companyId,
        reference,
        employeeId: emp?.id ?? undefined,
        employeeName: emp?.fullName ?? user.fullName,
        employeeCode: emp?.code ?? undefined,
        leaveType: dto.leaveType as never,
        startDate: new Date(dto.startDate),
        endDate: new Date(dto.endDate),
        daysRequested: dto.daysRequested,
        reason: dto.reason,
        createdById: user.id,
      },
    });

    // Update pending balance if we have an employee record
    if (emp) {
      await this.upsertLeaveBalance(user.companyId, emp.id, dto.leaveType, new Date().getFullYear(), { pendingDelta: dto.daysRequested });
    }

    void this.notifications.broadcast(user.companyId, PERMISSIONS.HR_MANAGE, { type: "LEAVE_REQUEST_SUBMITTED" as never, title: "New Leave Request", body: `${row.employeeName} submitted a ${row.leaveType} leave request (${row.daysRequested} days)`, entityType: "LeaveRequest", entityId: row.id });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "LeaveRequest", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async myLeaveRequests(user: AuthenticatedUser) {
    const emp = await this.findMyEmployee(user, { id: true });

    if (!emp) return { data: [] };

    const rows = await this.prisma.leaveRequest.findMany({
      where: { companyId: user.companyId, employeeId: emp.id, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: { employee: { select: { fullName: true, code: true } } },
    });
    return { data: rows };
  }

  async listLeaveRequests(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.leaveRequest.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        // H-SEC: was missing the employeeScope filter every other HR listing
        // uses — a scope-restricted user could see every leave request
        // company-wide instead of just their assigned branch/farm.
        employeeId: { not: null },
        employee: this.employeeInBranch(user, query.branchId),
        ...(query.status ? { status: validateEnumFilter(query.status, Object.values(LeaveStatus)) as never } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: query.take ?? 200,
      skip: ((query.page ?? 1) - 1) * (query.take ?? 200),
      include: { employee: { select: { fullName: true, code: true, branch: { select: { name: true } } } } },
    });
    return { data: rows };
  }

  async reviewLeaveRequest(user: AuthenticatedUser, id: string, dto: ReviewLeaveRequestDto, ctx: RequestContext) {
    const row = await this.prisma.leaveRequest.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null },
      include: { employee: { select: { branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } },
    });
    if (!row) throw new NotFoundException("Leave request not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H-SEC: was missing — the sibling listDisciplinary/listGrievances flows already scope-check, this one didn't
    if (dto.decision === "APPROVED" && !mayApproveOwnWork(user)) {
      const me = await this.findMyEmployee(user, { id: true });
      refuseOwnWork(user, me?.id === row.employeeId, "your own leave");
    }

    // H12: status-guarded updateMany instead of a separate check + update —
    // two concurrent approve/reject calls for the same request used to both
    // pass the "status !== PENDING" check before either write landed, so
    // the leave balance below got debited (or restored) twice for one
    // request.
    const advanced = await this.prisma.leaveRequest.updateMany({
      where: { id, status: "PENDING" },
      data: {
        status: dto.decision as never,
        reviewedById: user.id,
        reviewNote: dto.reviewNote,
        reviewedAt: new Date(),
        updatedById: user.id,
      },
    });
    if (advanced.count === 0) {
      throw new BadRequestException("Only PENDING requests can be reviewed");
    }
    const updated = await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id } });

    // Adjust leave balance on approval/rejection
    if (row.employeeId) {
      const year = new Date(row.startDate).getFullYear();
      if (dto.decision === "APPROVED") {
        await this.upsertLeaveBalance(user.companyId, row.employeeId, row.leaveType as string, year, {
          pendingDelta: -row.daysRequested,
          takenDelta: row.daysRequested,
        });
      } else {
        await this.upsertLeaveBalance(user.companyId, row.employeeId, row.leaveType as string, year, {
          pendingDelta: -row.daysRequested,
        });
      }
    }

    // Notify the employee
    if (row.employeeId) {
      const emp = await this.prisma.employee.findFirst({ where: { id: row.employeeId, deletedAt: null }, select: { email: true } });
      const empUser = emp?.email ? await this.prisma.user.findFirst({ where: { email: emp.email, companyId: user.companyId, deletedAt: null } }) : null;
      if (empUser) {
        const type = dto.decision === "APPROVED" ? "LEAVE_APPROVED" : "LEAVE_REJECTED";
        void this.notifications.send({ companyId: user.companyId, userId: empUser.id, type: type as never, title: `Leave ${dto.decision}`, body: `Your ${row.leaveType} leave request has been ${dto.decision.toLowerCase()}`, entityType: "LeaveRequest", entityId: id });
      }
    }

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "LeaveRequest", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async cancelLeaveRequest(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const emp = await this.findMyEmployee(user, { id: true });
    if (!emp) throw new ForbiddenException("Cannot cancel leave — no employee record linked to your account");
    const row = await this.prisma.leaveRequest.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Leave request not found");
    if (row.employeeId !== emp.id) throw new ForbiddenException("Cannot cancel another employee's leave request");
    if (row.status !== "PENDING") throw new BadRequestException("Only PENDING requests can be cancelled");

    const updated = await this.prisma.leaveRequest.update({ where: { id }, data: { status: "CANCELLED", updatedById: user.id } });

    // Restore pending balance
    const year = new Date(row.startDate).getFullYear();
    await this.upsertLeaveBalance(user.companyId, emp.id, row.leaveType as string, year, { pendingDelta: -row.daysRequested });

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "LeaveRequest", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // ─── Task management ─────────────────────────────────────────────────────────

  async updateTask(user: AuthenticatedUser, id: string, dto: UpdateTaskDto, ctx: RequestContext) {
    const row = await this.prisma.task.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Task not found");
    const updated = await this.prisma.task.update({
      where: { id },
      data: { ...dto, dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined, updatedById: user.id },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Task", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteTask(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.task.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Task not found");
    await this.prisma.task.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Task", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── Shift management ────────────────────────────────────────────────────────

  async updateShift(user: AuthenticatedUser, id: string, dto: UpdateShiftDto, ctx: RequestContext) {
    const row = await this.prisma.shift.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Shift not found");
    const updated = await this.prisma.shift.update({ where: { id }, data: { ...dto, updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Shift", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deactivateShift(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.shift.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Shift not found");
    const updated = await this.prisma.shift.update({ where: { id }, data: { isActive: false, updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Shift", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // ─── Employee Role management ─────────────────────────────────────────────────

  async updateEmployeeRole(user: AuthenticatedUser, id: string, dto: UpdateEmployeeRoleDto, ctx: RequestContext) {
    const row = await this.prisma.employeeRole.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Employee role not found");
    const updated = await this.prisma.employeeRole.update({ where: { id }, data: { ...dto, updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "EmployeeRole", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteEmployee(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.employee.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, select: { id: true, code: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!row) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, row); // H14
    // @@unique([companyId, code]) isn't deletedAt-aware — without rewriting
    // the code here, deleting an employee and rehiring someone else under
    // the same code fails the create with a unique-constraint error.
    await this.prisma.employee.update({
      where: { id },
      data: { code: `${row.code}__deleted_${id}`, deletedAt: new Date(), status: "TERMINATED" as never, updatedById: user.id },
      select: { id: true },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "Employee", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── Performance workflow ────────────────────────────────────────────────────

  async submitPerformance(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.hRPerformanceRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Performance record not found");
    if (row.status !== "DRAFT") throw new BadRequestException("Only DRAFT records can be submitted");
    const updated = await this.prisma.hRPerformanceRecord.update({ where: { id }, data: { status: "SUBMITTED", updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "HRPerformanceRecord", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async reviewPerformance(user: AuthenticatedUser, id: string, dto: ReviewPerformanceDto, ctx: RequestContext) {
    const row = await this.prisma.hRPerformanceRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Performance record not found");
    if (row.status !== "SUBMITTED") throw new BadRequestException("Only SUBMITTED records can be reviewed");
    const updated = await this.prisma.hRPerformanceRecord.update({
      where: { id },
      data: { status: "REVIEWED", reviewerId: user.id, updatedById: user.id, ...dto },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "HRPerformanceRecord", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // ─── Self check-out ───────────────────────────────────────────────────────────

  async checkoutSelf(user: AuthenticatedUser, dto: CheckOutSelfDto, ctx: RequestContext) {
    const emp = await this.findMyEmployee(user, { id: true });
    if (!emp) throw new ForbiddenException("No employee record linked to your account");

    const date = new Date(dto.date);
    const row = await this.prisma.attendanceRecord.findFirst({
      where: { companyId: user.companyId, employeeId: emp.id, date },
      select: { id: true, checkOutTime: true, notes: true },
    });
    if (!row) throw new NotFoundException("No check-in record found for this date");
    if (row.checkOutTime) throw new BadRequestException("Already checked out for this date");

    const updated = await this.prisma.attendanceRecord.update({
      where: { id: row.id },
      data: {
        checkOutTime: dto.checkOutTime ? new Date(dto.checkOutTime) : new Date(),
        notes: dto.notes ?? row.notes,
      },
      select: { id: true, date: true, status: true, checkInTime: true, checkOutTime: true, hoursWorked: true, notes: true },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "AttendanceRecord", entityId: row.id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // ─── Payroll estimate ────────────────────────────────────────────────────────

  private computePaye(grossMonthly: number): { paye: number; ssnit: number; employerSsnit: number; pensionTier2: number; payeBandsStale: boolean; payeBandsTaxYear: number } {
    const ssnit = Math.round(grossMonthly * 0.055 * 100) / 100;
    // Employer SSNIT 13%: 8% SSNIT + 5% Tier 2 (NPRA)
    const employerSsnit = Math.round(grossMonthly * 0.08 * 100) / 100;
    const pensionTier2 = Math.round(grossMonthly * 0.05 * 100) / 100;
    const taxableMonthly = grossMonthly - ssnit;
    const annualTaxable = taxableMonthly * 12;

    // Ghana 2024 PAYE annual bands
    const bands = [
      { limit: 4380, rate: 0 },
      { limit: 1320, rate: 0.05 },
      { limit: 1560, rate: 0.1 },
      { limit: 36000, rate: 0.175 },
      { limit: 196740, rate: 0.25 },
      { limit: Infinity, rate: 0.3 },
    ];

    let annualPaye = 0;
    let remaining = annualTaxable;
    for (const band of bands) {
      if (remaining <= 0) break;
      const taxable = Math.min(remaining, band.limit);
      annualPaye += taxable * band.rate;
      remaining -= taxable;
    }

    const payeBandsStale = new Date().getFullYear() > PAYE_BANDS_TAX_YEAR;
    if (payeBandsStale) {
      this.logger.warn(`PAYE bands are for tax year ${PAYE_BANDS_TAX_YEAR} but the current year is ${new Date().getFullYear()} — verify against the current GRA schedule.`);
    }

    return { paye: Math.round((annualPaye / 12) * 100) / 100, ssnit, employerSsnit, pensionTier2, payeBandsStale, payeBandsTaxYear: PAYE_BANDS_TAX_YEAR };
  }

  async computePayrollEstimate(user: AuthenticatedUser, dto: ComputePayrollDto) {
    const allowances = dto.allowances ?? 0;
    const deductions = dto.deductions ?? 0;
    const grossMonthly = roundMoney(num(dto.basicSalary) + allowances - deductions);
    const { paye, ssnit, employerSsnit, pensionTier2, payeBandsStale, payeBandsTaxYear } = this.computePaye(grossMonthly);
    const netPay = roundMoney(grossMonthly - paye - ssnit);
    return { data: { grossMonthly, ssnit, paye, netPay, totalDeductions: paye + ssnit, employerSsnit, pensionTier2, payeBandsStale, payeBandsTaxYear } };
  }

  async prefillPayroll(user: AuthenticatedUser, employeeId: string, period: string) {
    const employee = await this.prisma.employee.findFirst({ where: { id: employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true } });
    if (!employee) throw new NotFoundException("Employee not found");

    const [year, month] = period.split("-").map(Number);
    const periodStart = new Date(year, month - 1, 1);
    const periodEnd = new Date(year, month, 0, 23, 59, 59);

    const attendance = await this.prisma.attendanceRecord.findMany({
      where: { companyId: user.companyId, employeeId, date: { gte: periodStart, lte: periodEnd } },
      select: { id: true, status: true, hoursWorked: true, overtimeHours: true },
    });

    const daysPresent = attendance.filter(a => ["PRESENT", "LATE", "HALF_DAY"].includes(a.status)).length;
    const daysAbsent = attendance.filter(a => a.status === "ABSENT").length;
    const totalHours = attendance.reduce((s, a) => s + num(a.hoursWorked), 0);
    const overtimeHoursTotal = attendance.reduce((s, a) => s + num((a as any).overtimeHours), 0);

    const basicSalary = num(employee.basicSalary);
    const overtimePay = roundMoney(overtimeHoursTotal * (basicSalary / 208) * 1.5); // 208 = 26 days × 8 h
    const grossMonthly = roundMoney(basicSalary + overtimePay);
    const { paye, ssnit, employerSsnit, pensionTier2 } = this.computePaye(grossMonthly);
    const netPay = roundMoney(grossMonthly - paye - ssnit);

    return {
      data: {
        employeeId,
        employeeName: employee.fullName,
        employeeCode: employee.code,
        period,
        basicSalary,
        overtimePay,
        allowances: 0,
        deductions: 0,
        taxDeduction: paye,
        ssnit,
        employerSsnit,
        pensionTier2,
        netPay,
        attendanceSummary: { daysPresent, daysAbsent, totalHours: Math.round(totalHours * 100) / 100, overtimeHours: Math.round(overtimeHoursTotal * 100) / 100 },
      },
    };
  }

  async bulkPayrollRun(user: AuthenticatedUser, dto: BulkPayrollRunDto, ctx: RequestContext) {
    // H14: this queried by companyId + status + optional caller-supplied
    // branchId/employeeIds with no scope restriction at all — a
    // branch-scoped HR manager could pass employeeIds outside their own
    // assignment (or omit filters entirely) and run payroll for the whole
    // company.
    const where: any = { companyId: user.companyId, status: "ACTIVE", deletedAt: null, ...this.employeeScope(user) };
    if (dto.branchId) where.branchId = dto.branchId;
    if (dto.employeeIds?.length) where.id = { in: dto.employeeIds };

    const employees = await this.prisma.employee.findMany({ where, select: { id: true, fullName: true, code: true, basicSalary: true, employeeRoleId: true, branchId: true } });
    const [year, month] = dto.period.split("-").map(Number);
    const periodStart = new Date(year, month - 1, 1);
    const periodEnd = new Date(year, month, 0, 23, 59, 59);

    let created = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const employee of employees) {
      try {
        const existing = await this.prisma.payrollRecord.findFirst({ where: { companyId: user.companyId, employeeId: employee.id, period: dto.period, deletedAt: null } });
        if (existing) { skipped++; continue; }

        const attendance = await this.prisma.attendanceRecord.findMany({ where: { companyId: user.companyId, employeeId: employee.id, date: { gte: periodStart, lte: periodEnd } }, select: { id: true, status: true, hoursWorked: true, overtimeHours: true } });
        const overtimeHoursTotal = attendance.reduce((s, a) => s + num((a as any).overtimeHours), 0);
        const basicSalary = num(employee.basicSalary);
        const overtimePay = roundMoney(overtimeHoursTotal * (basicSalary / 208) * 1.5);
        const grossMonthly = roundMoney(basicSalary + overtimePay);
        const { paye, ssnit, employerSsnit, pensionTier2 } = this.computePaye(grossMonthly);
        const netPay = roundMoney(grossMonthly - paye - ssnit);

        await this.prisma.payrollRecord.create({
          data: {
            companyId: user.companyId,
            reference: await nextRef(this.prisma, user.companyId, "PAY"),
            period: dto.period,
            periodStart: new Date(dto.periodStart),
            periodEnd: new Date(dto.periodEnd),
            employeeName: employee.fullName,
            employeeCode: employee.code,
            employeeId: employee.id,
            branchId: employee.branchId,
            basicSalary,
            allowances: 0,
            deductions: 0,
            grossPay: grossMonthly,
            taxDeduction: paye,
            ssnit,
            employerSsnit,
            pensionTier2,
            overtimePay,
            netPay,
            createdById: user.id,
          },
        });
        created++;
      } catch (e: any) {
        errors.push(`${employee.code}: ${e?.message ?? "unknown error"}`);
      }
    }

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PayrollRecord", entityId: "bulk", action: "CREATE", ...ctx });
    return { data: { created, skipped, errors, period: dto.period } };
  }

  // ─── HR Reports ───────────────────────────────────────────────────────────────

  async reportHeadcount(user: AuthenticatedUser, query: HRQueryDto) {
    const cid = user.companyId;
    const dateFrom = query.dateFrom ? new Date(query.dateFrom) : new Date(new Date().getFullYear(), 0, 1);
    const dateTo = query.dateTo ? new Date(query.dateTo) : new Date();

    const [newHires, terminations, activeCount] = await Promise.all([
      this.prisma.employee.count({
        where: { companyId: cid, deletedAt: null, startDate: { gte: dateFrom, lte: dateTo } },
      }),
      this.prisma.employee.count({
        where: { companyId: cid, deletedAt: { not: null, gte: dateFrom, lte: dateTo } },
      }),
      this.prisma.employee.count({ where: { companyId: cid, deletedAt: null, status: "ACTIVE" as never } }),
    ]);

    return { data: { period: { from: dateFrom, to: dateTo }, newHires, terminations, activeCount, netChange: newHires - terminations } };
  }

  async reportLeaveSummary(user: AuthenticatedUser, query: HRQueryDto) {
    const cid = user.companyId;
    const dateFrom = query.dateFrom ? new Date(query.dateFrom) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const dateTo = query.dateTo ? new Date(query.dateTo) : new Date();

    // (M12) Was .catch(() => []) — a genuine DB failure silently rendered as
    // "no leave activity this period" instead of an error, matching the
    // pattern already fixed in DashboardService.executive (H23).
    try {
      const byType = await this.prisma.leaveRequest.groupBy({
        by: ["leaveType", "status"],
        where: { companyId: cid, deletedAt: null, startDate: { gte: dateFrom, lte: dateTo } },
        _count: { id: true },
        _sum: { daysRequested: true },
      });
      return { data: { period: { from: dateFrom, to: dateTo }, breakdown: byType } };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      this.logger.error(`leave summary report failed to load for company ${cid}: ${message}`);
      throw new InternalServerErrorException("Leave summary report failed to load");
    }
  }

  // ─── HR-A: Leave Policy ───────────────────────────────────────────────────────

  async createLeavePolicy(user: AuthenticatedUser, dto: CreateLeavePolicyDto, ctx: RequestContext) {
    const policy = await this.prisma.leavePolicy.create({
      data: {
        companyId: user.companyId,
        name: dto.name,
        leaveType: dto.leaveType as never,
        daysPerYear: dto.daysPerYear,
        carryOverDays: dto.carryOverDays ?? 0,
        employeeRoleId: dto.employeeRoleId ?? undefined,
        isActive: dto.isActive ?? true,
        createdById: user.id,
      },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "LeavePolicy", entityId: policy.id, action: "CREATE", ...ctx });
    return { data: policy };
  }

  async listLeavePolicies(user: AuthenticatedUser) {
    const rows = await this.prisma.leavePolicy.findMany({
      where: { companyId: user.companyId, deletedAt: null },
      orderBy: { leaveType: "asc" },
      include: { employeeRole: { select: { name: true } } },
      take: 200,
    });
    return { data: rows };
  }

  async updateLeavePolicy(user: AuthenticatedUser, id: string, dto: UpdateLeavePolicyDto, ctx: RequestContext) {
    const row = await this.prisma.leavePolicy.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Leave policy not found");
    const updated = await this.prisma.leavePolicy.update({ where: { id }, data: { ...dto, updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "LeavePolicy", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteLeavePolicy(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.leavePolicy.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Leave policy not found");
    await this.prisma.leavePolicy.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "LeavePolicy", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-A: Leave Balance ──────────────────────────────────────────────────────

  private async upsertLeaveBalance(
    companyId: string,
    employeeId: string,
    leaveType: string,
    year: number,
    delta: { pendingDelta?: number; takenDelta?: number },
  ) {
    // High (DB stability audit, 2026-08-16): this used to be a plain
    // findUnique → compute in JS → update, with no lock — two leave
    // requests for the same employee/type/year approved close together
    // (a manager clearing a backlog) could both read the same starting
    // pending/taken values, and whichever write landed second silently
    // clobbered the first, losing that request's effect on the balance
    // entirely. `SELECT ... FOR UPDATE` inside a transaction is the same
    // row-lock idiom poultry.service.ts already uses for its live-bird-count
    // race — it holds the row for the rest of the transaction so a second
    // concurrent call waits and reads this call's committed result instead
    // of the stale snapshot.
    const applyLockedDelta = async (tx: Prisma.TransactionClient, id: string) => {
      await tx.$queryRaw`SELECT id FROM LeaveBalance WHERE id = ${id} FOR UPDATE`;
      const locked = await tx.leaveBalance.findUniqueOrThrow({ where: { id } });
      const newPending = Math.max(0, locked.pending + (delta.pendingDelta ?? 0));
      const newTaken = Math.max(0, locked.taken + (delta.takenDelta ?? 0));
      const newRemaining = Math.max(0, locked.entitled + locked.carryOver - newTaken - newPending);
      await tx.leaveBalance.update({
        where: { id: locked.id },
        data: { pending: newPending, taken: newTaken, remaining: newRemaining },
      });
    };

    try {
      await this.prisma.$transaction(async (tx) => {
        const existing = await tx.leaveBalance.findUnique({
          where: { companyId_employeeId_leaveType_year: { companyId, employeeId, leaveType: leaveType as never, year } },
        });

        if (existing) {
          await applyLockedDelta(tx, existing.id);
          return;
        }

        // Find entitlement from policy
        const policy = await tx.leavePolicy.findFirst({
          where: { companyId, leaveType: leaveType as never, deletedAt: null, isActive: true },
        });
        const entitled = policy?.daysPerYear ?? 0;
        const pending = Math.max(0, delta.pendingDelta ?? 0);
        const taken = Math.max(0, delta.takenDelta ?? 0);
        const remaining = Math.max(0, entitled - taken - pending);
        try {
          await tx.leaveBalance.create({
            data: { companyId, employeeId, leaveType: leaveType as never, year, entitled, taken, pending, remaining, carryOver: 0 },
          });
        } catch (createErr: unknown) {
          // A concurrent call for the same employee/type/year created the
          // row first (unique constraint) — fall back to the locked-update
          // path instead of losing this delta.
          if ((createErr as { code?: string } | undefined)?.code !== "P2002") throw createErr;
          const row = await tx.leaveBalance.findUniqueOrThrow({
            where: { companyId_employeeId_leaveType_year: { companyId, employeeId, leaveType: leaveType as never, year } },
          });
          await applyLockedDelta(tx, row.id);
        }
      });
    } catch (err) {
      // Non-fatal by design — a balance-bookkeeping failure shouldn't roll back
      // an otherwise-valid leave request. (M12) But it used to be a bare `catch {}`,
      // so a real DB failure here left the employee's balance silently out of sync
      // forever with zero trace. Logging at least makes the drift discoverable.
      const message = err instanceof Error ? err.message : "Unknown error";
      this.logger.error(`leave balance update failed for employee ${employeeId} (${leaveType} ${year}): ${message}`);
    }
  }

  async listLeaveBalances(user: AuthenticatedUser, query: HRQueryDto) {
    const year = query.period ? parseInt(query.period) : new Date().getFullYear();
    const rows = await this.prisma.leaveBalance.findMany({
      where: {
        companyId: user.companyId,
        year,
        ...(query.employeeId ? { employeeId: query.employeeId } : {}),
      },
      orderBy: [{ employeeId: "asc" }, { leaveType: "asc" }],
      include: { employee: { select: { fullName: true, code: true } } },
      take: 500,
    });
    return { data: rows };
  }

  async myLeaveBalance(user: AuthenticatedUser) {
    const emp = await this.findMyEmployee(user, { id: true });
    if (!emp) return { data: [] };
    const year = new Date().getFullYear();
    const rows = await this.prisma.leaveBalance.findMany({
      where: { companyId: user.companyId, employeeId: emp.id, year },
      orderBy: { leaveType: "asc" },
    });
    return { data: rows };
  }

  async initializeLeaveBalances(user: AuthenticatedUser, dto: InitializeLeaveBalanceDto, ctx: RequestContext) {
    const policies = await this.prisma.leavePolicy.findMany({
      where: { companyId: user.companyId, isActive: true, deletedAt: null },
    });
    if (policies.length === 0) throw new BadRequestException("No active leave policies found. Create policies first.");

    const employees = await this.prisma.employee.findMany({
      where: {
        companyId: user.companyId,
        deletedAt: null,
        status: "ACTIVE" as never,
        ...(dto.employeeIds?.length ? { id: { in: dto.employeeIds } } : {}),
      },
      select: { id: true, employeeRoleId: true },
    });

    let created = 0;
    let skipped = 0;

    for (const emp of employees) {
      for (const policy of policies) {
        // Skip role-specific policies that don't match
        if (policy.employeeRoleId && policy.employeeRoleId !== emp.employeeRoleId) continue;

        const existing = await this.prisma.leaveBalance.findUnique({
          where: { companyId_employeeId_leaveType_year: { companyId: user.companyId, employeeId: emp.id, leaveType: policy.leaveType, year: dto.year } },
        });

        if (existing) { skipped++; continue; }

        await this.prisma.leaveBalance.create({
          data: {
            companyId: user.companyId,
            employeeId: emp.id,
            leaveType: policy.leaveType,
            year: dto.year,
            entitled: policy.daysPerYear,
            remaining: policy.daysPerYear,
            carryOver: 0,
          },
        });
        created++;
      }
    }

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "LeaveBalance", entityId: "bulk", action: "CREATE", summary: `Initialized ${created} leave balances for ${dto.year}`, ...ctx });
    return { data: { created, skipped, year: dto.year } };
  }

  // ─── HR-A: Public Holidays ────────────────────────────────────────────────────

  private readonly GHANA_PUBLIC_HOLIDAYS = [
    { name: "New Year's Day", month: 1, day: 1 },
    { name: "Constitution Day", month: 1, day: 7 },
    { name: "Independence Day", month: 3, day: 6 },
    { name: "Good Friday", month: 3, day: 29 }, // approximate; adjust yearly
    { name: "Easter Monday", month: 4, day: 1 }, // approximate; adjust yearly
    { name: "May Day (Workers' Day)", month: 5, day: 1 },
    { name: "Africa Day", month: 5, day: 25 },
    { name: "Founders' Day", month: 8, day: 4 },
    { name: "Kwame Nkrumah Memorial Day", month: 9, day: 21 },
    { name: "Farmers' Day", month: 12, day: 6 }, // first Friday of December
    { name: "Christmas Day", month: 12, day: 25 },
    { name: "Boxing Day", month: 12, day: 26 },
    { name: "Eid al-Fitr (approx.)", month: 4, day: 10 }, // varies; placeholder
  ];

  async listPublicHolidays(user: AuthenticatedUser, query: HRQueryDto) {
    const year = query.period ? parseInt(query.period) : undefined;
    const rows = await this.prisma.publicHoliday.findMany({
      where: {
        companyId: user.companyId,
        ...(year ? { date: { gte: new Date(`${year}-01-01`), lt: new Date(`${year + 1}-01-01`) } } : {}),
      },
      orderBy: { date: "asc" },
    });
    return { data: rows };
  }

  async createPublicHoliday(user: AuthenticatedUser, dto: CreatePublicHolidayDto, ctx: RequestContext) {
    const holiday = await this.prisma.publicHoliday.create({
      data: {
        companyId: user.companyId,
        name: dto.name,
        date: new Date(dto.date),
        isRecurring: dto.isRecurring ?? true,
        year: dto.year ?? undefined,
        createdById: user.id,
      },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PublicHoliday", entityId: holiday.id, action: "CREATE", ...ctx });
    return { data: holiday };
  }

  async deletePublicHoliday(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.publicHoliday.findFirst({ where: { id, companyId: user.companyId } });
    if (!row) throw new NotFoundException("Public holiday not found");
    await this.prisma.publicHoliday.delete({ where: { id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PublicHoliday", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  async seedGhanaHolidays(user: AuthenticatedUser, ctx: RequestContext) {
    const year = new Date().getFullYear();
    let created = 0;
    let skipped = 0;

    for (const h of this.GHANA_PUBLIC_HOLIDAYS) {
      const date = new Date(year, h.month - 1, h.day);
      try {
        await this.prisma.publicHoliday.create({
          data: { companyId: user.companyId, name: h.name, date, isRecurring: true, createdById: user.id },
        });
        created++;
      } catch {
        // Unique constraint violation = already exists
        skipped++;
      }
    }

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PublicHoliday", entityId: "bulk", action: "CREATE", summary: `Seeded ${created} Ghana public holidays for ${year}`, ...ctx });
    return { data: { created, skipped, year } };
  }

  // ─── HR-A: Employee Documents ─────────────────────────────────────────────────

  async listEmployeeDocuments(user: AuthenticatedUser, employeeId: string) {
    const emp = await this.prisma.employee.findFirst({ where: { id: employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true } });
    if (!emp) throw new NotFoundException("Employee not found");
    const rows = await this.prisma.employeeDocument.findMany({
      where: { employeeId, companyId: user.companyId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return { data: rows };
  }

  async uploadEmployeeDocument(user: AuthenticatedUser, employeeId: string, dto: CreateEmployeeDocumentDto, filename: string, ctx: RequestContext) {
    const emp = await this.prisma.employee.findFirst({ where: { id: employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true } });
    if (!emp) throw new NotFoundException("Employee not found");

    const doc = await this.prisma.employeeDocument.create({
      data: {
        companyId: user.companyId,
        employeeId,
        docType: dto.docType,
        title: dto.title,
        fileUrl: `/api/v1/uploads/documents/${filename}`,
        expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : undefined,
        notes: dto.notes,
        createdById: user.id,
      },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "EmployeeDocument", entityId: doc.id, action: "CREATE", ...ctx });
    return { data: doc };
  }

  async deleteEmployeeDocument(user: AuthenticatedUser, employeeId: string, docId: string, ctx: RequestContext) {
    const doc = await this.prisma.employeeDocument.findFirst({ where: { id: docId, employeeId, companyId: user.companyId, deletedAt: null } });
    if (!doc) throw new NotFoundException("Document not found");
    await this.prisma.employeeDocument.update({ where: { id: docId }, data: { deletedAt: new Date(), updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "EmployeeDocument", entityId: docId, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-C: PDF Payslips ───────────────────────────────────────────────────────

  private async buildPayslipPdf(user: AuthenticatedUser, payrollId: string): Promise<{ pdf: Buffer; filename: string }> {
    const [row, branding] = await Promise.all([
      this.prisma.payrollRecord.findFirst({
        where: { id: payrollId, companyId: user.companyId, deletedAt: null },
        include: {
          employee: { select: { ssnitNumber: true, tinNumber: true, bankName: true, bankAccount: true, email: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } },
          company: { select: { name: true } },
        },
      }),
      getCompanyBranding(this.prisma, user.companyId)
    ]);
    if (!row) throw new NotFoundException("Payroll record not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H-SEC: was missing — a scope-restricted HR_READ holder could pull any employee's payslip PDF (SSNIT/TIN/bank details) by ID
    return this.renderPayslipPdf(row, branding);
  }

  // Medium (DB stability audit, 2026-08-16): split out of buildPayslipPdf so
  // bulkEmailPayslips can render straight from the row it already fetched in
  // one findMany, instead of this method re-querying the same PayrollRecord
  // by id for every single row in the batch (a pure N+1 re-fetch). branding
  // is likewise fetched once by the caller (one lookup per company, not per
  // payslip in a bulk run) and passed in rather than re-fetched here.
  private async renderPayslipPdf(row: PayslipPdfRow, branding: CompanyBranding): Promise<{ pdf: Buffer; filename: string }> {
    // Lazy dynamic import (not a static import) so pdfkit — and its font assets —
    // only load into memory when a payslip is actually being generated, not on
    // every API boot. This also satisfies the no-require-imports lint rule that
    // a plain require() would trip.
    const { default: PDFDocument } = await import("pdfkit");
    const doc = new PDFDocument({ margin: 50, size: "A4" });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));

    const fmt2 = (n: any) => `GHS ${Number(n ?? 0).toFixed(2)}`;
    const emp = (row as any).employee ?? {};

    // Header
    renderCompanyPdfHeader(doc, branding, "PAYSLIP");

    // Employee info
    doc.fontSize(10).font("Helvetica-Bold").text("Employee Information", { underline: true });
    doc.font("Helvetica");
    doc.text(`Name: ${row.employeeName}   Code: ${row.employeeCode ?? "—"}`);
    doc.text(`SSNIT No: ${emp.ssnitNumber ?? "—"}   TIN: ${emp.tinNumber ?? "—"}`);
    doc.text(`Bank: ${emp.bankName ?? "—"}   Account: ${emp.bankAccount ?? "—"}`);
    doc.text(`Period: ${row.period}   Payment Method: ${(row as any).paymentMethod ?? "—"}`);
    if (row.paymentDate) doc.text(`Payment Date: ${new Date(row.paymentDate).toLocaleDateString("en-GH")}`);
    doc.moveDown(0.5);

    // Earnings table
    doc.font("Helvetica-Bold").text("Earnings", { underline: true });
    doc.font("Helvetica");
    const overtime = num((row as any).overtimePay);
    doc.text(`Basic Salary:         ${fmt2(row.basicSalary)}`);
    if (overtime > 0) doc.text(`Overtime Pay:         ${fmt2(overtime)}`);
    if (num(row.allowances) > 0) doc.text(`Allowances:           ${fmt2(row.allowances)}`);
    doc.font("Helvetica-Bold").text(`Gross Pay:            ${fmt2(row.grossPay)}`);
    doc.font("Helvetica").moveDown(0.5);

    // Deductions table
    doc.font("Helvetica-Bold").text("Deductions (Employee)", { underline: true });
    doc.font("Helvetica");
    doc.text(`Employee SSNIT (5.5%):  ${fmt2(row.ssnit)}`);
    doc.text(`PAYE Tax:               ${fmt2(row.taxDeduction)}`);
    if (num(row.deductions) > 0) doc.text(`Other Deductions:       ${fmt2(row.deductions)}`);
    doc.moveDown(0.5);

    // Net pay
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor("#cccccc").stroke();
    doc.moveDown(0.3);
    doc.fontSize(12).font("Helvetica-Bold").text(`NET PAY: ${fmt2(row.netPay)}`, { align: "right" });
    doc.fontSize(10).font("Helvetica").moveDown(0.5);

    // Employer contributions
    const empSsnit = num((row as any).employerSsnit);
    const tier2 = num((row as any).pensionTier2);
    if (empSsnit > 0 || tier2 > 0) {
      doc.font("Helvetica-Bold").text("Employer Contributions (for record only)", { underline: true });
      doc.font("Helvetica");
      if (empSsnit > 0) doc.text(`Employer SSNIT (8%):  ${fmt2(empSsnit)}`);
      if (tier2 > 0) doc.text(`Pension Tier 2 (5%):  ${fmt2(tier2)}`);
      doc.moveDown(0.5);
    }

    // Footer
    doc.moveDown(2);
    doc.font("Helvetica").fontSize(9).text("This is a computer-generated payslip. No signature required.", { align: "center", color: "#888888" } as any);
    doc.text(`Reference: ${row.reference}`, { align: "center" });

    doc.end();
    await new Promise<void>((res) => doc.on("end", res));
    return { pdf: Buffer.concat(chunks), filename: `payslip-${row.reference}.pdf` };
  }

  async streamPayslipPdf(user: AuthenticatedUser, id: string, res: Response) {
    const { pdf, filename } = await this.buildPayslipPdf(user, id);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdf.length);
    res.send(pdf);
  }

  async emailPayslip(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.payrollRecord.findFirst({
      where: { id, companyId: user.companyId, deletedAt: null },
      include: { employee: { select: { email: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } },
    });
    if (!row) throw new NotFoundException("Payroll record not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H-SEC: was missing
    const empEmail = (row as any).employee?.email;
    if (!empEmail) throw new BadRequestException("No email address on record for this employee.");

    const { pdf, filename } = await this.buildPayslipPdf(user, id);
    const html = `<p>Dear ${row.employeeName},</p><p>Please find your payslip for ${row.period} attached.</p><p>If you have any queries, please contact HR.</p>`;
    const sent = await this.email.sendWithAttachment(empEmail, `Payslip — ${row.period}`, html, { filename, content: pdf });
    if (!sent) throw new BadRequestException("Email service not configured or send failed.");
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PayrollRecord", entityId: id, action: "EXPORT", ...ctx });
    return { data: { sent: true, to: empEmail } };
  }

  async bulkEmailPayslips(user: AuthenticatedUser, period: string, ctx: RequestContext) {
    // Medium (DB stability audit, 2026-08-16): this findMany now selects the
    // full shape renderPayslipPdf needs, so each row below renders directly
    // instead of buildPayslipPdf re-querying the same PayrollRecord by id a
    // second time — a pure N+1 re-fetch for every row in the batch. The fan-
    // out itself is also capped now (bulkPayslipLimit) instead of firing
    // every row's PDF render + SMTP send simultaneously with no limit — a
    // company with hundreds of employees used to fan out into hundreds of
    // simultaneous DB queries, PDF renders, and SMTP sends from one request.
    const [rows, branding] = await Promise.all([
      this.prisma.payrollRecord.findMany({
        // H-SEC: was missing the employeeScope filter every other payroll listing
        // uses — a scope-restricted user could bulk-email every employee's
        // payslip company-wide, not just their assigned branch/farm.
        where: { companyId: user.companyId, period, status: { in: ["APPROVED", "PAID"] }, deletedAt: null, employeeId: { not: null }, employee: this.employeeScope(user) },
        include: { employee: { select: { ssnitNumber: true, tinNumber: true, bankName: true, bankAccount: true, email: true } }, company: { select: { name: true } } },
      }),
      getCompanyBranding(this.prisma, user.companyId)
    ]);

    let sent = 0;
    let failed = 0;
    await Promise.allSettled(rows.map((row) => this.bulkPayslipLimit.run(async () => {
      const empEmail = row.employee?.email;
      if (!empEmail) { failed++; return; }
      try {
        const { pdf, filename } = await this.renderPayslipPdf(row, branding);
        const html = `<p>Dear ${row.employeeName},</p><p>Please find your payslip for ${row.period} attached.</p>`;
        const ok = await this.email.sendWithAttachment(empEmail, `Payslip — ${row.period}`, html, { filename, content: pdf });
        if (ok) sent++; else failed++;
      } catch { failed++; }
    })));

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PayrollRecord", entityId: "bulk-email", action: "EXPORT", summary: `Sent ${sent}, failed ${failed} for ${period}`, ...ctx });
    return { data: { sent, failed, period } };
  }

  // ─── HR-F: PDF Letters (appointment, employment certificate, disciplinary, grievance) ──

  private async pdfDoc() {
    const { default: PDFDocument } = await import("pdfkit");
    const doc = new PDFDocument({ margin: 50, size: "A4" });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
    return { doc, done };
  }

  private async requireEmployeeForLetter(user: AuthenticatedUser, employeeId: string) {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, companyId: user.companyId, deletedAt: null },
      select: {
        id: true, fullName: true, code: true, startDate: true, basicSalary: true, status: true,
        branchId: true, farmId: true, warehouseId: true, productionSiteId: true,
        employeeRole: { select: { name: true } },
        branch: { select: { name: true } },
        manager: { select: { fullName: true } },
        departmentAssignments: { where: { endDate: null }, orderBy: [{ isPrimary: "desc" }, { startDate: "desc" }], take: 1, select: { department: true } }
      }
    });
    if (!employee) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, employee);
    return employee;
  }

  // Letters are built as plain editable text (blank line = new paragraph,
  // "## " prefix = bold heading) so HR can tweak the wording before the PDF
  // is rendered. GET .../draft hands the generated text to the editor; POST
  // .../pdf renders whatever the editor sends back.
  private async buildLetterDraft(user: AuthenticatedUser, kind: LetterKind, id: string): Promise<LetterDraft> {
    const branding = await getCompanyBranding(this.prisma, user.companyId);
    const company = branding.legalName || branding.name;
    const fmtDate = (d: Date | string) => new Date(d).toLocaleDateString("en-GH");

    if (kind === "appointment" || kind === "employment-certificate") {
      const employee = await this.requireEmployeeForLetter(user, id);
      if (kind === "appointment") {
        // Company-standard offer letter. Fixed terms (hours, probation, leave,
        // signatory) are the company's wording and can be edited per letter.
        const companyCaps = company.toUpperCase();
        const role = (employee.employeeRole?.name ?? "EMPLOYEE").toUpperCase();
        const roleTitle = employee.employeeRole?.name ?? "Employee";
        const salary = employee.basicSalary != null
          ? Number(employee.basicSalary).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          : "__________";
        const start = fmtDate(employee.startDate);
        const body = [
          `To: ${employee.fullName}`,
          `## OFFER OF EMPLOYMENT\nDear ${employee.fullName},`,
          `We are pleased to offer you employment with ${companyCaps} in the position of ${role}, effective ${start}.`,
          "In this role, you will be responsible for carrying out the duties and responsibilities assigned to you by the Company and your immediate supervisor. You are expected to perform your duties diligently, professionally, and in accordance with the Company's policies, procedures, and standards.",
          [
            "Your employment terms are as follows:",
            `\u2022 Position: ${roleTitle}`,
            `\u2022 Department: ${employee.departmentAssignments[0]?.department ?? "__________"}`,
            `\u2022 Start Date: ${start}`,
            `\u2022 Basic Salary: GHS ${salary}`,
            "\u2022 Working Hours: 8:00am \u2013 5:00pm",
            "\u2022 Probation Period: Three (3) months",
            `\u2022 Reporting To: ${employee.manager?.fullName ?? "__________"}`
          ].join("\n"),
          "You will be entitled to applicable employee benefits and fifteen (15) working days of paid annual leave, in accordance with the Company's policies and the applicable labour laws of Ghana.",
          "During your employment, you are expected to maintain confidentiality regarding all Company information, demonstrate professionalism, and comply with all applicable workplace rules and regulations.",
          "This appointment is subject to satisfactory performance and compliance with the terms and conditions of employment. Either party may terminate the employment in accordance with the applicable terms of the employment contract and the laws of Ghana.",
          `We welcome you to ${companyCaps} and look forward to your contribution to the growth and success of the Company.`,
          `Yours faithfully,\n\n\n____________________________\nMRS. VICTORIA TUFFOUR\nGENERAL MANAGER\n${companyCaps}`,
          `## EMPLOYEE ACCEPTANCE\nI, ${employee.fullName}, accept the offer of employment and agree to abide by the terms and conditions stated in this letter.`,
          "Signature: __________________________\nDate: _______________________________"
        ].join("\n\n");
        return { title: "EMPLOYMENT LETTER", body, filename: `appointment-letter-${employee.code}.pdf`, employeeId: employee.id };
      }
      const stillEmployed = employee.status === "ACTIVE";
      const body = [
        "TO WHOM IT MAY CONCERN",
        `This is to certify that ${employee.fullName} (Employee Code: ${employee.code}) ${stillEmployed ? "is currently employed" : "was employed"} by ${company} as ${employee.employeeRole?.name ?? "an employee"}, since ${fmtDate(employee.startDate)}.`,
        "This letter is issued upon the employee's request for whatever purpose it may serve, and does not constitute an offer, guarantee, or extension of employment.",
        `_____________________________\nAuthorized signatory\n${company}`
      ].join("\n\n");
      return { title: "CERTIFICATE OF EMPLOYMENT", body, filename: `employment-certificate-${employee.code}.pdf`, employeeId: employee.id };
    }

    const empSelect = { fullName: true, code: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true };
    if (kind === "disciplinary") {
      const row = await this.prisma.disciplinaryRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { employee: { select: empSelect } } });
      if (!row) throw new NotFoundException("Disciplinary record not found");
      if (row.employee) this.assertEmployeeInScope(user, row.employee);
      const parts = [
        `Reference: ${row.reference}\nDate of incident: ${fmtDate(row.incidentDate)}\nEmployee: ${row.employee?.fullName ?? "—"} (${row.employee?.code ?? "—"})\nCategory: ${row.category}`,
        `## Description of incident\n${row.description}`,
        `## Action taken\n${row.actionTaken}`
      ];
      if (row.notes) parts.push(`## Additional notes\n${row.notes}`);
      parts.push(
        row.acknowledgedAt ? `Acknowledged by employee on ${fmtDate(row.acknowledgedAt)}.` : "Employee acknowledgement pending.",
        "_____________________________\nEmployee signature & date"
      );
      return { title: "DISCIPLINARY NOTICE", body: parts.join("\n\n"), filename: `disciplinary-${row.reference}.pdf`, employeeId: row.employeeId };
    }

    const row = await this.prisma.grievanceRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { employee: { select: empSelect } } });
    if (!row) throw new NotFoundException("Grievance record not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee);
    const parts = [
      `Reference: ${row.reference}\nDate submitted: ${fmtDate(row.submittedDate)}\nEmployee: ${row.employee?.fullName ?? "—"} (${row.employee?.code ?? "—"})\nCategory: ${row.category}\nStatus: ${row.status.replace(/_/g, " ")}`,
      `## Description\n${row.description}`
    ];
    if (row.resolution) {
      parts.push(`## Resolution\n${row.resolution}`);
      if (row.resolvedAt) parts.push(`Resolved on ${fmtDate(row.resolvedAt)}`);
    }
    parts.push("_____________________________\nEmployee signature & date");
    return { title: "GRIEVANCE RECORD", body: parts.join("\n\n"), filename: `grievance-${row.reference}.pdf`, employeeId: row.employeeId };
  }

  // A letter someone has edited and saved wins over the generated text; the
  // generated draft is still built first so scope/not-found checks always run.
  async letterDraft(user: AuthenticatedUser, kind: LetterKind, id: string) {
    const draft = await this.buildLetterDraft(user, kind, id);
    const saved = await this.prisma.hrLetter.findUnique({ where: { companyId_kind_entityId: { companyId: user.companyId, kind, entityId: id } } });
    return { data: { title: saved?.title ?? draft.title, body: saved?.body ?? draft.body, saved: !!saved } };
  }

  async saveLetter(user: AuthenticatedUser, kind: LetterKind, id: string, dto: { title?: string; body: string }, ctx: RequestContext) {
    const draft = await this.buildLetterDraft(user, kind, id);
    const title = dto.title?.trim() || draft.title;
    await this.prisma.hrLetter.upsert({
      where: { companyId_kind_entityId: { companyId: user.companyId, kind, entityId: id } },
      create: { companyId: user.companyId, kind, entityId: id, title, body: dto.body, createdById: user.id, updatedById: user.id },
      update: { title, body: dto.body, updatedById: user.id }
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "HrLetter", entityId: id, action: "UPDATE", summary: `Saved edited ${kind} letter`, ...ctx });
    return { data: { saved: true } };
  }

  // Signed copies: the scanned/photographed letter after the employee signs.
  // Stored as an EmployeeDocument tagged with the letter, so it is also listed
  // under the employee's Documents and served by the existing documents route.
  async listSignedLetters(user: AuthenticatedUser, kind: LetterKind, id: string) {
    await this.buildLetterDraft(user, kind, id);
    const rows = await this.prisma.employeeDocument.findMany({
      where: { companyId: user.companyId, letterKind: kind, letterEntityId: id, deletedAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, employeeId: true, title: true, fileUrl: true, createdAt: true }
    });
    return { data: rows };
  }

  async uploadSignedLetter(user: AuthenticatedUser, kind: LetterKind, id: string, filename: string, ctx: RequestContext) {
    const draft = await this.buildLetterDraft(user, kind, id);
    const doc = await this.prisma.employeeDocument.create({
      data: {
        companyId: user.companyId,
        employeeId: draft.employeeId,
        docType: "SIGNED_LETTER",
        title: `Signed — ${draft.title}`,
        fileUrl: `/api/v1/uploads/documents/${filename}`,
        letterKind: kind,
        letterEntityId: id,
        createdById: user.id
      },
      select: { id: true, employeeId: true, title: true, fileUrl: true, createdAt: true }
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "EmployeeDocument", entityId: doc.id, action: "CREATE", summary: `Uploaded signed ${kind} letter`, ...ctx });
    return { data: doc };
  }

  async resetLetter(user: AuthenticatedUser, kind: LetterKind, id: string, ctx: RequestContext) {
    await this.buildLetterDraft(user, kind, id);
    await this.prisma.hrLetter.deleteMany({ where: { companyId: user.companyId, kind, entityId: id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "HrLetter", entityId: id, action: "DELETE", summary: `Reset ${kind} letter to the default wording`, ...ctx });
    return { data: { saved: false } };
  }

  async letterPdf(user: AuthenticatedUser, kind: LetterKind, id: string, edited?: { title?: string; body?: string }): Promise<{ pdf: Buffer; filename: string }> {
    const generated = await this.buildLetterDraft(user, kind, id);
    const saved = edited ? null : await this.prisma.hrLetter.findUnique({ where: { companyId_kind_entityId: { companyId: user.companyId, kind, entityId: id } } });
    const draft = saved ? { ...generated, title: saved.title, body: saved.body } : generated;
    const branding = await getCompanyBranding(this.prisma, user.companyId);
    const { doc, done } = await this.pdfDoc();

    renderCompanyPdfHeader(doc, branding, edited?.title?.trim() || draft.title);
    doc.fontSize(9).font("Helvetica").text(new Date().toLocaleDateString("en-GH"), { align: "right" });
    doc.moveDown(1);

    // Lightweight markup: "## " at the start of a line = bold heading line,
    // **text** = bold inside a paragraph. Blank line = new paragraph.
    const writeParagraph = (lines: string[]) => {
      if (!lines.length) return;
      const para = lines.join("\n");
      doc.fontSize(9);
      if (!para.includes("**")) {
        doc.font("Helvetica").text(para, { align: lines.length > 1 ? "left" : "justify" });
        return;
      }
      const parts = para.split(/\*\*(.+?)\*\*/s);
      parts.forEach((part, i) => {
        if (!part) return;
        doc.font(i % 2 === 1 ? "Helvetica-Bold" : "Helvetica").text(part, { continued: i < parts.length - 1, align: "left" });
      });
      doc.text("", { continued: false });
    };
    const text = (edited?.body ?? draft.body).replace(/\r\n/g, "\n");
    for (const block of text.split(/\n{2,}/)) {
      let pending: string[] = [];
      for (const line of block.replace(/^\n+|\n+$/g, "").split("\n")) {
        if (line.startsWith("## ")) {
          writeParagraph(pending);
          pending = [];
          doc.fontSize(9).font("Helvetica-Bold").text(line.slice(3));
        } else {
          pending.push(line);
        }
      }
      writeParagraph(pending);
      if (block.trim()) doc.moveDown(0.8);
    }

    doc.end();
    return { pdf: await done, filename: draft.filename };
  }

  async appointmentLetterPdf(user: AuthenticatedUser, employeeId: string) {
    return this.letterPdf(user, "appointment", employeeId);
  }

  async employmentCertificatePdf(user: AuthenticatedUser, employeeId: string) {
    return this.letterPdf(user, "employment-certificate", employeeId);
  }

  async disciplinaryLetterPdf(user: AuthenticatedUser, id: string) {
    return this.letterPdf(user, "disciplinary", id);
  }

  async grievanceLetterPdf(user: AuthenticatedUser, id: string) {
    return this.letterPdf(user, "grievance", id);
  }

  async streamLetterPdf(user: AuthenticatedUser, kind: LetterKind, id: string, edited: { title?: string; body?: string }, res: Response, inline = false) {
    const { pdf, filename } = await this.letterPdf(user, kind, id, edited);
    this.streamPdf(res, pdf, filename, inline);
  }

  private streamPdf(res: Response, pdf: Buffer, filename: string, inline = false) {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${filename}"`);
    res.setHeader("Content-Length", pdf.length);
    res.send(pdf);
  }

  async streamAppointmentLetter(user: AuthenticatedUser, employeeId: string, res: Response) {
    const { pdf, filename } = await this.appointmentLetterPdf(user, employeeId);
    this.streamPdf(res, pdf, filename);
  }

  async streamEmploymentCertificate(user: AuthenticatedUser, employeeId: string, res: Response) {
    const { pdf, filename } = await this.employmentCertificatePdf(user, employeeId);
    this.streamPdf(res, pdf, filename);
  }

  async streamDisciplinaryLetter(user: AuthenticatedUser, id: string, res: Response) {
    const { pdf, filename } = await this.disciplinaryLetterPdf(user, id);
    this.streamPdf(res, pdf, filename);
  }

  async streamGrievanceLetter(user: AuthenticatedUser, id: string, res: Response) {
    const { pdf, filename } = await this.grievanceLetterPdf(user, id);
    this.streamPdf(res, pdf, filename);
  }

  // ─── HR-E: Bank Export + Finance Journal ─────────────────────────────────────

  async bankExportCsv(user: AuthenticatedUser, period: string, res: Response) {
    const rows = await this.prisma.payrollRecord.findMany({
      // H-SEC: was missing the employeeScope filter — a scope-restricted user
      // could export every employee's bank name + account number company-wide.
      where: { companyId: user.companyId, period, status: { in: ["APPROVED", "PAID"] as never[] }, deletedAt: null, employeeId: { not: null }, employee: this.employeeScope(user) },
      include: { employee: { select: { fullName: true, code: true, bankName: true, bankAccount: true } } },
      orderBy: { createdAt: "asc" },
    });

    const header = "Employee Code,Employee Name,Bank Name,Account Number,Net Pay (GHS),Period\n";
    // (M15) Employee code/name/bank name/account are user-entered — sanitize
    // before writing to CSV so a value starting with =/+/-/@ can't execute as
    // a formula when this file is opened in Excel. Mirrors reports.service.ts.
    const lines = rows.map((r) => {
      const e = (r as any).employee ?? {};
      const cell = (v: unknown) => sanitizeFormulaCell(String(v ?? ""));
      return `"${cell(e.code)}","${cell(e.fullName ?? r.employeeName)}","${cell(e.bankName)}","${cell(e.bankAccount)}","${Number(r.netPay).toFixed(2)}","${cell(r.period)}"`;
    });
    const csv = header + lines.join("\n");

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="payroll-bank-export-${period}.csv"`);
    res.send(csv);
  }

  // ─── HR-D: Disciplinary Records ───────────────────────────────────────────────

  async listDisciplinary(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.disciplinaryRecord.findMany({
      where: { companyId: user.companyId, deletedAt: null, employee: this.employeeScope(user), ...(query.employeeId ? { employeeId: query.employeeId } : {}), ...(query.search ? { category: { contains: query.search } } : {}) },
      include: { employee: { select: { fullName: true, code: true } } },
      orderBy: { incidentDate: "desc" },
      take: 100,
    });
    return { data: rows };
  }

  async createDisciplinaryRecord(user: AuthenticatedUser, dto: CreateDisciplinaryDto, ctx: RequestContext) {
    const employee = await this.prisma.employee.findFirst({ where: { id: dto.employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true, email: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!employee) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, employee); // H14

    const row = await this.prisma.disciplinaryRecord.create({
      data: {
        companyId: user.companyId,
        employeeId: dto.employeeId,
        reference: await nextRef(this.prisma, user.companyId, "DSC"),
        incidentDate: new Date(dto.incidentDate),
        category: dto.category,
        description: dto.description,
        actionTaken: dto.actionTaken,
        issuedById: user.id,
        notes: dto.notes,
        createdById: user.id,
      },
    });

    // Notify the employee
    const empUser = employee.email ? await this.prisma.user.findFirst({ where: { email: employee.email, companyId: user.companyId, deletedAt: null } }) : null;
    if (empUser) void this.notifications.send({ companyId: user.companyId, userId: empUser.id, type: "DISCIPLINARY_ISSUED" as never, title: "Disciplinary Notice", body: `A disciplinary action has been recorded for you. Category: ${dto.category}`, entityType: "DisciplinaryRecord", entityId: row.id });

    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "DisciplinaryRecord", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async acknowledgeDisciplinary(user: AuthenticatedUser, id: string, acknowledged: boolean, ctx: RequestContext) {
    const row = await this.prisma.disciplinaryRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { employee: { select: { branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } } });
    if (!row) throw new NotFoundException("Disciplinary record not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H14
    const updated = await this.prisma.disciplinaryRecord.update({ where: { id }, data: { acknowledgedAt: acknowledged ? new Date() : null, updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "DisciplinaryRecord", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteDisciplinaryRecord(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.disciplinaryRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { employee: { select: { branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } } });
    if (!row) throw new NotFoundException("Disciplinary record not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H14
    await this.prisma.disciplinaryRecord.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "DisciplinaryRecord", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-D: Grievance Records ──────────────────────────────────────────────────

  async listGrievances(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.grievanceRecord.findMany({
      where: { companyId: user.companyId, deletedAt: null, employee: this.employeeScope(user), ...(query.status ? { status: query.status } : {}), ...(query.employeeId ? { employeeId: query.employeeId } : {}) },
      include: { employee: { select: { fullName: true, code: true } } },
      orderBy: { submittedDate: "desc" },
      take: 100,
    });
    return { data: rows };
  }

  async submitGrievance(user: AuthenticatedUser, dto: CreateGrievanceDto, ctx: RequestContext) {
    const employee = await this.prisma.employee.findFirst({ where: { id: dto.employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, fullName: true, code: true, basicSalary: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!employee) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, employee); // H14
    if (!user.hasGlobalAccess && !user.permissions.includes("hr.manage")) {
      const me = await this.findMyEmployee(user, { id: true });
      if (me?.id !== employee.id) throw new ForbiddenException("You can only file a grievance in your own name.");
    }

    const row = await this.prisma.grievanceRecord.create({
      data: {
        companyId: user.companyId,
        employeeId: dto.employeeId,
        reference: await nextRef(this.prisma, user.companyId, "GRV"),
        submittedDate: new Date(dto.submittedDate),
        category: dto.category,
        description: dto.description,
        status: "OPEN",
        createdById: user.id,
      },
    });

    // H-BACK-4: grievances used to broadcast company-wide to every HR_MANAGE
    // holder with no way to exclude the person the complaint concerns — an
    // employee filing a grievance about their own branch manager, who
    // plausibly holds routine HR permissions, directly notified that
    // manager of the complainant's name and complaint category. If the
    // submitter identified who the grievance is about, resolve that
    // person's linked user account (same email-lookup pattern
    // createDisciplinaryRecord already uses) and exclude them.
    let excludeUserIds: string[] = [];
    if (dto.concernedEmployeeId) {
      const concernedEmployee = await this.prisma.employee.findFirst({ where: { id: dto.concernedEmployeeId, companyId: user.companyId }, select: { email: true } });
      const concernedUser = concernedEmployee?.email ? await this.prisma.user.findFirst({ where: { email: concernedEmployee.email, companyId: user.companyId }, select: { id: true } }) : null;
      if (concernedUser) excludeUserIds = [concernedUser.id];
    }
    void this.notifications.broadcast(user.companyId, PERMISSIONS.HR_MANAGE, { type: "GRIEVANCE_UPDATED" as never, title: "New Grievance Submitted", body: `${employee.fullName} has submitted a grievance. Category: ${dto.category}`, entityType: "GrievanceRecord", entityId: row.id }, excludeUserIds);
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "GrievanceRecord", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async resolveGrievance(user: AuthenticatedUser, id: string, dto: ResolveGrievanceDto, ctx: RequestContext) {
    const row = await this.prisma.grievanceRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { employee: { select: { branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } } });
    if (!row) throw new NotFoundException("Grievance not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H14
    // M15: grievance status transitions had no state-machine guard at all —
    // a closed (or already-resolved) grievance could be "resolved" again.
    if (row.status !== "OPEN") {
      throw new BadRequestException(`Grievance is already ${row.status.toLowerCase()} and cannot be resolved again.`);
    }
    const updated = await this.prisma.grievanceRecord.update({ where: { id }, data: { status: "RESOLVED", resolution: dto.resolution, resolvedById: user.id, resolvedAt: new Date(), updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "GrievanceRecord", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async closeGrievance(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.grievanceRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { employee: { select: { branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } } });
    if (!row) throw new NotFoundException("Grievance not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H14
    if (row.status === "CLOSED") {
      throw new BadRequestException("Grievance is already closed.");
    }
    const updated = await this.prisma.grievanceRecord.update({ where: { id }, data: { status: "CLOSED", updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "GrievanceRecord", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteGrievance(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.grievanceRecord.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { employee: { select: { branchId: true, farmId: true, warehouseId: true, productionSiteId: true } } } });
    if (!row) throw new NotFoundException("Grievance not found");
    if (row.employee) this.assertEmployeeInScope(user, row.employee); // H14
    await this.prisma.grievanceRecord.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "GrievanceRecord", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-F: Org Chart ─────────────────────────────────────────────────────────

  async getOrgChart(user: AuthenticatedUser) {
    // M1: unlike every other employee-listing method, this returned the
    // full company roster (names, manager IDs, photos, branch) to any
    // HR_READ holder regardless of scope — and was the practical way a
    // branch-scoped user could obtain out-of-scope employeeIds for the
    // write-path gaps fixed in H14.
    const employees = await this.prisma.employee.findMany({
      where: { companyId: user.companyId, status: "ACTIVE" as never, deletedAt: null, ...this.employeeScope(user) },
      select: {
        id: true, fullName: true, managerId: true, photoUrl: true,
        employeeRole: { select: { name: true } },
        branch: { select: { name: true } },
      },
      orderBy: { fullName: "asc" },
      take: 500,
    });
    const data = employees.map((e) => ({
      id: e.id,
      fullName: e.fullName,
      managerId: e.managerId,
      photoUrl: e.photoUrl,
      roleTitle: (e as any).employeeRole?.name ?? null,
      branchName: (e as any).branch?.name ?? null,
    }));
    return { data };
  }

  // ─── HR-F: Training Catalog ───────────────────────────────────────────────────

  async listTrainingCourses(user: AuthenticatedUser) {
    const rows = await this.prisma.trainingCourse.findMany({
      where: { companyId: user.companyId, deletedAt: null },
      orderBy: { title: "asc" },
      take: 200,
    });
    return { data: rows };
  }

  async createTrainingCourse(user: AuthenticatedUser, dto: CreateTrainingCourseDto, ctx: RequestContext) {
    const row = await this.prisma.trainingCourse.create({
      data: { companyId: user.companyId, createdById: user.id, ...dto },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "TrainingCourse", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async updateTrainingCourse(user: AuthenticatedUser, id: string, dto: UpdateTrainingCourseDto, ctx: RequestContext) {
    const row = await this.prisma.trainingCourse.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Training course not found");
    const updated = await this.prisma.trainingCourse.update({ where: { id }, data: { ...dto, updatedAt: new Date() } as never });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "TrainingCourse", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteTrainingCourse(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.trainingCourse.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Training course not found");
    // @@unique([companyId, code]) isn't deletedAt-aware — without rewriting
    // the code here, deleting a course and recreating one with the same
    // code fails the create with a unique-constraint error.
    await this.prisma.trainingCourse.update({ where: { id }, data: { code: `${row.code}__deleted_${id}`, deletedAt: new Date() } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "TrainingCourse", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-G: Salary Bands ───────────────────────────────────────────────────────

  async listSalaryBands(user: AuthenticatedUser) {
    const rows = await this.prisma.salaryBand.findMany({
      where: { companyId: user.companyId, deletedAt: null },
      include: { employeeRole: { select: { name: true } } },
      orderBy: [{ grade: "asc" }, { effectiveDate: "desc" }],
      take: 200,
    });
    return { data: rows };
  }

  async createSalaryBand(user: AuthenticatedUser, dto: CreateSalaryBandDto, ctx: RequestContext) {
    const row = await this.prisma.salaryBand.create({
      data: { companyId: user.companyId, createdById: user.id, ...dto, effectiveDate: new Date(dto.effectiveDate) },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "SalaryBand", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async updateSalaryBand(user: AuthenticatedUser, id: string, dto: UpdateSalaryBandDto, ctx: RequestContext) {
    const row = await this.prisma.salaryBand.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Salary band not found");
    const updated = await this.prisma.salaryBand.update({ where: { id }, data: { ...dto, effectiveDate: dto.effectiveDate ? new Date(dto.effectiveDate) : undefined } as never });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "SalaryBand", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteSalaryBand(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.salaryBand.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Salary band not found");
    await this.prisma.salaryBand.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "SalaryBand", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-G: Job Postings ───────────────────────────────────────────────────────

  async listJobPostings(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.jobPosting.findMany({
      where: { companyId: user.companyId, deletedAt: null, ...(query.status ? { status: query.status } : {}) },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { _count: { select: { applications: { where: { deletedAt: null } } } } },
    });
    return { data: rows };
  }

  async createJobPosting(user: AuthenticatedUser, dto: CreateJobPostingDto, ctx: RequestContext) {
    const ref = await nextRef(this.prisma, user.companyId, "JOB");
    const row = await this.prisma.jobPosting.create({
      data: { companyId: user.companyId, reference: ref, createdById: user.id, ...dto, closingDate: dto.closingDate ? new Date(dto.closingDate) : undefined },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobPosting", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async updateJobPosting(user: AuthenticatedUser, id: string, dto: UpdateJobPostingDto, ctx: RequestContext) {
    const row = await this.prisma.jobPosting.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Job posting not found");
    const updated = await this.prisma.jobPosting.update({ where: { id }, data: { ...dto, closingDate: dto.closingDate ? new Date(dto.closingDate) : undefined, updatedById: user.id } as never });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobPosting", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async setJobFlyer(user: AuthenticatedUser, id: string, filename: string | null, ctx: RequestContext) {
    const row = await this.prisma.jobPosting.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Job posting not found");
    const flyerUrl = filename ? `/api/v1/uploads/jobs/${filename}` : null;
    await this.prisma.jobPosting.update({ where: { id }, data: { flyerUrl, updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobPosting", entityId: id, action: "UPDATE", summary: filename ? "Flyer uploaded" : "Flyer removed", ...ctx });
    return { data: { flyerUrl } };
  }

  async closeJobPosting(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.jobPosting.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Job posting not found");
    await this.prisma.jobPosting.update({ where: { id }, data: { status: "CLOSED", updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobPosting", entityId: id, action: "UPDATE", summary: "Closed", ...ctx });
    return { success: true };
  }

  async deleteJobPosting(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.jobPosting.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Job posting not found");
    await this.prisma.jobPosting.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobPosting", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-G: Applications ───────────────────────────────────────────────────────

  async listApplications(user: AuthenticatedUser, query: HRQueryDto) {
    const rows = await this.prisma.jobApplication.findMany({
      where: { companyId: user.companyId, deletedAt: null, ...(query.status ? { status: query.status } : {}) },
      include: { jobPosting: { select: { title: true, reference: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return { data: rows };
  }

  async createApplication(user: AuthenticatedUser, jobPostingId: string, dto: CreateJobApplicationDto, ctx: RequestContext) {
    const posting = await this.prisma.jobPosting.findFirst({ where: { id: jobPostingId, companyId: user.companyId, deletedAt: null } });
    if (!posting) throw new NotFoundException("Job posting not found");
    const ref = await nextRef(this.prisma, user.companyId, "APP");
    const row = await this.prisma.jobApplication.create({ data: { companyId: user.companyId, jobPostingId, reference: ref, createdById: user.id, source: "STAFF", ...dto, dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobApplication", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async updateApplicationStatus(user: AuthenticatedUser, id: string, dto: UpdateApplicationStatusDto, ctx: RequestContext) {
    const row = await this.prisma.jobApplication.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Application not found");
    const updated = await this.prisma.jobApplication.update({ where: { id }, data: { status: dto.status, notes: dto.notes, interviewDate: dto.interviewDate ? new Date(dto.interviewDate) : undefined, reviewedById: user.id, updatedById: user.id } as never });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobApplication", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async hireApplicant(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const app = await this.prisma.jobApplication.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: { jobPosting: true } });
    if (!app) throw new NotFoundException("Application not found");

    // H-BACK-5: this and the other reference/code generators in this file used
    // to be a local, timestamp-plus-random helper — the reference numbers it
    // produced looked nothing like the sequential PREFIX-YEAR-0001 format the
    // shared, DB-backed generator produces everywhere else (e.g. the Finance
    // payroll path), which is confusing for whoever reconciles these
    // references against real bank payment batches. Now uses the same shared
    // generator as every other module.
    const code = await nextRef(this.prisma, user.companyId, "EMP");
    const nameParts = app.applicantName.trim().split(/\s+/);
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(" ") || firstName;
    const employee = await this.prisma.employee.create({
      data: {
        companyId: user.companyId,
        code,
        firstName,
        lastName,
        fullName: app.applicantName,
        email: app.applicantEmail ?? undefined,
        phone: app.applicantPhone ?? undefined,
        startDate: new Date(),
        status: "ACTIVE",
        createdById: user.id,
      },
      select: { id: true, code: true, fullName: true, status: true, createdAt: true },
    });

    await this.prisma.jobApplication.update({ where: { id }, data: { status: "HIRED", convertedEmployeeId: employee.id, updatedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "JobApplication", entityId: id, action: "UPDATE", summary: `Hired → Employee ${employee.code}`, ...ctx });
    return { data: { employee, application: app } };
  }

  // ─── HR-G: Onboarding ─────────────────────────────────────────────────────────

  private readonly ONBOARDING_TEMPLATE = [
    "NID collected", "SSNIT registered", "Bank account verified", "Contract signed",
    "Safety briefing", "System access granted", "Uniform issued",
    "Emergency contacts recorded", "Policy handbook acknowledged", "Meet the team",
  ];

  async listOnboarding(user: AuthenticatedUser, employeeId: string) {
    const rows = await this.prisma.onboardingChecklist.findMany({
      where: { companyId: user.companyId, employeeId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
    return { data: rows };
  }

  async createOnboardingItem(user: AuthenticatedUser, employeeId: string, dto: CreateOnboardingItemDto, ctx: RequestContext) {
    const emp = await this.prisma.employee.findFirst({ where: { id: employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!emp) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, emp); // H14
    const row = await this.prisma.onboardingChecklist.create({
      data: { companyId: user.companyId, employeeId, createdById: user.id, ...dto, dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "OnboardingChecklist", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async applyOnboardingTemplate(user: AuthenticatedUser, employeeId: string, ctx: RequestContext) {
    const emp = await this.prisma.employee.findFirst({ where: { id: employeeId, companyId: user.companyId, deletedAt: null }, select: { id: true, branchId: true, farmId: true, warehouseId: true, productionSiteId: true } });
    if (!emp) throw new NotFoundException("Employee not found");
    this.assertEmployeeInScope(user, emp); // H14
    const items = this.ONBOARDING_TEMPLATE.map((title, i) => ({
      id: undefined as any,
      companyId: user.companyId, employeeId, title, sortOrder: i, createdById: user.id,
    }));
    await this.prisma.onboardingChecklist.createMany({ data: items as never });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "OnboardingChecklist", entityId: employeeId, action: "CREATE", summary: "Applied template (10 items)", ...ctx });
    return { data: { created: items.length } };
  }

  async completeOnboardingItem(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.onboardingChecklist.findFirst({ where: { id, companyId: user.companyId } });
    if (!row) throw new NotFoundException("Checklist item not found");
    const updated = await this.prisma.onboardingChecklist.update({ where: { id }, data: { completedAt: new Date(), completedById: user.id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "OnboardingChecklist", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  async deleteOnboardingItem(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.onboardingChecklist.findFirst({ where: { id, companyId: user.companyId } });
    if (!row) throw new NotFoundException("Checklist item not found");
    await this.prisma.onboardingChecklist.delete({ where: { id } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "OnboardingChecklist", entityId: id, action: "DELETE", ...ctx });
    return { success: true };
  }

  // ─── HR-H: 360 Peer Reviews ───────────────────────────────────────────────────

  async listPeerReviews(user: AuthenticatedUser, performanceId: string) {
    const rows = await this.prisma.performancePeerReview.findMany({
      where: { companyId: user.companyId, performanceId },
      orderBy: { createdAt: "asc" },
    });
    return { data: rows };
  }

  async createPeerReview(user: AuthenticatedUser, performanceId: string, dto: CreatePeerReviewDto, ctx: RequestContext) {
    const perf = await this.prisma.hRPerformanceRecord.findFirst({ where: { id: performanceId, companyId: user.companyId, deletedAt: null } });
    if (!perf) throw new NotFoundException("Performance record not found");
    const row = await this.prisma.performancePeerReview.create({
      data: { companyId: user.companyId, performanceId, ...dto },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PerformancePeerReview", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async submitPeerReview(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const row = await this.prisma.performancePeerReview.findFirst({ where: { id, companyId: user.companyId } });
    if (!row) throw new NotFoundException("Peer review not found");
    if (!user.hasGlobalAccess && !user.permissions.includes("hr.manage")) {
      const me = await this.findMyEmployee(user, { id: true });
      if (me?.id !== row.reviewerEmployeeId) throw new ForbiddenException("Only the assigned reviewer can submit this review.");
    }
    const updated = await this.prisma.performancePeerReview.update({ where: { id }, data: { submittedAt: new Date() } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "PerformancePeerReview", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // ─── HR-H: Approval Chains ────────────────────────────────────────────────────

  async listApprovalChains(user: AuthenticatedUser) {
    const rows = await this.prisma.approvalChain.findMany({
      where: { companyId: user.companyId, deletedAt: null },
      orderBy: { entityType: "asc" },
      take: 200,
    });
    return { data: rows };
  }

  async upsertApprovalChain(user: AuthenticatedUser, dto: CreateApprovalChainDto, ctx: RequestContext) {
    const existing = await this.prisma.approvalChain.findFirst({ where: { companyId: user.companyId, entityType: dto.entityType, deletedAt: null } });
    if (existing) {
      const updated = await this.prisma.approvalChain.update({ where: { id: existing.id }, data: { steps: dto.steps as never, minAmount: dto.minAmount, isActive: dto.isActive ?? true } });
      await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "ApprovalChain", entityId: existing.id, action: "UPDATE", ...ctx });
      return { data: updated };
    }
    const row = await this.prisma.approvalChain.create({ data: { companyId: user.companyId, createdById: user.id, ...dto, steps: dto.steps as never } });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "ApprovalChain", entityId: row.id, action: "CREATE", ...ctx });
    return { data: row };
  }

  async updateApprovalChain(user: AuthenticatedUser, id: string, dto: UpdateApprovalChainDto, ctx: RequestContext) {
    const row = await this.prisma.approvalChain.findFirst({ where: { id, companyId: user.companyId, deletedAt: null } });
    if (!row) throw new NotFoundException("Approval chain not found");
    const updated = await this.prisma.approvalChain.update({ where: { id }, data: { ...dto, steps: dto.steps as never } as never });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "ApprovalChain", entityId: id, action: "UPDATE", ...ctx });
    return { data: updated };
  }

  // ─── HR-H: Compliance Reports ─────────────────────────────────────────────────

  async listComplianceReports(user: AuthenticatedUser) {
    const rows = await this.prisma.complianceReport.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return { data: rows };
  }

  async generateSsnitReport(user: AuthenticatedUser, dto: ComplianceReportQueryDto, ctx: RequestContext) {
    const payrolls = await this.prisma.payrollRecord.findMany({
      where: { companyId: user.companyId, period: dto.period, status: { in: ["APPROVED", "PAID"] as never[] }, deletedAt: null },
      orderBy: { employeeName: "asc" },
    });
    const rows = payrolls.map((p) => ({
      employeeName: p.employeeName,
      employeeCode: p.employeeCode,
      period: p.period,
      grossPay: Number(p.grossPay),
      employeeSsnit: Number(p.ssnit),
      employerSsnit: Number((p as any).employerSsnit ?? 0),
      totalSsnit: Number(p.ssnit) + Number((p as any).employerSsnit ?? 0),
    }));
    const report = await this.prisma.complianceReport.create({
      data: { companyId: user.companyId, reportType: "SSNIT", period: dto.period, data: rows as never, generatedById: user.id },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "ComplianceReport", entityId: report.id, action: "CREATE", ...ctx });
    return { data: { report, rows, totalEmployees: rows.length, totalEmployeeSsnit: rows.reduce((s, r) => s + r.employeeSsnit, 0), totalEmployerSsnit: rows.reduce((s, r) => s + r.employerSsnit, 0) } };
  }

  async generatePayeReport(user: AuthenticatedUser, dto: ComplianceReportQueryDto, ctx: RequestContext) {
    const payrolls = await this.prisma.payrollRecord.findMany({
      where: { companyId: user.companyId, period: dto.period, status: { in: ["APPROVED", "PAID"] as never[] }, deletedAt: null },
      orderBy: { employeeName: "asc" },
    });
    const rows = payrolls.map((p) => ({
      employeeName: p.employeeName,
      employeeCode: p.employeeCode,
      period: p.period,
      grossPay: Number(p.grossPay),
      taxableIncome: Number(p.grossPay) - Number(p.ssnit),
      paye: Number(p.taxDeduction),
    }));
    const report = await this.prisma.complianceReport.create({
      data: { companyId: user.companyId, reportType: "PAYE", period: dto.period, data: rows as never, generatedById: user.id },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "ComplianceReport", entityId: report.id, action: "CREATE", ...ctx });
    return { data: { report, rows, totalPaye: rows.reduce((s, r) => s + r.paye, 0) } };
  }

  async generateHeadcountReport(user: AuthenticatedUser, dto: ComplianceReportQueryDto, ctx: RequestContext) {
    const employees = await this.prisma.employee.findMany({
      where: { companyId: user.companyId, status: "ACTIVE" as never, deletedAt: null },
      include: { employeeRole: { select: { name: true } }, branch: { select: { name: true } } },
    });
    const byRole: Record<string, number> = {};
    const byBranch: Record<string, number> = {};
    for (const e of employees) {
      const role = (e as any).employeeRole?.name ?? "No Role";
      const branch = (e as any).branch?.name ?? "No Branch";
      byRole[role] = (byRole[role] ?? 0) + 1;
      byBranch[branch] = (byBranch[branch] ?? 0) + 1;
    }
    const data = { period: dto.period, total: employees.length, byRole, byBranch };
    const report = await this.prisma.complianceReport.create({
      data: { companyId: user.companyId, reportType: "HEADCOUNT", period: dto.period, data: data as never, generatedById: user.id },
    });
    await this.audit.write({ companyId: user.companyId, actorUserId: user.id, entityType: "ComplianceReport", entityId: report.id, action: "CREATE", ...ctx });
    return { data: { report, ...data } };
  }
}


import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { SensitiveAccessInterceptor } from "./common/interceptors/sensitive-access.interceptor";
import { ConfigModule } from "@nestjs/config";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerModule, ThrottlerGuard } from "@nestjs/throttler";
import { JwtAuthGuard } from "./common/guards/jwt-auth.guard";
import { CacheModule } from "./common/cache.module";
import { DutyRemindersModule } from "./modules/duty-reminders/duty-reminders.module";
import { validateEnvironment } from "./config/env.validation";
import { AiModule } from "./modules/ai/ai.module";
import { AlertsModule } from "./modules/alerts/alerts.module";
import { AuditModule } from "./modules/audit/audit.module";
import { SearchModule } from "./modules/search/search.module";
import { AuthModule } from "./modules/auth/auth.module";
import { DashboardModule } from "./modules/dashboard/dashboard.module";
import { FeedProductionModule } from "./modules/feed-production/feed-production.module";
import { FinanceModule } from "./modules/finance/finance.module";
import { FinModule } from "./modules/fin/fin.module";
import { HRModule } from "./modules/hr/hr.module";
import { IdentityModule } from "./modules/identity/identity.module";
import { QualityModule } from "./modules/quality/quality.module";
import { EggSalesModule } from "./modules/egg-sales/egg-sales.module";
import { ProcurementModule } from "./modules/procurement/procurement.module";
import { QrModule } from "./modules/qr/qr.module";
import { InventoryModule } from "./modules/inventory/inventory.module";
import { MaintenanceModule } from "./modules/maintenance/maintenance.module";
import { MarketPlanningModule } from "./modules/market-planning/market-planning.module";
import { PlatformModule } from "./modules/platform/platform.module";
import { PoultryModule } from "./modules/poultry/poultry.module";
import { PrismaModule } from "./modules/prisma/prisma.module";
import { NotificationsModule } from "./modules/notifications/notifications.module";
import { CommsModule } from "./modules/comms/comms.module";
import { DocumentsModule } from "./modules/documents/documents.module";
import { BusinessesModule } from "./modules/businesses/businesses.module";
import { BusinessScopeInterceptor } from "./modules/businesses/business-scope.interceptor";
import { businessContext } from "./common/business-scope";
import { ReportsModule } from "./modules/reports/reports.module";
import { SalesModule } from "./modules/sales/sales.module";
import { SettingsModule } from "./modules/settings/settings.module";
import { SoyaProcessingModule } from "./modules/soya-processing/soya-processing.module";
import { SyncModule } from "./modules/sync/sync.module";
import { PublicModule } from "./modules/public/public.module";
import { SetupModule } from "./modules/setup/setup.module";
import { UploadsModule } from "./modules/uploads/uploads.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 300 }]),
    ScheduleModule.forRoot(),
    CacheModule,
    PrismaModule,
    DutyRemindersModule,
    AuditModule,
    SearchModule,
    AuthModule,
    AiModule,
    AlertsModule,
    DashboardModule,
    PlatformModule,
    PoultryModule,
    FeedProductionModule,
    SoyaProcessingModule,
    InventoryModule,
    SalesModule,
    FinanceModule,
    FinModule,
    ProcurementModule,
    MarketPlanningModule,
    EggSalesModule,
    QrModule,
    MaintenanceModule,
    HRModule,
    QualityModule,
    IdentityModule,
    NotificationsModule,
    CommsModule,
    DocumentsModule,
    BusinessesModule,
    ReportsModule,
    SettingsModule,
    SyncModule,
    PublicModule,
    SetupModule,
    UploadsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Authenticate every request by default. A route reachable without a
    // session must say so explicitly with @Public() — a controller that
    // merely forgets @UseGuards is no longer silently public.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Writes a line to the access log when staff or payroll details are viewed (routes marked with @LogView).
    { provide: APP_INTERCEPTOR, useClass: SensitiveAccessInterceptor },
    { provide: APP_INTERCEPTOR, useClass: BusinessScopeInterceptor },
  ],
})
export class AppModule implements NestModule {
  // Every request gets an empty business store; the business interceptor fills it in once it knows who is asking.
  configure(consumer: MiddlewareConsumer) {
    consumer.apply((_req: unknown, _res: unknown, next: () => void) => businessContext.run({}, next)).forRoutes("*");
  }
}

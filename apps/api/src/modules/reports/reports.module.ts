import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { FinAuditService } from "../fin/fin-audit.service";
import { FinBooksService } from "../fin/fin-books.service";
import { BooksController } from "./books/books.controller";
import { BooksService } from "./books/books.service";
import { EggAnalysisController } from "./egg-analysis/egg-analysis.controller";
import { EggAnalysisService } from "./egg-analysis/egg-analysis.service";
import { WorkspacesController } from "./workspaces/workspaces.controller";
import { WorkspacesService } from "./workspaces/workspaces.service";
import { ReportsController } from "./reports.controller";
import { ReportsService } from "./reports.service";

@Module({
  imports: [AuditModule],
  controllers: [ReportsController, EggAnalysisController, BooksController, WorkspacesController],
  providers: [ReportsService, WorkspacesService, EggAnalysisService, BooksService, FinBooksService, FinAuditService]
})
export class ReportsModule {}


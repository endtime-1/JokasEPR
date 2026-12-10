import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BooksController } from "./books/books.controller";
import { BooksService } from "./books/books.service";
import { EggAnalysisController } from "./egg-analysis/egg-analysis.controller";
import { EggAnalysisService } from "./egg-analysis/egg-analysis.service";
import { ReportsController } from "./reports.controller";
import { ReportsService } from "./reports.service";

@Module({
  imports: [AuditModule],
  controllers: [ReportsController, EggAnalysisController, BooksController],
  providers: [ReportsService, EggAnalysisService, BooksService]
})
export class ReportsModule {}


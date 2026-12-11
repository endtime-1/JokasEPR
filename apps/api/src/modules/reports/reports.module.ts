import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { FinAuditService } from "../fin/fin-audit.service";
import { FinBooksService } from "../fin/fin-books.service";
import { BooksController } from "./books/books.controller";
import { BooksService } from "./books/books.service";
import { ReportsController } from "./reports.controller";
import { ReportsService } from "./reports.service";

@Module({
  imports: [AuditModule],
  controllers: [ReportsController, BooksController],
  providers: [ReportsService, BooksService, FinBooksService, FinAuditService]
})
export class ReportsModule {}


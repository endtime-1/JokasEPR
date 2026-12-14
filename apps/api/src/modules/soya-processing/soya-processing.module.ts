import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { WarehousePurposeModule } from "../../common/services/warehouse-purpose.module";
import { SoyaProcessingController } from "./soya-processing.controller";
import { SoyaOpeningService } from "./soya-opening.service";
import { SoyaProcessingService } from "./soya-processing.service";

@Module({
  imports: [AuditModule, WarehousePurposeModule],
  controllers: [SoyaProcessingController],
  providers: [SoyaProcessingService, SoyaOpeningService],
  exports: [SoyaProcessingService]
})
export class SoyaProcessingModule {}
